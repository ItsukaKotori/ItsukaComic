import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { clearAssetCache, configureAssetCache } from '../src/main/assetCache'
import { clearEpubPackageCache } from '../src/main/epubPackage'
import { clearPdfDocumentCache } from '../src/main/pdfDocument'
import { getAssetSize, getAssetSlice, resolveAsset } from '../src/main/pageSource'
import { epubCoverRef, epubPageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'
import { containerXml, opfXml, writeEpub } from './helpers/epub'
import { MAX_TILE_HEIGHT } from '@shared/tiles'

beforeEach(() => {
  configureAssetCache(join(makeTempRoot(), 'cache'))
})

afterEach(() => {
  clearAssetCache()
  clearPdfDocumentCache()
  clearEpubPackageCache()
})

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

async function makeEpub(pageImage?: Buffer): Promise<string> {
  const file = join(makeTempRoot(), 'book.epub')
  const image = pageImage ?? (await png(8, 12))
  await writeEpub(file, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opfXml({
      spine: ['p1.xhtml', 'p2.xhtml'],
      cover: 'cover.jpg'
    }),
    'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
    'OEBPS/p2.xhtml': '<html><body><img src="images/2.png"/></body></html>',
    'OEBPS/images/1.png': image,
    'OEBPS/images/2.png': image,
    'OEBPS/cover.jpg': await png(1000, 1500)
  })
  return file
}

describe('pageSource', { timeout: 20000 }, () => {
  it('reads image sizes and pdf sizes', async () => {
    const root = makeTempRoot()
    const image = join(root, 'a.png')
    await sharp({
      create: { width: 12, height: 34, channels: 3, background: '#9F4F48' }
    })
      .png()
      .toFile(image)
    expect(await getAssetSize(image)).toEqual({ width: 12, height: 34 })

    const pdf = join(root, 'book.pdf')
    await writePdf(pdf, [{ width: 200, height: 300 }])
    const ref = pdfPageRef(pdf, 0)
    expect(await getAssetSize(ref)).toEqual({ width: 1600, height: 2400 })
    const resolved = await resolveAsset(ref)
    expect(resolved).not.toBeNull()
    expect((await sharp(resolved!.filePath).metadata()).format).toBe('webp')
  })

  it('resolves and caches epub pages and covers', async () => {
    const file = await makeEpub()
    const ref = epubPageRef(file, 0)
    expect(await getAssetSize(ref)).toEqual({ width: 8, height: 12 })
    const first = await resolveAsset(ref)
    const second = await resolveAsset(ref)
    expect(first).not.toBeNull()
    expect(second!.filePath).toBe(first!.filePath)
    expect((await sharp(first!.filePath).metadata()).format).toBe('webp')

    const cover = await resolveAsset(epubCoverRef(file), { width: 480 })
    expect(cover).not.toBeNull()
    expect(cover!.width).toBe(480)
    expect(cover!.height).toBe(720)
  })

  it('slices tall pdf and epub pages', async () => {
    const root = makeTempRoot()
    const pdf = join(root, 'tall.pdf')
    await writePdf(pdf, [{ width: 300, height: 9000 }])
    const pdfSlice = await getAssetSlice(pdfPageRef(pdf, 0), 0)
    expect(pdfSlice?.contentType).toBe('image/webp')
    expect((await sharp(pdfSlice!.data).metadata()).height).toBe(MAX_TILE_HEIGHT)

    const coverSlice = await getAssetSlice(pdfPageRef(pdf, 0), 0, 480)
    expect((await sharp(coverSlice!.data).metadata()).width).toBe(480)

    const epub = await makeEpub(await png(300, 18000))
    const epubSlice = await getAssetSlice(epubPageRef(epub, 0), 0)
    expect(epubSlice?.contentType).toBe('image/webp')
    expect((await sharp(epubSlice!.data).metadata()).height).toBe(MAX_TILE_HEIGHT)
  })

  it('returns null for unknown refs, missing files and bad tiles', async () => {
    expect(await getAssetSize('/no/such/image.png')).toBeNull()
    expect(await resolveAsset('pdf:%zz#0')).toBeNull()
    expect(await getAssetSlice(pdfPageRef('/no/such.pdf', 0), 0)).toBeNull()

    const root = makeTempRoot()
    const pdf = join(root, 'one.pdf')
    await writePdf(pdf, [{ width: 100, height: 100 }])
    expect(await getAssetSlice(pdfPageRef(pdf, 0), 9)).toBeNull()
  })
})
