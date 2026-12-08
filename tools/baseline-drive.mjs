/**
 * 性能基线的驾驶脚本（Tauri 重构 Foundation 计划 Task 2；仅供测量，不参与打包）。
 *
 *   node tools/baseline-drive.mjs stage      --fixtures <dir>
 *   node tools/baseline-drive.mjs unstage    --fixtures <dir>
 *   node tools/baseline-drive.mjs cold-start --app <binary> --fixture-root <dir> --data-dir <dir>
 *                                            [--runs N] [--expect-series N] [--fresh] [--out <dir>]
 *   node tools/baseline-drive.mjs peak       --app <binary> --fixture-root <dir> --data-dir <dir>
 *                                            --pdf <path> --strip <path> [--out <dir>]
 *                                            [--pdf-mode page|scroll] [--dwell-ms N] [--wheel-ms N]
 *                                            [--wheel-px N] [--sample-secs N]
 *
 * 应用以 --remote-debugging-port 启动后，这里通过 CDP（Node ≥ 22 自带的 WebSocket 与 fetch）
 * 走用户同一条路：在书架搜索框输入系列名、点击卡片进阅读器、用键盘翻页、用滚轮滚动、Esc 退出。
 * 页面脚本只读界面状态，不调用 window.comic 以外的任何接口，也不改动应用本身。
 *
 *   stage / unstage    把 <fixtures>/pdf/200-page.pdf 与 <fixtures>/strip/500-pages 复制进
 *                      <fixtures>/library（测试文档/200页.pdf、长条测试/第1卷/001.webp…500.webp），
 *                      或删除这两个系列目录。请在应用未运行时执行。
 *   cold-start         启动 N 次并计时到书架网格出现；--fresh 每次先清空数据目录（即“首次扫描”）。
 *                      数据目录里已有书库时就是普通的冷启动。--fresh 只删不存在的、空的、
 *                      或带着本脚本上次留下的 .itsuka-baseline-scratch 标记的目录，其它非空目录拒绝。
 *   peak               先用 tools/measure-baseline.sh 启动（等待 60 秒、采样 10 秒空闲 RSS），
 *                      再按 brief 的顺序跑两个场景，期间 tools/sample-memory.sh 对主进程采样。
 *                      要求 data-dir 是全新的目录：PDF 页面缓存必须是冷的。
 *
 * 同一个 .app 已经在运行时拒绝启动（参数错误，退出 2）。测量要求窗口没被完全遮住：
 * 被遮住时 Chromium 停止渲染，脚本会用 open -a 把窗口提到最前面（每次驾驶最多 3 次）。
 * 中途被 Ctrl-C / kill 打断时先结束应用再退出（退出码 130 / 143），不会把应用留在后台。
 *
 * 结果 JSON 只写到 stdout，进度写到 stderr。--out <dir> 另存 summary.json（peak 还带
 * samples.csv、sampler-main.txt）。参数错误退出 2，测量失败退出 1。
 */

import { execFile, spawn } from 'child_process'
import { once } from 'events'
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { createServer } from 'net'
import { basename, dirname, join, resolve as resolvePath } from 'path'
import { fileURLToPath } from 'url'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)
const TOOLS_DIR = dirname(fileURLToPath(import.meta.url))
const LAUNCHER = join(TOOLS_DIR, 'measure-baseline.sh')
const SAMPLER = join(TOOLS_DIR, 'sample-memory.sh')

const SAMPLE_INTERVAL_MS = 1000
const ATTACH_TIMEOUT_MS = 30000
const WATCH_TIMEOUT_MS = 180000
const PAGE_TIMEOUT_MS = 30000
const SCROLL_TIMEOUT_MS = 300000
const GRACEFUL_QUIT_TIMEOUT_MS = 10000
/** 窗口被挡住时每次驾驶最多把它拉回前台这么多次，见 ensureVisible */
const MAX_RESCUES = 3
/** cold-start --fresh 用过的数据目录里会留下这个标记；再带 --fresh 时只删带标记的非空目录 */
const SCRATCH_MARKER = '.itsuka-baseline-scratch'
/** 场景结束、关掉阅读器之后，隔多少秒再采“关闭阅读器后的内存” */
const AFTER_CLOSE_SECS = 30
/** 每个场景读完后再把还在收尾的渲染算进窗口的时间 */
const SETTLE_MS = 1000
const DEFAULT_RUNS = 3
const DEFAULT_EXPECT_SERIES = 5000
const DEFAULT_DWELL_MS = 150
const DEFAULT_WHEEL_MS = 150
/**
 * brief 写的是 180 秒；按上面的节奏两个场景要 200 秒左右，默认放宽到 240 秒才能覆盖完。
 */
const DEFAULT_SAMPLE_SECS = 240

const USAGE = `usage: node tools/baseline-drive.mjs <command> [options]

commands:
  stage        --fixtures <dir>
  unstage      --fixtures <dir>
  cold-start   --app <binary> --fixture-root <dir> --data-dir <dir>
               [--runs N] [--expect-series N] [--fresh] [--out <dir>]
  peak         --app <binary> --fixture-root <dir> --data-dir <dir>
               --pdf <path> --strip <path> [--out <dir>]
               [--pdf-mode page|scroll] [--dwell-ms N] [--wheel-ms N] [--wheel-px N] [--sample-secs N]
  help`

const COMMAND_FLAGS = {
  stage: { fixtures: 'value' },
  unstage: { fixtures: 'value' },
  'cold-start': {
    app: 'value',
    'fixture-root': 'value',
    'data-dir': 'value',
    runs: 'value',
    'expect-series': 'value',
    fresh: 'bool',
    out: 'value'
  },
  peak: {
    app: 'value',
    'fixture-root': 'value',
    'data-dir': 'value',
    pdf: 'value',
    strip: 'value',
    out: 'value',
    'pdf-mode': 'value',
    'dwell-ms': 'value',
    'wheel-ms': 'value',
    'wheel-px': 'value',
    'sample-secs': 'value'
  }
}
const REQUIRED_FLAGS = {
  stage: ['fixtures'],
  unstage: ['fixtures'],
  'cold-start': ['app', 'fixture-root', 'data-dir'],
  peak: ['app', 'fixture-root', 'data-dir', 'pdf', 'strip']
}

/** stage 放进 library 的两个系列；目录名由 Task 2 的控制器约定 */
const STAGED_SERIES = [
  { series: '测试文档', volume: '200页.pdf', source: fixtures => join(fixtures, 'pdf', '200-page.pdf') },
  { series: '长条测试', volume: '第1卷', source: fixtures => join(fixtures, 'strip', '500-pages') }
]

const SEARCH_INPUT = 'input[aria-label="搜索系列、作者或标签"]'

class UsageError extends Error {}

