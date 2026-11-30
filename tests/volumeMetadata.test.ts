import { afterEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { PDFDocument } from 'pdf-lib'
import {
  applyFolderYear,
  emptyVolumeMetadata,
  mergeVolumeMetadata,
  metadataFromEpubPackage,
  normalizeVolumeMetadata,
  parseFolderYear,
  readComicInfoMetadata,
  splitTagList,
  type VolumeMetadata
} from '../src/main/volumeMetadata'
import { clearDocumentScanCache, inspectDocument } from '../src/main/documentScanner'
import { clearEpubPackageCache, readEpubPackage } from '../src/main/epubPackage'
import {
  clearPdfDocumentCache,
  metadataFromPdfInfo,
  readPdfMetadata
} from '../src/main/pdfDocument'
import { makeTempRoot } from './helpers/fixtures'
import { containerXml, writeEpub } from './helpers/epub'

afterEach(() => {
  clearDocumentScanCache()
  clearEpubPackageCache()
  clearPdfDocumentCache()
})

function comicInfo(xml: string): string {
  const dir = makeTempRoot()
  writeFileSync(join(dir, 'ComicInfo.xml'), xml)
  return dir
}

describe('readComicInfoMetadata', () => {
  it('reads Writer, Year, Genre and Tags', () => {
    const dir = comicInfo(`<?xml version="1.0" encoding="utf-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Writer>  Jane   Doe </Writer>
  <Year>2018</Year>
  <Genre>Fantasy, Adventure; Drama</Genre>
  <Tags>Magic; Demons, magic</Tags>
</ComicInfo>`)

    expect(readComicInfoMetadata(dir)).toEqual({
      year: 2018,
      author: 'Jane Doe',
      tags: ['Fantasy', 'Adventure', 'Drama', 'Magic', 'Demons']
    })
  })

  it('finds ComicInfo.xml regardless of filename case', () => {
    const dir = makeTempRoot()
    writeFileSync(
      join(dir, 'comicinfo.XML'),
      '<ComicInfo><Year>2020</Year></ComicInfo>'
    )
    expect(readComicInfoMetadata(dir)).toEqual({
      year: 2020,
      author: '',
      tags: []
    })
  })

  it('returns null for malformed XML', () => {
    const dir = comicInfo('<ComicInfo><Writer>Broken</Writer>')
    expect(readComicInfoMetadata(dir)).toBeNull()
  })

  it('returns null for a missing file or directory', () => {
    expect(readComicInfoMetadata(makeTempRoot())).toBeNull()
    expect(readComicInfoMetadata(join(makeTempRoot(), 'missing'))).toBeNull()
  })

  it('treats empty values as empty metadata', () => {
    const dir = comicInfo('<ComicInfo><Writer> </Writer><Year></Year></ComicInfo>')
    expect(readComicInfoMetadata(dir)).toEqual(emptyVolumeMetadata())
    expect(readComicInfoMetadata(comicInfo('<ComicInfo/>'))).toEqual(
      emptyVolumeMetadata()
    )
  })
})

describe('parseFolderYear', () => {
  it('extracts the first 19xx/20xx year', () => {
    expect(parseFolderYear('Series (2018)')).toBe(2018)
    expect(parseFolderYear('漫画 2021')).toBe(2021)
    expect(parseFolderYear('1999')).toBe(1999)
    expect(parseFolderYear('Vol. 1 2001-2018')).toBe(2001)
  })

  it('ignores names without an in-range year', () => {
    expect(parseFolderYear('Series')).toBeNull()
    expect(parseFolderYear('Series 1899')).toBeNull()
    expect(parseFolderYear('Series 2100')).toBeNull()
    expect(parseFolderYear('Series 2101')).toBeNull()
  })
})

describe('normalizeVolumeMetadata', () => {
  it('normalizes tags and deduplicates case-insensitively', () => {
    expect(
      normalizeVolumeMetadata({
        year: 2018,
        author: '  Jane    Doe  ',
        tags: [
          '  Fantasy  ',
          'fantasy',
          'FANTASY',
          '[Adventure]',
          'A   B',
          '!!!',
          '  ',
          'Magic.'
        ]
      })
    ).toEqual({
      year: 2018,
      author: 'Jane Doe',
      tags: ['Fantasy', 'Adventure', 'A B', 'Magic']
    })
  })

  it('caps tag length at 32 characters and volume tags at 30', () => {
    const tags = [
      ...Array.from({ length: 35 }, (_, index) => `tag ${index}`),
      'x'.repeat(40)
    ]
    const metadata = normalizeVolumeMetadata({ tags })
    expect(metadata.tags).toHaveLength(30)
    expect(metadata.tags[0]).toBe('tag 0')
    expect(metadata.tags[29]).toBe('tag 29')
    expect(metadata.tags.every(tag => tag.length <= 32)).toBe(true)

    expect(normalizeVolumeMetadata({ tags: ['x'.repeat(40)] }).tags).toEqual([
      'x'.repeat(32)
    ])
  })

  it('caps the author at 120 characters', () => {
    expect(
      normalizeVolumeMetadata({ author: 'a'.repeat(130) }).author
    ).toHaveLength(120)
  })

  it('accepts years in 1900-2100 only', () => {
    expect(normalizeVolumeMetadata({ year: 1899 }).year).toBeNull()
    expect(normalizeVolumeMetadata({ year: 1900 }).year).toBe(1900)
    expect(normalizeVolumeMetadata({ year: 2100 }).year).toBe(2100)
    expect(normalizeVolumeMetadata({ year: 2101 }).year).toBeNull()
    expect(normalizeVolumeMetadata({ year: '2018-05-01' }).year).toBe(2018)
  })

  it('returns empty metadata for empty input', () => {
    expect(normalizeVolumeMetadata({})).toEqual(emptyVolumeMetadata())
    expect(normalizeVolumeMetadata()).toEqual(emptyVolumeMetadata())
  })

  it('splits comma and semicolon tag lists', () => {
    expect(splitTagList('a, b; c，d；e')).toEqual([
      'a',
      ' b',
      ' c',
      'd',
      'e'
    ])
  })
})

describe('metadata merge helpers', () => {
  it('prefers structured values and falls back per field', () => {
    expect(
      mergeVolumeMetadata(
        { year: 2018, author: 'Primary', tags: ['Fantasy'] },
        { year: 2020, author: 'Fallback', tags: ['fantasy', 'Adventure'] }
      )
    ).toEqual({
      year: 2018,
      author: 'Primary',
      tags: ['Fantasy', 'Adventure']
    })

    expect(
      mergeVolumeMetadata(
        { year: null, author: '', tags: [] },
        { year: 2020, author: 'Fallback', tags: ['Adventure'] }
      )
    ).toEqual({ year: 2020, author: 'Fallback', tags: ['Adventure'] })
  })

  it('uses the folder year only when no structured year exists', () => {
    expect(
      applyFolderYear({ year: null, author: '', tags: [] }, 'Series (2018)')
    ).toEqual({ year: 2018, author: '', tags: [] })
    expect(
      applyFolderYear({ year: 2019, author: '', tags: [] }, 'Series (2018)')
    ).toEqual({ year: 2019, author: '', tags: [] })
  })
})

function epubOpf(options: {
  creators?: string[]
  dates?: string[]
  subjects?: string[]
  spine?: string[]
}): string {
  const spine = options.spine ?? ['p1.xhtml']
  const items = spine
    .map(
      (href, index) =>
        `<item id="p${index + 1}" href="${href}" media-type="application/xhtml+xml"/>`
    )
    .join('')
  const itemrefs = spine
    .map((_, index) => `<itemref idref="p${index + 1}"/>`)
    .join('')
  const creators = (options.creators ?? [])
    .map(value => `<dc:creator>${value}</dc:creator>`)
    .join('')
  const dates = (options.dates ?? [])
    .map(value => `<dc:date>${value}</dc:date>`)
    .join('')
  const subjects = (options.subjects ?? [])
    .map(value => `<dc:subject>${value}</dc:subject>`)
    .join('')
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Test Book</dc:title>
    ${creators}${dates}${subjects}
  </metadata>
  <manifest>${items}</manifest>
  <spine>${itemrefs}</spine>
</package>`
}

async function makeEpub(opf: string): Promise<string> {
  const file = join(makeTempRoot(), 'book.epub')
  await writeEpub(file, {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml(),
    'OEBPS/content.opf': opf,
    'OEBPS/p1.xhtml': '<html><body><p>Hello</p></body></html>'
  })
  return file
}

describe('EPUB metadata', () => {
  it('reads dc:creator, dc:date and every dc:subject into the package', async () => {
    const file = await makeEpub(
      epubOpf({
        creators: ['  Ada   Lovelace ', 'Second Author'],
        dates: ['2019-05-01T00:00:00Z'],
        subjects: ['奇幻', '冒险']
      })
    )
    const pkg = await readEpubPackage(file)
    expect(pkg.author).toBe('Ada Lovelace')
    expect(pkg.year).toBe(2019)
    expect(pkg.tags).toEqual(['奇幻', '冒险'])
    expect(metadataFromEpubPackage(pkg)).toEqual({
      year: 2019,
      author: 'Ada Lovelace',
      tags: ['奇幻', '冒险']
    })
  })

  it('returns empty metadata when the OPF has none', async () => {
    const pkg = await readEpubPackage(await makeEpub(epubOpf({})))
    expect(pkg.author).toBe('')
    expect(pkg.year).toBeNull()
    expect(pkg.tags).toEqual([])
    expect(metadataFromEpubPackage(pkg)).toEqual(emptyVolumeMetadata())
  })

  it('also accepts a package-like object with a metadata field', () => {
    expect(
      metadataFromEpubPackage({
        metadata: { year: 2020, author: 'Author', tags: ['Tag'] }
      })
    ).toEqual({ year: 2020, author: 'Author', tags: ['Tag'] })
  })
})

async function makePdf(options: {
  author?: string
  creation?: Date
  modification?: Date
  keywords?: string[]
  subject?: string
}): Promise<string> {
  const file = join(makeTempRoot(), 'document.pdf')
  const doc = await PDFDocument.create()
  doc.addPage([200, 300])
  if (options.author !== undefined) doc.setAuthor(options.author)
  if (options.creation !== undefined) doc.setCreationDate(options.creation)
  if (options.modification !== undefined) {
    doc.setModificationDate(options.modification)
  }
  if (options.keywords !== undefined) doc.setKeywords(options.keywords)
  if (options.subject !== undefined) doc.setSubject(options.subject)
  writeFileSync(file, await doc.save())
  return file
}

describe('PDF metadata', () => {
  it('reads Author, CreationDate, Keywords and Subject', async () => {
    const file = await makePdf({
      author: '  Ada   Lovelace ',
      creation: new Date(2019, 5, 15, 12),
      modification: new Date(2024, 0, 1, 12),
      keywords: ['奇幻, 冒险'],
      subject: '魔法; 剑'
    })

    expect(await readPdfMetadata(file)).toEqual({
      year: 2019,
      author: 'Ada Lovelace',
      tags: ['奇幻', '冒险', '魔法', '剑']
    })
  })

  it('falls back from CreationDate to ModDate and ignores invalid years', () => {
    expect(
      metadataFromPdfInfo({ ModDate: 'D:20200101120000Z' })
    ).toEqual({
      year: 2020,
      author: '',
      tags: []
    })
    expect(
      metadataFromPdfInfo({
        CreationDate: 'D:18990101000000Z',
        ModDate: 'D:20200101120000Z'
      }).year
    ).toBe(2020)
    expect(metadataFromPdfInfo(undefined)).toEqual(emptyVolumeMetadata())
  })

  it('uses XMP values as a fallback', () => {
    const xmp = {
      get(name: string): unknown {
        switch (name) {
          case 'dc:creator':
            return ['XMP Author']
          case 'xmp:createdate':
            return '2021-03-04T00:00:00Z'
          case 'pdf:keywords':
            return 'K1, K2'
          case 'dc:subject':
            return ['X', 'Y']
          default:
            return null
        }
      }
    }

    expect(metadataFromPdfInfo({}, xmp)).toEqual({
      year: 2021,
      author: 'XMP Author',
      tags: ['K1', 'K2', 'X', 'Y']
    })
  })

  it('returns empty metadata for missing or invalid files', async () => {
    const root = makeTempRoot()
    const broken = join(root, 'broken.pdf')
    writeFileSync(broken, 'not a pdf')

    expect(await readPdfMetadata(broken)).toEqual(emptyVolumeMetadata())
    expect(await readPdfMetadata(join(root, 'missing.pdf'))).toEqual(
      emptyVolumeMetadata()
    )
  })

  it('caches metadata until the document cache is cleared', async () => {
    const file = await makePdf({
      author: 'Cached',
      creation: new Date(2019, 0, 1)
    })
    const first = await readPdfMetadata(file)
    const second = await readPdfMetadata(file)
    expect(second).toBe(first)

    clearPdfDocumentCache()
    const third = await readPdfMetadata(file)
    expect(third).not.toBe(first)
    expect(third).toEqual(first)
  })
})

describe('inspectDocument metadata', () => {
  it('fills EPUB scans from the OPF', async () => {
    const file = await makeEpub(
      epubOpf({
        creators: ['Author'],
        dates: ['2021'],
        subjects: ['奇幻', '冒险']
      })
    )
    const scan = await inspectDocument(file)
    expect(scan.issue).toBeNull()
    expect(scan.metadata).toEqual({
      year: 2021,
      author: 'Author',
      tags: ['奇幻', '冒险']
    })
  })

  it('fills PDF scans and keeps empty metadata on failure', async () => {
    const file = await makePdf({
      author: 'Author',
      creation: new Date(2022, 2, 3),
      keywords: ['奇幻, 冒险']
    })
    const scan = await inspectDocument(file)
    expect(scan.issue).toBeNull()
    expect(scan.metadata).toEqual({
      year: 2022,
      author: 'Author',
      tags: ['奇幻', '冒险']
    })

    const broken = join(makeTempRoot(), 'broken.epub')
    writeFileSync(broken, 'not a zip')
    const failed = await inspectDocument(broken)
    expect(failed.issue).not.toBeNull()
    expect(failed.metadata).toEqual(emptyVolumeMetadata())
  })
})

describe('VolumeMetadata shape', () => {
  it('matches the documented fields', () => {
    const metadata: VolumeMetadata = { year: null, author: '', tags: [] }
    expect(Object.keys(metadata).sort()).toEqual(['author', 'tags', 'year'])
  })
})
