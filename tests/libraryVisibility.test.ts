import { describe, it, expect, beforeEach } from 'vitest'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { LibraryStore } from '../src/main/libraryStore'
import { insertHiddenPage } from '../src/main/hiddenPagesStore'
import { epubPageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import type { ComicPageState, PageVisibilityResult } from '@shared/types'
import type { ScannedComic } from '../src/main/scannerService'

const HIDDEN_AT = '2026-01-01T00:00:00.000Z'
const volume = '/r/A'
const pages = [
  '/r/A/1.webp',
  '/r/A/2.webp',
  '/r/A/3.webp',
  '/r/A/4.webp',
  '/r/A/5.webp'
]

let dbFile: string
let store: LibraryStore

function scanned(
  folderPath: string,
  images: string[],
  seriesPath = '/r',
  overrides: Partial<ScannedComic> = {}
): ScannedComic {
  return {
    folderPath,
    seriesPath,
    title: folderPath.split('/').pop()!,
    imagePaths: images,
    pageCount: images.length,
    kind: 'images',
    epubMode: null,
    coverPath: images[0] ?? null,
    issue: null,
    metadata: { year: null, author: '', tags: [] },
    ...overrides
  }
}

/** 直接往隐藏页表写一行(隐藏/恢复接口属于 Task 4) */
function hidePage(pageRef: string, volumePath = volume): void {
  const db = new DatabaseSync(dbFile)
  insertHiddenPage(db, volumePath, pageRef, HIDDEN_AT)
  db.close()
}

function readComicField(
  field: 'last_page_index' | 'page_count'
): number | undefined {
  const db = new DatabaseSync(dbFile)
  const row = db
    .prepare(`SELECT ${field} AS value FROM comics WHERE folder_path = ?`)
    .get(volume) as { value: number } | undefined
  db.close()
  return row?.value
}

function readBookmarkIndexes(): number[] {
  const db = new DatabaseSync(dbFile)
  const rows = db
    .prepare(
      `SELECT page_index FROM bookmarks
       WHERE volume_path = ? AND locator IS NULL ORDER BY page_index`
    )
    .all(volume) as unknown as { page_index: number }[]
  db.close()
  return rows.map(row => row.page_index)
}

interface RawComicRow {
  last_page_index: number
  progress: number
  is_finished: number
  cover_path: string | null
  last_read_at: string | null
}

function readComicRow(): RawComicRow {
  const db = new DatabaseSync(dbFile)
  const row = db
    .prepare(
      `SELECT last_page_index, progress, is_finished, cover_path, last_read_at
       FROM comics WHERE folder_path = ?`
    )
    .get(volume) as unknown as RawComicRow
  db.close()
  return row
}

function readHiddenRefs(): string[] {
  const db = new DatabaseSync(dbFile)
  const rows = db
    .prepare('SELECT page_ref FROM hidden_pages WHERE volume_path = ? ORDER BY page_ref')
    .all(volume) as unknown as { page_ref: string }[]
  db.close()
  return rows.map(row => row.page_ref)
}

function readHiddenAt(pageRef: string): string | undefined {
  const db = new DatabaseSync(dbFile)
  const row = db
    .prepare('SELECT hidden_at FROM hidden_pages WHERE volume_path = ? AND page_ref = ?')
    .get(volume, pageRef) as unknown as { hidden_at: string } | undefined
  db.close()
  return row?.hidden_at
}

function expectOk(result: PageVisibilityResult): ComicPageState {
  if (!result.ok) throw new Error(`expected ok: true, got ${result.reason}`)
  return result.state
}

/** 新建一个无页行的文本 EPUB 卷 */
function scanTextEpub(epubMode: 'fixed' | 'reflowable'): string {
  const epub = `/r/Series/Text-${epubMode}.epub`
  store.applyScan(
    [
      scanned(epub, [], '/r/Series', {
        kind: 'epub',
        epubMode,
        pageCount: 10,
        coverPath: null
      })
    ],
    ['/r']
  )
  return epub
}

beforeEach(() => {
  dbFile = join(makeTempRoot(), 'library.sqlite')
  store = new LibraryStore(dbFile)
  store.applyScan([scanned(volume, pages)], ['/r'])
})

describe('快照可见值', () => {
  it('隐藏页后页数与续读索引按可见序返回,隐藏封面回退第一张可见页', () => {
    expect(store.setComicCover(volume, '/r/A/3.webp')).toBe(true)
    hidePage('/r/A/3.webp')
    store.saveProgress(volume, 3, 0.5, false) // 可见索引 3 → 原始 4

    const summary = store.getSnapshot().comics[0]
    expect(summary.pageCount).toBe(4)
    expect(summary.lastPageIndex).toBe(3)
    expect(summary.coverPath).toBe('/r/A/1.webp')

    const [seriesVolume] = store.getSnapshot().series[0].volumes
    expect(seriesVolume.pageCount).toBe(4)
    expect(seriesVolume.lastPageIndex).toBe(3)
    expect(seriesVolume.coverPath).toBe('/r/A/1.webp')
  })

  it('封面可见时保持不变', () => {
    store.setComicCover(volume, '/r/A/2.webp')
    hidePage('/r/A/3.webp')
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/2.webp')
  })

  it('零隐藏页保持原始值', () => {
    store.saveProgress(volume, 3, 0.5, false)
    const summary = store.getSnapshot().comics[0]
    expect(summary.pageCount).toBe(5)
    expect(summary.lastPageIndex).toBe(3)
    expect(summary.coverPath).toBe('/r/A/1.webp')
    expect(store.getSnapshot().series[0].volumes[0].pageCount).toBe(5)
  })

  it('没有页行的卷(纯文本 EPUB)保持原始值', () => {
    const epub = '/r/Series/Text.epub'
    store.applyScan(
      [
        scanned(epub, [], '/r/Series', {
          kind: 'epub',
          epubMode: 'reflowable',
          pageCount: 10,
          coverPath: null
        })
      ],
      ['/r']
    )
    hidePage(epubPageRef(epub, 0), epub) // 陈旧的孤儿隐藏行
    const summary = store.getSnapshot().comics.find(c => c.folderPath === epub)!
    expect(summary.pageCount).toBe(10)
    expect(summary.lastPageIndex).toBe(0)
    expect(summary.coverPath).toBeNull()
  })
})

describe('getPageState', () => {
  it('返回可见页、映射的书签与隐藏页条目', () => {
    store.toggleBookmark(volume, 1)
    store.toggleBookmark(volume, 2) // 原始 2,即将被隐藏
    hidePage('/r/A/3.webp')

    const state = store.getPageState(volume)!
    expect(state.imagePaths).toEqual([
      '/r/A/1.webp',
      '/r/A/2.webp',
      '/r/A/4.webp',
      '/r/A/5.webp'
    ])
    expect(state.pageCount).toBe(4)
    expect(state.lastPageIndex).toBe(0)
    expect(state.progress).toBe(0)
    expect(state.isFinished).toBe(false)
    expect(state.bookmarks.map(item => item.pageIndex)).toEqual([1])
    expect(state.hiddenPages).toEqual([
      {
        pageRef: '/r/A/3.webp',
        label: '3.webp',
        originalIndex: 2,
        hiddenAt: HIDDEN_AT
      }
    ])
  })

  it('getComic 保持原始值', () => {
    hidePage('/r/A/3.webp')
    const comic = store.getComic(volume)!
    expect(comic.imagePaths).toEqual(pages)
    expect(comic.pageCount).toBe(5)
  })

  it('未知卷返回 null', () => {
    expect(store.getPageState('/r/none')).toBeNull()
  })

  it('getHiddenPages 返回隐藏条目', () => {
    expect(store.getHiddenPages(volume)).toEqual([])
    hidePage('/r/A/3.webp')
    expect(store.getHiddenPages(volume)).toEqual([
      {
        pageRef: '/r/A/3.webp',
        label: '3.webp',
        originalIndex: 2,
        hiddenAt: HIDDEN_AT
      }
    ])
    expect(store.getHiddenPages('/r/none')).toEqual([])
  })

  it('pdf 页引用的隐藏页用页序命名', () => {
    const pdf = '/r/Series/Book.pdf'
    const pdfPages = [0, 1, 2].map(page => pdfPageRef(pdf, page))
    store.applyScan(
      [scanned(pdf, pdfPages, '/r/Series', { kind: 'pdf', pageCount: 3 })],
      ['/r']
    )
    hidePage(pdfPageRef(pdf, 1), pdf)
    expect(store.getHiddenPages(pdf)).toEqual([
      {
        pageRef: pdfPageRef(pdf, 1),
        label: '第 2 页',
        originalIndex: 1,
        hiddenAt: HIDDEN_AT
      }
    ])
    expect(store.getPageState(pdf)!.hiddenPages[0].label).toBe('第 2 页')
  })

  it('epub 页引用同样用页序命名', () => {
    const epub = '/r/Series/Text.epub'
    const epubPages = [0, 1].map(page => epubPageRef(epub, page))
    store.applyScan(
      [
        scanned(epub, epubPages, '/r/Series', {
          kind: 'epub',
          epubMode: 'images',
          pageCount: 2
        })
      ],
      ['/r']
    )
    hidePage(epubPageRef(epub, 0), epub)
    expect(store.getHiddenPages(epub)[0].label).toBe('第 1 页')
  })
})

describe('toggleBookmark 可见索引', () => {
  it('可见索引写入原始索引并按可见序返回', () => {
    hidePage('/r/A/3.webp')
    const added = store.toggleBookmark(volume, 3) // 可见 3 → 原始 4
    expect(added.map(item => item.pageIndex)).toEqual([3])
    expect(readBookmarkIndexes()).toEqual([4])
    expect(store.getBookmarks(volume).map(item => item.pageIndex)).toEqual([3])
  })

  it('越界可见索引不写入,返回当前书签', () => {
    hidePage('/r/A/3.webp')
    store.toggleBookmark(volume, 1)
    expect(store.toggleBookmark(volume, 4).map(item => item.pageIndex)).toEqual([1])
    expect(readBookmarkIndexes()).toEqual([1])
    expect(store.toggleBookmark(volume, -1).map(item => item.pageIndex)).toEqual([1])
  })

  it('隐藏页上的书签在读取时被丢弃', () => {
    store.toggleBookmark(volume, 2) // 原始 2,即将被隐藏
    hidePage('/r/A/3.webp')
    expect(store.getBookmarks(volume)).toEqual([])
  })

  it('locator 书签原样通过', () => {
    store.toggleBookmark(volume, 1, 'epubcfi(/6/4)', '第一章')
    hidePage('/r/A/3.webp')
    const [bookmark] = store.getBookmarks(volume)
    expect(bookmark.pageIndex).toBe(1)
    expect(bookmark.locator).toBe('epubcfi(/6/4)')
    expect(bookmark.label).toBe('第一章')
    expect(store.toggleBookmark(volume, 2, 'epubcfi(/6/6)')).toHaveLength(2)
  })
})

describe('saveProgress 可见索引', () => {
  it('可见索引映射回原始索引写入', () => {
    hidePage('/r/A/3.webp')
    store.saveProgress(volume, 3, 0.5, false) // 可见 3 → 原始 4
    expect(readComicField('last_page_index')).toBe(4)
    expect(store.getComic(volume)!.lastPageIndex).toBe(4)
    expect(store.getSnapshot().comics[0].lastPageIndex).toBe(3)
  })

  it('带 locator 的进度不映射(文本 EPUB)', () => {
    hidePage('/r/A/3.webp')
    store.saveProgress(volume, 2, 0.5, false, 'epubcfi(/6/8)')
    expect(readComicField('last_page_index')).toBe(2)
  })

  it('没有可见页时写入被忽略,存储位置保持不变', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp', '/r/A/4.webp'], 0).ok).toBe(true)
    store.saveProgress(volume, 2, 0.75, false)
    store.applyScan([scanned(volume, ['/r/A/3.webp'])], ['/r'])
    const before = readComicRow()

    store.saveProgress(volume, 0, 1, true)

    expect(readComicRow()).toEqual(before)
  })
})

