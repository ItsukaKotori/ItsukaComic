import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import {
  clearPdfDocumentCache,
  getPdfPageCount,
  getPdfPageSize,
  MAX_DOCUMENT_HEIGHT,
  withPdfTimeout
} from '../src/main/pdfDocument'
import { makeTempRoot } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'

afterEach(() => {
  clearPdfDocumentCache()
})

describe('pdfDocument', () => {
  it('reads the page count', async () => {
    const file = join(makeTempRoot(), 'two.pdf')
    await writePdf(file, [
      { width: 200, height: 300 },
      { width: 300, height: 400 }
    ])
    expect(await getPdfPageCount(file)).toBe(2)
  })

  it('computes scaled page sizes without rasterizing', async () => {
    const file = join(makeTempRoot(), 'size.pdf')
    await writePdf(file, [{ width: 200, height: 300 }])
    expect(await getPdfPageSize(file, 0, 1000)).toEqual({
      width: 1000,
      height: 1500
    })
  })

  it('caps very tall pages and keeps the ratio', async () => {
    const file = join(makeTempRoot(), 'tall.pdf')
    await writePdf(file, [{ width: 300, height: 9000 }])
    const size = await getPdfPageSize(file, 0)
    expect(size).not.toBeNull()
    expect(size!.height).toBeLessThanOrEqual(MAX_DOCUMENT_HEIGHT)
    expect(size!.height).toBe(MAX_DOCUMENT_HEIGHT)
    expect(size!.width / size!.height).toBeCloseTo(300 / 9000, 3)
  })

  it('returns null for out-of-range pages and invalid files', async () => {
    const file = join(makeTempRoot(), 'one.pdf')
    await writePdf(file, [{ width: 200, height: 300 }])
    expect(await getPdfPageSize(file, 9)).toBeNull()

    const broken = join(makeTempRoot(), 'broken.pdf')
    writeFileSync(broken, 'not a pdf')
    expect(await getPdfPageCount(broken)).toBeNull()
    expect(await getPdfPageSize(broken, 0)).toBeNull()
  })

  it('can be cleared and reopened', async () => {
    const file = join(makeTempRoot(), 'cache.pdf')
    await writePdf(file, [{ width: 100, height: 200 }])
    expect(await getPdfPageCount(file)).toBe(1)
    clearPdfDocumentCache()
    expect(await getPdfPageCount(file)).toBe(1)
  })
})


describe('withPdfTimeout', () => {
  it('rejects a promise that never settles', async () => {
    await expect(
      withPdfTimeout(new Promise(() => {}), 5)
    ).rejects.toThrow('pdf-timeout')
  })

  it('passes through a resolved value', async () => {
    await expect(withPdfTimeout(Promise.resolve(42), 100)).resolves.toBe(42)
  })
})
