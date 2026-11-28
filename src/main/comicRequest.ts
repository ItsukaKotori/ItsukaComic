export type ComicRequest =
  | { filePath: string; tile?: number }
  | { status: number }

/** 解析 comic://f/<encodeURIComponent(绝对路径)>;非法输入返回 HTTP 状态 */
export function parseComicRequest(rawUrl: string): ComicRequest {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { status: 400 }
  }
  if (url.host !== 'f') return { status: 400 }

  let filePath: string
  try {
    filePath = decodeURIComponent(url.pathname.slice(1))
  } catch {
    return { status: 400 }
  }
  if (!filePath.startsWith('/') || filePath.includes('\0')) return { status: 400 }

  const tileRaw = url.searchParams.get('tile')
  if (tileRaw !== null) {
    const tile = Number(tileRaw)
    if (!Number.isInteger(tile) || tile < 0) return { status: 400 }
    return { filePath, tile }
  }
  return { filePath }
}
