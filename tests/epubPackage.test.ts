import { describe, it, expect, afterEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import {
  clearEpubPackageCache,
  extractImageHrefs,
  readEpubEntries,
  readEpubEntry,
  readEpubPackage,
  resolveEpubPath,
  visibleText
} from '../src/main/epubPackage'
import { makeTempRoot } from './helpers/fixtures'
import {
  containerXml,
  imagePage,
  opfXml,
  writeEpub,
  type EpubEntries
} from './helpers/epub'

async function png(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 12, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

async function makeEpub(
  patch: Partial<EpubEntries> = {},
  opf = opfXml({
    spine: ['page1.xhtml', 'page2.xhtml'],
    cover: 'cover.jpg',
    layout: 'pre-paginated',
    direction: 'rtl',
    extraManifest: `    <item id="img1" href="images/1.png" media-type="image/png"/>
    <item id="img2" href="images/2.png" media-type="image/png"/>`
  })
): Promise<string> {
  const file = join(makeTempRoot(), 'book.epub')
  const image = await png()
  await writeEpub(file, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opf,
    'OEBPS/page1.xhtml': imagePage('images/1.png'),
    'OEBPS/page2.xhtml': imagePage('images/2.png'),
    'OEBPS/images/1.png': image,
    'OEBPS/images/2.png': image,
    'OEBPS/cover.jpg': image,
    ...patch
  })
  return file
}

afterEach(() => {
  clearEpubPackageCache()
})

describe('readEpubPackage', () => {
  it('parses opf, manifest, spine, cover, layout and direction', async () => {
    const file = await makeEpub()
    const pkg = await readEpubPackage(file)
    expect(pkg.opfPath).toBe('OEBPS/content.opf')
    expect(pkg.opfDir).toBe('OEBPS')
    expect(pkg.spine).toHaveLength(2)
    expect(pkg.spine.map(item => item.item.href)).toEqual([
      'page1.xhtml',
      'page2.xhtml'
    ])
    expect(pkg.manifest.map(item => item.path)).toContain('OEBPS/images/1.png')
    expect(pkg.coverPath).toBe('OEBPS/cover.jpg')
    expect(pkg.layout).toBe('pre-paginated')
    expect(pkg.direction).toBe('rtl')
    expect(pkg.contentEncrypted).toBe(false)
  })

  it('reads an entry and returns null for missing entries', async () => {
    const file = await makeEpub()
    const entry = await readEpubEntry(file, 'OEBPS/page1.xhtml')
    expect(entry?.toString()).toContain('images/1.png')
    expect(await readEpubEntry(file, 'OEBPS/nope.xhtml')).toBeNull()
  })

  it('reads multiple entries in one pass and reports missing ones', async () => {
    const file = await makeEpub()
    const entries = await readEpubEntries(file, [
      'OEBPS/page1.xhtml',
      'OEBPS/nope.xhtml'
    ])
    expect(entries.get('OEBPS/page1.xhtml')?.toString()).toContain('images/1.png')
    expect(entries.get('OEBPS/nope.xhtml')).toBeNull()
  })

  it('caches packages until cleared', async () => {
    const file = await makeEpub()
    const first = await readEpubPackage(file)
    const second = await readEpubPackage(file)
    expect(second).toBe(first)
    clearEpubPackageCache()
    const third = await readEpubPackage(file)
    expect(third).not.toBe(first)
    expect(third.spine).toHaveLength(2)
  })

  it('throws when container or opf is missing', async () => {
    const noContainer = join(makeTempRoot(), 'no-container.epub')
    await writeEpub(noContainer, { mimetype: 'application/epub+zip' })
    await expect(readEpubPackage(noContainer)).rejects.toThrow()

    const noOpf = join(makeTempRoot(), 'no-opf.epub')
    await writeEpub(noOpf, {
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': containerXml()
    })
    await expect(readEpubPackage(noOpf)).rejects.toThrow()
  })
})

describe('encryption', () => {
  it('allows IDPF and Adobe font obfuscation', async () => {
    const file = await makeEpub({
      'META-INF/encryption.xml': `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <CipherData><CipherReference URI="OEBPS/fonts/a.otf"/></CipherData>
  </EncryptedData>
  <EncryptedData>
    <EncryptionMethod Algorithm="http://ns.adobe.com/pdf/enc#RC"/>
    <CipherData><CipherReference URI="OEBPS/fonts/b.otf"/></CipherData>
  </EncryptedData>
</encryption>`
    })
    const pkg = await readEpubPackage(file)
    expect(pkg.contentEncrypted).toBe(false)
  })

  it('marks encrypted content as DRM', async () => {
    const file = await makeEpub({
      'META-INF/encryption.xml': `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
    <CipherData><CipherReference URI="OEBPS/page1.xhtml"/></CipherData>
  </EncryptedData>
</encryption>`
    })
    const pkg = await readEpubPackage(file)
    expect(pkg.contentEncrypted).toBe(true)
  })
})

describe('path helpers', () => {
  it('resolves relative hrefs and rejects escapes', () => {
    expect(resolveEpubPath('OEBPS', '../Images/a.jpg')).toBe('Images/a.jpg')
    expect(resolveEpubPath('OEBPS', 'page1.xhtml')).toBe('OEBPS/page1.xhtml')
    expect(resolveEpubPath('', 'OEBPS/page1.xhtml')).toBe('OEBPS/page1.xhtml')
    expect(resolveEpubPath('OEBPS', '../../etc/passwd')).toBe('')
    expect(resolveEpubPath('OEBPS', '/OEBPS/page1.xhtml')).toBe('OEBPS/page1.xhtml')
  })

  it('extracts image hrefs from img and image tags', () => {
    expect(
      extractImageHrefs(
        '<div><img src="a.jpg"/><image href="b.svg"/><image xlink:href="c.png"/></div>'
      )
    ).toEqual(['a.jpg', 'b.svg', 'c.png'])
    expect(
      extractImageHrefs(
        '<div style="background-image:url(\'images/bg.jpg\')"></div><style>.x{background:url(images/2.png)}</style>'
      )
    ).toEqual(['images/bg.jpg', 'images/2.png'])
  })

  it('strips markup, scripts and entities for visible text', () => {
    expect(
      visibleText(
        '<html><head><style>.x{}</style><title>标题不算正文</title></head><body><p>Hello &amp; 世界</p><script>x()</script></body></html>'
      )
    ).toBe('Hello & 世界')
  })
})
