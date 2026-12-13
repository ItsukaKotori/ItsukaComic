import { describe, expect, it } from 'vitest'
import type { BackupEntry } from '@shared/types'
import {
  CACHE_LIMIT_OPTIONS,
  applyPreferences,
  backupStats,
  cacheLimitLabel,
  collectPreferences,
  formatBackupDate,
  formatBytes,
  isPreRestoreBackup
} from '@shared/backup'

class MemoryStorage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  entries(): [string, string][] {
    return [...this.map.entries()]
  }
}

describe('collectPreferences', () => {
  it('keeps only itsuka.* keys', () => {
    const storage = new MemoryStorage()
    storage.setItem('itsuka.library-view', 'flat')
    storage.setItem('itsuka.reader.%2Fa.mode', 'single')
    storage.setItem('other.key', 'ignored')
    expect(collectPreferences(storage)).toEqual({
      'itsuka.library-view': 'flat',
      'itsuka.reader.%2Fa.mode': 'single'
    })
  })
})

describe('applyPreferences', () => {
  it('removes existing itsuka keys and writes the restored ones', () => {
    const storage = new MemoryStorage()
    storage.setItem('itsuka.library-view', 'series')
    storage.setItem('itsuka.stale', '1')
    storage.setItem('other.key', 'keep')

    applyPreferences(storage, { 'itsuka.library-view': 'flat' })

    expect(storage.getItem('itsuka.library-view')).toBe('flat')
    expect(storage.getItem('itsuka.stale')).toBeNull()
    expect(storage.getItem('other.key')).toBe('keep')
  })

  it('ignores non-itsuka entries', () => {
    const storage = new MemoryStorage()
    applyPreferences(storage, { 'other.key': 'x' })
    expect(storage.getItem('other.key')).toBeNull()
  })
})

describe('formatBytes', () => {
  it('formats byte sizes compactly', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(12.4 * 1024 * 1024)).toBe('12.4 MB')
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.0 GB')
  })
})

describe('formatBackupDate', () => {
  it('renders an ISO timestamp as local date and time', () => {
    expect(formatBackupDate('2026-12-13T14:00:00.000Z')).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
    )
    expect(formatBackupDate('not-a-date')).toBe('not-a-date')
  })
})

describe('cacheLimitLabel', () => {
  it('maps known limits and falls back to bytes', () => {
    expect(cacheLimitLabel(512 * 1024 * 1024)).toBe('512 MB')
    expect(cacheLimitLabel(0)).toBe('不限制')
    expect(cacheLimitLabel(123 * 1024 * 1024)).toBe('123 MB')
    expect(CACHE_LIMIT_OPTIONS.map(option => option.label)).toEqual([
      '256 MB',
      '512 MB',
      '1 GB',
      '2 GB',
      '不限制'
    ])
  })
})

describe('backupStats and isPreRestoreBackup', () => {
  const entry = {
    path: '/data/backups/x.zip',
    fileName: 'ItsukaComic-backup-20261213-140000-pre-restore.zip',
    createdAt: '2026-12-13T14:00:00.000Z',
    appVersion: '0.7.0',
    sizeBytes: 2048,
    schemaVersion: 8,
    seriesCount: 6,
    volumeCount: 29,
    bookmarkCount: 3,
    isPreRestore: true
  } satisfies BackupEntry

  it('summarises counts and detects pre-restore backups', () => {
    expect(backupStats(entry)).toBe('6 系列 · 29 卷 · 3 书签')
    expect(isPreRestoreBackup(entry)).toBe(true)
    expect(
      isPreRestoreBackup({
        ...entry,
        isPreRestore: false,
        fileName: 'ItsukaComic-backup-20261213-140000.zip'
      })
    ).toBe(false)
    expect(
      isPreRestoreBackup({
        ...entry,
        isPreRestore: false,
        fileName: 'ItsukaComic-backup-20261213-140000-pre-restore.zip'
      })
    ).toBe(true)
  })
})
