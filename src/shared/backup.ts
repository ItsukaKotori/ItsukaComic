import type { BackupEntry } from './types'

export const PREFERENCE_PREFIX = 'itsuka.'

export const CACHE_LIMIT_OPTIONS: { value: number; label: string }[] = [
  { value: 256 * 1024 * 1024, label: '256 MB' },
  { value: 512 * 1024 * 1024, label: '512 MB' },
  { value: 1024 * 1024 * 1024, label: '1 GB' },
  { value: 2 * 1024 * 1024 * 1024, label: '2 GB' },
  { value: 0, label: '不限制' }
]

type ReadableStorage = Pick<Storage, 'length' | 'key' | 'getItem'>
type WritableStorage = ReadableStorage &
  Pick<Storage, 'setItem' | 'removeItem'>

/** 采集 `itsuka.*` 偏好，供备份使用。 */
export function collectPreferences(storage: ReadableStorage): Record<string, string> {
  const entries: Record<string, string> = {}
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (!key || !key.startsWith(PREFERENCE_PREFIX)) continue
    const value = storage.getItem(key)
    if (value === null) continue
    entries[key] = value
  }
  return entries
}

/** 恢复偏好：先清掉现有 `itsuka.*` 键，再写入备份里的条目。 */
export function applyPreferences(
  storage: WritableStorage,
  entries: Record<string, string>
): void {
  const existing: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (key && key.startsWith(PREFERENCE_PREFIX)) existing.push(key)
  }
  for (const key of existing) storage.removeItem(key)
  for (const [key, value] of Object.entries(entries)) {
    if (key.startsWith(PREFERENCE_PREFIX)) storage.setItem(key, value)
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

export function formatBackupDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

export function backupStats(entry: BackupEntry): string {
  return `${entry.seriesCount} 系列 · ${entry.volumeCount} 卷 · ${entry.bookmarkCount} 书签`
}

export function isPreRestoreBackup(entry: BackupEntry): boolean {
  return entry.isPreRestore || entry.fileName.includes('-pre-restore')
}

export function cacheLimitLabel(limitBytes: number): string {
  if (limitBytes === 0) return '不限制'
  const known = CACHE_LIMIT_OPTIONS.find(option => option.value === limitBytes)
  if (known) return known.label
  return `${Math.round(limitBytes / (1024 * 1024))} MB`
}
