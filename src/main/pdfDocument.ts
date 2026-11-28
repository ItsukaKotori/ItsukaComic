import './pdfGlobals'
import { readFileSync, statSync } from 'fs'
import type { PageSize } from '@shared/types'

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

export interface PdfDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfPage>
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

const cache = new Map<string, CachedDocument>()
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
}
