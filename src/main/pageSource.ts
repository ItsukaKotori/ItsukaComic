import { statSync } from 'fs'
import sharp from 'sharp'
import type { PageSize } from '@shared/types'
import { parseAssetRef } from '@shared/pageRef'
import { cachedWebp } from './assetCache'
import { getImageSize, sliceImage } from './imageSlicer'
import { getPdfPageSize } from './pdfDocument'
import { renderPdfPage } from './pdfRenderer'
import { extractEpubCover, extractEpubPage } from './epubReader'

export interface ResolvedAsset {
  filePath: string
  width: number
  height: number
}

export async function resolveAsset(
  ref: string,
  opts: { width?: number } = {}
): Promise<ResolvedAsset | null> {
  const parsed = parseAssetRef(ref)
  if (!parsed) return null

  if (parsed.kind === 'pdf') {
    return renderPdfPage(parsed.path, parsed.page, opts.width ?? 1600)
  }

  if (parsed.kind === 'epub') {
    const image = await extractEpubPage(parsed.path, parsed.page)
    if (!image) return null
    return cacheImage(ref, parsed.path, image, opts.width)
  }

  const image = await extractEpubCover(parsed.path)
  if (!image) return null
  return cacheImage(ref, parsed.path, image, opts.width)
}

export async function getAssetSize(ref: string): Promise<PageSize | null> {
  const parsed = parseAssetRef(ref)
  if (!parsed) return getImageSize(ref)

  if (parsed.kind === 'pdf') {
    return getPdfPageSize(parsed.path, parsed.page)
  }

  const image =
    parsed.kind === 'epub'
      ? await extractEpubPage(parsed.path, parsed.page)
      : await extractEpubCover(parsed.path)
  return image ? { width: image.width, height: image.height } : null
}

export async function getAssetSlice(
  ref: string,
  tile: number
): Promise<{ data: Buffer; contentType: string } | null> {
  const resolved = await resolveAsset(ref)
  if (!resolved) return null
  return sliceImage(resolved.filePath, tile)
}

async function cacheImage(
  ref: string,
  sourcePath: string,
  image: { data: Buffer; width: number; height: number },
  width?: number
): Promise<ResolvedAsset | null> {
  try {
    const resized =
      width !== undefined && width !== image.width
        ? await sharp(image.data)
            .resize({ width, withoutEnlargement: true })
            .webp({ quality: 88 })
            .toBuffer()
        : image.data
    const meta = await sharp(resized).metadata()
    if (!meta.width || !meta.height) return null

    const stat = statStamp(sourcePath)
    const cachePath = await cachedWebp(
      ['epub', ref, sourcePath, stat.mtimeMs, stat.size, width ?? 0],
      async () => resized
    )
    return { filePath: cachePath, width: meta.width, height: meta.height }
  } catch {
    return null
  }
}

function statStamp(path: string): { mtimeMs: number; size: number } {
  try {
    const stat = statSync(path)
    return { mtimeMs: stat.mtimeMs, size: stat.size }
  } catch {
    return { mtimeMs: 0, size: 0 }
  }
}
