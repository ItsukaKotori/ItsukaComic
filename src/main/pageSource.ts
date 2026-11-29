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

export type ArchivePageResolver = (
  sessionId: string,
  page: number
) => Promise<string | null>

let archiveResolver: ArchivePageResolver | null = null

export function configureArchiveResolver(
  resolver: ArchivePageResolver | null
): void {
  archiveResolver = resolver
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
    return cacheImage(
      ref,
      parsed.path,
      () => extractEpubPage(parsed.path, parsed.page),
      opts.width
    )
  }

  if (parsed.kind === 'archive') {
    if (!archiveResolver) return null
    const filePath = await archiveResolver(parsed.sessionId, parsed.page)
    if (!filePath) return null
    try {
      const meta = await sharp(filePath).metadata()
      if (!meta.width || !meta.height) return null
      return { filePath, width: meta.width, height: meta.height }
    } catch {
      return null
    }
  }

  return cacheImage(
    ref,
    parsed.path,
    () => extractEpubCover(parsed.path),
    opts.width
  )
}

export async function getAssetSize(ref: string): Promise<PageSize | null> {
  const parsed = parseAssetRef(ref)
  if (!parsed) return getImageSize(ref)

  if (parsed.kind === 'pdf') {
    return getPdfPageSize(parsed.path, parsed.page)
  }

  const resolved = await resolveAsset(ref)
  return resolved ? { width: resolved.width, height: resolved.height } : null
}

export async function getAssetSlice(
  ref: string,
  tile: number,
  width?: number
): Promise<{ data: Buffer; contentType: string } | null> {
  const resolved = await resolveAsset(
    ref,
    width === undefined ? {} : { width }
  )
  if (!resolved) return null
  return sliceImage(resolved.filePath, tile)
}

async function cacheImage(
  ref: string,
  sourcePath: string,
  produce: () => Promise<{ data: Buffer; width: number; height: number } | null>,
  width?: number
): Promise<ResolvedAsset | null> {
  try {
    const stat = statStamp(sourcePath)
    const cachePath = await cachedWebp(
      ['epub', ref, sourcePath, stat.mtimeMs, stat.size, width ?? 0],
      async () => {
        const image = await produce()
        if (!image) throw new Error('missing epub image')
        if (width !== undefined && width !== image.width) {
          return sharp(image.data)
            .resize({ width, withoutEnlargement: true })
            .webp({ quality: 88 })
            .toBuffer()
        }
        return image.data
      }
    )
    const meta = await sharp(cachePath).metadata()
    if (!meta.width || !meta.height) return null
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
