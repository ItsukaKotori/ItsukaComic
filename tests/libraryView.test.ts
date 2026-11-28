import { describe, expect, it } from 'vitest'
import type { ComicSummary } from '@shared/types'
import {
  countComicsByFolder,
  formatRelative,
  getComicCounts,
  getCurrentComic,
  getShelfView,
  getVisibleComics
} from '@shared/libraryView'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-11-23T12:00:00.000Z').getTime()

function at(daysAgo: number): string {
  return new Date(NOW - daysAgo * DAY).toISOString()
}

function comic(overrides: Partial<ComicSummary> & Pick<ComicSummary, 'folderPath' | 'title'>): ComicSummary {
  return {
    seriesPath: '/comics',
    coverPath: null,
    pageCount: 100,
    lastPageIndex: 0,
    progress: 0,
    lastReadAt: null,
    isFinished: false,
    isMissing: false,
    addedAt: at(30),
    ...overrides
  }
}

const comics: ComicSummary[] = [
  comic({
    folderPath: '/comics/a',
    title: '海境 第 2 卷',
    progress: 0.64,
    lastPageIndex: 269,
    lastReadAt: at(1),
    addedAt: at(7)
  }),
  comic({
    folderPath: '/comics/b',
    title: '远山 第 10 卷',
    progress: 0.12,
    lastPageIndex: 18,
    lastReadAt: at(3),
    addedAt: at(10)
  }),
  comic({
    folderPath: '/comics/c',
    title: '读完的',
    progress: 1,
    isFinished: true,
    lastReadAt: at(6),
    addedAt: at(1)
  }),
  comic({
    folderPath: '/comics/d',
    title: '失落的',
    progress: 0,
    isMissing: true,
    addedAt: at(3)
  }),
  comic({
    folderPath: '/comics/e',
    title: '未读的',
    progress: 0,
    lastReadAt: null,
    addedAt: at(5)
  })
]

describe('getComicCounts', () => {
  it('总数包含已丢失，在读和读完排除丢失', () => {
    expect(getComicCounts(comics)).toEqual({ total: 5, reading: 2, finished: 1 })
  })
})

describe('getCurrentComic', () => {
  it('选最近读过的在读漫画', () => {
    expect(getCurrentComic(comics)?.folderPath).toBe('/comics/a')
  })

  it('没有在读时返回 null', () => {
    expect(
      getCurrentComic([
        comic({ folderPath: '/x', title: '未读', progress: 0 }),
        comic({ folderPath: '/y', title: '读完', progress: 1, isFinished: true, lastReadAt: at(1) })
      ])
    ).toBeNull()
  })

  it('排除丢失和在读进度为 0 的漫画', () => {
    expect(
      getCurrentComic([
        comic({ folderPath: '/lost', title: '丢失', progress: 0.5, isMissing: true, lastReadAt: at(0) }),
        comic({ folderPath: '/zero', title: '零', progress: 0, lastReadAt: at(0) })
      ])
    ).toBeNull()
  })
})

describe('getShelfView', () => {
  it('全部视图把当前漫画同时放在横幅和网格里，计数等于网格数', () => {
    const view = getShelfView(comics, { filter: 'all', query: '', sort: 'lastRead' })
    expect(view.current?.folderPath).toBe('/comics/a')
    expect(view.bandVisible).toBe(true)
    expect(view.visible.map(c => c.folderPath)).toEqual([
      '/comics/a',
      '/comics/b',
      '/comics/c',
      '/comics/d',
      '/comics/e'
    ])
    expect(view.visibleCount).toBe(5)
  })

  it('在读视图显示全部在读漫画', () => {
    const view = getShelfView(comics, { filter: 'reading', query: '', sort: 'lastRead' })
    expect(view.bandVisible).toBe(true)
    expect(view.visible.map(c => c.folderPath)).toEqual(['/comics/a', '/comics/b'])
    expect(view.visibleCount).toBe(2)
  })

  it('读完视图隐藏横幅', () => {
    const view = getShelfView(comics, { filter: 'finished', query: '', sort: 'lastRead' })
    expect(view.bandVisible).toBe(false)
    expect(view.visible.map(c => c.folderPath)).toEqual(['/comics/c'])
    expect(view.visibleCount).toBe(1)
  })

  it('搜索命中当前漫画时，横幅和网格都显示它', () => {
    const view = getShelfView(comics, { filter: 'all', query: '海境', sort: 'lastRead' })
    expect(view.bandVisible).toBe(true)
    expect(view.visible.map(c => c.folderPath)).toEqual(['/comics/a'])
    expect(view.visibleCount).toBe(1)
  })

  it('搜索未命中当前漫画时只显示网格', () => {
    const view = getShelfView(comics, { filter: 'all', query: '远山', sort: 'lastRead' })
    expect(view.bandVisible).toBe(false)
    expect(view.visible.map(c => c.folderPath)).toEqual(['/comics/b'])
    expect(view.visibleCount).toBe(1)
  })

  it('搜索自定义书名或作者时继续阅读横幅保持显示', () => {
    const custom = [
      comic({
        folderPath: '/x',
        title: 'folder-x',
        customTitle: '白夜抄',
        author: '作者甲',
        progress: 0.4,
        lastReadAt: at(1)
      })
    ]
    const byTitle = getShelfView(custom, { filter: 'all', query: '白夜', sort: 'lastRead' })
    expect(byTitle.bandVisible).toBe(true)
    expect(byTitle.visibleCount).toBe(1)

    const byAuthor = getShelfView(custom, { filter: 'all', query: '作者甲', sort: 'lastRead' })
    expect(byAuthor.bandVisible).toBe(true)
    expect(byAuthor.visibleCount).toBe(1)
  })
})

