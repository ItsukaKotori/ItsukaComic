/**
 * 合成基准样本生成器（Tauri 重构 Foundation 计划 Task 1）。
 *
 *   node tools/gen-fixtures.mjs --out <dir> [--series N] [--volumes-per-series N] [--quick]
 *
 * 输出布局（--out 应指向 /tmp 等仓库外目录；生成物一律不入库）：
 *   <out>/library/系列0001/第1卷/001.webp, 002.webp   1600×2400 WebP
 *   <out>/library/系列0001/第2卷.pdf                   2 页
 *   <out>/library/系列0001/第3卷.epub                  纯图片，spine 是 2 个图片 item
 *   <out>/library/系列0001/第4卷/001.webp, 002.webp
 *   <out>/pdf/200-page.pdf                             800×1200 pt，拉丁文字 + 矩形，其中 1 页叠了半透明图层
 *   <out>/strip/500-pages/001.webp … 500.webp          1600×2400
 *   <out>/epub/text.epub, fixed.epub, images.epub
 *
 * 默认 5,000 系列 × 4 卷 = 20,000 卷；--quick 为 20 系列 × 4 卷。
 * 生成完成后会从磁盘重新核对：任何一个数量不对，或文件缺失/过短/多余，
 * 都会在 stderr 列出清单并以 1 退出（参数错误为 2）。只用 package.json 里已有的依赖。
 */

import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { dirname, join, resolve as resolvePath } from 'path'
import { open as openZip } from 'yauzl'
import {
  decodePDFRawStream,
  PDFArray,
  PDFContentStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  StandardFonts,
  rgb
} from 'pdf-lib'
import { ZipFile } from 'yazl'
import sharp from 'sharp'

const USAGE =
  'usage: node tools/gen-fixtures.mjs --out <dir> [--series N] [--volumes-per-series N] [--quick]'

const DEFAULT_SERIES = 5000
const QUICK_SERIES = 20
const DEFAULT_VOLUMES_PER_SERIES = 4
/** 每个系列里各卷的形态；卷数超过 4 时按顺序循环 */
const VOLUME_TEMPLATES = ['images', 'pdf', 'epub', 'images']
const VOLUME_PAGES = ['001.webp', '002.webp']

const PAGE_WIDTH = 1600
const PAGE_HEIGHT = 2400
/** 与应用自身的 WebP 质量一致 */
const PAGE_WEBP_QUALITY = 88
const PAGE_JPEG_QUALITY = 80
/** 纸纹噪声的峰峰值；再大会让单页体积成倍上涨 */
const PAGE_GRAIN = 2

const PDF_FILE = '200-page.pdf'
const PDF_PAGES = 200
const PDF_WIDTH = 800
const PDF_HEIGHT = 1200
/** 0 起；这一页在普通内容之上多叠一层半透明图形，用来覆盖透明度合成（透明图层） */
const PDF_TRANSPARENT_PAGE = 99

const STRIP_PARENT_DIR = 'strip'
const STRIP_DIR = '500-pages'
const STRIP_PAGES = 500
const EPUB_FILES = ['text.epub', 'fixed.epub', 'images.epub']

const COPY_CONCURRENCY = 64
const MAX_LISTED_PROBLEMS = 50

class UsageError extends Error {}

function log(message) {
  console.error(`[gen-fixtures] ${message}`)
}

function pad(value, width) {
  return String(value).padStart(width, '0')
}

const seriesName = index => `系列${pad(index, 4)}`
const volumeName = index => `第${index}卷`
const templateFor = index => VOLUME_TEMPLATES[(index - 1) % VOLUME_TEMPLATES.length]

/** 有限并发地跑完所有任务 */
async function mapLimit(items, limit, task) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        await task(items[index], index)
      }
    })
  )
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function positiveInteger(name, value) {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new UsageError(`${name} must be a positive integer, got: ${value}`)
  }
  return Number(value)
}

function parseArgs(argv) {
  const opts = {
    out: undefined,
    series: undefined,
    volumesPerSeries: undefined,
    quick: false,
    help: false
  }
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]
    let inline
    const eq = arg.indexOf('=')
    if (arg.startsWith('--') && eq !== -1) {
      inline = arg.slice(eq + 1)
      arg = arg.slice(0, eq)
    }
    const value = () => {
      if (inline !== undefined) return inline
      const upcoming = argv[i + 1]
      if (upcoming === undefined || upcoming.startsWith('--')) {
        throw new UsageError(`${arg} requires a value`)
      }
      i++
      return upcoming
    }
    switch (arg) {
      case '--out':
        opts.out = value()
        break
      case '--series':
        opts.series = positiveInteger(arg, value())
        break
      case '--volumes-per-series':
        opts.volumesPerSeries = positiveInteger(arg, value())
        break
      case '--quick':
        opts.quick = true
        break
      case '--help':
      case '-h':
        opts.help = true
        break
      default:
        throw new UsageError(`unknown argument: ${argv[i]}`)
    }
  }
  return opts
}

// ---------------------------------------------------------------------------
// 图片：一页 1600×2400 的合成漫画页，之后逐页复制
// ---------------------------------------------------------------------------

