import { randomUUID } from 'crypto'
import { createWriteStream, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { parseAssetRef } from '@shared/pageRef'
import type { ArchivePageFailure } from '@shared/types'
import {
  ARCHIVE_LIMITS,
  openArchiveListing,
  type ArchiveLimits,
  type ArchiveListing
} from './archivePackage'

export interface ArchiveSessionInfo {
  id: string
  archivePath: string
  displayName: string
  pageCount: number
  size: number
  mtimeMs: number
  tempDir: string
}

interface ArchiveSessionOptions {
  tempRoot?: string
  limits?: Partial<ArchiveLimits>
}

interface ArchiveSession {
  id: string
  listing: ArchiveListing
  tempDir: string
  /** 已完成或进行中的页面提取，并发请求共享同一个 Promise */
  pages: Map<number, Promise<string | null>>
  /** 最近一次提取失败的原因，成功提取后清除 */
  failures: Map<number, ArchivePageFailure>
  totalBytes: number
  closed: boolean
  lastPageIndex: number
  activeReads: number
  readWaiters: Array<() => void>
}

const DEFAULT_TEMP_ROOT = join(tmpdir(), 'itsuka-archive')

export function archiveTempPageName(index: number, ext: string): string {
  return `page-${index}.${ext.replace(/^\./, '').toLowerCase()}`
}

export class ArchiveSessionManager {
  private readonly tempRoot: string
  private readonly limits: ArchiveLimits
  private readonly sessions = new Map<string, ArchiveSession>()

  constructor(options: ArchiveSessionOptions = {}) {
    this.tempRoot = options.tempRoot ?? DEFAULT_TEMP_ROOT
    this.limits = { ...ARCHIVE_LIMITS, ...options.limits }
    mkdirSync(this.tempRoot, { recursive: true })
  }

  async open(filePath: string): Promise<ArchiveSessionInfo> {
    const listing = await openArchiveListing(filePath, this.limits)
    const id = randomUUID()
    const tempDir = join(this.tempRoot, id)
    try {
      mkdirSync(tempDir, { recursive: true })
    } catch (error) {
      try {
        listing.zip.close()
      } catch {
        // 已经关闭时忽略
      }
      throw error
    }

    const session: ArchiveSession = {
      id,
      listing,
      tempDir,
      pages: new Map(),
      failures: new Map(),
      totalBytes: 0,
      closed: false,
      lastPageIndex: 0,
      activeReads: 0,
      readWaiters: []
    }
    this.sessions.set(id, session)
    return toInfo(session)
  }

  materializePage(
    sessionId: string,
    pageIndex: number
  ): Promise<string | null> {
    const session = this.sessions.get(sessionId)
    if (!session || session.closed) return Promise.resolve(null)
    if (
      !Number.isInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= session.listing.entries.length
    ) {
      return Promise.resolve(null)
    }

    const existing = session.pages.get(pageIndex)
    if (existing) return existing

    const pending = this.extractPage(session, pageIndex)
      .catch(() => null)
      .then(path => {
        if (path === null) session.pages.delete(pageIndex)
        return path
      })
    session.pages.set(pageIndex, pending)
    return pending
  }

  hasPage(ref: string): boolean {
    const parsed = parseAssetRef(ref)
    if (!parsed || parsed.kind !== 'archive') return false

    const session = this.sessions.get(parsed.sessionId)
    if (!session || session.closed) return false
    return parsed.page < session.listing.entries.length
  }

  getPageFailure(ref: string): ArchivePageFailure | null {
    const parsed = parseAssetRef(ref)
    if (!parsed || parsed.kind !== 'archive') return null

    const session = this.sessions.get(parsed.sessionId)
    if (!session || session.closed) return null
    if (parsed.page >= session.listing.entries.length) return null
    return session.failures.get(parsed.page) ?? null
  }

  getInfo(id: string): ArchiveSessionInfo | null {
    const session = this.sessions.get(id)
    if (!session || session.closed) return null
    return toInfo(session)
  }

  setLastPageIndex(id: string, page: number): void {
    const session = this.sessions.get(id)
    if (!session || session.closed || !Number.isFinite(page)) return

    const maxPage = Math.max(session.listing.pageCount - 1, 0)
    session.lastPageIndex = Math.min(Math.max(Math.trunc(page), 0), maxPage)
  }

  getLastPageIndex(id: string): number {
    return this.sessions.get(id)?.lastPageIndex ?? 0
  }

  close(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return

    session.closed = true
    this.sessions.delete(id)
    try {
      session.listing.zip.close()
    } catch {
      // 已经关闭时忽略
    }
    try {
      rmSync(session.tempDir, { recursive: true, force: true })
    } catch {
      // 清理临时目录失败时忽略，closeAll 不应中断
    }
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }

  private async extractPage(
    session: ArchiveSession,
    pageIndex: number
  ): Promise<string | null> {
    const image = session.listing.entries[pageIndex]
    if (!image) return null

    const entry = image.entry
    if (entry.uncompressedSize > this.limits.maxPageBytes) {
      session.failures.set(pageIndex, 'page-too-large')
      return null
    }
    if (
      session.totalBytes + entry.uncompressedSize >
      this.limits.maxSessionBytes
    ) {
      session.failures.set(pageIndex, 'session-full')
      return null
    }

    const release = await this.acquireReadSlot(session)
    let target: string | null = null
    try {
      if (session.closed) return null

      const input = await session.listing.zip.openReadStreamPromise(entry)
      target = join(session.tempDir, archiveTempPageName(pageIndex, image.ext))

      let bytes = 0
      const maxPageBytes = this.limits.maxPageBytes
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length
          if (bytes > maxPageBytes) {
            callback(new Error('archive page exceeds per-page limit'))
            return
          }
          callback(null, chunk)
        }
      })

      await pipeline(input, limiter, createWriteStream(target))
      session.totalBytes += bytes
      session.failures.delete(pageIndex)
      return target
    } catch {
      session.failures.set(pageIndex, 'unavailable')
      if (target) {
        try {
          rmSync(target, { force: true })
        } catch {
          // 清理临时文件失败时忽略
        }
      }
      return null
    } finally {
      release()
    }
  }

  private acquireReadSlot(session: ArchiveSession): Promise<() => void> {
    const maxReads = Math.max(1, this.limits.maxConcurrentReads)
    if (session.activeReads < maxReads) {
      session.activeReads++
      return Promise.resolve(this.createRelease(session))
    }

    return new Promise(resolve => {
      session.readWaiters.push(() => {
        resolve(this.createRelease(session))
      })
    })
  }

  private createRelease(session: ArchiveSession): () => void {
    let released = false
    return () => {
      if (released) return
      released = true

      const next = session.readWaiters.shift()
      if (next) {
        next()
        return
      }
      session.activeReads--
    }
  }
}

function toInfo(session: ArchiveSession): ArchiveSessionInfo {
  const { archivePath, displayName, pageCount, size, mtimeMs } = session.listing
  return {
    id: session.id,
    archivePath,
    displayName,
    pageCount,
    size,
    mtimeMs,
    tempDir: session.tempDir
  }
}
