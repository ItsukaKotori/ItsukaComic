import './pdfGlobals'
import { readFileSync, statSync } from 'fs'
import type { PageSize } from '@shared/types'
import {
  emptyVolumeMetadata,
  normalizeVolumeMetadata,
  normalizeYear,
  splitTagList,
  textValues,
  type VolumeMetadata
} from './volumeMetadata'

// WebP 单边上限是 16383px；比它再大 sharp 无法写出缓存
export const MAX_DOCUMENT_HEIGHT = 16383
const DEFAULT_PAGE_WIDTH = 1600
export const PDF_TIMEOUT_MS = 15000
export const PDF_RENDER_TIMEOUT_MS = 20000

export interface PdfPage {
  getViewport(params: { scale: number }): { width: number; height: number }
  render(params: {
    canvasContext: unknown
    viewport: unknown
  }): { promise: Promise<void>; cancel?(): void }
}

export interface PdfMetadata {
  info?: Record<string, unknown>
  metadata?: unknown
}

export interface PdfDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfPage>
  getMetadata?(): Promise<PdfMetadata>
  destroy(): Promise<void>
}

interface PdfLoadingTask {
  promise: Promise<PdfDocument>
  destroy(): Promise<void>
}

interface PdfjsModule {
  getDocument(options: Record<string, unknown>): PdfLoadingTask
}

interface CachedDocument {
  mtimeMs: number
  size: number
  doc: PdfDocument
  task: PdfLoadingTask
}

interface CachedMetadata {
  mtimeMs: number
  size: number
  metadata: VolumeMetadata
}

const cache = new Map<string, CachedDocument>()
const metadataCache = new Map<string, CachedMetadata>()
let pdfjsPromise: Promise<PdfjsModule> | null = null
let pdfjsAssets: { cMapUrl?: string; standardFontDataUrl?: string } = {}

/** 主进程启动时配置 pdfjs 的 CMaps/标准字体；Node 下使用文件路径 */
export function configurePdfjsAssets(assets: {
  cMapUrl?: string
  standardFontDataUrl?: string
}): void {
  pdfjsAssets = { ...assets }
}

function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then(
      module => module as unknown as PdfjsModule
    )
  }
  return pdfjsPromise
}

export interface PdfIssue {
  issue: 'pdf-password' | 'pdf-invalid' | 'pdf-timeout'
}

export function withPdfTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('pdf-timeout')), ms)
    promise.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      error => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

type OpenResult = { ok: true; doc: PdfDocument } | ({ ok: false } & PdfIssue)

async function openDocument(filePath: string): Promise<OpenResult> {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(filePath)
    if (!stat.isFile()) return { ok: false, issue: 'pdf-invalid' }
  } catch {
    return { ok: false, issue: 'pdf-invalid' }
  }

  const cached = cache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { ok: true, doc: cached.doc }
  }
  if (cached) {
    cache.delete(filePath)
    await cached.task.destroy().catch(() => {})
  }

  let task: PdfLoadingTask | null = null
  try {
    const pdfjs = await loadPdfjs()
    const data = new Uint8Array(readFileSync(filePath))
    task = pdfjs.getDocument({
      data,
      isEvalSupported: false,
      useSystemFonts: true,
      verbosity: 0,
      ...(pdfjsAssets.cMapUrl
        ? { cMapUrl: pdfjsAssets.cMapUrl, cMapPacked: true }
        : {}),
      ...(pdfjsAssets.standardFontDataUrl
        ? { standardFontDataUrl: pdfjsAssets.standardFontDataUrl }
        : {})
    })
    const doc = await withPdfTimeout(task.promise, PDF_TIMEOUT_MS)
    cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, doc, task })
    return { ok: true, doc }
  } catch (error) {
    void task?.destroy().catch(() => {})
    const name = error instanceof Error ? error.name : ''
    const message = error instanceof Error ? error.message : ''
    const code = (error as { code?: number } | null)?.code
    const password = name === 'PasswordException' || code === 1 || code === 2
    return {
      ok: false,
      issue:
        message === 'pdf-timeout'
          ? 'pdf-timeout'
          : password
            ? 'pdf-password'
            : 'pdf-invalid'
    }
  }
}

export async function getPdfDocument(
  filePath: string
): Promise<PdfDocument | null> {
  const result = await openDocument(filePath)
  return result.ok ? result.doc : null
}

export async function getPdfPageCount(filePath: string): Promise<number | null> {
  const result = await openDocument(filePath)
  return result.ok ? result.doc.numPages : null
}

export async function getPdfIssue(
  filePath: string
): Promise<'pdf-password' | 'pdf-invalid' | 'pdf-timeout' | null> {
  const result = await openDocument(filePath)
  return result.ok ? null : result.issue
}