function log(message) {
  console.error(`[baseline-drive] ${message}`)
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function json(value) {
  return JSON.stringify(value)
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const [command, ...rest] = argv
  if (command === undefined) return null
  if (command === 'help' || command === '--help' || command === '-h') return { command: 'help', opts: {} }
  const spec = COMMAND_FLAGS[command]
  if (!spec) throw new UsageError(`unknown command: ${command}`)

  const opts = {}
  for (let i = 0; i < rest.length; i++) {
    let arg = rest[i]
    let inline
    const eq = arg.indexOf('=')
    if (arg.startsWith('--') && eq !== -1) {
      inline = arg.slice(eq + 1)
      arg = arg.slice(0, eq)
    }
    const name = arg.replace(/^--/, '')
    if (!arg.startsWith('--') || !Object.hasOwn(spec, name)) {
      throw new UsageError(`unknown option for ${command}: ${arg}`)
    }
    if (spec[name] === 'bool') {
      if (inline !== undefined) throw new UsageError(`${arg} does not take a value`)
      opts[name] = true
      continue
    }
    const value = inline ?? rest[i + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new UsageError(`${arg} requires a value`)
    }
    if (inline === undefined) i++
    opts[name] = value
  }
  return { command, opts }
}

function positiveInteger(name, value, fallback) {
  if (value === undefined) return fallback
  if (!/^[1-9]\d*$/.test(value)) {
    throw new UsageError(`${name} must be a positive integer, got: ${value}`)
  }
  return Number(value)
}

function oneOf(name, value, allowed, fallback) {
  if (value === undefined) return fallback
  if (!allowed.includes(value)) {
    throw new UsageError(`${name} must be one of ${allowed.join(', ')}, got: ${value}`)
  }
  return value
}

// ---------------------------------------------------------------------------
// CDP 客户端
// ---------------------------------------------------------------------------

const KEYS = {
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Escape: { code: 'Escape', keyCode: 27 }
}

const CONNECTION_CLOSED = 'the devtools connection closed (the app exited)'

class Cdp {
  constructor(socket, bundlePath = null) {
    this.socket = socket
    this.bundlePath = bundlePath
    /** 已经把窗口拉回前台的次数，见 ensureVisible */
    this.rescues = 0
    this.nextId = 0
    this.pending = new Map()
    socket.onmessage = event => {
      const message = JSON.parse(event.data)
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    }
    // 应用退出时连接直接断开，不会有任何回应：必须在这里把挂起的请求全部拒绝掉
    socket.onclose = () => {
      for (const pending of this.pending.values()) pending.reject(new Error(CONNECTION_CLOSED))
      this.pending.clear()
    }
  }

  /**
   * 轮询 /json/list，直到出现页面目标并连上它的 WebSocket；
   * bundlePath 用于窗口被挡住时把它拉回前台。
   */
  static async connect(port, timeoutMs = ATTACH_TIMEOUT_MS, bundlePath = null) {
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        const page = targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl)
        if (page) return new Cdp(await openSocket(page.webSocketDebuggerUrl), bundlePath)
      } catch (error) {
        lastError = error
      }
      await delay(5)
    }
    throw new Error(`no page target on port ${port}: ${lastError?.message ?? 'timed out'}`)
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(CONNECTION_CLOSED))
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out after ${timeoutMs} ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          reject(error)
        }
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** 在页面主世界求值并按值返回；页面里抛错或被拒绝的 promise 都会在这里抛出 */
  async evaluate(expression, { awaitPromise = false, timeoutMs = 30000 } = {}) {
    const reply = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue: true },
      timeoutMs
    )
    const details = reply.exceptionDetails
    if (details) {
      throw new Error(`page exception: ${details.exception?.description ?? details.text}`)
    }
    return reply.result.value
  }

  /** 真实的按键：走浏览器输入管线，而不是 window.dispatchEvent 的合成事件 */
  async pressKey(key) {
    const definition = KEYS[key]
    const params = {
      key,
      code: definition.code,
      windowsVirtualKeyCode: definition.keyCode,
      nativeVirtualKeyCode: definition.keyCode
    }
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
  }

  async click(x, y) {
    const params = { x, y, button: 'left', clickCount: 1 }
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...params })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...params })
  }

  async wheel(x, y, deltaY) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY })
  }

  async insertText(text) {
    await this.send('Input.insertText', { text })
  }

  close() {
    this.socket.close()
  }
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(`websocket connect timed out: ${url}`))
    }, 5000)
    socket.onopen = () => {
      clearTimeout(timer)
      resolve(socket)
    }
    socket.onerror = () => {
      clearTimeout(timer)
      reject(new Error(`websocket connect failed: ${url}`))
    }
  })
}

// ---------------------------------------------------------------------------
// 页面内的探测函数：整体序列化后注入页面，所以不能引用模块里的任何变量
// ---------------------------------------------------------------------------

/** 书架头部的系列数与已渲染的卡片数；loading 表示快照还没到 */
function pageStateInPage() {
  const title = document.querySelector('h1')
  const meta = title && title.nextElementSibling ? title.nextElementSibling.textContent : ''
  const match = /^(\d+) 个系列/.exec(meta)
  const scroller = document.querySelector('.library-scroll')
  return {
    visibility: document.visibilityState,
    hasFocus: document.hasFocus(),
    library: Boolean(scroller),
    loading: meta.includes('正在整理'),
    series: match ? Number(match[1]) : 0,
    cards: scroller ? scroller.querySelectorAll('button[aria-label^="打开《"]').length : 0,
    width: window.innerWidth,
    height: window.innerHeight
  }
}

/** 书架已拿到快照且至少有一个系列 */
function libraryReadyInPage() {
  const title = document.querySelector('h1')
  const meta = title && title.nextElementSibling ? title.nextElementSibling.textContent : ''
  const match = /^(\d+) 个系列/.exec(meta)
  if (document.querySelector('.library-scroll') && match && Number(match[1]) > 0) {
    return { series: Number(match[1]) }
  }
  return null
}

function windowInfoInPage() {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio,
    visibility: document.visibilityState,
    hasFocus: document.hasFocus(),
    userAgent: navigator.userAgent
  }
}

/** 进阅读器时 App 给书架那一块加上 hidden（display: none） */
function readerMountedInPage() {
  const scroller = document.querySelector('.library-scroll')
  if (!scroller) return false
  for (let el = scroller; el; el = el.parentElement) {
    if (el.classList.contains('hidden')) return true
  }
  return false
}

/** 书架重新可见（阅读器已卸载）才算关闭 */
function readerClosedInPage() {
  const scroller = document.querySelector('.library-scroll')
  if (!scroller) return false
  for (let el = scroller; el; el = el.parentElement) {
    if (el.classList.contains('hidden')) return false
  }
  return true
}

/** 阅读器的两种版式容器，出现任意一个就算挂载完成 */
function readerReadyInPage() {
  return document.querySelector('.reader-scroll') || document.querySelector('.animate-page-in')
    ? true
    : null
}

/** 书架搜索框的中心点 */
function searchBoxInPage() {
  const input = document.querySelector('input[aria-label="搜索系列、作者或标签"]')
  if (!input) return null
  const rect = input.getBoundingClientRect()
  if (rect.width === 0) return null
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, value: input.value }
}

/** 某个系列卡片上“打开”按钮的中心点 */
function seriesOpenButtonInPage(labelPrefix) {
  const button = document.querySelector(`button[aria-label^="${labelPrefix}"]`)
  if (!button) return null
  const rect = button.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return null
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    label: button.getAttribute('aria-label')
  }
}

/** 阅读模式切换按钮（连续 / 单页 / 双页）的中心点；工具栏隐藏时为 null */
function modeButtonInPage(text) {
  const group = document.querySelector('[aria-label="阅读模式"]')
  if (!group) return null
  const button = [...group.querySelectorAll('button')].find(item => item.textContent === text)
  if (!button) return null
  const rect = button.getBoundingClientRect()
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    pressed: button.getAttribute('aria-pressed') === 'true'
  }
}

/**
 * 单页模式：当前页码（取自 alt）与图片是否已解码；
 * 给了 expectedPage 时不符就返回 null。
 */
function pagedImageInPage(expectedPage) {
  const box = document.querySelector('.animate-page-in')
  const image = box ? box.querySelector('img') : null
  if (!image) return null
  const match = /^第 (\d+) 页$/.exec(image.alt)
  const page = match ? Number(match[1]) : null
  const loaded = Boolean(image.complete && image.naturalWidth > 0)
  if (expectedPage !== undefined && expectedPage !== null && (page !== expectedPage || !loaded)) {
    return null
  }
  return { page, loaded }
}

/**
 * 连续滚动：滚动容器中心、是否到底、还剩几张图没加载。
 * mode 为 'ready' 时要求版式已经算好且首屏图片已加载，为 'loaded' 时要求到底且没有图片在加载；
 * 不满足返回 null。
 */
