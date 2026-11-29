import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { dirname } from 'path'
import type { RecentArchive } from '@shared/types'

export type RecentArchiveEntry = Omit<RecentArchive, 'missing'>

export interface RecentArchiveOpenInput {
  path: string
  displayName: string
  pageCount: number
  size: number
  mtimeMs: number
}

interface RecentArchivesFile {
  version: 1
  entries: RecentArchiveEntry[]
}

const DEFAULT_MAX_ENTRIES = 20
const PROGRESS_FLUSH_MS = 2_000

export class RecentArchivesStore {
  private readonly filePath: string
  private readonly maxEntries: number
  private readonly now: () => Date
  private entries: RecentArchiveEntry[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private tempSeq = 0

  constructor(options: {
    filePath: string
    maxEntries?: number
    now?: () => Date
  }) {
    this.filePath = options.filePath
    const requestedMaxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxEntries = Number.isFinite(requestedMaxEntries)
      ? Math.max(1, Math.trunc(requestedMaxEntries))
      : DEFAULT_MAX_ENTRIES
    this.now = options.now ?? (() => new Date())
    this.load()
  }

  list(): RecentArchive[] {
    return this.entries.map(entry => ({
      ...entry,
      missing: isMissing(entry.path)
    }))
  }

  recordOpen(input: RecentArchiveOpenInput): RecentArchiveEntry {
    const index = this.entries.findIndex(entry => entry.path === input.path)
    const pageCount = toPageCount(input.pageCount)
    const size = toNonNegative(input.size)
    const mtimeMs = toNonNegative(input.mtimeMs)
    let lastPageIndex = 0
    if (index >= 0) {
      const existing = this.entries[index]
      if (existing.size === size && existing.mtimeMs === mtimeMs) {
        lastPageIndex = clampPage(existing.lastPageIndex, pageCount)
      }
      this.entries.splice(index, 1)
    }

    const entry: RecentArchiveEntry = {
      path: input.path,
      displayName: input.displayName,
      pageCount,
      lastPageIndex,
      lastOpenedAt: this.now().toISOString(),
      size,
      mtimeMs
    }
    this.entries.unshift(entry)
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries
    }
    this.flush()
    return { ...entry }
  }

  updateProgress(path: string, pageIndex: number): void {
    const entry = this.entries.find(item => item.path === path)
    if (!entry || !Number.isFinite(pageIndex)) return

    entry.lastPageIndex = clampPage(pageIndex, entry.pageCount)
    this.scheduleFlush()
  }

  remove(path: string): void {
    this.entries = this.entries.filter(entry => entry.path !== path)
    this.flush()
  }

  clear(): void {
    this.entries = []
    this.flush()
  }

  flush(): void {
    this.clearFlushTimer()
    const payload: RecentArchivesFile = { version: 1, entries: this.entries }
    let tempPath: string | null = null
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      tempPath = `${this.filePath}.${process.pid}.${this.tempSeq++}.tmp`
      writeFileSync(tempPath, JSON.stringify(payload), 'utf8')
      renameSync(tempPath, this.filePath)
    } catch {
      if (tempPath) {
        try {
          rmSync(tempPath, { force: true })
        } catch {
          // 清理临时文件失败时忽略
        }
      }
      // 写入失败时保留内存状态
    }
  }

  dispose(): void {
    this.clearFlushTimer()
    this.flush()
  }

  private load(): void {
    if (!existsSync(this.filePath)) return

    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch {
      this.renameCorrupt()
      return
    }

    if (!isFileShape(parsed)) {
      this.renameCorrupt()
      return
    }

    const entries: RecentArchiveEntry[] = []
    const seen = new Set<string>()
    for (const raw of parsed.entries) {
      const entry = sanitizeEntry(raw)
      if (!entry || seen.has(entry.path)) continue
      seen.add(entry.path)
      entries.push(entry)
    }
    entries.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))
    this.entries = entries.slice(0, this.maxEntries)
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, PROGRESS_FLUSH_MS)
    this.flushTimer.unref?.()
  }

  private clearFlushTimer(): void {
    if (this.flushTimer === null) return
    clearTimeout(this.flushTimer)
    this.flushTimer = null
  }

  private renameCorrupt(): void {
    try {
      renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
    } catch {
      // 无法改名时保留原文件
    }
  }
}

function isFileShape(
  value: unknown
): value is { version: 1; entries: unknown[] } {
  if (!value || typeof value !== 'object') return false
  const file = value as { version?: unknown; entries?: unknown }
  return file.version === 1 && Array.isArray(file.entries)
}

function sanitizeEntry(value: unknown): RecentArchiveEntry | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>

  if (typeof entry.path !== 'string' || entry.path.length === 0) return null
  if (typeof entry.displayName !== 'string' || entry.displayName.length === 0) {
    return null
  }
  if (
    typeof entry.lastOpenedAt !== 'string' ||
    entry.lastOpenedAt.length === 0
  ) {
    return null
  }
  if (typeof entry.pageCount !== 'number' || !Number.isInteger(entry.pageCount)) {
    return null
  }
  if (
    typeof entry.lastPageIndex !== 'number' ||
    !Number.isInteger(entry.lastPageIndex)
  ) {
    return null
  }
  if (typeof entry.size !== 'number' || !Number.isFinite(entry.size)) {
    return null
  }
  if (typeof entry.mtimeMs !== 'number' || !Number.isFinite(entry.mtimeMs)) {
    return null
  }

  const pageCount = Math.max(0, entry.pageCount)
  return {
    path: entry.path,
    displayName: entry.displayName,
    pageCount,
    lastPageIndex: clampPage(entry.lastPageIndex, pageCount),
    lastOpenedAt: entry.lastOpenedAt,
    size: Math.max(0, entry.size),
    mtimeMs: Math.max(0, entry.mtimeMs)
  }
}

function toPageCount(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.trunc(value))
}

function toNonNegative(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, value)
}

function clampPage(pageIndex: number, pageCount: number): number {
  const maxPage = Math.max(pageCount - 1, 0)
  return Math.min(Math.max(Math.trunc(pageIndex), 0), maxPage)
}

function isMissing(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch {
    return true
  }
}