describe('setComicCover 隐藏页', () => {
  it('拒绝把隐藏页设为封面', () => {
    hidePage('/r/A/3.webp')
    expect(store.setComicCover(volume, '/r/A/3.webp')).toBe(false)
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/1.webp')
    expect(store.setComicCover(volume, '/r/A/2.webp')).toBe(true)
  })
})

describe('无隐藏页时恒等', () => {
  it('页索引读写都是原始索引', () => {
    store.toggleBookmark(volume, 2)
    expect(store.getBookmarks(volume).map(item => item.pageIndex)).toEqual([2])
    expect(readBookmarkIndexes()).toEqual([2])
    store.saveProgress(volume, 4, 0.8, false)
    expect(readComicField('last_page_index')).toBe(4)
    expect(store.getSnapshot().comics[0].lastPageIndex).toBe(4)
    const state = store.getPageState(volume)!
    expect(state.imagePaths).toEqual(pages)
    expect(state.pageCount).toBe(5)
    expect(state.lastPageIndex).toBe(4)
    expect(state.hiddenPages).toEqual([])
  })
})

describe('hidePages', () => {
  it('隐藏当前页后存储位置移到下一可见页并重算进度', () => {
    store.saveProgress(volume, 1, 0.25, false) // 原始 1(2.webp)
    const before = readComicRow()
    const state = expectOk(store.hidePages(volume, ['/r/A/2.webp'], 1))

    expect(state.imagePaths).toEqual([
      '/r/A/1.webp',
      '/r/A/3.webp',
      '/r/A/4.webp',
      '/r/A/5.webp'
    ])
    expect(state.pageCount).toBe(4)
    expect(state.lastPageIndex).toBe(1)
    expect(state.progress).toBeCloseTo(1 / 3)
    expect(state.isFinished).toBe(false)
    expect(state.hiddenPages).toHaveLength(1)
    expect(state.hiddenPages[0].pageRef).toBe('/r/A/2.webp')

    expect(readHiddenRefs()).toEqual(['/r/A/2.webp'])
    expect(readHiddenAt('/r/A/2.webp')).toEqual(expect.any(String))
    expect(state.hiddenPages[0].hiddenAt).toBe(readHiddenAt('/r/A/2.webp'))
    const row = readComicRow()
    expect(row.last_page_index).toBe(2) // 下一可见页 3.webp
    expect(row.progress).toBeCloseTo(1 / 3)
    expect(row.is_finished).toBe(0)
    // 重算只写位置/进度/读完,不碰封面与最后阅读时间
    expect(row.cover_path).toBe(before.cover_path)
    expect(row.last_read_at).toBe(before.last_read_at)
  })

  it('位置落在最后一张可见页时重算 is_finished', () => {
    expect(store.hidePages(volume, ['/r/A/2.webp'], 0).ok).toBe(true)
    store.saveProgress(volume, 3, 1, false) // 可见 3 → 原始 4(5.webp)
    expect(readComicRow().is_finished).toBe(0)

    const state = expectOk(store.hidePages(volume, ['/r/A/1.webp'], 3))
    const row = readComicRow()
    expect(row.last_page_index).toBe(4)
    expect(row.progress).toBe(1)
    expect(row.is_finished).toBe(1)
    expect(state.isFinished).toBe(true)
    expect(state.lastPageIndex).toBe(2) // 5.webp 在可见序列 [3,4,5] 里是第 3 张
  })

  it('只剩一张可见页时返回 last-page 且不写入', () => {
    expect(
      store
        .hidePages(volume, ['/r/A/1.webp', '/r/A/2.webp', '/r/A/3.webp', '/r/A/4.webp'], 0)
        .ok
    ).toBe(true)
    const before = readComicRow()

    expect(store.hidePages(volume, ['/r/A/5.webp'], 0)).toEqual({
      ok: false,
      reason: 'last-page'
    })
    expect(readHiddenRefs()).toEqual([
      '/r/A/1.webp',
      '/r/A/2.webp',
      '/r/A/3.webp',
      '/r/A/4.webp'
    ])
    const after = readComicRow()
    expect(after.last_page_index).toBe(before.last_page_index)
    expect(after.progress).toBe(before.progress)
    expect(after.is_finished).toBe(before.is_finished)
  })

  it('一次隐藏全部页同样返回 last-page', () => {
    expect(store.hidePages(volume, [...pages], 0)).toEqual({
      ok: false,
      reason: 'last-page'
    })
    expect(readHiddenRefs()).toEqual([])
    expect(readComicRow().last_page_index).toBe(0)
  })

  it('重复隐藏已隐藏的引用是幂等的', () => {
    hidePage('/r/A/3.webp') // 直接写入固定 HIDDEN_AT 的行
    const state = expectOk(store.hidePages(volume, ['/r/A/3.webp', '/r/A/4.webp'], 0))
    expect(readHiddenAt('/r/A/3.webp')).toBe(HIDDEN_AT) // 已隐藏的引用保留原时间戳
    expect(readHiddenAt('/r/A/4.webp')).not.toBe(HIDDEN_AT)
    expect(state.hiddenPages).toHaveLength(2)

    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    expect(readHiddenRefs()).toEqual(['/r/A/3.webp', '/r/A/4.webp'])
  })

  it('空列表与未知引用返回 invalid 且不写入', () => {
    expect(store.hidePages(volume, [], 0)).toEqual({ ok: false, reason: 'invalid' })
    expect(store.hidePages(volume, ['/r/A/9.webp'], 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(store.hidePages(volume, ['/r/A/1.webp', '/r/A/9.webp'], 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(readHiddenRefs()).toEqual([])
  })

  it('未知卷返回 not-found', () => {
    expect(store.hidePages('/r/none', ['/r/A/1.webp'], 0)).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })

  it('文本 EPUB(fixed/reflowable)返回 invalid', () => {
    for (const epubMode of ['fixed', 'reflowable'] as const) {
      const epub = scanTextEpub(epubMode)
      expect(store.hidePages(epub, [epubPageRef(epub, 0)], 0)).toEqual({
        ok: false,
        reason: 'invalid'
      })
      expect(store.restorePages(epub, [epubPageRef(epub, 0)], 0)).toEqual({
        ok: false,
        reason: 'invalid'
      })
      expect(store.restoreAllHiddenPages(epub, 0)).toEqual({
        ok: false,
        reason: 'invalid'
      })
    }
  })

  it('epub images 模式可以隐藏与恢复', () => {
    const epub = '/r/Series/Img.epub'
    const epubPages = [0, 1, 2].map(page => epubPageRef(epub, page))
    store.applyScan(
      [
        scanned(epub, epubPages, '/r/Series', {
          kind: 'epub',
          epubMode: 'images',
          pageCount: 3
        })
      ],
      ['/r']
    )
    const state = expectOk(store.hidePages(epub, [epubPageRef(epub, 1)], 0))
    expect(state.imagePaths).toEqual([epubPageRef(epub, 0), epubPageRef(epub, 2)])
    const restored = expectOk(store.restorePages(epub, [epubPageRef(epub, 1)], 0))
    expect(restored.imagePaths).toHaveLength(3)
  })
})

describe('restorePages', () => {
  it('把页放回序列,隐藏的书签与封面重新出现', () => {
    store.setComicCover(volume, '/r/A/3.webp')
    store.toggleBookmark(volume, 2) // 原始 2 = 3.webp
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/1.webp') // 封面回退
    expect(store.getBookmarks(volume)).toEqual([]) // 书签被丢弃

    const state = expectOk(store.restorePages(volume, ['/r/A/3.webp'], 0))
    expect(state.imagePaths).toEqual(pages)
    expect(state.pageCount).toBe(5)
    expect(state.bookmarks.map(item => item.pageIndex)).toEqual([2])
    expect(readHiddenRefs()).toEqual([])
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/3.webp') // 封面恢复
  })

  it('恢复后按锚点重算进度', () => {
    store.saveProgress(volume, 2, 1, false) // 原始 2(3.webp)
    expect(store.hidePages(volume, ['/r/A/2.webp'], 2).ok).toBe(true)
    expect(readComicRow().progress).toBeCloseTo(1 / 3)

    expectOk(store.restorePages(volume, ['/r/A/2.webp'], 1))
    const row = readComicRow()
    expect(row.last_page_index).toBe(2)
    expect(row.progress).toBeCloseTo(0.5)
    expect(row.is_finished).toBe(0)
    expect(readHiddenRefs()).toEqual([])
  })

  it('未隐藏引用幂等,未知引用返回 invalid', () => {
    expect(store.restorePages(volume, ['/r/A/1.webp'], 0).ok).toBe(true)
    expect(readHiddenRefs()).toEqual([])
    expect(store.restorePages(volume, ['/r/A/9.webp'], 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
  })

  it('未知卷返回 not-found', () => {
    expect(store.restorePages('/r/none', ['/r/A/1.webp'], 0)).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })

  it('中途失败时回滚,隐藏行保持不变', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)

    const db = new DatabaseSync(dbFile)
    db.exec(
      `CREATE TRIGGER fail_recompute BEFORE UPDATE ON comics
       BEGIN SELECT RAISE(ABORT, 'boom'); END;`
    )
    db.close()

    expect(() => store.restorePages(volume, ['/r/A/3.webp'], 0)).toThrow(/boom/)
    expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])

    const cleanup = new DatabaseSync(dbFile)
    cleanup.exec('DROP TRIGGER fail_recompute')
    cleanup.close()

    expect(store.restorePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    expect(readHiddenRefs()).toEqual([])
  })
})

describe('restoreAllHiddenPages', () => {
  it('清空隐藏行并重算进度', () => {
    expect(store.hidePages(volume, ['/r/A/2.webp'], 0).ok).toBe(true)
    expect(store.hidePages(volume, ['/r/A/4.webp'], 1).ok).toBe(true)
    expect(readHiddenRefs()).toEqual(['/r/A/2.webp', '/r/A/4.webp'])

    const state = expectOk(store.restoreAllHiddenPages(volume, 0))
    expect(state.imagePaths).toEqual(pages)
    expect(state.pageCount).toBe(5)
    expect(readHiddenRefs()).toEqual([])
    const row = readComicRow()
    expect(row.last_page_index).toBe(0)
    expect(row.progress).toBe(0)
    expect(row.is_finished).toBe(0)
  })

  it('隐藏页上的书签重新出现', () => {
    store.toggleBookmark(volume, 3) // 原始 3 = 4.webp
    expect(store.hidePages(volume, ['/r/A/4.webp'], 0).ok).toBe(true)
    expect(store.getBookmarks(volume)).toEqual([])

    const state = expectOk(store.restoreAllHiddenPages(volume, 0))
    expect(state.bookmarks.map(item => item.pageIndex)).toEqual([3])
  })

  it('没有隐藏页时同样成功', () => {
    const state = expectOk(store.restoreAllHiddenPages(volume, 0))
    expect(state.imagePaths).toEqual(pages)
    expect(readComicRow().last_page_index).toBe(0)
  })

  it('未知卷返回 not-found', () => {
    expect(store.restoreAllHiddenPages('/r/none', 0)).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })
})

describe('缺失卷的隐藏/恢复校验', () => {
  it('已标记缺失的卷返回 invalid 且不写入', () => {
    // 重扫时卷缺席且来源不存在 → is_missing 置 1
    store.applyScan([], ['/r'])
    expect(store.getSnapshot().comics[0].isMissing).toBe(true)

    expect(store.hidePages(volume, ['/r/A/1.webp'], 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(store.restorePages(volume, ['/r/A/1.webp'], 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(store.restoreAllHiddenPages(volume, 0)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(readHiddenRefs()).toEqual([])
  })
})

describe('currentVisibleIndex 锚点', () => {
  it('存储位置过期时用传入的可见索引作锚点', () => {
    store.saveProgress(volume, 0, 0, false) // last_page_index 0 已过期
    const state = expectOk(store.hidePages(volume, ['/r/A/1.webp'], 4))
    const row = readComicRow()
    expect(row.last_page_index).toBe(4) // 5.webp
    expect(row.progress).toBe(1)
    expect(row.is_finished).toBe(1)
    expect(state.lastPageIndex).toBe(3)
  })

  it('非整数可见索引回退到存储的 last_page_index', () => {
    store.saveProgress(volume, 4, 0, false) // last_page_index 4(5.webp)
    const state = expectOk(store.hidePages(volume, ['/r/A/1.webp'], 0.5))
    const row = readComicRow()
    expect(row.last_page_index).toBe(4) // 5.webp 仍是最后一张可见页
    expect(row.progress).toBe(1)
    expect(row.is_finished).toBe(1)
    expect(state.lastPageIndex).toBe(3)
  })
})

describe('applyScan 隐藏页维护', () => {
  it('被扫描移除的隐藏页引用清理隐藏行并重算进度/读完', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    store.saveProgress(volume, 3, 1, false) // 可见 3 → 原始 4(5.webp)
    expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])

    // 重扫后 3.webp 不存在:隐藏行失效,应被清理并按新页列表重算
    store.applyScan(
      [scanned(volume, pages.filter(page => page !== '/r/A/3.webp'))],
      ['/r']
    )

    expect(readHiddenRefs()).toEqual([])
    const row = readComicRow()
    expect(row.last_page_index).toBe(3) // 新列表第 4 页(5.webp)
    expect(row.progress).toBeCloseTo(1)
    expect(row.is_finished).toBe(1)
    expect(store.getSnapshot().comics[0].pageCount).toBe(4)
  })

  it('扫描保留的隐藏页引用保留隐藏行与可见值', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    store.saveProgress(volume, 3, 0.75, false) // 可见 3 → 原始 4(5.webp)
    const hiddenAtBefore = readHiddenAt('/r/A/3.webp')

    store.applyScan([scanned(volume, pages)], ['/r'])

    expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])
    expect(readHiddenAt('/r/A/3.webp')).toBe(hiddenAtBefore)
    // 没有引用失效时不重算,存储值保持
    const row = readComicRow()
    expect(row.last_page_index).toBe(4)
    expect(row.progress).toBeCloseTo(0.75)
    expect(row.is_finished).toBe(0)
    const summary = store.getSnapshot().comics[0]
    expect(summary.pageCount).toBe(4)
    expect(summary.lastPageIndex).toBe(3)
  })

  it('扫描清掉部分隐藏引用后已无可见页:保留存储位置', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp', '/r/A/4.webp'], 0).ok).toBe(true)
    store.saveProgress(volume, 2, 0.75, false) // 可见 2 → 原始 4(5.webp)
    const before = readComicRow()

    // 磁盘上只剩被隐藏的 3.webp:4.webp 的隐藏行被清理,但可见页为 0
    store.applyScan([scanned(volume, ['/r/A/3.webp'])], ['/r'])

    expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])
    // 扫描会换封面,所以只比较阅读位置
    const after = readComicRow()
    expect(after.last_page_index).toBe(before.last_page_index)
    expect(after.progress).toBe(before.progress)
    expect(after.is_finished).toBe(before.is_finished)

    const state = store.getPageState(volume)!
    expect(state.imagePaths).toEqual([])
    expect(state.pageCount).toBe(0)
    expect(state.hiddenPages.map(page => page.pageRef)).toEqual(['/r/A/3.webp'])
    expect(store.getSnapshot().comics[0].pageCount).toBe(0)
  })
})

describe('getBookmarks 读取', () => {
  it('页索引越界的损坏书签在读取时被丢弃', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)

    const db = new DatabaseSync(dbFile)
    db.prepare(
      `INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
       VALUES (?, 99, NULL, NULL, ?)`
    ).run(volume, HIDDEN_AT)
    db.close()

    expect(store.getBookmarks(volume)).toEqual([])
    expect(store.getPageState(volume)!.bookmarks).toEqual([])
  })

  it('正常书签仍按可见序返回', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    store.toggleBookmark(volume, 3) // 可见 3 → 原始 4(5.webp)

    expect(store.getBookmarks(volume).map(item => item.pageIndex)).toEqual([3])
    expect(store.getPageState(volume)!.bookmarks.map(item => item.pageIndex)).toEqual([3])
  })
})
