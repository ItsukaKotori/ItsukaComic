import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { clearDocumentScanCache, inspectDocument } from '../src/main/documentScanner'
import { clearEpubPackageCache } from '../src/main/epubPackage'
import { clearPdfDocumentCache } from '../src/main/pdfDocument'
import { epubCoverRef, epubPageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'
import { containerXml, opfXml, writeEpub } from './helpers/epub'

afterEach(() => {
  clearDocumentScanCache()
  clearEpubPackageCache()
  clearPdfDocumentCache()
})

async function png(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 12, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

async function imageEpub(options: {
  spine: string[]
  pages: Record<string, string | Buffer>
  layout?: 'pre-paginated' | 'reflowable'
  cover?: string
  encryption?: string
}): Promise<string> {
  const file = join(makeTempRoot(), 'book.epub')
  const image = await png()
  const entries: Record<string, string | Buffer> = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opfXml({
      spine: options.spine,
      cover: options.cover,
      layout: options.layout,
      title: 'Test Book'
    }),
    'OEBPS/images/1.png': image,
    'OEBPS/images/2.png': image,
    'OEBPS/cover.jpg': image,
    ...options.pages
  }
  if (options.encryption) {
    entries['META-INF/encryption.xml'] = options.encryption
  }
  await writeEpub(file, entries)
  return file
}

describe('inspectDocument PDF', () => {
  it('returns page refs and the first page as cover', async () => {
    const file = join(makeTempRoot(), 'three.pdf')
    await writePdf(file, [
      { width: 200, height: 300 },
      { width: 200, height: 300 },
      { width: 200, height: 300 }
    ])
    const scan = await inspectDocument(file)
    expect(scan.kind).toBe('pdf')
    expect(scan.pageCount).toBe(3)
    expect(scan.pageRefs).toEqual([0, 1, 2].map(page => pdfPageRef(file, page)))
    expect(scan.coverPath).toBe(pdfPageRef(file, 0))
    expect(scan.epubMode).toBeNull()
    expect(scan.issue).toBeNull()
  })

  it('marks a corrupt pdf as invalid', async () => {
    const file = join(makeTempRoot(), 'broken.pdf')
    writeFileSync(file, 'not a pdf')
    const scan = await inspectDocument(file)
    expect(scan.kind).toBe('pdf')
    expect(scan.pageCount).toBe(0)
    expect(scan.pageRefs).toEqual([])
    expect(scan.issue).toBe('pdf-invalid')
  })
})

describe('inspectDocument EPUB', () => {
  it('detects image pages and skips text-only front/back matter', async () => {
    const file = await imageEpub({
      spine: ['title.xhtml', 'p1.xhtml', 'p2.xhtml', 'colophon.xhtml'],
      cover: 'cover.jpg',
      pages: {
        'OEBPS/title.xhtml': '<html><body><h1>Title</h1></body></html>',
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
        'OEBPS/p2.xhtml': '<html><body><img src="images/2.png"/></body></html>',
        'OEBPS/colophon.xhtml': '<html><body><p>版权页</p></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.kind).toBe('epub')
    expect(scan.epubMode).toBe('images')
    expect(scan.pageCount).toBe(2)
    expect(scan.pageRefs).toEqual([epubPageRef(file, 1), epubPageRef(file, 2)])
    expect(scan.coverPath).toBe(epubCoverRef(file))
    expect(scan.issue).toBeNull()
  })

  it('detects reflowable text', async () => {
    const file = await imageEpub({
      spine: ['ch1.xhtml', 'ch2.xhtml'],
      layout: 'reflowable',
      pages: {
        'OEBPS/ch1.xhtml': '<html><body><p>第一章</p></body></html>',
        'OEBPS/ch2.xhtml': '<html><body><p>第二章</p></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('reflowable')
    expect(scan.pageCount).toBe(2)
    expect(scan.pageRefs).toEqual([])
    expect(scan.issue).toBeNull()
  })

  it('detects fixed layout with interior text', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml', 'text.xhtml', 'p2.xhtml'],
      layout: 'pre-paginated',
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>',
        'OEBPS/text.xhtml': '<html><body><p>中间的文字页</p></body></html>',
        'OEBPS/p2.xhtml': '<html><body><img src="images/2.png"/></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('fixed')
    expect(scan.pageCount).toBe(3)
    expect(scan.pageRefs).toEqual([])
    expect(scan.issue).toBeNull()
  })

  it('does not treat font obfuscation as DRM', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      },
      encryption: `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <EncryptedData>
          <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
          <CipherData><CipherReference URI="OEBPS/images/1.png"/></CipherData>
        </EncryptedData>
      </encryption>`
    })
    const scan = await inspectDocument(file)
    expect(scan.issue).toBeNull()
    expect(scan.epubMode).toBe('images')
  })

  it('marks content encryption as DRM', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      },
      encryption: `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <EncryptedData>
          <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
          <CipherData><CipherReference URI="OEBPS/p1.xhtml"/></CipherData>
        </EncryptedData>
      </encryption>`
    })
    const scan = await inspectDocument(file)
    expect(scan.issue).toBe('epub-drm')
    expect(scan.pageRefs).toEqual([])
  })

  it('marks empty spines and broken zips', async () => {
    const empty = await imageEpub({ spine: [], pages: {} })
    expect((await inspectDocument(empty)).issue).toBe('epub-empty')

    const broken = join(makeTempRoot(), 'broken.epub')
    writeFileSync(broken, 'not a zip')
    expect((await inspectDocument(broken)).issue).toBe('epub-invalid')
  })

  it('caches scans until cleared', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml': '<html><body><img src="images/1.png"/></body></html>'
      }
    })
    const first = await inspectDocument(file)
    const second = await inspectDocument(file)
    expect(second).toBe(first)
    clearDocumentScanCache()
    const third = await inspectDocument(file)
    expect(third).not.toBe(first)
    expect(third.pageCount).toBe(1)
  })
})

