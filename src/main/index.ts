import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  net,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import { existsSync, mkdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { registerComicScheme, installComicProtocol } from './comicProtocol'
import { configureAssetCache } from './assetCache'
import { configurePdfjsAssets } from './pdfDocument'
import { LibraryStore } from './libraryStore'
import { WatcherService } from './watcherService'
import { scanWatchedRoot, rescanDirs } from './scannerService'
import { registerIpc, broadcastLibraryChanged } from './ipc'
import { ArchiveSessionManager } from './archiveSession'
import { RecentArchivesStore } from './recentArchives'
import { registerArchiveIpc } from './archiveIpc'
import { configureArchiveResolver } from './pageSource'
import { UpdateService } from './updateService'
import { registerUpdateIpc } from './updateIpc'
import { runStartup, type StartupFailure } from './startup'
import { showStartupErrorWindow } from './startupErrorWindow'
import { resolveUserDataDir } from './userDataDir'

registerComicScheme()

let store: LibraryStore
let watcher: WatcherService
let archives: ArchiveSessionManager | undefined
let recentArchives: RecentArchivesStore | undefined
let updateService: UpdateService | undefined
let autoCheckTimer: ReturnType<typeof setTimeout> | undefined
let released = false
let startupFailure: StartupFailure | null = null

function releaseResources(): void {
  if (released) return
  released = true
  if (autoCheckTimer !== undefined) clearTimeout(autoCheckTimer)
  updateService?.dispose()
  archives?.closeAll()
  recentArchives?.dispose()
  store?.close()
}

const READY_TIMEOUT_MS = 10000

/** 应用迟迟不就绪时不再等:抛错让调用方退回系统弹框 */
async function waitForAppReady(): Promise<void> {
  if (app.isReady()) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('app did not become ready in time')), READY_TIMEOUT_MS)
    timer.unref?.()
  })
  try {
    await Promise.race([app.whenReady(), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 数据目录可能根本没建出来:退到最近一级存在的祖先目录 */
function nearestExistingDirectory(dir: string): string {
  let current = resolve(dir)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return current
}

/** 优先用应用自己的界面展示启动失败;窗口出不来时退回系统弹框 */
async function reportStartupFailure(failure: StartupFailure): Promise<void> {
  startupFailure = failure
  try {
    await waitForAppReady()
    await showStartupErrorWindow({
      message: failure.message,
      dataDir: failure.dataDir,
      openDataDir: dir => {
        void shell.openPath(nearestExistingDirectory(dir)).then(error => {
          if (error) console.error('failed to open the data directory', error)
        })
      }
    })
    return
  } catch (error) {
    console.error('failed to show the startup error window', error)
  }
  dialog.showErrorBox(failure.title, `${failure.message}\n\n数据目录：${failure.dataDir}`)
}

function configurePdfjs(): void {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked/node_modules/pdfjs-dist')
    : join(app.getAppPath(), 'node_modules/pdfjs-dist')
  configurePdfjsAssets({
    cMapUrl: `${join(root, 'cmaps')}/`,
    standardFontDataUrl: `${join(root, 'standard_fonts')}/`
  })
}

function sendArchiveCommand(command: 'open' | 'recent'): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  win?.webContents.send('archive:command', command)
}

function installApplicationMenu(): void {
  // Remove the default webContents zoom accelerators: Cmd+/- belong to the
  // single-page reader zoom. Keep the standard app/edit/window menus.
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        {
          label: '打开压缩包…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendArchiveCommand('open')
        },
        {
          label: '最近临时打开…',
          click: () => sendArchiveCommand('recent')
        }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

let scanQueue: Promise<void> = Promise.resolve()

function enqueueScan(task: () => Promise<void>): Promise<void> {
  const next = scanQueue.then(task, task)
  scanQueue = next.catch(() => {})
  return next
}

function refreshAll(): Promise<void> {
  return enqueueScan(async () => {
    for (const root of store.getSnapshot().watchedFolders) {
      store.applyScan(await scanWatchedRoot(root), [root])
    }
    broadcastLibraryChanged(store.getSnapshot())
  })
}

/** 开发辅助:ITSUKA_FIXTURE_ROOT 指向的目录自动加入监控(仅当尚未加入) */
async function seedFixtureRoot(): Promise<void> {
  const fixture = process.env.ITSUKA_FIXTURE_ROOT
  if (!fixture) return
  if (!store.getSnapshot().watchedFolders.includes(fixture)) {
    store.addWatchedFolder(fixture)
    await refreshAll()
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 900,
    minHeight: 600,
    title: 'ItsukaComic',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#F5EEE2',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

const dataDir = resolveUserDataDir({
  packaged: app.isPackaged,
  defaultPath: app.getPath('userData'),
  envDir: process.env.ITSUKA_DATA_DIR
})

/** 把 net.fetch 收口成 UpdateService 需要的签名;Electron 与全局 Response 类型若分叉,只在这里适配 */
function fetchViaNet(
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
): Promise<Response> {
  return net.fetch(url, init)
}

async function start(): Promise<void> {
  mkdirSync(dataDir, { recursive: true })
  app.setPath('userData', dataDir)
  await app.whenReady()
  if (!app.isPackaged && process.platform === 'darwin') {
    try {
      app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'))
    } catch {
      // 开发模式下图标缺失不影响启动
    }
  }
  installApplicationMenu()
  configurePdfjs()
  store = new LibraryStore(join(app.getPath('userData'), 'library.sqlite'))
  recentArchives = new RecentArchivesStore({
    filePath: join(app.getPath('userData'), 'recent-archives.json')
  })
  archives = new ArchiveSessionManager()
  configureArchiveResolver((sessionId, page) =>
    archives!.materializePage(sessionId, page)
  )
  configureAssetCache(join(app.getPath('userData'), 'page-cache'))
  installComicProtocol({
    hasPage: ref => store.hasPage(ref) || archives!.hasPage(ref),
    hasCover: ref => store.hasCover(ref)
  })
  watcher = new WatcherService(dirs => {
    const dirList = [...dirs]
    void enqueueScan(async () => {
      const results = await rescanDirs(dirList, store.getSnapshot().watchedFolders)
      store.applyScan(results, dirList)
      broadcastLibraryChanged(store.getSnapshot())
    }).catch(() => {})
  })
  registerIpc({ store, watcher, refreshAll, archives })
  registerArchiveIpc({ archives, recent: recentArchives })
  const service = new UpdateService({
    currentVersion: !app.isPackaged
      ? (process.env.ITSUKA_UPDATE_CURRENT_VERSION ?? app.getVersion())
      : app.getVersion(),
    statePath: join(app.getPath('userData'), 'update-state.json'),
    downloadsDir: app.getPath('downloads'),
    repo: { owner: 'ItsukaKotori', name: 'ItsukaComic' },
    packaged: app.isPackaged,
    fetchImpl: fetchViaNet,
    openExternal: url => shell.openExternal(url),
    showItemInFolder: path => shell.showItemInFolder(path)
  })
  updateService = service
  registerUpdateIpc(service)
  // 先显示窗口,扫描在后台完成;大库启动时不再白屏等全量扫描
  const win = createWindow()
  autoCheckTimer = setTimeout(() => {
    autoCheckTimer = undefined
    void service.check({ auto: true }).catch(() => {})
  }, 5000)
  // watcher 异常时的兜底:窗口聚焦即全量重扫
  win.on('focus', () => void refreshAll().catch(() => {}))
  await seedFixtureRoot()
  watcher.watch(store.getSnapshot().watchedFolders)
  void refreshAll().catch(() => {})
}

void runStartup({
  dataDir,
  start,
  release: releaseResources,
  report: reportStartupFailure,
  exit: code => app.exit(code)
})

app.on('will-quit', releaseResources)

// 启动失败后,无论怎么关掉错误窗口(退出按钮、红绿灯、Cmd+Q)都以 1 退出
app.on('window-all-closed', () => {
  if (startupFailure) {
    releaseResources()
    app.exit(1)
    return
  }
  app.quit()
})

app.on('before-quit', event => {
  if (!startupFailure) return
  event.preventDefault()
  releaseResources()
  app.exit(1)
})
