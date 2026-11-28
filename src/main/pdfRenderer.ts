import './pdfGlobals'
import { statSync } from 'fs'
import { createCanvas } from '@napi-rs/canvas'
import sharp from 'sharp'
import { cachedWebp } from './assetCache'
import { getPdfDocument, MAX_DOCUMENT_HEIGHT } from './pdfDocument'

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
    const scale = Math.min(
      width / base.width,
      MAX_DOCUMENT_HEIGHT / base.height
    )
    const viewport = page.getViewport({ scale })
    const canvas = createCanvas(
      Math.max(1, Math.ceil(viewport.width)),
      Math.max(1, Math.ceil(viewport.height))
    )
    const context = canvas.getContext('2d')
    await page.render({
      canvasContext: context as never,
      viewport
    }).promise

    const png = canvas.toBuffer('image/png')
    const webp = await sharp(png).webp({ quality: 88 }).toBuffer()
    const stat = statSync(filePath)
    const cachePath = await cachedWebp(
      ['pdf', filePath, stat.mtimeMs, stat.size, pageIndex, width],
      async () => webp
    )
    return { filePath: cachePath, width: canvas.width, height: canvas.height }
  } catch {
    return null
  }
}