describe('inspectDocument EPUB classification guards', () => {
  it('does not reduce a cover plus text chapters to a one-page comic', async () => {
    const file = await imageEpub({
      spine: ['cover.xhtml', 'ch1.xhtml', 'ch2.xhtml'],
      cover: 'cover.jpg',
      pages: {
        'OEBPS/cover.xhtml':
          '<html><body><img src="images/1.png"/></body></html>',
        'OEBPS/ch1.xhtml': `<html><body><p>${'长文本'.repeat(80)}</p></body></html>`,
        'OEBPS/ch2.xhtml': `<html><body><p>${'更多文字'.repeat(80)}</p></body></html>`
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('reflowable')
    expect(scan.pageCount).toBe(3)
    expect(scan.pageRefs).toEqual([])
  })

  it('ignores titles in head when deciding image pages', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml', 'p2.xhtml'],
      pages: {
        'OEBPS/p1.xhtml':
          '<html><head><title>这是一个很长很长的标题，不应该被当成正文文字</title></head><body><img src="images/1.png"/></body></html>',
        'OEBPS/p2.xhtml':
          '<html><body><img src="images/2.png"/></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('images')
    expect(scan.pageCount).toBe(2)
  })

  it('detects css background-image pages', async () => {
    const file = await imageEpub({
      spine: ['p1.xhtml'],
      pages: {
        'OEBPS/p1.xhtml':
          '<html><body><div style="width:600px;height:900px;background-image:url(images/1.png)"></div></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('images')
    expect(scan.pageCount).toBe(1)
  })

  it('uses fixed layout when a title page sits inside the image range', async () => {
    const file = await imageEpub({
      spine: ['cover.xhtml', 'title.xhtml', 'p1.xhtml'],
      layout: 'pre-paginated',
      cover: 'cover.jpg',
      pages: {
        'OEBPS/cover.xhtml':
          '<html><body><img src="images/1.png"/></body></html>',
        'OEBPS/title.xhtml': `<html><body><p>${'标题页文字'.repeat(20)}</p></body></html>`,
        'OEBPS/p1.xhtml':
          '<html><body><img src="images/2.png"/></body></html>'
      }
    })
    const scan = await inspectDocument(file)
    expect(scan.epubMode).toBe('fixed')
    expect(scan.pageRefs).toEqual([])
  })
})