function scrollerInPage(mode) {
  const scroller = document.querySelector('.reader-scroll')
  if (!scroller) return null
  const rect = scroller.getBoundingClientRect()
  const images = scroller.querySelectorAll('img')
  let loading = 0
  for (const image of images) {
    if (!image.complete || !image.naturalWidth) loading++
  }
  // 刚挂载、还没排版时 scrollHeight 是 0，会被误判成“已经到底”
  const laidOut = scroller.scrollHeight > scroller.clientHeight + 2 && images.length > 0
  const atEnd = laidOut && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
  if (mode === 'ready' && (!laidOut || loading > 0)) return null
  if (mode === 'loaded' && (!atEnd || loading > 0)) return null
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    top: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
    clientHeight: scroller.clientHeight,
    atEnd,
    images: images.length,
    loading
  }
}

/**
 * 记录“在视口里且已加载”的页码，结果挂在 window.__itsukaBaselineTracker 上。
 * 每次调用都换一个新的（上一个场景的页码不能带进下一个场景）。
 * IntersectionObserver 与 load 事件谁先到都可能，所以两边都同时检查两个条件。
 */
function installTrackerInPage() {
  if (window.__itsukaBaselineTracker) window.__itsukaBaselineTracker.dispose()
  const seen = new Set()
  const intersecting = new WeakSet()
  const pageNumber = image => {
    const match = /^第 (\d+) 页$/.exec(image.alt)
    return match ? Number(match[1]) : null
  }
  const note = image => {
    if (!intersecting.has(image) || !image.complete || !image.naturalWidth) return
    const page = pageNumber(image)
    if (page !== null) seen.add(page)
  }
  const observer = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) intersecting.add(entry.target)
        else intersecting.delete(entry.target)
        note(entry.target)
      }
    },
    { threshold: 0 }
  )
  const watch = image => {
    observer.observe(image)
    image.addEventListener('load', () => note(image))
    note(image)
  }
  const mutations = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLImageElement) watch(node)
        else if (node instanceof HTMLElement) {
          for (const image of node.querySelectorAll('img')) watch(image)
        }
      }
    }
  })
  mutations.observe(document.documentElement, { childList: true, subtree: true })
  for (const image of document.querySelectorAll('img')) watch(image)
  window.__itsukaBaselineTracker = {
    pages: () => [...seen].sort((a, b) => a - b),
    dispose: () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }
  return 'installed'
}

function trackerPagesInPage() {
  const tracker = window.__itsukaBaselineTracker
  return tracker ? tracker.pages() : []
}

/** 把页面内函数和参数拼成一次求值 */
function callSource(fn, arg) {
  return `(${String(fn)})(${arg === undefined ? '' : JSON.stringify(arg)})`
}

/**
 * 等到 fn 返回非空值，结果序列化成字符串。
 * 每帧检查一次；页面不可见时 rAF 停摆，最终会超时。
 */
function waitSource(fn, arg, timeoutMs) {
  return `new Promise((resolve, reject) => {
    const started = performance.now()
    const check = () => {
      let value
      try {
        value = ${callSource(fn, arg)}
      } catch (error) {
        reject(error)
        return
      }
      if (value !== null && value !== undefined && value !== false) return resolve(JSON.stringify(value))
      if (performance.now() - started > ${timeoutMs}) {
        return reject(new Error('timed out waiting for ${fn.name}'))
      }
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })`
}

