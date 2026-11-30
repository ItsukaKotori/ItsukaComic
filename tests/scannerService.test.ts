import { describe, it, expect } from 'vitest'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  scanComicFolder,
  scanSeriesFolder,
  scanVolumePath,
  scanWatchedRoot,
  rescanDirs,
  isSupportedDocumentFile,
  isSupportedImageFile,
  hasSupportedVolumeSource,
  SUPPORTED_DOCUMENT_EXTENSIONS,
  SUPPORTED_EXTENSIONS
} from '../src/main/scannerService'
import { makeTempRoot, makeComicDir, makeDir, pathsOf } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'
import { containerXml, opfXml, writeEpub } from './helpers/epub'

describe('isSupportedImageFile', () => {
  it('支持五种扩展名', () => {
    for (const ext of ['.webp', '.jpg', '.jpeg', '.png', '.gif']) {
      expect(isSupportedImageFile(`x${ext}`)).toBe(true)
      expect(SUPPORTED_EXTENSIONS.has(ext)).toBe(true)
    }
  })
  it('大小写不敏感', () => {
    expect(isSupportedImageFile('X.JPG')).toBe(true)
    expect(isSupportedImageFile('X.WebP')).toBe(true)
  })
  it('非图片扩展名与伪装名不支持', () => {
    expect(isSupportedImageFile('x.txt')).toBe(false)
    expect(isSupportedImageFile('x.webpx')).toBe(false)
    expect(isSupportedImageFile('webp')).toBe(false)
  })
})

describe('isSupportedDocumentFile', () => {
  it('supports pdf and epub case-insensitively', () => {
    expect(isSupportedDocumentFile('a.pdf')).toBe(true)
    expect(isSupportedDocumentFile('A.EPUB')).toBe(true)
    expect(SUPPORTED_DOCUMENT_EXTENSIONS.has('.pdf')).toBe(true)
    expect(SUPPORTED_DOCUMENT_EXTENSIONS.has('.epub')).toBe(true)
  })

  it('rejects other extensions and disguised names', () => {
    expect(isSupportedDocumentFile('a.txt')).toBe(false)
    expect(isSupportedDocumentFile('a.pdfx')).toBe(false)
    expect(isSupportedDocumentFile('pdf')).toBe(false)
  })
})

async function writeImageEpub(filePath: string): Promise<void> {
  await writeEpub(filePath, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opfXml({ spine: ['p1.xhtml'] }),
    'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
    'OEBPS/images/1.png': 'x'
  })
}

