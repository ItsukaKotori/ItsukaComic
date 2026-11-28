import { createWriteStream } from 'fs'
import { ZipFile } from 'yazl'

export type EpubEntries = Record<string, string | Buffer>

/** 用 yazl 写一个最小 EPUB；调用方负责 mimetype/container/OPF */
export function writeEpub(filePath: string, entries: EpubEntries): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile()
    const output = createWriteStream(filePath)
    output.on('close', () => resolve())
    output.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)

    for (const [name, content] of Object.entries(entries)) {
      const buffer = typeof content === 'string' ? Buffer.from(content) : content
      zip.addBuffer(buffer, name, { compress: name !== 'mimetype' })
    }
    zip.end()
  })
}

export function containerXml(opfPath = 'OEBPS/content.opf'): string {
  return `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
}

export function opfXml(opts: {
  spine: string[]
  cover?: string
  layout?: 'pre-paginated' | 'reflowable'
  direction?: 'rtl' | 'ltr'
  title?: string
  extraManifest?: string
}): string {
  const spineItems = opts.spine
    .map((href, index) => {
      const mediaType = /\.(x?html?)$/i.test(href)
        ? 'application/xhtml+xml'
        : 'image/jpeg'
      return `    <item id="page${index + 1}" href="${href}" media-type="${mediaType}"/>`
    })
    .join('\n')
  const coverItem = opts.cover
    ? `    <item id="cover-image" href="${opts.cover}" media-type="image/jpeg" properties="cover-image"/>`
    : ''
  const coverMeta = opts.cover
    ? `    <meta name="cover" content="cover-image"/>`
    : ''
  const layoutMeta = opts.layout
    ? `    <meta property="rendition:layout">${opts.layout}</meta>`
    : ''
  const spineDirection = opts.direction
    ? ` page-progression-direction="${opts.direction}"`
    : ''
  const spineRefs = opts.spine
    .map((_, index) => `    <itemref idref="page${index + 1}"/>`)
    .join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${opts.title ?? 'Test Book'}</dc:title>
${coverMeta}
${layoutMeta}
  </metadata>
  <manifest>
${spineItems}
${coverItem}
${opts.extraManifest ?? ''}
  </manifest>
  <spine${spineDirection}>
${spineRefs}
  </spine>
</package>`
}

export function imagePage(path: string, alt = ''): string {
  return `<html><body><img src="${path}" alt="${alt}"/></body></html>`
}