describe('countComicsByFolder', () => {
  it('嵌套监控文件夹各自独立计数', () => {
    const nested = [
      comic({ folderPath: '/A/B/C', title: 'C' }),
      comic({ folderPath: '/A/C', title: 'D' }),
      comic({ folderPath: '/A/B', title: 'B' })
    ]
    const counts = countComicsByFolder(nested, ['/A', '/A/B'])
    expect(counts.get('/A')).toBe(3)
    expect(counts.get('/A/B')).toBe(2)
  })
})

describe('getVisibleComics', () => {
  it('全部包含丢失，按最近阅读倒序', () => {
    const visible = getVisibleComics(comics, { filter: 'all', query: '', sort: 'lastRead' })
    expect(visible.map(c => c.folderPath)).toEqual(['/comics/a', '/comics/b', '/comics/c', '/comics/d', '/comics/e'])
  })

  it('在读只留未读完、未丢失且进度大于 0 的漫画', () => {
    const visible = getVisibleComics(comics, { filter: 'reading', query: '', sort: 'lastRead' })
    expect(visible.map(c => c.folderPath)).toEqual(['/comics/a', '/comics/b'])
  })

  it('读完只留已读完且未丢失的漫画', () => {
    const visible = getVisibleComics(comics, { filter: 'finished', query: '', sort: 'lastRead' })
    expect(visible.map(c => c.folderPath)).toEqual(['/comics/c'])
  })

  it('搜索不区分大小写并去掉空格', () => {
    expect(
      getVisibleComics(comics, { filter: 'all', query: ' 海境 ', sort: 'lastRead' }).map(c => c.folderPath)
    ).toEqual(['/comics/a'])
  })

  it('标题排序使用自然序', () => {
    const numbered = [
      comic({ folderPath: '/n2', title: '第 2 卷', addedAt: at(1) }),
      comic({ folderPath: '/n10', title: '第 10 卷', addedAt: at(2) })
    ]
    const visible = getVisibleComics(numbered, { filter: 'all', query: '', sort: 'title' })
    expect(visible.map(c => c.title)).toEqual(['第 2 卷', '第 10 卷'])
  })

  it('添加时间排序按新到旧', () => {
    const visible = getVisibleComics(comics, { filter: 'all', query: '', sort: 'addedAt' })
    expect(visible.map(c => c.folderPath)).toEqual(['/comics/c', '/comics/d', '/comics/e', '/comics/a', '/comics/b'])
  })

  it('标题排序使用自定义书名', () => {
    const custom = [
      comic({ folderPath: '/c2', title: 'folder-2', customTitle: 'Zeta' }),
      comic({ folderPath: '/c1', title: 'folder-1', customTitle: 'Alpha' })
    ]
    expect(
      getVisibleComics(custom, { filter: 'all', query: '', sort: 'title' }).map(
        c => c.customTitle
      )
    ).toEqual(['Alpha', 'Zeta'])
  })

  it('搜索命中自定义书名、作者和原文件夹名', () => {
    const custom = [
      comic({
        folderPath: '/m/a',
        title: 'folder-a',
        customTitle: '银河英雄传说',
        author: '田中芳树'
      }),
      comic({
        folderPath: '/m/b',
        title: 'folder-b',
        customTitle: '海边的卡夫卡',
        author: '村上春树'
      })
    ]
    expect(
      getVisibleComics(custom, { filter: 'all', query: '银河', sort: 'lastRead' }).map(
        c => c.folderPath
      )
    ).toEqual(['/m/a'])
    expect(
      getVisibleComics(custom, { filter: 'all', query: '村上', sort: 'lastRead' }).map(
        c => c.folderPath
      )
    ).toEqual(['/m/b'])
    expect(
      getVisibleComics(custom, { filter: 'all', query: 'folder-b', sort: 'lastRead' }).map(
        c => c.folderPath
      )
    ).toEqual(['/m/b'])
  })
})

describe('formatRelative', () => {
  it('没有读过时返回从未', () => {
    expect(formatRelative(null, NOW)).toBe('从未')
  })

  it('今天、昨天、天、周、月、年', () => {
    expect(formatRelative(at(0), NOW)).toBe('今天')
    expect(formatRelative(at(1), NOW)).toBe('昨天')
    expect(formatRelative(at(3), NOW)).toBe('3 天前')
    expect(formatRelative(at(9), NOW)).toBe('1 周前')
    expect(formatRelative(at(45), NOW)).toBe('1 个月前')
    expect(formatRelative(at(400), NOW)).toBe('1 年前')
  })
})
