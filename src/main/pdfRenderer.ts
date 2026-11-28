import './pdfGlobals'
import { statSync } from 'fs'
import { createCanvas } from '@napi-rs/canvas'
import sharp from 'sharp'
import { cachedWebp } from './assetCache'
import {
  fitPageSize,
  getPdfDocument,
  PDF_RENDER_TIMEOUT_MS,
  withPdfTimeout
} from './pdfDocument'

const DEFAULT_PAGE_WIDTH = 1600

export interface RenderedPdfPage {
  filePath: string
  width: number
  height: number
}

export async function renderPdfPage(
  filePath: string,
  pageIndex: number,
  width = DEFAULT_PAGE_WIDTH
): Promise<RenderedPdfPage | null> {
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || width <= 0) {
    return null
  }

  const doc = await getPdfDocument(filePath)
  if (!doc || pageIndex >= doc.numPages) return null

  try {
    const page = await doc.getPage(pageIndex + 1)
    const base = page.getViewport({ scale: 1 })
    if (base.width <= 0 || base.height <= 0) return null
    const fitted = fitPageSize(base.width, base.height, width)
    const stat = statSync(filePath)
    const cachePath = await cachedWebp(
      ['pdf', filePath, stat.mtimeMs, stat.size, pageIndex, width],
      async () => {
        const viewport = page.getViewport({ scale: fitted.scale })
        const canvas = createCanvas(fitted.width, fitted.height)
        const context = canvas.getContext('2d')
        const renderTask = page.render({
          canvasContext: context as never,
          viewport
        })
        await withPdfTimeout(renderTask.promise, PDF_RENDER_TIMEOUT_MS).catch(
          error => {
            renderTask.cancel?.()
            throw error
          }
        )
        const png = canvas.toBuffer('image/png')
        return sharp(png).webp({ quality: 88 }).toBuffer()
      }
    )
    return { filePath: cachePath, width: fitted.width, height: fitted.height }
  } catch {
    return null
  }
}
