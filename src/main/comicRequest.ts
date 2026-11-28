import { parseArchivePagePath } from '@shared/archive'

export type ComicRequest =
  | { filePath: string }
  | { archivePath: string; entryName: string }
  | { status: number }

/** 解析 comic://f/<encodeURIComponent(绝对路径或压缩包内页路径)>;非法输入返回 HTTP 状态 */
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
  if (filePath.startsWith('zip:')) {
    return parseArchivePagePath(filePath) ?? { status: 400 }
  }
  if (!filePath.startsWith('/') || filePath.includes('\0')) return { status: 400 }
  return { filePath }
}