const clamp = value => (value < 0 ? 0 : value > 255 ? 255 : value)

/**
 * 纸张渐变 + 带边框的分格 + 留白气泡 + 纸纹噪声；固定种子，结果可复现。
 * 刻意不加网点等高频纹理：那会让单页 WebP 涨到 300KB 以上，而解码开销只取决于分辨率。
 */
function renderPage() {
  const raw = Buffer.alloc(PAGE_WIDTH * PAGE_HEIGHT * 3)
  // [x, y, 宽, 高, r, g, b]
  const panels = [
    [72, 72, 1456, 620, 232, 120, 96],
    [72, 716, 710, 720, 64, 128, 184],
    [818, 716, 710, 720, 96, 160, 112],
    [72, 1460, 470, 700, 150, 104, 176],
    [578, 1460, 470, 700, 224, 168, 72],
    [1084, 1460, 444, 700, 72, 76, 96]
  ]
  const border = 10
  const balloonRadius = 110 ** 2
  let seed = 0x5eed1234
  const random = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  let offset = 0
  for (let y = 0; y < PAGE_HEIGHT; y++) {
    const fade = y / PAGE_HEIGHT
    for (let x = 0; x < PAGE_WIDTH; x++) {
      let r = 248 - 24 * fade
      let g = 243 - 30 * fade
      let b = 234 - 44 * fade
      for (const panel of panels) {
        const dx = x - panel[0]
        const dy = y - panel[1]
        if (dx < 0 || dy < 0 || dx >= panel[2] || dy >= panel[3]) continue
        const shade = 0.65 + 0.6 * (dx / panel[2]) * (1 - dy / panel[3])
        r = panel[4] * shade
        g = panel[5] * shade
        b = panel[6] * shade
        // 留白的对话气泡
        const bx = dx - panel[2] * 0.3
        const by = dy - panel[3] * 0.35
        if (bx * bx + by * by < balloonRadius) {
          r = 250
          g = 250
          b = 248
        }
        if (dx < border || dy < border || panel[2] - dx < border || panel[3] - dy < border) {
          r = 24
          g = 24
          b = 28
        }
      }
      // 噪声只加在亮度上，模拟纸纹
      const grain = (random() - 0.5) * PAGE_GRAIN
      raw[offset++] = clamp(r + grain)
      raw[offset++] = clamp(g + grain)
      raw[offset++] = clamp(b + grain)
    }
  }
  return raw
}

async function encodePage(raw) {
  const image = () => sharp(raw, { raw: { width: PAGE_WIDTH, height: PAGE_HEIGHT, channels: 3 } })
  return {
    webp: await image().webp({ quality: PAGE_WEBP_QUALITY }).toBuffer(),
    jpeg: await image().jpeg({ quality: PAGE_JPEG_QUALITY }).toBuffer()
  }
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const PDF_SENTENCES = [
  'The quick brown fox jumps over the lazy dog while the index rebuilds itself in the background.',
  'Each page of this document carries the same kind of text and shapes, so every renderer does comparable work.',
  'Rectangles below the paragraph block change their hue from one page to the next.',
  'The library grid, the reader and the scanner all see the same files on every run of the script.',
  'The six rectangles below the text are stroked in the same dark ink as the header.',
  'A single page in the middle of the document carries semi transparent layers, so alpha blending is exercised.',
  'Memory samples are taken once per second while the pages are turned one by one.',
  'Cold start, idle residency and reading peaks are compared with the numbers recorded for the previous build.',
  'Nothing in this file is compressed imagery; the content is plain text and vector shapes only.',
  'When the last page is reached the reader shows the usual end of volume card and waits for input.',
  'Turning pages quickly exercises the render cache, which keeps a WebP copy of every page that was shown.',
  'The measurements are only comparable when the same fixture directory is used for both applications.',
  'Margins, leading and column widths follow the layout described in the benchmark notes.',
  'A document with two hundred pages is long enough to observe steady state memory, not only the opening spike.',
  'Standard fonts are embedded by reference, so the file stays small and loads without any external resources.',
  'Shapes are drawn as filled rectangles with a stroked border, which keeps the content stream easy to inspect.',
  'The header bar and the page counter make it obvious which page is on screen during a manual run.',
  'Several rectangles share a hue across neighbouring pages, which produces a slow colour drift through the book.',
  'The transparent layers sit on top of ordinary page content, so they blend with text and colour blocks.',
  'Every fixture is synthetic; real libraries will be used for a final manual comparison before the release.'
]

function wrapText(text, font, size, maxWidth) {
  const lines = []
  let line = ''
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word
    if (line && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line)
  return lines
}

function hslToRgb(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lightness - chroma / 2
  const sector = Math.floor(hue / 60) % 6
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x]
  ][sector]
  return [r + m, g + m, b + m]
}

/**
 * pageCount 页的合成 PDF：白底、页眉色条、拉丁正文、3×2 色块。
 * title 进文档元数据（可以是中文）；heading 是页眉上画出来的字，标准字体只认得拉丁字符。
 * transparentPage 为 0 起的页码；该页内容与其他页相同，只是额外叠了一层半透明图形。
 */
