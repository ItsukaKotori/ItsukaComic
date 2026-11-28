import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { clearEpubPackageCache } from '../src/main/epubPackage'
import { extractEpubCover, extractEpubPage } from '../src/main/epubReader'
import { makeTempRoot } from './helpers/fixtures'
import { containerXml, opfXml, writeEpub } from './helpers/epub'

afterEach(() => {
  clearEpubPackageCache()
})

async function png(width = 8, height = 12): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

async function makeBook(options: {
  spine: string[]
  cover?: string
  pages: Record<string, string | Buffer>
  coverImage?: Buffer
}): Promise<string> {
  const file = join(makeTempRoot(), 'book.epub')
  await writeEpub(file, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opfXml({
      spine: options.spine,
      cover: options.cover,
      title: 'Test Book'
    }),
    'OEBPS/images/1.png': await png(),
    'OEBPS/images/2.png': await png(),
    'OEBPS/cover.jpg': options.coverImage ?? (await png(1000, 1500)),
    ...options.pages
  })
  return file
}

describe('extractEpubPage', () => {
  it('extracts image pages as webp', async () => {
    const file = await makeBook({
      spine: ['p1.xhtml', 'p2.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
        'OEBPS/p2.xhtml': '<html><body><img src="images/2.png"/></body></html>'
      }
    })
    const first = await extractEpubPage(file, 0)
    const second = await extractEpubPage(file, 1)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect((await sharp(first!.data).metadata()).format).toBe('webp')
    expect(first).toMatchObject({ width: 8, height: 12 })
    expect(second).toMatchObject({ width: 8, height: 12 })
  })

  it('rasterizes svg pages', async () => {
    const file = await makeBook({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/page.svg"/></body></html>',
        'OEBPS/images/page.svg':
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"><rect width="10" height="20" fill="#9F4F48"/></svg>'
      }
    })
    const page = await extractEpubPage(file, 0)
    expect(page).not.toBeNull()
    expect((await sharp(page!.data).metadata()).format).toBe('webp')
    expect(page!.width).toBe(10)
    expect(page!.height).toBe(20)
  })

  it('returns null for out-of-range, missing and broken books', async () => {
    const file = await makeBook({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      }
    })
    expect(await extractEpubPage(file, 9)).toBeNull()

    const missing = await makeBook({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/nope.png"/></body></html>'
      }
    })
    expect(await extractEpubPage(missing, 0)).toBeNull()

    const broken = join(makeTempRoot(), 'broken.epub')
    writeFileSync(broken, 'not a zip')
    expect(await extractEpubPage(broken, 0)).toBeNull()
  })
})

describe('extractEpubCover', () => {
  it('extracts a 480px webp cover', async () => {
    const file = await makeBook({
      spine: ['p1.xhtml'],
      cover: 'cover.jpg',
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      }
    })
    const cover = await extractEpubCover(file)
    expect(cover).not.toBeNull()
    expect(cover!.width).toBe(480)
    expect(cover!.height).toBe(720)
    expect((await sharp(cover!.data).metadata()).format).toBe('webp')
  })

  it('caps very tall covers before webp encoding', async () => {
    const file = await makeBook({
      spine: ['p1.xhtml'],
      cover: 'cover.jpg',
      coverImage: await png(320, 18000),
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      }
    })
    const cover = await extractEpubCover(file)
    expect(cover).not.toBeNull()
    expect(cover!.width).toBeLessThanOrEqual(480)
    expect(cover!.height).toBeLessThanOrEqual(16383)
    expect(cover!.width / cover!.height).toBeCloseTo(320 / 18000, 3)
    expect((await sharp(cover!.data).metadata()).format).toBe('webp')
  })

  it('returns null when there is no cover or the zip is broken', async () => {
    const noCover = await makeBook({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      }
    })
    expect(await extractEpubCover(noCover)).toBeNull()

    const broken = join(makeTempRoot(), 'broken.epub')
    writeFileSync(broken, 'not a zip')
    expect(await extractEpubCover(broken)).toBeNull()
  })
})