function metadataOpf(metadata: {
  author: string
  year: number
  tags: string[]
}): string {
  const tags = metadata.tags.map(tag => `<dc:subject>${tag}</dc:subject>`).join('')
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Metadata Book</dc:title>
    <dc:creator>${metadata.author}</dc:creator>
    <dc:date>${metadata.year}-01-01T00:00:00Z</dc:date>
    ${tags}
  </metadata>
  <manifest>
    <item id="page1" href="p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="page1"/></spine>
</package>`
}

async function writeMetadataEpub(
  filePath: string,
  metadata: { author: string; year: number; tags: string[] }
): Promise<void> {
  await writeEpub(filePath, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': metadataOpf(metadata),
    'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
    'OEBPS/images/1.png': 'x'
  })
}

describe('scanWatchedRoot documents', () => {
  it('scans image folders and pdf/epub files into one series', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const imageVolume = makeComicDir(series, 'Vol1', ['1.webp'])
    const pdf = join(series, '第01卷.pdf')
    const epub = join(series, '第02卷.epub')
    await writePdf(pdf, [{ width: 200, height: 300 }])
    await writeImageEpub(epub)

    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(3)
    expect(comics.every(comic => comic.seriesPath === series)).toBe(true)

    const image = comics.find(comic => comic.folderPath === imageVolume)!
    expect(image.kind).toBe('images')
    expect(image.pageCount).toBe(1)
    expect(image.issue).toBeNull()

    const pdfComic = comics.find(comic => comic.folderPath === pdf)!
    expect(pdfComic.title).toBe('第01卷')
    expect(pdfComic.kind).toBe('pdf')
    expect(pdfComic.pageCount).toBe(1)
    expect(pdfComic.imagePaths[0]).toMatch(/^pdf:/)
    expect(pdfComic.coverPath).toBe(pdfComic.imagePaths[0])

    const epubComic = comics.find(comic => comic.folderPath === epub)!
    expect(epubComic.title).toBe('第02卷')
    expect(epubComic.kind).toBe('epub')
    expect(epubComic.epubMode).toBe('images')
    expect(epubComic.pageCount).toBe(1)
    expect(epubComic.imagePaths[0]).toMatch(/^epub:/)
  })

  it('a pdf directly at the watched root is a single-volume series', async () => {
    const root = makeTempRoot()
    const pdf = join(root, '单卷.pdf')
    await writePdf(pdf, [{ width: 100, height: 100 }])
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(1)
    expect(comics[0].folderPath).toBe(pdf)
    expect(comics[0].seriesPath).toBe(root)
  })

  it('keeps invalid pdfs as issue volumes', async () => {
    const root = makeTempRoot()
    const pdf = join(root, 'broken.pdf')
    writeFileSync(pdf, 'not a pdf')
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(1)
    expect(comics[0].issue).toBe('pdf-invalid')
    expect(comics[0].pageCount).toBe(0)
  })

  it('detects supported volume sources', async () => {
    const root = makeTempRoot()
    const pdf = join(root, 'a.pdf')
    const imageDir = makeComicDir(root, 'Comic', ['1.webp'])
    await writePdf(pdf, [{ width: 100, height: 100 }])
    expect(hasSupportedVolumeSource(pdf)).toBe(true)
    expect(hasSupportedVolumeSource(imageDir)).toBe(true)
    rmSync(pdf)
    expect(hasSupportedVolumeSource(pdf)).toBe(false)
  })
})

describe('scanWatchedRoot', () => {
  it('发现直接含图片的目录,自然排序,标题为目录名', async () => {
    const root = makeTempRoot()
    makeComicDir(root, 'ComicB', ['1.webp'])
    makeComicDir(root, 'ComicA', ['10.webp', '2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(2)
    const a = comics.find(c => c.title === 'ComicA')!
    expect(a.imagePaths.map(p => p.split('/').pop())).toEqual(['2.webp', '10.webp'])
    expect(a.seriesPath).toBe(root)
  })

  it('监控根本身直接含图片时是单卷系列', async () => {
    const root = makeTempRoot()
    writeFileSync(join(root, '1.webp'), 'x')
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(1)
    expect(comics[0].folderPath).toBe(root)
    expect(comics[0].seriesPath).toBe(root)
  })

  it('系列目录下的多个卷共享 seriesPath', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const vol1 = makeComicDir(series, 'Vol1', ['1.webp'])
    const vol2 = makeComicDir(series, 'Vol2', ['2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics).sort()).toEqual([vol1, vol2].sort())
    expect(comics.every(c => c.seriesPath === series)).toBe(true)
  })

  it('根下多个系列各自归属', async () => {
    const root = makeTempRoot()
    const a = makeDir(root, 'SeriesA')
    const b = makeDir(root, 'SeriesB')
    makeComicDir(a, 'Vol1', ['1.webp'])
    makeComicDir(b, 'Vol1', ['2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(comics.find(c => c.folderPath.endsWith('Vol1') && c.seriesPath === a)).toBeTruthy()
    expect(comics.find(c => c.folderPath.endsWith('Vol1') && c.seriesPath === b)).toBeTruthy()
  })

  it('空目录与纯文本目录不入库', async () => {
    const root = makeTempRoot()
    makeDir(root, 'Empty')
    makeComicDir(root, 'OnlyTxt', ['a.txt'])
    expect(await scanWatchedRoot(root)).toHaveLength(0)
  })

  it('嵌套:祖先含图片时各自成书', async () => {
    const root = makeTempRoot()
    const author = makeComicDir(root, 'Author', ['cover.jpg'])
    const series = makeComicDir(author, 'Series', ['01.webp'])
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics).sort()).toEqual([author, series].sort())
    expect(comics.find(c => c.folderPath === series)?.seriesPath).toBe(author)
  })

  it('跳过隐藏文件与隐藏目录', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    writeFileSync(join(comic, '.DS_Store'), 'x')
    const hidden = makeDir(root, '.hidden')
    writeFileSync(join(hidden, '1.webp'), 'x')
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics)).toEqual([comic])
  })

  it('跳过符号链接,避免环', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    symlinkSync(root, join(comic, 'loop'))
    expect(await scanWatchedRoot(root)).toHaveLength(1)
  })

  it('目录不存在或不可读返回空数组不抛错', async () => {
    expect(await scanWatchedRoot('/nonexistent-itsuka-xyz')).toEqual([])
  })
})

describe('scanComicFolder', () => {
  it('只扫描目录直接图片并自然排序', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['10.webp', '2.webp'])
    const nested = makeComicDir(comic, 'Nested', ['1.webp'])
    const result = scanComicFolder(comic)
    expect(result?.folderPath).toBe(comic)
    expect(result?.seriesPath).toBe(comic)
    expect(result?.title).toBe('Comic')
    expect(result?.imagePaths.map(p => p.split('/').pop())).toEqual(['2.webp', '10.webp'])
    expect(result?.imagePaths).not.toContain(join(nested, '1.webp'))
  })

  it('没有直接图片或目录不存在返回 null', () => {
    const root = makeTempRoot()
    expect(scanComicFolder(makeDir(root, 'Empty'))).toBeNull()
    expect(scanComicFolder(join(root, 'missing'))).toBeNull()
  })
})

describe('scanSeriesFolder', () => {
  it('scans direct image folders and pdf/epub files as volumes', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'Series')
    const vol1 = makeComicDir(series, 'Vol 1', ['10.webp', '2.webp'])
    const vol2 = makeComicDir(series, 'Vol 2', ['1.webp'])
    const nested = makeComicDir(vol1, 'Nested', ['1.webp'])
    makeDir(series, 'Empty')
    writeFileSync(join(series, 'ignore.txt'), 'x')
    const pdf = join(series, 'Book 1.pdf')
    const epub = join(series, 'Book 2.epub')
    await writePdf(pdf, [{ width: 100, height: 100 }])
    await writeImageEpub(epub)

    const comics = await scanSeriesFolder(series)
    expect(comics).toHaveLength(4)
    expect(comics.every(comic => comic.seriesPath === series)).toBe(true)
    expect(comics.some(comic => comic.folderPath === nested)).toBe(false)
    expect(comics.some(comic => comic.folderPath.endsWith('Empty'))).toBe(false)

    const image = comics.find(comic => comic.folderPath === vol1)!
    expect(image.kind).toBe('images')
    expect(image.imagePaths.map(path => path.split('/').pop())).toEqual([
      '2.webp',
      '10.webp'
    ])
    const image2 = comics.find(comic => comic.folderPath === vol2)!
    expect(image2.kind).toBe('images')
    expect(image2.pageCount).toBe(1)

    const pdfComic = comics.find(comic => comic.folderPath === pdf)!
    expect(pdfComic.kind).toBe('pdf')
    expect(pdfComic.title).toBe('Book 1')
    expect(pdfComic.pageCount).toBe(1)
    expect(pdfComic.imagePaths[0]).toMatch(/^pdf:/)

    const epubComic = comics.find(comic => comic.folderPath === epub)!
    expect(epubComic.kind).toBe('epub')
    expect(epubComic.title).toBe('Book 2')
    expect(epubComic.pageCount).toBe(1)
    expect(epubComic.imagePaths[0]).toMatch(/^epub:/)
  })

  it('does not treat loose images in the series folder as a volume', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'Series')
    writeFileSync(join(series, 'loose.webp'), 'x')

    expect(await scanSeriesFolder(series)).toEqual([])
  })

  it('returns an empty array for a missing directory', async () => {
    expect(await scanSeriesFolder('/nonexistent-itsuka-series-xyz')).toEqual([])
  })
})

describe('volume metadata', () => {
  it('reads ComicInfo.xml for image folders', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Vol 2016', ['1.webp'])
    writeFileSync(
      join(comic, 'ComicInfo.xml'),
      `<ComicInfo><Year>2018</Year><Writer>Author X</Writer><Genre>Fantasy, Adventure</Genre><Tags>Magic</Tags></ComicInfo>`
    )
    const result = scanComicFolder(comic)!
    expect(result.metadata).toEqual({
      year: 2018,
      author: 'Author X',
      tags: ['Fantasy', 'Adventure', 'Magic']
    })
  })

  it('falls back to the folder year when no structured year exists', () => {
    const root = makeTempRoot()
    const noInfo = makeComicDir(root, 'Vol 2019', ['1.webp'])
    expect(scanComicFolder(noInfo)!.metadata).toEqual({
      year: 2019,
      author: '',
      tags: []
    })

    const partialInfo = makeComicDir(root, 'Vol 2020', ['1.webp'])
    writeFileSync(
      join(partialInfo, 'ComicInfo.xml'),
      '<ComicInfo><Writer>Only Author</Writer></ComicInfo>'
    )
    expect(scanComicFolder(partialInfo)!.metadata).toEqual({
      year: 2020,
      author: 'Only Author',
      tags: []
    })
  })

  it('copies document metadata without exposing the cached object', async () => {
    const root = makeTempRoot()
    const epub = join(root, '第01卷.epub')
    await writeMetadataEpub(epub, {
      author: 'Doc Author',
      year: 2017,
      tags: ['DocTag']
    })

    const first = await scanVolumePath(epub)
    expect(first?.metadata).toEqual({
      year: 2017,
      author: 'Doc Author',
      tags: ['DocTag']
    })

    first!.metadata.tags.push('Mutated')
    first!.metadata.author = 'Changed'

    const second = await scanVolumePath(epub)
    expect(second?.metadata).toEqual({
      year: 2017,
      author: 'Doc Author',
      tags: ['DocTag']
    })
  })

  it('scans document metadata through scanWatchedRoot and rescanDirs', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const epub = join(series, '第01卷.epub')
    await writeMetadataEpub(epub, {
      author: 'Doc Author',
      year: 2015,
      tags: ['DocTag']
    })

    const scanned = await scanWatchedRoot(root)
    expect(scanned).toHaveLength(1)
    expect(scanned[0].metadata).toEqual({
      year: 2015,
      author: 'Doc Author',
      tags: ['DocTag']
    })

    const rescanned = await rescanDirs([epub], [root])
    expect(rescanned).toHaveLength(1)
    expect(rescanned[0].metadata).toEqual({
      year: 2015,
      author: 'Doc Author',
      tags: ['DocTag']
    })
  })
})

describe('scanVolumePath', () => {
  it('scans a document file or an image folder', async () => {
    const root = makeTempRoot()
    const pdf = join(root, 'book.pdf')
    await writePdf(pdf, [{ width: 200, height: 300 }, { width: 100, height: 100 }])
    const doc = await scanVolumePath(pdf)
    expect(doc?.kind).toBe('pdf')
    expect(doc?.pageCount).toBe(2)

    const imageDir = makeComicDir(root, 'Comic', ['1.webp'])
    const image = await scanVolumePath(imageDir)
    expect(image?.kind).toBe('images')
    expect(image?.pageCount).toBe(1)
  })

  it('returns null for unsupported paths', async () => {
    const root = makeTempRoot()
    writeFileSync(join(root, 'a.txt'), 'x')
    expect(await scanVolumePath(join(root, 'a.txt'))).toBeNull()
    expect(await scanVolumePath(join(root, 'missing.pdf'))).toBeNull()
  })
})

describe('rescanDirs', () => {
  it('对目录及祖先链做单层判定并去重', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    const sub = makeComicDir(comic, 'sub', ['2.webp'])
    const deep = join(sub, 'x.webp')
    const results = await rescanDirs([deep], [root])
    expect(pathsOf(results).sort()).toEqual([comic, sub].sort())
    expect(results.find(c => c.folderPath === sub)?.seriesPath).toBe(comic)
  })

  it('系列下的卷重扫时保留系列归属', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const vol = makeComicDir(series, 'Vol1', ['1.webp'])
    const results = await rescanDirs([join(vol, '1.webp')], [root])
    expect(results).toHaveLength(1)
    expect(results[0].folderPath).toBe(vol)
    expect(results[0].seriesPath).toBe(series)
  })

  it('祖先无直接图片则不产出', async () => {
    const root = makeTempRoot()
    const author = makeDir(root, 'Author')
    const series = makeComicDir(author, 'Series', ['1.webp'])
    const results = await rescanDirs([join(series, '1.webp')], [root])
    expect(pathsOf(results)).toEqual([series])
    expect(results[0].seriesPath).toBe(author)
  })

  it('目录已删除则无产出不抛错', async () => {
    const root = makeTempRoot()
    mkdirSync(root, { recursive: true })
    expect(await rescanDirs([join(root, 'gone', 'x.webp')], [root])).toEqual([])
  })

  it('给定监控根时不越界扫描根外的祖先', async () => {
    const parent = makeTempRoot()
    const root = makeDir(parent, 'Comics')
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    writeFileSync(join(parent, 'stray.webp'), 'x')
    const results = await rescanDirs([join(comic, '1.webp')], [root])
    expect(pathsOf(results)).toEqual([comic])
    expect(results[0].seriesPath).toBe(root)
  })

  it('监控根本身含图片时 seriesPath 为根本身', async () => {
    const root = makeTempRoot()
    writeFileSync(join(root, '1.webp'), 'x')
    const results = await rescanDirs([root], [root])
    expect(results).toHaveLength(1)
    expect(results[0].seriesPath).toBe(root)
  })
})
