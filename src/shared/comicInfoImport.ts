import type { ComicInfoChange, ComicInfoImportStatus } from './types'

export { formatRawDiffStats } from './xmlDiff'

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function importFieldStats(changes: ComicInfoChange[]): {
  added: number
  removed: number
  modified: number
} {
  let added = 0
  let removed = 0
  let modified = 0
  for (const change of changes) {
    if (change.from === null && change.to !== null) added++
    else if (change.from !== null && change.to === null) removed++
    else if (change.from !== null && change.to !== null) modified++
  }
  return { added, removed, modified }
}

export function formatImportFieldStats(stats: {
  added: number
  removed: number
  modified: number
}): string {
  const parts: string[] = []
  if (stats.modified > 0) parts.push(`修改 ${stats.modified}`)
  if (stats.added > 0) parts.push(`新增 ${stats.added}`)
  if (stats.removed > 0) parts.push(`删除 ${stats.removed}`)
  return parts.join(' · ')
}

export function removedUnknownElements(
  existingOther: string[],
  incomingOther: string[]
): string[] {
  const counts = new Map<string, number>()
  for (const name of incomingOther) {
    const key = name.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const removed: string[] = []
  for (const name of existingOther) {
    const key = name.toLowerCase()
    const count = counts.get(key) ?? 0
    if (count > 0) counts.set(key, count - 1)
    else removed.push(name)
  }
  return removed
}

export function comicInfoImportStatusText(status: ComicInfoImportStatus | string): string {
  switch (status) {
    case 'create':
      return '将新建 ComicInfo.xml'
    case 'replace':
      return '将整体替换现有 ComicInfo.xml'
    case 'unchanged':
      return '内容与现有文件一致'
    default:
      return '内容需要修正'
  }
}