/** 读取 PDF 元数据；解析失败按空值处理，绝不抛错 */
export async function readPdfMetadata(
  filePath: string
): Promise<VolumeMetadata> {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(filePath)
    if (!stat.isFile()) return emptyVolumeMetadata()
  } catch {
    return emptyVolumeMetadata()
  }

  const cached = metadataCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.metadata
  }

  const result = await openDocument(filePath)
  if (!result.ok) return emptyVolumeMetadata()

  let raw: PdfMetadata | undefined
  try {
    raw = (await result.doc.getMetadata?.()) ?? undefined
  } catch {
    return emptyVolumeMetadata()
  }

  let metadata: VolumeMetadata
  try {
    metadata = metadataFromPdfInfo(raw?.info, raw?.metadata)
  } catch {
    return emptyVolumeMetadata()
  }
  metadataCache.set(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    metadata
  })
  return metadata
}

export function metadataFromPdfInfo(
  info: Record<string, unknown> | undefined,
  xmp?: unknown
): VolumeMetadata {
  const infoAuthor = textValues(getInfoField(info, 'Author')).find(
    value => value.trim().length > 0
  )
  const infoTags = [
    ...textValues(getInfoField(info, 'Keywords')).flatMap(splitTagList),
    ...textValues(getInfoField(info, 'Subject')).flatMap(splitTagList)
  ]
  const infoYear =
    normalizeYear(getInfoField(info, 'CreationDate')) ??
    normalizeYear(getInfoField(info, 'ModDate'))

  const xmpAuthor = textValues(xmpField(xmp, 'dc:creator')).find(
    value => value.trim().length > 0
  )
  const xmpTags = [
    ...textValues(xmpField(xmp, 'pdf:keywords')).flatMap(splitTagList),
    ...textValues(xmpField(xmp, 'dc:subject')).flatMap(splitTagList)
  ]
  const xmpYear =
    normalizeYear(xmpField(xmp, 'xmp:createdate')) ??
    normalizeYear(xmpField(xmp, 'xmp:modifydate')) ??
    normalizeYear(xmpField(xmp, 'dc:date'))

  return normalizeVolumeMetadata({
    year: infoYear ?? xmpYear,
    author: infoAuthor ?? xmpAuthor ?? '',
    tags: [...infoTags, ...xmpTags]
  })
}

function getInfoField(
  info: Record<string, unknown> | undefined,
  name: string
): unknown {
  if (!info) return undefined
  if (name in info) return info[name]
  const key = Object.keys(info).find(
    candidate => candidate.toLowerCase() === name.toLowerCase()
  )
  return key === undefined ? undefined : info[key]
}

function xmpField(xmp: unknown, name: string): unknown {
  if (typeof xmp !== 'object' || xmp === null) return undefined
  const getter = (xmp as { get?: (key: string) => unknown }).get
  if (typeof getter === 'function') {
    try {
      const value = getter.call(xmp, name)
      if (value !== null && value !== undefined) return value
    } catch {
      // 继续尝试普通对象字段
    }
  }
  const key = Object.keys(xmp as Record<string, unknown>).find(
    candidate => candidate.toLowerCase() === name.toLowerCase()
  )
  return key === undefined
    ? undefined
    : (xmp as Record<string, unknown>)[key]
}

export interface FittedPage {
  scale: number
  width: number
  height: number
}

/** pdf.js viewport 的整数像素尺寸；四舍五入并夹紧，避免 16384 触发 WebP 上限 */
export function fitPageSize(
  baseWidth: number,
  baseHeight: number,
  targetWidth = DEFAULT_PAGE_WIDTH
): FittedPage {
  if (baseWidth <= 0 || baseHeight <= 0) {
    return { scale: 1, width: 1, height: 1 }
  }
  let scale = Math.min(targetWidth / baseWidth, MAX_DOCUMENT_HEIGHT / baseHeight)
  let width = Math.max(1, Math.round(baseWidth * scale))
  let height = Math.max(1, Math.round(baseHeight * scale))

  if (height > MAX_DOCUMENT_HEIGHT) {
    height = MAX_DOCUMENT_HEIGHT
    scale = height / baseHeight
    width = Math.max(1, Math.round(baseWidth * scale))
  }
  if (width > MAX_DOCUMENT_HEIGHT) {
    width = MAX_DOCUMENT_HEIGHT
    scale = width / baseWidth
    height = Math.max(1, Math.round(baseHeight * scale))
  }
  return { scale, width, height }
}

export async function getPdfPageSize(
  filePath: string,
  pageIndex: number,
  width = DEFAULT_PAGE_WIDTH
): Promise<PageSize | null> {
  if (!Number.isInteger(pageIndex) || pageIndex < 0) return null
  const result = await openDocument(filePath)
  if (!result.ok) return null
  if (pageIndex >= result.doc.numPages) return null

  try {
    const page = await result.doc.getPage(pageIndex + 1)
    const viewport = page.getViewport({ scale: 1 })
    if (viewport.width <= 0 || viewport.height <= 0) return null
    const fitted = fitPageSize(viewport.width, viewport.height, width)
    return { width: fitted.width, height: fitted.height }
  } catch {
    return null
  }
}

export function clearPdfDocumentCache(): void {
  for (const item of cache.values()) {
    void item.task.destroy().catch(() => {})
  }
  cache.clear()
  metadataCache.clear()
}