/** 连续两帧之后 resolve：此时改动已经提交给合成器 */
const PAINT_SOURCE = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
  resolve(true))))`

/**
 * 冷启动计时：装一个 MutationObserver，记下书架第一次出现（快照到达）和
 * 系列数达到 expectSeries 且有卡片的时刻，各自再等两帧记一个“已提交”的时刻。
 */
function libraryWatchSource(expectSeries, timeoutMs) {
  return `new Promise(resolve => {
    const out = {
      installed: 0, library: null, libraryPainted: null, target: null, targetPainted: null, timeout: false
    }
    const now = () => performance.timeOrigin + performance.now()
    let observer = null
    let timer = null
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (observer) observer.disconnect()
      resolve(JSON.stringify(out))
    }
    const painted = key => requestAnimationFrame(() => requestAnimationFrame(() => {
      out[key] = now()
      if (key === 'targetPainted') finish()
    }))
    const check = () => {
      const current = ${callSource(pageStateInPage)}
      if (!current.library || current.loading) return
      if (out.library === null) {
        out.library = now()
        out.seriesAtLibrary = current.series
        painted('libraryPainted')
      }
      if (out.target === null && current.series >= ${expectSeries} && current.cards > 0) {
        out.target = now()
        out.seriesAtTarget = current.series
        painted('targetPainted')
      }
    }
    const start = () => {
      const root = document.documentElement
      if (!root) {
        setTimeout(start, 0)
        return
      }
      observer = new MutationObserver(check)
      observer.observe(root, { childList: true, subtree: true, characterData: true })
      out.installed = now()
      check()
      timer = setTimeout(() => {
        out.timeout = true
        finish()
      }, ${timeoutMs})
    }
    start()
  })`
}

// ---------------------------------------------------------------------------
// 进程树采样：整个应用的 RSS 与 phys_footprint（tools/sample-memory.sh 只看一个 pid）
// ---------------------------------------------------------------------------

const ROLES = ['main', 'renderer', 'gpu', 'utility', 'other']

async function listProcesses() {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,rss=,command='], {
    maxBuffer: 64 * 1024 * 1024
  })
  const processes = new Map()
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (match) {
      processes.set(Number(match[1]), {
        ppid: Number(match[2]),
        rss: Number(match[3]),
        command: match[4]
      })
    }
  }
  return processes
}

/** rootPid 及其全部后代（广度优先） */
function processTree(processes, rootPid) {
  const children = new Map()
  for (const [pid, info] of processes) {
    if (!children.has(info.ppid)) children.set(info.ppid, [])
    children.get(info.ppid).push(pid)
  }
  const tree = [rootPid]
  for (let index = 0; index < tree.length; index++) {
    for (const child of children.get(tree[index]) ?? []) tree.push(child)
  }
  return tree.filter(pid => processes.has(pid))
}

/** Chromium/Electron 的进程类型写在命令行里；主进程就是根 pid */
function roleOf(pid, rootPid, command) {
  if (pid === rootPid) return 'main'
  if (command.includes('--type=renderer')) return 'renderer'
  if (command.includes('--type=gpu-process')) return 'gpu'
  if (command.includes('--type=utility')) return 'utility'
  return 'other'
}

/**
 * footprint -f bytes：每个进程一段，取 phys_footprint 与 phys_footprint_peak
 * （后者是内核记录的生命周期峰值，不受一秒一拍的采样影响）。
 */
async function footprints(pids) {
  const out = new Map()
  if (pids.length === 0 || process.platform !== 'darwin') return out
  try {
    const { stdout } = await execFileAsync(
      'footprint',
      ['-f', 'bytes', '--noCategories', ...pids.map(String)],
      { maxBuffer: 16 * 1024 * 1024 }
    )
    let pid = null
    for (const line of stdout.split('\n')) {
      const head = /^(.*) \[(\d+)\]:/.exec(line)
      if (head) {
        pid = Number(head[2])
        out.set(pid, { footprint: 0, peak: 0 })
        continue
      }
      const value = /^\s*phys_footprint(_peak)?:\s+(\d+) B/.exec(line)
      if (value && pid !== null) {
        if (value[1]) out.get(pid).peak = Number(value[2])
        else out.get(pid).footprint = Number(value[2])
      }
    }
  } catch {
    // 进程刚好退出或 footprint 不可用：这一拍没有 footprint 数据
  }
  return out
}

/** 采一拍：按角色汇总 RSS（KB）与 phys_footprint（KB），单位都是 KB */
async function sampleTree(rootPid) {
  const processes = await listProcesses()
  const tree = processTree(processes, rootPid)
  const footprint = await footprints(tree)
  const sample = { t: Date.now(), pids: {}, rss: {}, footprint: {}, kernelPeakKb: {} }
  for (const role of [...ROLES, 'total']) {
    sample.kernelPeakKb[role] = 0
    if (role !== 'total') {
      sample.rss[role] = 0
      sample.footprint[role] = 0
    }
  }
  for (const pid of tree) {
    const role = roleOf(pid, rootPid, processes.get(pid).command)
    sample.pids[pid] = role
    sample.rss[role] += processes.get(pid).rss
    sample.footprint[role] += Math.round((footprint.get(pid)?.footprint ?? 0) / 1024)
  }
  for (const [pid, values] of footprint) {
    const peak = Math.round(values.peak / 1024)
    const role = sample.pids[pid] ?? 'other'
    sample.kernelPeakKb[role] += peak
    sample.kernelPeakKb.total += peak
  }
  sample.rss.total = ROLES.reduce((sum, role) => sum + sample.rss[role], 0)
  sample.footprint.total = ROLES.reduce((sum, role) => sum + sample.footprint[role], 0)
  return sample
}

class TreeSampler {
  constructor(rootPid) {
    this.rootPid = rootPid
    this.samples = []
    this.stopped = false
    this.done = Promise.resolve()
  }

  start() {
    this.done = this.run()
  }

  async run() {
    const started = Date.now()
    for (let index = 0; !this.stopped; index++) {
      await delay(Math.max(0, started + index * SAMPLE_INTERVAL_MS - Date.now()))
      if (this.stopped) break
      try {
        this.samples.push(await sampleTree(this.rootPid))
      } catch (error) {
        log(`sample skipped: ${error.message}`)
      }
    }
  }

  async stop() {
    this.stopped = true
    await this.done
    return this.samples
  }
}

/** 某个时间窗内的峰值：窗口内逐角色取最大 */
function windowStats(samples, startMs, endMs) {
  const inside = samples.filter(sample => sample.t >= startMs && sample.t <= endMs)
  const maxOf = (key, role = 'total') =>
    inside.length ? Math.max(...inside.map(sample => sample[key][role])) : null
  const peakSample = inside.reduce(
    (best, sample) => (sample.rss.total > (best?.rss.total ?? -1) ? sample : best),
    null
  )
  return {
    samples: inside.length,
    peak_rss_kb: maxOf('rss'),
    peak_rss_at_ms: peakSample ? peakSample.t : null,
    peak_main_rss_kb: maxOf('rss', 'main'),
    peak_renderer_rss_kb: maxOf('rss', 'renderer'),
    peak_gpu_rss_kb: maxOf('rss', 'gpu'),
    peak_footprint_kb: maxOf('footprint'),
    peak_main_footprint_kb: maxOf('footprint', 'main'),
    peak_renderer_footprint_kb: maxOf('footprint', 'renderer'),
    peak_gpu_footprint_kb: maxOf('footprint', 'gpu')
  }
}

function samplesToCsv(samples) {
  const columns = [
    'epoch_ms',
    ...ROLES.map(role => `${role}_rss_kb`),
    'total_rss_kb',
    ...ROLES.map(role => `${role}_footprint_kb`),
    'total_footprint_kb'
  ]
  const rows = samples.map(sample =>
    [
      sample.t,
      ...ROLES.map(role => sample.rss[role]),
      sample.rss.total,
      ...ROLES.map(role => sample.footprint[role]),
      sample.footprint.total
    ].join(',')
  )
  return [columns.join(','), ...rows].join('\n') + '\n'
}

/** tools/sample-memory.sh 的输出：epoch,rss_kb 行加 max_* 汇总 */
function parseMainSampler(text) {
  const samples = []
  let maxRss = null
  let maxFootprint = null
  for (const line of text.split('\n')) {
    const row = /^(\d+),(\d+)$/.exec(line)
    if (row) samples.push({ epoch: Number(row[1]), rss: Number(row[2]) })
    const rss = /^max_rss_kb=(\d+)$/.exec(line)
    if (rss) maxRss = Number(rss[1])
    const footprint = /^max_footprint_kb=(\d+)$/.exec(line)
    if (footprint) maxFootprint = Number(footprint[1])
  }
  return { samples, max_rss_kb: maxRss, max_footprint_kb: maxFootprint }
}

/** 按秒对齐的时间窗内，主进程采样器的最大 RSS */
function samplerMaxInWindow(samples, startMs, endMs) {
  const first = Math.floor(startMs / 1000)
  const last = Math.floor(endMs / 1000)
  const inside = samples.filter(sample => sample.epoch >= first && sample.epoch <= last)
  return inside.length ? Math.max(...inside.map(sample => sample.rss)) : null
}

// ---------------------------------------------------------------------------
// 进程生命周期
// ---------------------------------------------------------------------------

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

function alive(pid) {
  if (!Number.isInteger(pid)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 给一组进程发信号并等它们全部退出；超时后改用 SIGKILL 再等一会儿。
 * 返回仍存活的 pid。
 */
async function killTree(tree, signal = 'SIGTERM', timeoutMs = GRACEFUL_QUIT_TIMEOUT_MS) {
  for (const pid of tree) {
    try {
      process.kill(pid, signal)
    } catch {
      // 已经退出
    }
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (tree.every(pid => !alive(pid))) return []
    await delay(100)
  }
  return signal === 'SIGKILL' ? tree.filter(pid => alive(pid)) : killTree(tree, 'SIGKILL', 5000)
}

/**
 * <bundle>.app/Contents/MacOS/<name> → <bundle>.app；
 * 不是这个布局就按可执行文件所在目录算。
 */
function appBundleOf(appPath) {
  const exeDir = dirname(appPath)
  return basename(exeDir) === 'MacOS' && basename(dirname(exeDir)) === 'Contents'
    ? dirname(dirname(exeDir))
    : exeDir
}

/**
 * 这个 .app 的全部进程。按命令行里的包路径匹配而不是只按父进程：主进程一旦退出，
 * helper 会被过继给 launchd，按进程树就找不到它们了。
 */
async function appProcesses(bundlePath) {
  const prefix = `${bundlePath}/Contents/`
  return [...(await listProcesses())]
    .filter(([, info]) => info.command.startsWith(prefix))
    .map(([pid]) => pid)
}

/** 应用可能留下的全部进程：按包路径匹配到的，加上 rootPid 的后代（命令行里不一定带包路径） */
async function appProcessList(rootPid, bundlePath) {
  const byBundle = await appProcesses(bundlePath)
  if (!Number.isInteger(rootPid) || !alive(rootPid)) return byBundle
  const processes = await listProcesses()
  const byTree = processTree(processes, rootPid)
  return [...new Set([...byTree, ...byBundle])]
}

/**
 * 像用户关窗口一样退出：window.close() → window-all-closed → app.quit()，数据库被正常关闭。
 * 退不掉时退回 SIGTERM。rootPid 可以为空（例如启动器还在跑、还不知道应用的 pid），此时只按包路径收尾。
 * 返回实际用的方式与仍存活的 pid。
 */
async function quitApp(cdp, rootPid, bundlePath) {
  let via = 'window.close()'
  if (cdp && Number.isInteger(rootPid)) {
    await cdp
      .evaluate(`setTimeout(() => window.close(), 0); 'closing'`, { timeoutMs: 3000 })
      .catch(() => {})
    // 主进程可能正忙着广播书库快照，关窗口要多等一会儿
    const deadline = Date.now() + GRACEFUL_QUIT_TIMEOUT_MS
    while (Date.now() < deadline && alive(rootPid)) await delay(100)
  }
  if (alive(rootPid)) via = 'SIGTERM'
  const leftover = await killTree(await appProcessList(rootPid, bundlePath))
  if (leftover.length) log(`warning: processes still alive after SIGKILL: ${leftover.join(', ')}`)
  return { via, leftover }
}

/**
 * 同一个 .app 已经在运行时拒绝测量：
 * 既免得互相干扰，也免得收尾时误杀别人的实例。
 */
async function assertAppNotRunning(bundlePath) {
  const running = await appProcesses(bundlePath)
  if (running.length) {
    throw new UsageError(
      `this app is already running (pid ${running.join(', ')}); quit it first: ${bundlePath}`
    )
  }
}

// ---------------------------------------------------------------------------
// 中断：收到 Ctrl-C 或 kill 时 Node 不会执行 try/finally，应用会被留在后台
// ---------------------------------------------------------------------------

/** 收尾最多等这么久；卡住也不能把应用留在后台 */
const INTERRUPT_CLEANUP_TIMEOUT_MS = 30000

/** 此刻该如何结束应用；应用没在运行时为 null */
let interruptCleanup = null

function onInterrupt(cleanup) {
  interruptCleanup = cleanup
}

function installSignalHandlers() {
  for (const [signal, exitCode] of [
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ]) {
    process.on(signal, () => {
      const cleanup = interruptCleanup
      interruptCleanup = null
      log(`received ${signal}; quitting the app before exiting`)
      const bail = () => process.exit(exitCode)
      setTimeout(bail, INTERRUPT_CLEANUP_TIMEOUT_MS).unref()
      // 再收到一次信号时 cleanup 已清空：立即退出，不必等上一次收尾
      if (!cleanup) return bail()
      Promise.resolve()
        .then(cleanup)
        .catch(error => log(`cleanup after ${signal} failed: ${error.message}`))
        .finally(bail)
    })
  }
}

function launchApp({ app, args, env, logPath }) {
  mkdirSync(dirname(logPath), { recursive: true })
  const logFd = openSync(logPath, 'a')
  const t0 = Date.now()
  const child = spawn(app, args, {
    env: { ...process.env, ...env },
    stdio: ['ignore', logFd, logFd],
    detached: true
  })
  closeSync(logFd)
  child.unref()
  return { pid: child.pid, t0 }
}

function assertExecutable(path) {
  let stat
  try {
    stat = statSync(path)
  } catch {
    throw new UsageError(`--app is not a file: ${path}`)
  }
  if (!stat.isFile() || !(stat.mode & 0o111)) {
    throw new UsageError(`--app must be an executable file: ${path}`)
  }
}

// ---------------------------------------------------------------------------
// CDP 小工具
// ---------------------------------------------------------------------------

/** 页面进入真正的文档（file:）后立刻执行 fn；导航把上下文冲掉时重试 */
async function attachWhenDocumentReady(cdp, fn, timeoutMs = ATTACH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      if ((await cdp.evaluate('location.protocol', { timeoutMs: 2000 })) !== 'file:') {
        await delay(2)
        continue
      }
      return await fn()
    } catch (error) {
      // 应用已经退出就不是“还没准备好”，重试没有意义
      if (error.message === CONNECTION_CLOSED) throw error
      lastError = error
      await delay(2)
    }
  }
  throw new Error(`could not attach to the page: ${lastError?.message ?? 'timed out'}`)
}

async function evaluateState(cdp, fn, arg) {
  const raw = await cdp.evaluate(`JSON.stringify(${callSource(fn, arg)})`)
  return raw === undefined ? undefined : JSON.parse(raw)
}

async function waitFor(cdp, fn, arg, timeoutMs) {
  return JSON.parse(await withFrames(cdp, waitSource(fn, arg, timeoutMs), timeoutMs))
}

const afterPaint = cdp => withFrames(cdp, PAINT_SOURCE, 10000)

/**
 * rAF 驱动的求值（等待条件、等两帧）。窗口中途被完全挡住或最小化时 Chromium 停掉渲染，rAF 不再触发，
 * 只会以超时告终：先确认确实是不可见造成的，把窗口拉回前台后再试一次。
 */
async function withFrames(cdp, expression, timeoutMs, retried = false) {
  try {
    return await cdp.evaluate(expression, { awaitPromise: true, timeoutMs: timeoutMs + 5000 })
  } catch (error) {
    const info = await evaluateState(cdp, windowInfoInPage).catch(() => null)
    if (retried || !info || info.visibility === 'visible') throw error
    await ensureVisible(cdp)
    return withFrames(cdp, expression, timeoutMs, true)
  }
}

/**
 * 页面靠 rAF 驱动的等待和“已绘制”判定都要求窗口可见。不可见就提到最前面
 * （open -a 对已在运行的实例只是激活），每次驾驶最多 MAX_RESCUES 次；仍然不可见则报错，而不是干等超时。
 */
async function ensureVisible(cdp) {
  if ((await evaluateState(cdp, windowInfoInPage)).visibility === 'visible') return false
  if (cdp.rescues >= MAX_RESCUES) {
    throw new Error(
      `the app window keeps getting hidden (covered or minimized); ` +
        `gave up after ${MAX_RESCUES} attempts to bring it to the front`
    )
  }
  cdp.rescues++
  log(
    `the app window is hidden (covered or minimized); bringing it to the front ` +
      `(${cdp.rescues}/${MAX_RESCUES})`
  )
  await execFileAsync('open', ['-a', cdp.bundlePath]).catch(error =>
    log(`warning: could not bring the app window to the front: ${error.message}`)
  )
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    await delay(200)
    if ((await evaluateState(cdp, windowInfoInPage)).visibility === 'visible') return true
  }
  throw new Error(
    'the app window stays hidden (minimized or fully covered); the page is throttled and cannot be measured'
  )
}

// ---------------------------------------------------------------------------
// 阅读流程：与用户操作一一对应
// ---------------------------------------------------------------------------

/** 在书架搜索框输入系列名，点击卡片进入阅读器 */
async function searchAndOpen(cdp, series) {
  const openedAt = Date.now()
  const box = await waitFor(cdp, searchBoxInPage, undefined, 10000)
  await cdp.click(box.x, box.y)
  await cdp.evaluate(`(() => {
    const input = document.querySelector(${json(SEARCH_INPUT)})
    input.focus()
    input.select()
    return true
  })()`)
  await cdp.insertText(series)
  await afterPaint(cdp)
  const button = await waitFor(cdp, seriesOpenButtonInPage, `打开《${series}》`, 10000)
  await cdp.click(button.x, button.y)
  await waitFor(cdp, readerMountedInPage, undefined, 15000)
  return { open_ms: Date.now() - openedAt, open_button: button.label }
}

/** 工具栏隐藏时先点一下画面把它叫出来，再切到指定阅读模式 */
async function ensureMode(cdp, label) {
  let button = await evaluateState(cdp, modeButtonInPage, label)
  if (!button) {
    const info = await evaluateState(cdp, windowInfoInPage)
    await cdp.click(info.width / 2, info.height / 2)
    button = await waitFor(cdp, modeButtonInPage, label, 5000)
  }
  if (!button.pressed) await cdp.click(button.x, button.y)
  return button.pressed ? 'already' : 'switched'
}

/**
 * 用滚轮从头滚到底：每 wheelMs 毫秒一格，每格 wheelPx 像素
 * （默认与一次方向键相同，0.9 × 窗口高）。
 */
async function scrollToEnd(cdp, { label, wheelMs, wheelPx }) {
  // 等首屏排版完、图片加载完再开始滚，否则第一拍就会把“还没排版”当成“已经到底”
  await waitFor(cdp, scrollerInPage, 'ready', PAGE_TIMEOUT_MS)
  const deadline = Date.now() + SCROLL_TIMEOUT_MS
  let steps = 0
  for (;;) {
    const scroller = await evaluateState(cdp, scrollerInPage)
    if (!scroller) throw new Error(`${label}: the reader scroller disappeared`)
    if (scroller.atEnd) break
    if (Date.now() > deadline) {
      throw new Error(`${label}: scrolling did not reach the end in time (${steps} wheel events)`)
    }
    await cdp.wheel(scroller.x, scroller.y, wheelPx)
    steps++
    if (steps % 100 === 0) {
      const max = scroller.scrollHeight - scroller.clientHeight
      log(`${label}: ${steps} wheel events, scrollTop=${Math.round(scroller.top)} / ${max}`)
    }
    await delay(wheelMs)
  }
  const end = await waitFor(cdp, scrollerInPage, 'loaded', PAGE_TIMEOUT_MS)
  await afterPaint(cdp)
  return {
    wheel_events: steps,
    wheel_px: wheelPx,
    wheel_interval_ms: wheelMs,
    scroll_height_px: end.scrollHeight,
    images_mounted_at_end: end.images
  }
}

/**
 * 校验跟踪器记录的页码正好是 1…pages，
 * 即每一页都在加载完成的状态下进过视口。
 */
async function seenPages(cdp, label, pages) {
  const seen = await evaluateState(cdp, trackerPagesInPage)
  const complete = seen.length === pages && seen[0] === 1 && seen.at(-1) === pages
  if (!complete) {
    throw new Error(`${label}: saw ${seen.length} distinct loaded pages in the viewport, expected ${pages}`)
  }
  return seen.length
}

/**
 * 打开卷，逐页翻完：单页模式下每页按一次方向键，
 * 等图片加载并绘制后停 dwellMs 毫秒。
 */
async function readPaged(cdp, { series, pages, dwellMs }) {
  const startedAt = Date.now()
  const open = await searchAndOpen(cdp, series)
  await cdp.evaluate(callSource(installTrackerInPage))
  await waitFor(cdp, readerReadyInPage, undefined, 15000)
  const mode = await ensureMode(cdp, '单页')
  await waitFor(cdp, pagedImageInPage, 1, PAGE_TIMEOUT_MS)
  await afterPaint(cdp)
  for (let page = 2; page <= pages; page++) {
    await cdp.pressKey('ArrowRight')
    try {
      await waitFor(cdp, pagedImageInPage, page, PAGE_TIMEOUT_MS)
    } catch (error) {
      throw new Error(`${series}: page ${page}: ${error.message}`)
    }
    await afterPaint(cdp)
    if (dwellMs > 0) await delay(dwellMs)
    if (page % 25 === 0) log(`${series}: page ${page}/${pages}`)
  }
  const shownAt = Date.now()
  const pagesSeen = await seenPages(cdp, series, pages)
  await delay(SETTLE_MS)
  return {
    mode: `paged (${mode})`,
    open_ms: open.open_ms,
    open_button: open.open_button,
    pages_seen: pagesSeen,
    dwell_ms: dwellMs,
    start_ms: startedAt,
    end_ms: shownAt,
    duration_ms: shownAt - startedAt,
    window_end_ms: Date.now()
  }
}

/** 打开卷，在连续滚动模式里用滚轮从头滚到底 */
async function readScrolled(cdp, { series, pages, wheelMs, wheelPx, windowHeight }) {
  const startedAt = Date.now()
  const open = await searchAndOpen(cdp, series)
  await cdp.evaluate(callSource(installTrackerInPage))
  await waitFor(cdp, readerReadyInPage, undefined, 15000)
  const mode = await ensureMode(cdp, '连续')
  const scroll = await scrollToEnd(cdp, {
    label: series,
    wheelMs,
    wheelPx: wheelPx ?? Math.round(windowHeight * 0.9)
  })
  const shownAt = Date.now()
  const pagesSeen = await seenPages(cdp, series, pages)
  await delay(SETTLE_MS)
  return {
    mode: `scroll (${mode})`,
    open_ms: open.open_ms,
    open_button: open.open_button,
    pages_seen: pagesSeen,
    ...scroll,
    start_ms: startedAt,
    end_ms: shownAt,
    duration_ms: shownAt - startedAt,
    window_end_ms: Date.now()
  }
}

/** Esc 退出阅读器，等书架重新可见；返回阅读器关闭的时刻 */
async function closeReader(cdp) {
  await cdp.pressKey('Escape')
  await waitFor(cdp, readerClosedInPage, undefined, 15000)
  return Date.now()
}

/**
 * 场景窗口内的内存：场景开始前专门采的一拍作为起点，窗口内逐角色取峰值，
 * 再加上主进程采样器在同一窗口内的最大值。
 */
function memoryStats(treeSamples, mainSamples, scenario, before) {
  return {
    before_rss_kb: before.rss.total,
    before_footprint_kb: before.footprint.total,
    ...windowStats(treeSamples, scenario.start_ms, scenario.window_end_ms),
    sampler_main_max_rss_kb_in_window: samplerMaxInWindow(
      mainSamples,
      scenario.start_ms,
      scenario.window_end_ms
    )
  }
}

// ---------------------------------------------------------------------------
// stage / unstage
// ---------------------------------------------------------------------------

function runStage(opts) {
  const fixtures = resolvePath(opts.fixtures)
  if (!existsSync(join(fixtures, 'library'))) {
    throw new UsageError(
      `--fixtures must be the generator's --out directory (no library/ inside): ${fixtures}`
    )
  }
  return STAGED_SERIES.map(item => {
    const source = item.source(fixtures)
    if (!existsSync(source)) throw new UsageError(`fixture source is missing: ${source}`)
    const target = join(fixtures, 'library', item.series, item.volume)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(source, target, { recursive: true, force: true })
    if (statSync(source).isDirectory()) {
      const count = path => readdirSync(path).filter(name => !name.startsWith('.')).length
      const files = count(target)
      if (files !== count(source)) {
        throw new Error(`staged ${files} files into ${target}, expected ${count(source)}`)
      }
      return { target, kind: 'images', files }
    }
    const bytes = statSync(target).size
    if (bytes !== statSync(source).size) throw new Error(`staged ${bytes} bytes into ${target}`)
    return { target, kind: 'pdf', bytes }
  })
}

