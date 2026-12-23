export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface UpdateRelease {
  version: string
  tag: string
  name: string
  releaseUrl: string
  publishedAt: string
  assetName: string
  checksumName: string
  /** Release 正文(更新说明),用于在应用内显示 */
  notes: string
}

export interface UpdateDownloadProgress {
  fileName: string
  received: number
  total: number | null
}

export interface UpdateDownloaded {
  tag: string
  path: string
}

export interface UpdateInstallResult {
  started: boolean
  fallback: boolean
  message?: string
}

export interface UpdateStatus {
  phase: UpdatePhase
  currentVersion: string
  autoCheck: boolean
  latest?: UpdateRelease
  download?: UpdateDownloadProgress
  downloaded?: UpdateDownloaded
  error?: string
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/

/** Release 正文的长度上限:抓取和缓存时都截断,状态文件才不会变大 */
export const MAX_RELEASE_NOTES_LENGTH = 20000

export function parseVersion(value: string): [number, number, number] | null {
  const match = VERSION_PATTERN.exec(value)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareVersions(a: string, b: string): number {
  const parsedA = parseVersion(a)
  const parsedB = parseVersion(b)
  if (!parsedA || !parsedB) return 0
  for (let i = 0; i < 3; i++) {
    if (parsedA[i] !== parsedB[i]) return parsedA[i] < parsedB[i] ? -1 : 1
  }
  return 0
}

export function isNewerVersion(current: string, latest: string): boolean {
  return compareVersions(latest, current) > 0
}

export function parseChecksum(text: string): string | null {
  const match = /\b[0-9a-fA-F]{64}\b/.exec(text)
  return match ? match[0].toLowerCase() : null
}

/** 只接受能解析、协议为 https 且带主机名的绝对 URL */
export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && url.hostname !== ''
}
