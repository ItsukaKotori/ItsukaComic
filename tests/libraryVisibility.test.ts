import { describe, it, expect, beforeEach } from 'vitest'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { LibraryStore } from '../src/main/libraryStore'
import { insertHiddenPage } from '../src/main/hiddenPagesStore'
import { epubPageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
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