function runUnstage(opts) {
  const fixtures = resolvePath(opts.fixtures)
  return STAGED_SERIES.map(item => {
    const dir = join(fixtures, 'library', item.series)
    const existed = existsSync(dir)
    if (existed) rmSync(dir, { recursive: true, force: true })
    return { removed: dir, existed }
  })
}

// ---------------------------------------------------------------------------
// 数据目录
// ---------------------------------------------------------------------------

/**
 * cold-start --fresh 每一轮都会先递归删除 --data-dir。只放行三种：不存在的、空的、
 * 带着本脚本上次写下的 SCRATCH_MARKER 的。别的非空目录一律拒绝并退出 2，
 * 免得把真实的书库目录当成参数传进来之后被顺手删掉。
 */
function assertRemovableDataDir(dataDir) {
  let stat
  try {
    stat = statSync(dataDir)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (!stat.isDirectory()) throw new UsageError(`--data-dir is not a directory: ${dataDir}`)
  const entries = readdirSync(dataDir)
  if (entries.length === 0 || entries.includes(SCRATCH_MARKER)) return
  const preview = entries.slice(0, 5).join(', ') + (entries.length > 5 ? ', …' : '')
  throw new UsageError(
    `--fresh would delete ${dataDir}, which is not empty and was not created by this script ` +
      `(no ${SCRATCH_MARKER} marker). It holds ${entries.length} entries: ${preview}. ` +
      'Pass an empty or new directory (for example "$(mktemp -d)"), or remove this one yourself.'
  )
}

/** 把一个刚建好（或刚清空）的数据目录标记成本脚本的草稿目录 */
function markScratchDataDir(dataDir) {
  writeFileSync(
    join(dataDir, SCRATCH_MARKER),
    'Scratch data directory of tools/baseline-drive.mjs (cold-start --fresh). ' +
      'The presence of this file is what lets --fresh delete the directory again.\n'
  )
}

// ---------------------------------------------------------------------------
// cold-start
// ---------------------------------------------------------------------------

async function runColdStart(opts) {
  const runs = positiveInteger('--runs', opts.runs, DEFAULT_RUNS)
  const expectSeries = positiveInteger('--expect-series', opts['expect-series'], DEFAULT_EXPECT_SERIES)
  const app = resolvePath(opts.app)
  const fixtureRoot = resolvePath(opts['fixture-root'])
  const dataDir = resolvePath(opts['data-dir'])
  const bundle = appBundleOf(app)
  assertExecutable(app)
  if (opts.fresh) assertRemovableDataDir(dataDir)
  await assertAppNotRunning(bundle)

  const results = []
  for (let run = 1; run <= runs; run++) {
    if (opts.fresh) {
      assertRemovableDataDir(dataDir)
      rmSync(dataDir, { recursive: true, force: true })
    }
    mkdirSync(dataDir, { recursive: true })
    if (opts.fresh) markScratchDataDir(dataDir)
    const port = await freePort()
    const { pid, t0 } = launchApp({
      app,
      args: [`--remote-debugging-port=${port}`],
      env: { ITSUKA_DATA_DIR: dataDir, ITSUKA_FIXTURE_ROOT: fixtureRoot },
      logPath: join(dataDir, 'baseline-drive-app.log')
    })
    log(`run ${run}/${runs}: pid=${pid} port=${port} fresh=${Boolean(opts.fresh)}`)
    // 从启动到退出之间被打断（Ctrl-C / kill）时要先结束应用再退出
    let cdp = null
    onInterrupt(() => quitApp(cdp, pid, bundle))
    try {
      cdp = await Cdp.connect(port, ATTACH_TIMEOUT_MS, bundle)
      const debugPortMs = Date.now() - t0
      await attachWhenDocumentReady(cdp, () => evaluateState(cdp, windowInfoInPage))
      await ensureVisible(cdp)
      const watch = await attachWhenDocumentReady(cdp, () =>
        cdp
          .evaluate(libraryWatchSource(expectSeries, WATCH_TIMEOUT_MS), {
            awaitPromise: true,
            timeoutMs: WATCH_TIMEOUT_MS + 10000
          })
          .then(JSON.parse)
      ).catch(async error => {
        // 窗口在启动途中被挡住时网格永远不会“绘制”，等满超时也只是白等：把原因说清楚
        const info = await evaluateState(cdp, windowInfoInPage).catch(() => null)
        if (info && info.visibility !== 'visible') {
          throw new Error(
            `run ${run}: the app window became hidden during startup (covered or minimized), so the grid ` +
              `was never painted; ${error.message}`
          )
        }
        throw error
      })
      const state = await evaluateState(cdp, pageStateInPage)
      const result = {
        run,
        fresh: Boolean(opts.fresh),
        debug_port_ms: debugPortMs,
        attach_ms: Math.round(watch.installed - t0),
        library_ms: watch.libraryPainted !== null ? Math.round(watch.libraryPainted - t0) : null,
        series_at_library: watch.seriesAtLibrary ?? null,
        target_ms: watch.targetPainted !== null ? Math.round(watch.targetPainted - t0) : null,
        series_at_target: watch.seriesAtTarget ?? null,
        // 监视器装上时目标已经达成：这一项只是上界
        attach_after_library: watch.library !== null && watch.library - watch.installed < 2,
        attach_after_target: watch.target !== null && watch.target - watch.installed < 2,
        window: {
          width: state.width,
          height: state.height,
          visibility: state.visibility,
          cards_in_dom: state.cards
        }
      }
      results.push(result)
      log(
        `run ${run}/${runs}: debug port ${result.debug_port_ms} ms, attached ${result.attach_ms} ms, ` +
          `library ${result.library_ms} ms, ${expectSeries} series ${result.target_ms} ms`
      )
    } finally {
      // 像用户一样退出，数据目录保持“正常退出后再启动”的状态
      await quitApp(cdp, pid, bundle)
      if (cdp) cdp.close()
      onInterrupt(null)
    }
    const last = results.at(-1)
    if (last.library_ms === null || last.target_ms === null) {
      throw new Error(
        `run ${run} never showed a library grid with ${expectSeries} series; ` +
          `see ${join(dataDir, 'baseline-drive-app.log')}`
      )
    }
    await delay(1500)
  }

  return {
    command: 'cold-start',
    app,
    fixture_root: fixtureRoot,
    data_dir: dataDir,
    expect_series: expectSeries,
    fresh: Boolean(opts.fresh),
    runs: results,
    median: {
      attach_ms: median(results.map(item => item.attach_ms)),
      library_ms: median(results.map(item => item.library_ms)),
      target_ms: median(results.map(item => item.target_ms))
    }
  }
}

// ---------------------------------------------------------------------------
// peak
// ---------------------------------------------------------------------------

/** 解析启动器输出的 key=value 行 */
function parseKeyValues(text) {
  const out = {}
  for (const line of text.split('\n')) {
    const match = /^([a-z_]+)=(.*)$/.exec(line)
    if (match) out[match[1]] = match[2]
  }
  return out
}

/** 正在运行的启动器（tools/measure-baseline.sh）；被打断时要连它一起停掉 */
let launcherChild = null

function runLauncher(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [LAUNCHER, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    launcherChild = child
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => (stdout += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', reject)
    child.on('close', code => {
      launcherChild = null
      if (code === 0) resolve(stdout)
      else reject(new Error(`launcher exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`))
    })
  })
}

/** 在后台跑 tools/sample-memory.sh，输出写进 filePath；返回它结束的 promise */
function startMainSampler(appPid, seconds, filePath) {
  const fd = openSync(filePath, 'w')
  const child = spawn(SAMPLER, [String(appPid), String(seconds)], { stdio: ['ignore', fd, fd] })
  closeSync(fd)
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal }))
  })
}