async function buildPdf({ pageCount, transparentPage, title, heading }) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  doc.setTitle(title)
  doc.setAuthor('ItsukaComic fixtures')
  doc.setSubject('Synthetic benchmark fixture')
  doc.setKeywords(['itsuka', 'fixture', 'synthetic'])
  doc.setCreator('tools/gen-fixtures.mjs')
  doc.setCreationDate(new Date(Date.UTC(2020, 0, 1)))

  const ink = rgb(0.16, 0.14, 0.12)
  const margin = 56
  const bodyWidth = PDF_WIDTH - margin * 2
  const lines = PDF_SENTENCES.flatMap(sentence => wrapText(sentence, font, 12, bodyWidth))
  const bodyLines = Math.min(20, lines.length)
  const blockWidth = (bodyWidth - 2 * 20) / 3
  const blockHeight = 210

  for (let index = 0; index < pageCount; index++) {
    const page = doc.addPage([PDF_WIDTH, PDF_HEIGHT])
    // 每页都铺不透明白底；透明页的半透明图层就压在这层白底和普通内容之上
    page.drawRectangle({ x: 0, y: 0, width: PDF_WIDTH, height: PDF_HEIGHT, color: rgb(1, 1, 1) })
    page.drawRectangle({ x: 0, y: PDF_HEIGHT - 72, width: PDF_WIDTH, height: 72, color: ink })
    const headerStyle = { y: PDF_HEIGHT - 47, size: 18, font: bold, color: rgb(1, 1, 1) }
    page.drawText(heading, { x: margin, ...headerStyle })
    const counter = `${index + 1} / ${pageCount}`
    const counterWidth = bold.widthOfTextAtSize(counter, 18)
    page.drawText(counter, { x: PDF_WIDTH - margin - counterWidth, ...headerStyle })
    let y = PDF_HEIGHT - 112
    for (let line = 0; line < bodyLines; line++) {
      page.drawText(lines[(index * 7 + line) % lines.length], {
        x: margin,
        y,
        size: 12,
        font,
        color: rgb(0.12, 0.11, 0.1)
      })
      y -= 22
    }
    // 3×2 色块，色相随页码缓慢漂移
    for (let block = 0; block < 6; block++) {
      const [r, g, b] = hslToRgb((index * 1.7 + block * 60) % 360, 0.55, 0.55)
      page.drawRectangle({
        x: margin + (block % 3) * (blockWidth + 20),
        y: 150 + (1 - Math.floor(block / 3)) * (blockHeight + 20),
        width: blockWidth,
        height: blockHeight,
        color: rgb(r, g, b),
        borderColor: ink,
        borderWidth: 2
      })
    }
    page.drawRectangle({
      x: margin,
      y: 64,
      width: bodyWidth,
      height: 36,
      borderColor: ink,
      borderWidth: 1.5
    })
    if (index === transparentPage) drawTransparentLayers(page)
  }
  return Buffer.from(await doc.save())
}

/**
 * 透明图层：两块互相重叠的半透明填充 + 一圈半透明描边，画在普通内容之上，
 * 分别压到色块、正文和留白，渲染器必须真正做 alpha 混合才能画对。
 * pdf-lib 把它们写成 ExtGState：/ca 是填充不透明度，/CA 是描边不透明度。
 */
function drawTransparentLayers(page) {
  page.drawRectangle({ x: 150, y: 430, width: 400, height: 370, color: rgb(0, 0, 1), opacity: 0.45 })
  page.drawRectangle({ x: 330, y: 520, width: 400, height: 370, color: rgb(1, 0, 0), opacity: 0.35 })
  page.drawRectangle({
    x: 110,
    y: 390,
    width: 640,
    height: 540,
    borderColor: rgb(0, 0, 0),
    borderWidth: 18,
    borderOpacity: 0.6
  })
}

/** 页面的内容流，逐段解码成字节；空数组表示这一页什么都没画 */
function contentStreams(doc, page) {
  const contents = page.node.Contents()
  if (!contents) return []
  const members = contents instanceof PDFArray ? contents.asArray() : [contents]
  return members.flatMap(member => {
    const stream = doc.context.lookup(member)
    if (stream instanceof PDFContentStream) return [stream.getContents()]
    if (stream instanceof PDFRawStream) return [decodePDFRawStream(stream).decode()]
    return []
  })
}

/**
 * 内容流通过 `gs` 实际用到的半透明设置：'ca'（填充不透明度）与 'CA'（描边不透明度）。
 * PDF 规范里 /ca、/CA 只能写在 ExtGState 字典中，内容流用 `/GSn gs` 引用它，所以这里顺着引用去查，
 * 并且要求不透明度严格落在 (0, 1) 之间，才算真正的半透明图层。
 */
