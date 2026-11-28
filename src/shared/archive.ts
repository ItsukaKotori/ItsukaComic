export const ARCHIVE_EXTENSIONS = new Set(['.cbz', '.zip'])

/** 单张压缩包内图片的解压上限，避免异常压缩包耗尽内存 */
export const MAX_ARCHIVE_ENTRY_BYTES = 128 * 1024 * 1024

const ARCHIVE_PAGE_PREFIX = 'zip:'

export function isArchivePath(path: string): boolean {
  const lower = path.toLowerCase()
  for (const extension of ARCHIVE_EXTENSIONS) {
    if (lower.endsWith(extension)) return true
  }
  return false
}

/** 压缩包内页面的稳定标识；渲染层只把它当作不透明路径 */
export function makeArchivePagePath(archivePath: string, entryName: string): string {
  return `${ARCHIVE_PAGE_PREFIX}${encodeURIComponent(archivePath)}#${encodeURIComponent(entryName)}`
}

export function parseArchivePagePath(
  pagePath: string
): { archivePath: string; entryName: string } | null {
  if (!pagePath.startsWith(ARCHIVE_PAGE_PREFIX)) return null
  const separator = pagePath.indexOf('#', ARCHIVE_PAGE_PREFIX.length)
  if (separator < 0) return null
  try {
    const archivePath = decodeURIComponent(
      pagePath.slice(ARCHIVE_PAGE_PREFIX.length, separator)
    )
    const entryName = decodeURIComponent(pagePath.slice(separator + 1))
    if (!archivePath.startsWith('/') || archivePath.includes('\0')) return null
    if (!entryName || entryName.includes('\0')) return null
    return { archivePath, entryName }
  } catch {
    return null
  }
}

export function archiveEntryContentType(entryName: string): string {
  const lower = entryName.toLowerCase()
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'application/octet-stream'
}
