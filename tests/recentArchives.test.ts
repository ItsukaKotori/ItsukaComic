import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'
import { RecentArchivesStore } from '../src/main/recentArchives'

let root: string
let file: string
let clock: Date

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'recent-archives.json')
  clock = new Date('2026-11-29T10:00:00.000Z')
})

function store(): RecentArchivesStore {
  return new RecentArchivesStore({
    filePath: file,
    now: () => clock
  })
}

function readEntries(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(file, 'utf8')).entries
}

describe('RecentArchivesStore', () => {
  it('records opens, preserves page for the same stamp, and persists', () => {
    const archivePath = join(root, 'a.cbz')
    writeFileSync(archivePath, 'x')
    const s = store()
    const first = s.recordOpen({
      path: archivePath,
      displayName: 'a.cbz',
      pageCount: 100,
      size: 10,
      mtimeMs: 20
    })
    expect(first.lastPageIndex).toBe(0)
    s.updateProgress(archivePath, 42)
    s.flush()

    clock = new Date('2026-11-29T10:05:00.000Z')
    const again = s.recordOpen({
      path: archivePath,
      displayName: 'a.cbz',
      pageCount: 100,
      size: 10,
      mtimeMs: 20
    })
    expect(again.lastPageIndex).toBe(42)
    expect(s.list()[0]).toMatchObject({
      path: archivePath,
      lastPageIndex: 42,
      missing: false
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1)
    expect('missing' in readEntries()[0]).toBe(false)
  })

  it('resets the page when the file stamp changes', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 10,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress('/comics/a.cbz', 5)
    const changed = s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 12,
      size: 3,
      mtimeMs: 4
    })
    expect(changed.lastPageIndex).toBe(0)
    expect(changed.pageCount).toBe(12)
  })

  it('keeps at most 20 entries and moves the newest first', () => {
    const s = store()
    for (let i = 0; i < 21; i += 1) {
      clock = new Date(`2026-11-29T10:${String(i).padStart(2, '0')}:00.000Z`)
      s.recordOpen({
        path: `/comics/${i}.cbz`,
        displayName: `${i}.cbz`,
        pageCount: 1,
        size: 1,
        mtimeMs: 1
      })
    }
    const list = s.list()
    expect(list).toHaveLength(20)
    expect(list[0].path).toBe('/comics/20.cbz')
    expect(list.some(entry => entry.path === '/comics/0.cbz')).toBe(false)
  })

  it('marks missing files and supports remove/clear', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 1,
      size: 1,
      mtimeMs: 1
    })
    expect(s.list()[0].missing).toBe(true)
    s.remove('/comics/a.cbz')
    expect(s.list()).toEqual([])

    s.recordOpen({
      path: '/comics/b.cbz',
      displayName: 'b.cbz',
      pageCount: 1,
      size: 1,
      mtimeMs: 1
    })
    s.clear()
    expect(s.list()).toEqual([])
  })

  it('backs up corrupt JSON and starts empty', () => {
    mkdirSync(root, { recursive: true })
    writeFileSync(file, '{not-json')
    const s = store()
    expect(s.list()).toEqual([])
    expect(readdirSync(root).some(name => name.includes('.corrupt-'))).toBe(true)
  })

  it('backs up structurally invalid JSON and starts empty', () => {
    writeFileSync(file, JSON.stringify({ version: 1, entries: 'nope' }))
    const s = store()
    expect(s.list()).toEqual([])
    expect(readdirSync(root).some(name => name.includes('.corrupt-'))).toBe(true)
  })

  it('backs up an unknown file version and starts empty', () => {
    writeFileSync(file, JSON.stringify({ version: 2, entries: [] }))
    const s = store()
    expect(s.list()).toEqual([])
    expect(readdirSync(root).some(name => name.includes('.corrupt-'))).toBe(true)
  })

  it('preserves the page for a fractional mtime stamp', () => {
    const archivePath = join(root, 'fraction.cbz')
    writeFileSync(archivePath, 'x')
    const s = store()
    s.recordOpen({
      path: archivePath,
      displayName: 'fraction.cbz',
      pageCount: 20,
      size: 1_024,
      mtimeMs: 20.125
    })
    s.updateProgress(archivePath, 7)
    const again = s.recordOpen({
      path: archivePath,
      displayName: 'fraction.cbz',
      pageCount: 20,
      size: 1_024,
      mtimeMs: 20.125
    })
    expect(again.mtimeMs).toBe(20.125)
    expect(again.lastPageIndex).toBe(7)
  })

  it('clamps the preserved page to the new page count', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 100,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress('/comics/a.cbz', 42)
    const again = s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 10,
      size: 1,
      mtimeMs: 2
    })
    expect(again.lastPageIndex).toBe(9)
  })

  it('clamps progress to the page range', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 5,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress('/comics/a.cbz', 99)
    s.flush()
    expect(readEntries()[0].lastPageIndex).toBe(4)

    s.updateProgress('/comics/a.cbz', -3)
    s.flush()
    expect(readEntries()[0].lastPageIndex).toBe(0)
  })

  it('coalesces progress updates until the next flush', () => {
    const archivePath = join(root, 'progress.cbz')
    writeFileSync(archivePath, 'x')
    const s = store()
    s.recordOpen({
      path: archivePath,
      displayName: 'progress.cbz',
      pageCount: 100,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress(archivePath, 12)
    expect(readEntries()[0].lastPageIndex).toBe(0)
    s.flush()
    expect(readEntries()[0].lastPageIndex).toBe(12)
  })

  it('flushes pending progress on dispose', () => {
    const archivePath = join(root, 'dispose.cbz')
    writeFileSync(archivePath, 'x')
    const s = store()
    s.recordOpen({
      path: archivePath,
      displayName: 'dispose.cbz',
      pageCount: 10,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress(archivePath, 3)
    s.dispose()
    expect(existsSync(file)).toBe(true)
    expect(readEntries()[0].lastPageIndex).toBe(3)
  })

  it('sanitizes loaded entries and clamps negative values', () => {
    const valid = {
      path: join(root, 'kept.cbz'),
      displayName: 'kept.cbz',
      pageCount: 5,
      lastPageIndex: -3,
      lastOpenedAt: '2026-11-29T10:00:00.000Z',
      size: -1,
      mtimeMs: -2
    }
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        entries: [
          valid,
          { ...valid, path: 42 },
          { ...valid, displayName: null },
          { ...valid, pageCount: 1.5 },
          { ...valid, lastPageIndex: '3' },
          { ...valid, size: 'big' },
          { ...valid, lastOpenedAt: null },
          { ...valid, path: join(root, 'other.cbz'), lastPageIndex: 3 }
        ]
      })
    )
    const s = store()
    const entries = s.list()
    expect(entries.map(entry => entry.path)).toEqual([
      valid.path,
      join(root, 'other.cbz')
    ])
    expect(entries[0]).toMatchObject({
      pageCount: 5,
      lastPageIndex: 0,
      size: 0,
      mtimeMs: 0
    })
    expect(entries[1].lastPageIndex).toBe(3)
  })

  it('honors a custom entry limit', () => {
    const s = new RecentArchivesStore({
      filePath: file,
      maxEntries: 2,
      now: () => clock
    })
    for (let i = 0; i < 3; i += 1) {
      clock = new Date(`2026-11-29T10:0${i}:00.000Z`)
      s.recordOpen({
        path: `/comics/${i}.cbz`,
        displayName: `${i}.cbz`,
        pageCount: 1,
        size: 1,
        mtimeMs: 1
      })
    }
    expect(s.list().map(entry => entry.path)).toEqual([
      '/comics/2.cbz',
      '/comics/1.cbz'
    ])
  })

  it('does not throw when the file cannot be written', () => {
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, 'x')
    const s = new RecentArchivesStore({
      filePath: join(blocker, 'recent-archives.json'),
      now: () => clock
    })
    const archivePath = join(root, 'unwritable.cbz')
    writeFileSync(archivePath, 'x')

    expect(() =>
      s.recordOpen({
        path: archivePath,
        displayName: 'unwritable.cbz',
        pageCount: 5,
        size: 1,
        mtimeMs: 2
      })
    ).not.toThrow()
    expect(() => s.updateProgress(archivePath, 2)).not.toThrow()
    expect(() => s.dispose()).not.toThrow()
    expect(s.list()[0]).toMatchObject({
      path: archivePath,
      lastPageIndex: 2,
      missing: false
    })
  })
})