function transparencyKeys(doc, page, streams) {
  const keys = new Set()
  const resources = page.node.Resources()
  const states = resources && dereference(doc, resources.get(PDFName.of('ExtGState')))
  if (!(states instanceof PDFDict)) return keys
  for (const bytes of streams) {
    const operators = Buffer.from(bytes).toString('latin1')
    for (const match of operators.matchAll(/\/([^\s/]+)\s+gs\b/g)) {
      const state = dereference(doc, states.get(PDFName.of(match[1])))
      if (!(state instanceof PDFDict)) continue
      for (const key of ['ca', 'CA']) {
        const opacity = dereference(doc, state.get(PDFName.of(key)))
        if (opacity instanceof PDFNumber && opacity.asNumber() > 0 && opacity.asNumber() < 1) {
          keys.add(key)
        }
      }
    }
  }
  return keys
}

/** 顺着间接引用取出对象。不用 PDFDict.lookup(key, Type)：键不存在时它会抛错而不是返回 undefined */
function dereference(doc, value) {
  return value instanceof PDFRef ? doc.context.lookup(value) : value
}

async function pageCountOf(bytes) {
  return (await PDFDocument.load(bytes)).getPageCount()
}

// ---------------------------------------------------------------------------
// EPUB
// ---------------------------------------------------------------------------

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`

function xhtmlDoc(title, head, body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh" xml:lang="zh">
<head>
  <meta charset="utf-8"/>
  <title>${title}</title>
${head}</head>
<body>
${body}
</body>
</html>
`
}

function navDoc(entries) {
  const items = entries.map(([href, label]) => `    <li><a href="${href}">${label}</a></li>`)
  return xhtmlDoc(
    '目录',
    '',
    `  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${items.join('\n')}
    </ol>
  </nav>`
  )
}

