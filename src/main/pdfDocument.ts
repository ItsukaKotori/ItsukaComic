import './pdfGlobals'
import { readFileSync, statSync } from 'fs'
import type { PageSize } from '@shared/types'

// WebP 单边上限是 16383px；比它再大 sharp 无法写出缓存
export const MAX_DOCUMENT_HEIGHT = 16383
const DEFAULT_PAGE_WIDTH = 1600

export interface PdfPage {
  getViewport(params: { scale: number }): { width: number; height: number }
  render(params: {
    canvasContext: unknown
    viewport: unknown
  }): { promise: Promise<void> }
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

function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then(
      module => module as unknown as PdfjsModule
    )
  }
  return pdfjsPromise
}

export interface PdfIssue {
  issue: 'pdf-password' | 'pdf-invalid'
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

  try {
    const pdfjs = await loadPdfjs()
    const data = new Uint8Array(readFileSync(filePath))
    const task = pdfjs.getDocument({
      data,
      isEvalSupported: false,
      useSystemFonts: true,
      verbosity: 0
    })
    const doc = await task.promise
    cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, doc, task })
    return { ok: true, doc }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const code = (error as { code?: number } | null)?.code
    const password = name === 'PasswordException' || code === 1 || code === 2
    return { ok: false, issue: password ? 'pdf-password' : 'pdf-invalid' }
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
): Promise<'pdf-password' | 'pdf-invalid' | null> {
  const result = await openDocument(filePath)
  return result.ok ? null : result.issue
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
    const scale = Math.min(
      width / viewport.width,
      MAX_DOCUMENT_HEIGHT / viewport.height
    )
    let height = Math.max(1, Math.round(viewport.height * scale))
    let renderedWidth = Math.max(1, Math.round(viewport.width * scale))
    if (height > MAX_DOCUMENT_HEIGHT) {
      height = MAX_DOCUMENT_HEIGHT
      renderedWidth = Math.max(
        1,
        Math.round((height * viewport.width) / viewport.height)
      )
    }
    return { width: renderedWidth, height }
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
