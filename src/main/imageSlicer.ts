import type { PageSize } from '@shared/types'
import { MAX_TILE_HEIGHT } from '@shared/tiles'

type SharpFactory = (input: string) => import('sharp').Sharp

let sharpFactory: SharpFactory | null = null

async function getSharp(): Promise<SharpFactory> {
  if (!sharpFactory) {
    const mod = await import('sharp')
    sharpFactory = (mod.default ?? mod) as unknown as SharpFactory
  }
  return sharpFactory
}

export async function getImageSize(filePath: string): Promise<PageSize | null> {
  try {
    const sharp = await getSharp()
    const meta = await sharp(filePath).metadata()
    if (!meta.width || !meta.height) return null
    return { width: meta.width, height: meta.height }
  } catch {
    return null
  }
}

/** 按 8192px 高度切出一张纵向切片；返回 WebP 供 Chromium 显示 */
export async function sliceImage(
  filePath: string,
  tile: number
): Promise<{ data: Buffer; contentType: string } | null> {
  if (!Number.isInteger(tile) || tile < 0) return null
  try {
    const sharp = await getSharp()
    const image = sharp(filePath)
    const meta = await image.metadata()
    if (!meta.width || !meta.height) return null
    const top = tile * MAX_TILE_HEIGHT
    if (top >= meta.height) return null
    const height = Math.min(MAX_TILE_HEIGHT, meta.height - top)
    const data = await image
      .extract({ left: 0, top, width: meta.width, height })
      .webp({ quality: 88 })
      .toBuffer()
    return { data, contentType: 'image/webp' }
  } catch {
    return null
  }
}