function opfXml({ id, title, metas = [], items, spine }) {
  const metaLines = metas.map(meta => `    ${meta}`)
  const itemLines = items.map(item => {
    const properties = item.properties ? ` properties="${item.properties}"` : ''
    const reference = `id="${item.id}" href="${item.href}" media-type="${item.mediaType}"`
    return `    <item ${reference}${properties}/>`
  })
  const spineLines = spine.map(idref => `    <itemref idref="${idref}"/>`)
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="zh">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:itsuka:fixture:${id}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:language>zh</dc:language>
    <dc:creator>ItsukaComic fixtures</dc:creator>
    <dc:date>2020-01-01</dc:date>
${metaLines.join('\n')}
  </metadata>
  <manifest>
${itemLines.join('\n')}
  </manifest>
  <spine>
${spineLines.join('\n')}
  </spine>
</package>
`
}

/** 用 yazl 在内存里打一个 zip；mimetype 必须是第一个条目且不压缩 */
function zip(entries) {
  return new Promise((resolve, reject) => {
    const zipFile = new ZipFile()
    const chunks = []
    zipFile.on('error', reject)
    zipFile.outputStream.on('data', chunk => chunks.push(chunk))
    zipFile.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    zipFile.outputStream.on('error', reject)
    for (const [name, content, options] of entries) {
      const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
      zipFile.addBuffer(buffer, name, options)
    }
    zipFile.end()
  })
}

const coverItem = {
  id: 'cover-image',
  href: 'images/cover.jpg',
  mediaType: 'image/jpeg',
  properties: 'cover-image'
}
const coverEntry = jpeg => ['OEBPS/images/cover.jpg', jpeg]
const coverMeta = '<meta name="cover" content="cover-image"/>'

/** 纯图片：spine 直接是 2 个图片 item，应用会把它识别成图片阅读器 */
async function buildImagesEpub(jpeg) {
  const pages = ['page001.jpg', 'page002.jpg']
  const pageItems = pages.map((page, index) => ({
    id: `page${index + 1}`,
    href: `images/${page}`,
    mediaType: 'image/jpeg'
  }))
  const opf = opfXml({
    id: 'images',
    title: '纯图片 EPUB 样本',
    metas: [coverMeta],
    items: [coverItem, ...pageItems],
    spine: pageItems.map(item => item.id)
  })
  return {
    bytes: await zip([
      ['mimetype', 'application/epub+zip', { compress: false }],
      ['META-INF/container.xml', CONTAINER_XML],
      ['OEBPS/content.opf', opf],
      coverEntry(jpeg),
      ...pages.map(page => [`OEBPS/images/${page}`, jpeg])
    ]),
    requiredEntries: pages.map(page => `OEBPS/images/${page}`)
  }
}

const TEXT_CHAPTERS = ['第一章 雨与电车', '第二章 旧书店', '第三章 山顶的灯']
const TEXT_SENTENCES = [
  '清晨的第一班电车驶过铁桥，车轮与轨道的碰撞声在河面上散开，又慢慢沉了下去。',
  '她把书签夹在第两百页，合上书，窗外的雨还没有停。',
  '图书馆最里面那排书架很少有人来，灰尘在午后的光线里安静地飘着。',
  '旧书店的老板说，每一本书都会等到它该等的人，只是时间长短不同。',
  '少年沿着坡道往上跑，书包里的铁盒叮当作响，像是在替他数着台阶。',
  '傍晚的风带着海水的咸味吹进巷口，晾在竹竿上的衬衫鼓起来，又缓缓落下。',
  '车站的时钟慢了五分钟，等车的人却好像谁都没有注意到。',
  '桌上的茶已经凉了，稿纸上的字迹却越写越密，像是要赶在忘记之前记下一切。',
  '春天的樱花只开了不到一个星期，落花铺在石阶上，踩上去没有声音。',
  '他习惯在深夜读故事，读到最后一页时，整条街只剩下一盏路灯还亮着。',
  '山顶的气象站已经废弃多年，铁门上的锈迹被雨水冲出一道道深色的痕迹。',
  '渡轮缓缓离岸，码头上送行的人越来越小，最后变成了堤岸上的一个小点。',
  '她相信每一座城市都有自己的气味，只是住得久了，鼻子就不再提醒自己。',
  '铅笔在纸上沙沙作响，橡皮屑被手背轻轻扫到桌角，堆成一座灰色的小山。',
  '夏末的蝉鸣忽然停了一瞬，接着又从另一棵树上重新响了起来。',
  '那本借来的画册已经过了归还日期，扉页上还留着上一位读者用铅笔写下的日期。'
]

/** 用固定句库拼出 count 段正文，每段 3–5 句，偏移量由 seed 决定 */
function paragraphs(seed, count) {
  const out = []
  let cursor = seed * 3
  for (let index = 0; index < count; index++) {
    const size = 3 + ((index * 7 + seed) % 3)
    const parts = []
    for (let s = 0; s < size; s++) {
      parts.push(TEXT_SENTENCES[cursor % TEXT_SENTENCES.length])
      cursor++
    }
    out.push(parts.join(''))
  }
  return out
}

const textCss = `body {
  font-family: "Songti SC", "Hiragino Mincho ProN", "Noto Serif CJK SC", serif;
  font-size: 1em;
  line-height: 1.8;
  margin: 0 5%;
  color: #1d1b16;
}
h1 {
  font-size: 1.6em;
  line-height: 1.4;
  margin: 1.5em 0 1em;
}
p {
  margin: 0 0 0.8em;
  text-indent: 2em;
}
`

/** 文字：3 个 XHTML 章节，正文没有插图，走重排阅读视图 */
async function buildTextEpub(jpeg) {
  const chapters = TEXT_CHAPTERS.map((title, index) => {
    const href = `text/chapter${index + 1}.xhtml`
    const body = [`  <h1>${title}</h1>`, ...paragraphs(index, 80).map(text => `  <p>${text}</p>`)]
    const stylesheet = '  <link rel="stylesheet" type="text/css" href="../styles/text.css"/>'
    const doc = xhtmlDoc(title, stylesheet, body.join('\n'))
    return { id: `chapter${index + 1}`, href, title, doc }
  })
  const chapterItems = chapters.map(chapter => ({
    id: chapter.id,
    href: chapter.href,
    mediaType: 'application/xhtml+xml'
  }))
  const opf = opfXml({
    id: 'text',
    title: '文字 EPUB 样本',
    metas: [coverMeta],
    items: [
      { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
      { id: 'css', href: 'styles/text.css', mediaType: 'text/css' },
      coverItem,
      ...chapterItems
    ],
    spine: chapters.map(chapter => chapter.id)
  })
  return {
    bytes: await zip([
      ['mimetype', 'application/epub+zip', { compress: false }],
      ['META-INF/container.xml', CONTAINER_XML],
      ['OEBPS/content.opf', opf],
      ['OEBPS/nav.xhtml', navDoc(chapters.map(chapter => [chapter.href, chapter.title]))],
      ['OEBPS/styles/text.css', textCss],
      coverEntry(jpeg),
      ...chapters.map(chapter => [`OEBPS/${chapter.href}`, chapter.doc])
    ]),
    requiredEntries: chapters.map(chapter => `OEBPS/${chapter.href}`)
  }
}

const fixedCss = `html,
body {
  margin: 0;
  padding: 0;
  width: 1600px;
  height: 2400px;
  overflow: hidden;
}
.page {
  position: relative;
  width: 1600px;
  height: 2400px;
}
.page img {
  position: absolute;
  left: 0;
  top: 0;
  width: 1600px;
  height: 2400px;
}
.caption {
  position: absolute;
  left: 80px;
  bottom: 120px;
  width: 1360px;
  padding: 24px 32px;
  font-size: 36px;
  line-height: 1.5;
  color: #1d1b16;
  background: rgba(255, 255, 255, 0.88);
  border: 2px solid #1d1b16;
  border-radius: 12px;
}
`

/**
 * 固定版式：2 个带 viewport meta 的 XHTML 页面，整页图 + 一段超过 20 字的旁白。
 * 旁白是必要的：应用把“每页只有一张图且文字不超过 20 字”的 EPUB 归为纯图片。
 */
async function buildFixedEpub(jpeg) {
  const captions = [
    '这是一段固定版式页面上的旁白文字，用来让样本不被识别成纯图片 EPUB，而是走左右翻页的固定版式阅读视图。',
    '第二页同样是整页图片加旁白；翻页方向、缩放和书签都由固定版式阅读视图负责处理。'
  ]
  const pages = captions.map((caption, index) => {
    const image = `page00${index + 1}.jpg`
    return {
      id: `page${index + 1}`,
      href: `pages/page00${index + 1}.xhtml`,
      image,
      doc: xhtmlDoc(
        `第${index + 1}页`,
        `  <meta name="viewport" content="width=1600,height=2400"/>\n` +
          '  <link rel="stylesheet" type="text/css" href="../styles/fixed.css"/>',
        '  <div class="page">\n' +
          `    <img src="../images/${image}" alt="第${index + 1}页"/>\n` +
          `    <p class="caption">${caption}</p>\n` +
          '  </div>'
      )
    }
  })
  const xhtmlType = 'application/xhtml+xml'
  const pageItems = pages.map(page => ({ id: page.id, href: page.href, mediaType: xhtmlType }))
  const imageItems = pages.map((page, index) => ({
    id: `image${index + 1}`,
    href: `images/${page.image}`,
    mediaType: 'image/jpeg'
  }))
  const opf = opfXml({
    id: 'fixed',
    title: '固定版式 EPUB 样本',
    metas: [coverMeta, '<meta property="rendition:layout">pre-paginated</meta>'],
    items: [
      { id: 'nav', href: 'nav.xhtml', mediaType: xhtmlType, properties: 'nav' },
      { id: 'css', href: 'styles/fixed.css', mediaType: 'text/css' },
      coverItem,
      ...pageItems,
      ...imageItems
    ],
    spine: pages.map(page => page.id)
  })
  return {
    bytes: await zip([
      ['mimetype', 'application/epub+zip', { compress: false }],
      ['META-INF/container.xml', CONTAINER_XML],
      ['OEBPS/content.opf', opf],
      ['OEBPS/nav.xhtml', navDoc(pages.map((page, index) => [page.href, `第${index + 1}页`]))],
      ['OEBPS/styles/fixed.css', fixedCss],
      coverEntry(jpeg),
      ...pages.map(page => [`OEBPS/${page.href}`, page.doc]),
      ...pages.map(page => [`OEBPS/images/${page.image}`, jpeg])
    ]),
    requiredEntries: pages.map(page => `OEBPS/${page.href}`)
  }
}

// ---------------------------------------------------------------------------
// 生成
// ---------------------------------------------------------------------------

async function writeTemplate(dir, name, bytes) {
  const path = join(dir, name)
  await writeFile(path, bytes)
  return { path, bytes: bytes.length }
}

/** 单例文件：200 页 PDF、500 页长条、三类 EPUB */
async function writeStandalone(out, templates, jpeg) {
  log('writing pdf/, epub/ and strip/')
  const pdfDir = join(out, 'pdf')
  const epubDir = join(out, 'epub')
  const stripDir = join(out, STRIP_PARENT_DIR, STRIP_DIR)
  await Promise.all(
    [pdfDir, epubDir, stripDir].map(dir => mkdir(dir, { recursive: true }))
  )

  const pdfBytes = await buildPdf({
    pageCount: PDF_PAGES,
    transparentPage: PDF_TRANSPARENT_PAGE,
    title: 'ItsukaComic 合成样本',
    heading: 'ItsukaComic synthetic fixture'
  })
  await writeFile(join(pdfDir, PDF_FILE), pdfBytes)

  const epubs = {}
  for (const [name, build] of [
    ['images.epub', buildImagesEpub],
    ['text.epub', buildTextEpub],
    ['fixed.epub', buildFixedEpub]
  ]) {
    const epub = await build(jpeg)
    await writeFile(join(epubDir, name), epub.bytes)
    epubs[name] = { bytes: epub.bytes.length, requiredEntries: epub.requiredEntries }
  }

  const stripJobs = Array.from(
    { length: STRIP_PAGES },
    (_, index) => join(stripDir, `${pad(index + 1, 3)}.webp`)
  )
  await mapLimit(stripJobs, COPY_CONCURRENCY, target => copyFile(templates.pageWebp.path, target))

  return {
    pdf: { bytes: pdfBytes.length },
    epubs
  }
}

/** 第 volume 卷在系列目录下的文件：[相对系列目录的路径, 模板文件] */
function volumeFiles(volume, templates) {
  const template = templateFor(volume)
  const name = volumeName(volume)
  if (template === 'images') {
    return VOLUME_PAGES.map(page => [join(name, page), templates.pageWebp])
  }
  if (template === 'pdf') return [[`${name}.pdf`, templates.volumePdf]]
  return [[`${name}.epub`, templates.volumeEpub]]
}

async function writeLibrary(out, plan, templates) {
  const libraryDir = join(out, 'library')
  const dirs = new Set()
  const files = []
  for (let series = 1; series <= plan.series; series++) {
    const seriesDir = join(libraryDir, seriesName(series))
    dirs.add(seriesDir)
    for (let volume = 1; volume <= plan.volumesPerSeries; volume++) {
      for (const [relative, source] of volumeFiles(volume, templates)) {
        const target = join(seriesDir, relative)
        dirs.add(dirname(target))
        files.push([source.path, target])
      }
    }
  }
  log(
    `writing library/: ${plan.series} series × ${plan.volumesPerSeries} volumes (${files.length} files)`
  )
  await mapLimit([...dirs], COPY_CONCURRENCY, dir => mkdir(dir, { recursive: true }))
  await mapLimit(files, COPY_CONCURRENCY, ([source, target]) => copyFile(source, target))
}

// ---------------------------------------------------------------------------
// 核对
// ---------------------------------------------------------------------------

/** 文件存在且不短于 minBytes 才算数；否则记入清单 */
async function checkFile(problems, path, minBytes, label) {
  try {
    const info = await stat(path)
    if (!info.isFile()) {
      problems.push(`not a file: ${label}`)
      return false
    }
    if (info.size < minBytes) {
      problems.push(`short: ${label} (${info.size} bytes, expected at least ${minBytes})`)
      return false
    }
    return true
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'missing' : `unreadable (${error.message})`
    problems.push(`${reason}: ${label}`)
    return false
  }
}

async function verifyLibrary(out, plan, templates, problems) {
  const libraryDir = join(out, 'library')
  let entries
  try {
    entries = await readdir(libraryDir)
  } catch (error) {
    problems.push(`missing: library/ (${error.message})`)
    return { series: 0, volumes: 0 }
  }
  const present = new Set(entries)
  const expectedSeries = Array.from({ length: plan.series }, (_, index) => seriesName(index + 1))
  const expectedNames = new Set(expectedSeries)
  for (const entry of entries) {
    if (!expectedNames.has(entry)) problems.push(`unexpected: library/${entry}`)
  }
  const seriesDirs = expectedSeries.filter(name => present.has(name))
  for (const name of expectedSeries) {
    if (!present.has(name)) problems.push(`missing: library/${name}/`)
  }

  let volumes = 0
  await mapLimit(seriesDirs, COPY_CONCURRENCY, async name => {
    const seriesDir = join(libraryDir, name)
    let children
    try {
      children = await readdir(seriesDir)
    } catch (error) {
      problems.push(`unreadable: library/${name} (${error.message})`)
      return
    }
    const expected = []
    for (let volume = 1; volume <= plan.volumesPerSeries; volume++) {
      const files = volumeFiles(volume, templates)
      let complete = true
      for (const [relative, source] of files) {
        const ok = await checkFile(
          problems,
          join(seriesDir, relative),
          source.bytes,
          `library/${name}/${relative}`
        )
        if (!ok) complete = false
      }
      if (complete) volumes++
      expected.push(files[0][0].split('/')[0])
    }
    for (const child of children) {
      if (!expected.includes(child)) problems.push(`unexpected: library/${name}/${child}`)
    }
  })
  return { series: seriesDirs.length, volumes }
}

async function verifyPdf(out, minBytes, problems) {
  const label = `pdf/${PDF_FILE}`
  const path = join(out, 'pdf', PDF_FILE)
  if (!(await checkFile(problems, path, minBytes, label))) return 0
  try {
    const doc = await PDFDocument.load(await readFile(path))
    const pages = doc.getPages()
    pages.forEach((page, index) => {
      const { width, height } = page.getSize()
      if (width !== PDF_WIDTH || height !== PDF_HEIGHT) {
        problems.push(`wrong page size: ${label} page ${index + 1} is ${width}×${height} pt`)
      }
      // 只有透明页可以带半透明图层，而且它必须有：内容流非空，且通过 gs 用到 /ca 或 /CA
      const streams = contentStreams(doc, page)
      const used = [...transparencyKeys(doc, page, streams)]
      if (index === PDF_TRANSPARENT_PAGE) {
        if (!streams.some(bytes => bytes.length > 0)) {
          problems.push(`transparency: ${label} page ${index + 1} has an empty content stream`)
        }
        if (used.length === 0) {
          problems.push(
            `transparency: ${label} page ${index + 1} does not use a /ca or /CA graphics state`
          )
        }
      } else if (used.length > 0) {
        const keys = used.map(key => `/${key}`).join(' and ')
        problems.push(`transparency: ${label} page ${index + 1} unexpectedly uses ${keys}`)
      }
    })
    return pages.length
  } catch (error) {
    problems.push(`corrupt: ${label} (${error.message})`)
    return 0
  }
}

async function verifyStrip(out, minBytes, problems) {
  const dir = join(out, STRIP_PARENT_DIR, STRIP_DIR)
  let entries
  try {
    entries = await readdir(dir)
  } catch (error) {
    problems.push(`missing: strip/${STRIP_DIR}/ (${error.message})`)
    return 0
  }
  const expected = Array.from({ length: STRIP_PAGES }, (_, index) => `${pad(index + 1, 3)}.webp`)
  for (const entry of entries) {
    if (!expected.includes(entry)) problems.push(`unexpected: strip/${STRIP_DIR}/${entry}`)
  }
  let pages = 0
  await mapLimit(expected, COPY_CONCURRENCY, async name => {
    if (await checkFile(problems, join(dir, name), minBytes, `strip/${STRIP_DIR}/${name}`)) pages++
  })
  return pages
}

/** 用 yauzl 读回 zip 目录，确认 mimetype 在首位、spine 引用的文件都在 */
function listZipEntries(path) {
  return new Promise((resolve, reject) => {
    openZip(path, { lazyEntries: true }, (error, zipFile) => {
      if (error || !zipFile) {
        reject(error ?? new Error(`cannot open ${path}`))
        return
      }
      const names = []
      zipFile.on('error', reject)
      zipFile.on('end', () => {
        zipFile.close()
        resolve(names)
      })
      zipFile.on('entry', entry => {
        names.push(entry.fileName)
        zipFile.readEntry()
      })
      zipFile.readEntry()
    })
  })
}

async function verifyEpubs(out, epubs, problems) {
  let count = 0
  for (const name of EPUB_FILES) {
    const label = `epub/${name}`
    const path = join(out, 'epub', name)
    if (!(await checkFile(problems, path, epubs[name].bytes, label))) continue
    try {
      const names = await listZipEntries(path)
      const wanted = ['mimetype', ...epubs[name].requiredEntries]
      const missing = wanted.filter(entry => !names.includes(entry))
      if (names[0] !== 'mimetype') missing.push('mimetype must be the first entry')
      if (missing.length > 0) {
        problems.push(`corrupt: ${label} (${missing.join(', ')})`)
        continue
      }
      count++
    } catch (error) {
      problems.push(`corrupt: ${label} (${error.message})`)
    }
  }
  return count
}

async function verify(out, plan, templates, standalone) {
  const problems = []
  const library = await verifyLibrary(out, plan, templates, problems)
  const pdfPages = await verifyPdf(out, standalone.pdf.bytes, problems)
  const stripPages = await verifyStrip(out, templates.pageWebp.bytes, problems)
  const epub = await verifyEpubs(out, standalone.epubs, problems)
  return {
    counts: { ...library, pdfPages, stripPages, epub },
    problems
  }
}

function renderProblems(problems) {
  const sorted = [...problems].sort()
  const lines = sorted.slice(0, MAX_LISTED_PROBLEMS).map(problem => `  ${problem}`)
  if (sorted.length > lines.length) lines.push(`  … and ${sorted.length - lines.length} more`)
  return lines.join('\n')
}

function summaryLine(counts) {
  return (
    `series=${counts.series} volumes=${counts.volumes} pdf_pages=${counts.pdfPages} ` +
    `strip_pages=${counts.stripPages} epub=${counts.epub}`
  )
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(USAGE)
    return 0
  }
  if (opts.out === undefined) throw new UsageError('--out is required')
  const plan = {
    series: opts.series ?? (opts.quick ? QUICK_SERIES : DEFAULT_SERIES),
    volumesPerSeries: opts.volumesPerSeries ?? DEFAULT_VOLUMES_PER_SERIES
  }
  const out = resolvePath(opts.out)
  log(`writing fixtures to ${out}`)
  await mkdir(out, { recursive: true })

  const scratch = await mkdtemp(join(out, '.gen-fixtures-tmp-'))
  let standalone
  let templates
  try {
    log('rendering the base page')
    const { webp, jpeg } = await encodePage(renderPage())
    const volumePdfBytes = await buildPdf({
      pageCount: 2,
      transparentPage: -1,
      title: '第2卷',
      heading: 'ItsukaComic synthetic volume'
    })
    if ((await pageCountOf(volumePdfBytes)) !== 2) {
      throw new Error('volume pdf does not have 2 pages')
    }
    templates = {
      pageWebp: await writeTemplate(scratch, 'page.webp', webp),
      volumePdf: await writeTemplate(scratch, 'volume.pdf', volumePdfBytes)
    }
    standalone = await writeStandalone(out, templates, jpeg)
    // 书库里的第k卷.epub 与 epub/images.epub 内容相同，核对 images.epub 即覆盖全部副本
    templates.volumeEpub = {
      path: join(out, 'epub', 'images.epub'),
      bytes: standalone.epubs['images.epub'].bytes
    }
    await writeLibrary(out, plan, templates)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }

  log('verifying')
  const { counts, problems } = await verify(out, plan, templates, standalone)
  const expected = {
    series: plan.series,
    volumes: plan.series * plan.volumesPerSeries,
    pdfPages: PDF_PAGES,
    stripPages: STRIP_PAGES,
    epub: EPUB_FILES.length
  }
  const mismatch = Object.keys(expected).filter(key => counts[key] !== expected[key])
  if (problems.length > 0 || mismatch.length > 0) {
    if (problems.length > 0) console.error(renderProblems(problems))
    if (mismatch.length > 0) {
      const detail = mismatch.map(key => `${key}=${counts[key]} (expected ${expected[key]})`)
      console.error(`gen-fixtures: wrong counts: ${detail.join(', ')}`)
    }
    console.error(`gen-fixtures: found ${summaryLine(counts)}`)
    return 1
  }
  console.log(summaryLine(counts))
  return 0
}

main().then(
  code => {
    process.exitCode = code
  },
  error => {
    if (error instanceof UsageError) {
      console.error(`gen-fixtures: ${error.message}\n${USAGE}`)
      process.exitCode = 2
    } else {
      console.error(`gen-fixtures: ${error?.stack ?? error}`)
      process.exitCode = 1
    }
  }
)
