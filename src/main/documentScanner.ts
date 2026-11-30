import { statSync } from 'fs'
import { extname, posix } from 'path'
import type { EpubMode } from '@shared/types'
import { epubCoverRef, epubPageRef, pdfPageRef } from '@shared/pageRef'
import {
  extractImageHrefs,
  readEpubEntries,
  readEpubPackage,
  resolveEpubPath,
  visibleText,
  type EpubSpineItem
} from './epubPackage'
import { getPdfIssue, getPdfPageCount, readPdfMetadata } from './pdfDocument'
import {
  emptyVolumeMetadata,
  metadataFromEpubPackage,
  type VolumeMetadata
} from './volumeMetadata'

export interface DocumentScan {
  kind: 'pdf' | 'epub'
  pageCount: number
  pageRefs: string[]
  coverPath: string | null
  epubMode: EpubMode | null
  issue: string | null
  metadata: VolumeMetadata
}

interface CachedScan {
  mtimeMs: number
  size: number
  scan: DocumentScan
}

interface SpineContent {
  spineIndex: number
  item: EpubSpineItem
  imagePath: string | null
  imageCount: number
  text: string
}

const scanCache = new Map<string, CachedScan>()
const TEXT_OVERLAY_LIMIT = 20

export function clearDocumentScanCache(): void {
  scanCache.clear()
}

export async function inspectDocument(filePath: string): Promise<DocumentScan> {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(filePath)
  } catch {
    return emptyScan(fileKind(filePath), issueForKind(fileKind(filePath)))
  }

  const cached = scanCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.scan
  }

  const scan =
    fileKind(filePath) === 'epub'
      ? await inspectEpub(filePath)
      : await inspectPdf(filePath)
  scanCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, scan })
  return scan
}

function fileKind(filePath: string): 'pdf' | 'epub' {
  return extname(filePath).toLowerCase() === '.epub' ? 'epub' : 'pdf'
}

function issueForKind(kind: 'pdf' | 'epub'): string {
  return kind === 'epub' ? 'epub-invalid' : 'pdf-invalid'
}

function emptyScan(kind: 'pdf' | 'epub', issue: string): DocumentScan {
  return {
    kind,
    pageCount: 0,
    pageRefs: [],
    coverPath: null,
    epubMode: null,
    issue,
    metadata: emptyVolumeMetadata()
  }
}

async function inspectPdf(filePath: string): Promise<DocumentScan> {
  const count = await getPdfPageCount(filePath)
  if (count === null) {
    const issue = (await getPdfIssue(filePath)) ?? 'pdf-invalid'
    return emptyScan('pdf', issue)
  }
  const pageRefs = Array.from({ length: count }, (_, index) =>
    pdfPageRef(filePath, index)
  )
  return {
    kind: 'pdf',
    pageCount: count,
    pageRefs,
    coverPath: pageRefs[0] ?? null,
    epubMode: null,
    issue: null,
    metadata: await readPdfMetadata(filePath)
  }
}

async function inspectEpub(filePath: string): Promise<DocumentScan> {
  let pkg
  try {
    pkg = await readEpubPackage(filePath)
  } catch {
    return emptyScan('epub', 'epub-invalid')
  }

  if (pkg.contentEncrypted) return emptyScan('epub', 'epub-drm')
  if (pkg.spine.length === 0) return emptyScan('epub', 'epub-empty')

  const metadata = metadataFromEpubPackage(pkg)
  let textBuffers: Map<string, Buffer | null>
  try {
    const textPaths = pkg.spine
      .filter(item => !item.item.mediaType.startsWith('image/'))
      .map(item => item.item.path)
    textBuffers = await readEpubEntries(filePath, textPaths)
  } catch {
    return emptyScan('epub', 'epub-invalid')
  }

  const contents: SpineContent[] = []
  for (const spineItem of pkg.spine) {
    contents.push(
      readSpineContent(
        spineItem,
        textBuffers.get(spineItem.item.path) ?? null
      )
    )
  }

  const hasImages = contents.some(content => content.imagePath !== null)
  const hasText = contents.some(content => content.text.length > 0)
  if (!hasImages && !hasText) return emptyScan('epub', 'epub-empty')

  const cover = pkg.coverPath ? epubCoverRef(filePath) : null
  if (!hasImages) {
    return {
      kind: 'epub',
      pageCount: pkg.spine.length,
      pageRefs: [],
      coverPath: cover,
      epubMode: pkg.layout === 'pre-paginated' ? 'fixed' : 'reflowable',
      issue: null,
      metadata
    }
  }

  const firstImage = contents.findIndex(content => content.imagePath !== null)
  let lastImage = contents.length - 1
  while (lastImage >= 0 && contents[lastImage].imagePath === null) lastImage--
  const retained = contents.slice(firstImage, lastImage + 1)
  const outside = [
    ...contents.slice(0, firstImage),
    ...contents.slice(lastImage + 1)
  ]
  // 只跳过首尾的短空白/标题页；如果图片范围外还有实质文字，就不能把它
  // 当成纯图片漫画，否则用户只能看到封面或很少几页。
  const outsideHasSubstantialText = outside.some(
    content => content.text.length > TEXT_OVERLAY_LIMIT
  )

  const imageOnly =
    !outsideHasSubstantialText &&
    retained.length > 0 &&
    retained.every(
      content =>
        content.imagePath !== null &&
        content.imageCount === 1 &&
        content.text.length <= TEXT_OVERLAY_LIMIT
    )

  if (imageOnly) {
    const pageRefs = retained.map(content =>
      epubPageRef(filePath, content.spineIndex)
    )
    return {
      kind: 'epub',
      pageCount: pageRefs.length,
      pageRefs,
      coverPath: cover ?? pageRefs[0] ?? null,
      epubMode: 'images',
      issue: null,
      metadata
    }
  }

  return {
    kind: 'epub',
    pageCount: pkg.spine.length,
    pageRefs: [],
    coverPath: cover,
    epubMode: pkg.layout === 'pre-paginated' ? 'fixed' : 'reflowable',
    issue: null,
    metadata
  }
}

function readSpineContent(
  spineItem: EpubSpineItem,
  buffer: Buffer | null
): SpineContent {
  if (spineItem.item.mediaType.startsWith('image/')) {
    return {
      spineIndex: spineItem.index,
      item: spineItem,
      imagePath: spineItem.item.path,
      imageCount: 1,
      text: ''
    }
  }

  const markup = buffer?.toString('utf8') ?? ''
  const hrefs = extractImageHrefs(markup)
  const baseDir = posix.dirname(spineItem.item.path)
  const imagePath = hrefs.length > 0 ? resolveEpubPath(baseDir, hrefs[0]) : null
  return {
    spineIndex: spineItem.index,
    item: spineItem,
    imagePath: imagePath || null,
    imageCount: hrefs.length,
    text: visibleText(markup)
  }
}
