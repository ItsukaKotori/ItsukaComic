import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { clearAssetCache, configureAssetCache } from '../src/main/assetCache'
import {
  MAX_DOCUMENT_HEIGHT,
  clearPdfDocumentCache,
  getPdfPageSize
} from '../src/main/pdfDocument'
import { renderPdfPage } from '../src/main/pdfRenderer'
import { makeTempRoot } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'

beforeEach(() => {
  configureAssetCache(join(makeTempRoot(), 'cache'))
})

afterEach(() => {
  clearAssetCache()
  clearPdfDocumentCache()
})

describe('pdfRenderer', { timeout: 20000 }, () => {
  it('renders pages to webp with the requested size', async () => {
    const file = join(makeTempRoot(), 'two.pdf')
    await writePdf(file, [
      { width: 200, height: 300 },
      { width: 300, height: 200 }
    ])
    const first = await renderPdfPage(file, 0)
    const second = await renderPdfPage(file, 1)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()

    const meta = await sharp(first!.filePath).metadata()
    expect(meta.format).toBe('webp')
    expect(first!.width).toBe(meta.width)
    expect(first!.height).toBe(meta.height)
    expect(await getPdfPageSize(file, 0)).toEqual({
      width: first!.width,
      height: first!.height
    })

    const stats = await sharp(first!.filePath).stats()
    expect(stats.channels[0].mean).toBeGreaterThan(0)
    expect(stats.channels[0].mean).toBeLessThan(250)
  })

  it('caps very tall pages and keeps the ratio', async () => {
    const file = join(makeTempRoot(), 'tall.pdf')
    await writePdf(file, [{ width: 300, height: 9000 }])
    const rendered = await renderPdfPage(file, 0)
    expect(rendered).not.toBeNull()
    expect(rendered!.height).toBeLessThanOrEqual(MAX_DOCUMENT_HEIGHT)
    expect(rendered!.width / rendered!.height).toBeCloseTo(300 / 9000, 3)
  })

  it('renders a page whose capped height rounds to 16384', async () => {
    const file = join(makeTempRoot(), 'rounding.pdf')
    await writePdf(file, [{ width: 100, height: 1580 }])
    const rendered = await renderPdfPage(file, 0)
    expect(rendered).not.toBeNull()
    expect(rendered!.height).toBeLessThanOrEqual(MAX_DOCUMENT_HEIGHT)
  })

  it('returns null for out-of-range pages and invalid files', async () => {
    const file = join(makeTempRoot(), 'one.pdf')
    await writePdf(file, [{ width: 200, height: 300 }])
    expect(await renderPdfPage(file, 9)).toBeNull()

    const broken = join(makeTempRoot(), 'broken.pdf')
    writeFileSync(broken, 'not a pdf')
    expect(await renderPdfPage(broken, 0)).toBeNull()
  })

  it('reuses the cached file on a second render', async () => {
    const file = join(makeTempRoot(), 'cache.pdf')
    await writePdf(file, [{ width: 100, height: 200 }])
    const first = await renderPdfPage(file, 0)
    const second = await renderPdfPage(file, 0)
    expect(second!.filePath).toBe(first!.filePath)
  })
})