async function runPeak(opts) {
  const app = resolvePath(opts.app)
  const fixtureRoot = resolvePath(opts['fixture-root'])
  const dataDir = resolvePath(opts['data-dir'])
  const pdfPath = resolvePath(opts.pdf)
  const stripPath = resolvePath(opts.strip)
  const pdfMode = oneOf('--pdf-mode', opts['pdf-mode'], ['page', 'scroll'], 'page')
  const dwellMs = positiveInteger('--dwell-ms', opts['dwell-ms'], DEFAULT_DWELL_MS)
  const wheelMs = positiveInteger('--wheel-ms', opts['wheel-ms'], DEFAULT_WHEEL_MS)
  const wheelPx = opts['wheel-px'] ? positiveInteger('--wheel-px', opts['wheel-px'], 0) : null
  const sampleSecs = positiveInteger('--sample-secs', opts['sample-secs'], DEFAULT_SAMPLE_SECS)
  assertExecutable(app)
  const bundle = appBundleOf(app)
  await assertAppNotRunning(bundle)
  for (const [name, path] of [['--pdf', pdfPath], ['--strip', stripPath]]) {
    if (!existsSync(path)) {
      throw new UsageError(`${name} does not exist: ${path} (run the stage command first)`)
    }
  }
  // PDF 页面缓存落在数据目录里；目录里已经有书库就不是“首次阅读”
  if (existsSync(join(dataDir, 'library.sqlite')) || existsSync(join(dataDir, 'page-cache'))) {
    throw new UsageError(`--data-dir already holds a library; use a fresh directory: ${dataDir}`)
  }
  const outDir = opts.out ? resolvePath(opts.out) : dataDir
  mkdirSync(outDir, { recursive: true })

  const port = await freePort()
  // 启动器运行期间还不知道应用的 pid：先停启动器（它自己的 trap 会结束应用），再按包路径兜底
  onInterrupt(async () => {
    if (launcherChild) launcherChild.kill('SIGTERM')
    await quitApp(null, null, bundle)
  })
  log('launching through tools/measure-baseline.sh (it waits for the library to settle)')
  const launch = parseKeyValues(await runLauncher([app, dataDir, fixtureRoot, String(port)]))
  const appPid = Number(launch.app_pid)
  let cdp = null
  onInterrupt(() => quitApp(cdp, appPid, bundle))
  if (!Number.isInteger(appPid) || !alive(appPid)) {
    await quitApp(null, null, bundle)
    throw new Error(`the launcher did not report a live app_pid: ${JSON.stringify(launch)}`)
  }
  log(`app_pid=${appPid} idle_rss_kb=${launch.idle_rss_kb} app_size=${launch.app_size}`)

  const tree = new TreeSampler(appPid)
  const samplerPath = join(outDir, 'sampler-main.txt')
  let samplerDone = null
  try {
    cdp = await Cdp.connect(port, ATTACH_TIMEOUT_MS, bundle)
    await attachWhenDocumentReady(cdp, () => evaluateState(cdp, windowInfoInPage))
    await ensureVisible(cdp)
    await waitFor(cdp, libraryReadyInPage, undefined, WATCH_TIMEOUT_MS)
    const windowInfo = await evaluateState(cdp, windowInfoInPage)
    if (!windowInfo.hasFocus) log('warning: the app window is visible but does not have focus')

    const volumes = JSON.parse(
      await cdp.evaluate(
        `window.comic.getLibrary().then(snapshot => JSON.stringify({
          series: snapshot.series.length,
          comics: snapshot.comics.length,
          pdf: snapshot.comics.find(comic => comic.folderPath === ${json(pdfPath)}) ?? null,
          strip: snapshot.comics.find(comic => comic.folderPath === ${json(stripPath)}) ?? null
        }))`,
        { awaitPromise: true, timeoutMs: 30000 }
      )
    )
    if (!volumes.pdf || !volumes.strip) {
      throw new Error(`the library does not contain both volumes: ${JSON.stringify(volumes)}`)
    }

    const reading = {
      wheelMs,
      wheelPx,
      windowHeight: windowInfo.height
    }
    tree.start()
    samplerDone = startMainSampler(appPid, sampleSecs, samplerPath)
    const startedAt = Date.now()
    // 场景开始前专门采的一拍：1 Hz 的常规采样未必落在场景开始之前
    const pdfBefore = await sampleTree(appPid)
    const kernelPeakBefore = pdfBefore.kernelPeakKb

    const pdf =
      pdfMode === 'page'
        ? await readPaged(cdp, {
            series: basename(dirname(pdfPath)),
            pages: volumes.pdf.pageCount,
            dwellMs
          })
        : await readScrolled(cdp, {
            series: basename(dirname(pdfPath)),
            pages: volumes.pdf.pageCount,
            ...reading
          })
    // 内核的 footprint 峰值只增不减，必须在每个场景结束时立刻读，否则会被下一个场景顶高
    pdf.kernel_peak_footprint_kb = (await sampleTree(appPid)).kernelPeakKb
    log(`pdf: ${pdf.pages_seen} pages in ${pdf.duration_ms} ms`)

    const pdfClosedAt = await closeReader(cdp)
    const stripBefore = await sampleTree(appPid)
    const strip = await readScrolled(cdp, {
      series: basename(dirname(stripPath)),
      pages: volumes.strip.pageCount,
      ...reading
    })
    strip.kernel_peak_footprint_kb = (await sampleTree(appPid)).kernelPeakKb
    log(`strip: ${strip.pages_seen} pages in ${strip.duration_ms} ms`)

    log(`reader closed; waiting ${AFTER_CLOSE_SECS} s before sampling again`)
    const stripClosedAt = await closeReader(cdp)
    await delay(AFTER_CLOSE_SECS * 1000)
    const afterCloseFrom = Date.now()
    const afterClose = parseMainSampler((await execFileAsync(SAMPLER, [String(appPid), '10'])).stdout)
    const afterCloseTo = Date.now()

    const treeSamples = await tree.stop()
    const samplerExit = samplerDone ? await samplerDone : null
    // 主进程采样器的输出文件此刻已经写完
    const main = parseMainSampler(readFileSync(samplerPath, 'utf8'))
    pdf.memory = memoryStats(treeSamples, main.samples, pdf, pdfBefore)
    strip.memory = memoryStats(treeSamples, main.samples, strip, stripBefore)
    // 设计文档 §7 把长图滚动定义为“连续滚动 60 秒”，brief 要求滚到底；两个窗口都给
    strip.first_60s = memoryStats(treeSamples, main.samples, {
      start_ms: strip.start_ms,
      window_end_ms: strip.start_ms + 60000
    }, stripBefore)

    const csv = samplesToCsv(treeSamples)
    const quit = await quitApp(cdp, appPid, bundle)
    const result = {
      command: 'peak',
      app,
      data_dir: dataDir,
      fixture_root: fixtureRoot,
      parameters: {
        pdf_mode: pdfMode,
        dwell_ms: dwellMs,
        wheel_ms: wheelMs,
        wheel_px: wheelPx ?? Math.round(windowInfo.height * 0.9),
        sample_secs: sampleSecs,
        sample_interval_ms: SAMPLE_INTERVAL_MS,
        settle_ms: SETTLE_MS,
        after_close_secs: AFTER_CLOSE_SECS
      },
      launch,
      window: windowInfo,
      library: { series: volumes.series, comics: volumes.comics, pdf: volumes.pdf, strip: volumes.strip },
      started_at: new Date(startedAt).toISOString(),
      kernel_peak_footprint_before_kb: kernelPeakBefore,
      sampler_main: {
        seconds: sampleSecs,
        exit: samplerExit,
        samples: main.samples.length,
        first_epoch: main.samples[0]?.epoch ?? null,
        last_epoch: main.samples.at(-1)?.epoch ?? null,
        // 采样在条漫场景结束之前就停了的话，窗口内的最大值只覆盖了前半段
        covers_both_scenarios: (main.samples.at(-1)?.epoch ?? 0) * 1000 >= strip.window_end_ms,
        max_rss_kb: main.max_rss_kb,
        max_footprint_kb: main.max_footprint_kb
      },
      pdf,
      strip,
      timeline: { pdf_closed_at: pdfClosedAt, strip_closed_at: stripClosedAt },
      quit,
      after_close: {
        reader_closed_at: stripClosedAt,
        sampled_from: afterCloseFrom,
        sampled_to: afterCloseTo,
        samples: afterClose.samples.length,
        rss_kb: afterClose.max_rss_kb,
        footprint_kb: afterClose.max_footprint_kb,
        tree: windowStats(treeSamples, afterCloseFrom, afterCloseTo)
      }
    }
    writeFileSync(join(outDir, 'samples.csv'), csv)
    writeFileSync(join(outDir, 'summary.json'), JSON.stringify(result, null, 2) + '\n')
    return result
  } finally {
    if (cdp) cdp.close()
    tree.stopped = true
    // 先收掉应用：主进程采样器发现目标退出就会自己结束
    await quitApp(null, appPid, bundle)
    await tree.done
    if (samplerDone) await samplerDone
    onInterrupt(null)
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
  if (typeof WebSocket === 'undefined') {
    log('Node 22 or newer is required (global WebSocket)')
    return 2
  }
  // 先装好再解析参数：任何时刻 Ctrl-C / kill 都要先结束应用
  installSignalHandlers()
  const parsed = parseArgs(process.argv.slice(2))
  if (!parsed) {
    console.error(USAGE)
    return 2
  }
  const { command, opts } = parsed
  if (command === 'help') {
    console.log(USAGE)
    return 0
  }
  for (const name of REQUIRED_FLAGS[command]) {
    if (!opts[name]) throw new UsageError(`--${name} is required`)
  }
  const commands = { stage: runStage, unstage: runUnstage, 'cold-start': runColdStart, peak: runPeak }
  const result = await commands[command](opts)
  if (opts.out && command === 'cold-start') {
    mkdirSync(resolvePath(opts.out), { recursive: true })
    writeFileSync(join(resolvePath(opts.out), 'summary.json'), JSON.stringify(result, null, 2) + '\n')
  }
  console.log(JSON.stringify(result, null, 2))
  return 0
}

process.exitCode = 1
try {
  process.exitCode = await main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`baseline-drive: ${error.message}`)
    console.error(USAGE)
    process.exitCode = 2
  } else {
    log(error.stack ?? String(error))
    process.exitCode = 1
  }
}
