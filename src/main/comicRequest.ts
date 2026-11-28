import { parseAssetRef } from '@shared/pageRef'

export type ComicRequest =
  | { kind: 'file'; filePath: string; tile?: number }
  | { kind: 'asset'; ref: string; tile?: number; width?: number }
  | { status: number }

/** 解析 comic://f/<图片绝对路径> 和 comic://d/<页面引用> */
export function parseComicRequest(rawUrl: string): ComicRequest {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { status: 400 }
  }
  if (url.host !== 'f' && url.host !== 'd') return { status: 400 }

  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname.slice(1))
  } catch {
    return { status: 400 }
  }
  if (decoded.includes('\0')) return { status: 400 }

  const tile = parseInteger(url.searchParams.get('tile'), 0)
  if (tile === 'invalid') return { status: 400 }

  if (url.host === 'f') {
    if (!decoded.startsWith('/')) return { status: 400 }
    return tile === undefined
      ? { kind: 'file', filePath: decoded }
      : { kind: 'file', filePath: decoded, tile }
  }

  if (!parseAssetRef(decoded)) return { status: 400 }
  const width = parseInteger(url.searchParams.get('w'), 1, 4096)
  if (width === 'invalid') return { status: 400 }

  const request: ComicRequest = { kind: 'asset', ref: decoded }
  if (tile !== undefined) request.tile = tile
  if (width !== undefined) request.width = width
  return request
}

function parseInteger(
  raw: string | null,
  min: number,
  max = Number.MAX_SAFE_INTEGER
): number | undefined | 'invalid' {
  if (raw === null) return undefined
  if (!/^\d+$/.test(raw)) return 'invalid'
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return 'invalid'
  }
  return value
}
