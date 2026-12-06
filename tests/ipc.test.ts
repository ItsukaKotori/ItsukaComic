import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dialog } from 'electron'
import type {
  Bookmark,
  ComicPageState,
  ComicRecord,
  ComicSummary,
  LibrarySnapshot,
  PageVisibilityResult,
  SeriesMetadataDetail,
  SeriesRelinkResult,
  SeriesSummary
} from '@shared/types'
import type { HiddenPage } from '@shared/hiddenPages'
import { writeFileSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import { archivePageRef, pdfPageRef } from '@shared/pageRef'
import { makeComicDir, makeDir, makeTempRoot } from './helpers/fixtures'
import { writePdf } from './helpers/pdf'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const send = vi.fn()
  const assetSize = vi.fn()
  return { handlers, send, assetSize }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: mocks.send } }]
  }
}))

vi.mock('../src/main/pageSource', () => ({
  getAssetSize: mocks.assetSize
}))

import { registerIpc } from '../src/main/ipc'
import type { LibraryStore } from '../src/main/libraryStore'
import type { WatcherService } from '../src/main/watcherService'

const openDialog = dialog.showOpenDialog as unknown as {
  mockResolvedValue(value: { canceled: boolean; filePaths: string[] }): void
  mockReset(): void
}

function comicRecord(
  folderPath: string,
  isMissing: boolean,
  seriesPath = '/r'
): ComicSummary {
  return {
    folderPath,
    seriesPath,
    title: folderPath.split('/').pop() ?? folderPath,
    customTitle: null,
    author: '',
    kind: 'images',
    epubMode: null,
    issue: null,
    coverPath: null,
    pageCount: 0,
    lastPageIndex: 0,
    progress: 0,
    lastReadAt: null,
    isFinished: false,
    isMissing,
    addedAt: '2026-01-01T00:00:00.000Z'
  }
}

function fullComic(
  folderPath: string,
  overrides: Partial<ComicRecord> = {}
): ComicRecord {
  return {
    ...comicRecord(folderPath, false, '/r/Series'),
    imagePaths: [],
    locator: null,
    ...overrides
  }
}

function pageState(overrides: Partial<ComicPageState> = {}): ComicPageState {
  return {
    imagePaths: [],
    pageCount: 0,
    lastPageIndex: 0,
    progress: 0,
    isFinished: false,
    bookmarks: [],
    hiddenPages: [],
    ...overrides
  }
}

function hiddenPage(pageRef: string, originalIndex: number): HiddenPage {
  return {
    pageRef,
    label: pageRef.split('/').pop() ?? pageRef,
    originalIndex,
    hiddenAt: '2026-01-02T00:00:00.000Z'
  }
}

function seriesRecord(
  seriesPath: string,
  volumes: ComicSummary[],
  overrides: Partial<SeriesSummary> = {}
): SeriesSummary {
  return {
    seriesPath,
    title: seriesPath.split('/').pop() ?? seriesPath,
    customTitle: null,
    author: '',
    year: null,
    status: null,
    tags: [],
    volumes,
    ...overrides
  }
}

function metadataDetail(
  seriesPath: string,
  overrides: Partial<SeriesMetadataDetail> = {}
): SeriesMetadataDetail {
  return {
    seriesPath,
    customTitle: null,
    author: '',
    year: null,
    status: null,
    tags: [],
    tagsManual: false,
    autoYear: null,
    autoAuthor: '',
    autoTags: [],
    ...overrides
  }
}

function snapshot(
  comics: ComicSummary[],
  series: SeriesSummary[] = []
): LibrarySnapshot {
  return { watchedFolders: [], comics, series }
}

function makeCtx(lib: LibrarySnapshot) {
  const store = {
    getSnapshot: vi.fn(() => lib),
    removeWatchedFolder: vi.fn(),
    addWatchedFolder: vi.fn(),
    applyScan: vi.fn(),
    saveProgress: vi.fn(),
    getComic: vi.fn(),
    setComicCover: vi.fn(() => true),
    relinkComic: vi.fn(() => 'ok'),
    removeComic: vi.fn(() => true),
    removeMissingComics: vi.fn(() => 1),
    updateComic: vi.fn(),
    updateSeries: vi.fn(),
    getSeriesMetadata: vi.fn(),
    reorderVolumes: vi.fn(() => true),
    relinkSeries: vi.fn((): SeriesRelinkResult => ({ ok: true, movedVolumes: 1 })),
    getBookmarks: vi.fn((): Bookmark[] => []),
    toggleBookmark: vi.fn((): Bookmark[] => []),
    getPageState: vi.fn((): ComicPageState | null => null),
    getHiddenPages: vi.fn((): HiddenPage[] => []),
    hidePages: vi.fn(
      (): PageVisibilityResult => ({ ok: false, reason: 'not-found' })
    ),
    restorePages: vi.fn(
      (): PageVisibilityResult => ({ ok: false, reason: 'not-found' })
    ),
    restoreAllHiddenPages: vi.fn(
      (): PageVisibilityResult => ({ ok: false, reason: 'not-found' })
    ),
    hasPage: vi.fn((_ref?: string) => true),
    hasCover: vi.fn((_ref?: string) => true),
    hasEpub: vi.fn((_path?: string) => true),
    hasImage: vi.fn(() => true)
  }
  const watcher = { watch: vi.fn() }
  const archives = { hasPage: vi.fn((_ref?: string) => false) }
  return {
    ctx: {
      store: store as unknown as LibraryStore,
      watcher: watcher as unknown as WatcherService,
      refreshAll: vi.fn(),
      archives
    },
    store,
    watcher,
    archives
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.send.mockClear()
  mocks.assetSize.mockReset()
  mocks.assetSize.mockResolvedValue({ width: 12, height: 34 })
  openDialog.mockReset()
})

describe('registerIpc', () => {
  it('移除监控文件夹后推送 library:changed', () => {
    const lib = snapshot([])
    const { ctx, store, watcher } = makeCtx(lib)
    registerIpc(ctx)

    mocks.handlers.get('library:removeWatchedFolder')!({}, '/comics')

    expect(store.removeWatchedFolder).toHaveBeenCalledWith('/comics')
    expect(watcher.watch).toHaveBeenCalledWith([])
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('打开卷时用可见页状态填充并返回系列信息', () => {
    const comic = comicRecord('/r/Vol 1', false, '/r/Series')
    const series = seriesRecord('/r/Series', [comic], {
      title: 'Series',
      author: '作者甲'
    })
    const lib = snapshot([comic], [series])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    store.getComic.mockReturnValue({
      ...comic,
      pageCount: 2,
      imagePaths: ['/r/Vol 1/1.webp', '/r/Vol 1/2.webp'],
      lastPageIndex: 3,
      locator: null
    })
    store.getPageState.mockReturnValue(
      pageState({
        imagePaths: ['/r/Vol 1/1.webp', '/r/Vol 1/2.webp'],
        pageCount: 2,
        lastPageIndex: 3,
        progress: 0.5,
        isFinished: true
      })
    )

    const result = mocks.handlers.get('comic:open')!({}, '/r/Vol 1')
    expect(result).toEqual({
      folderPath: '/r/Vol 1',
      seriesPath: '/r/Series',
      title: 'Vol 1',
      seriesTitle: 'Series',
      volumeTitle: '第 1 卷',
      author: '作者甲',
      kind: 'images',
      epubMode: null,
      reader: 'pages',
      pageCount: 2,
      progress: 0.5,
      isFinished: true,
      locator: null,
      imagePaths: ['/r/Vol 1/1.webp', '/r/Vol 1/2.webp'],
      lastPageIndex: 3,
      bookmarks: [],
      previousVolume: null,
      nextVolume: null
    })
    expect(store.getPageState).toHaveBeenCalledWith('/r/Vol 1')
  })

  it('更新系列元数据后推送', () => {
    const lib = snapshot([], [seriesRecord('/r/Series', [])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const metadata = { customTitle: '海境物语', author: '作者甲' }

    mocks.handlers.get('series:update')!({}, '/r/Series', metadata)

    expect(store.updateSeries).toHaveBeenCalledWith('/r/Series', metadata)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('设置封面成功后推送 library:changed', () => {
    const comic = comicRecord('/r/A', false)
    const lib = snapshot([comic], [seriesRecord('/r', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    store.setComicCover.mockReturnValue(true)

    expect(mocks.handlers.get('comic:setCover')!({}, '/r/A', '/r/A/2.webp')).toBe(true)
    expect(store.setComicCover).toHaveBeenCalledWith('/r/A', '/r/A/2.webp')
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('设置封面失败时不推送', () => {
    const comic = comicRecord('/r/A', false)
    const lib = snapshot([comic], [seriesRecord('/r', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    store.setComicCover.mockReturnValue(false)

    expect(
      mocks.handlers.get('comic:setCover')!({}, '/r/A', '/r/other/1.webp')
    ).toBe(false)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('重新定位成功后推送 library:changed', async () => {
    const root = makeTempRoot()
    const newDir = makeComicDir(root, 'New', ['1.webp'])
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newDir] })
    store.relinkComic.mockReturnValue('ok')

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, '/old/A')).toEqual({ ok: true })

    expect(openDialog).toHaveBeenCalledWith(
      expect.objectContaining({ properties: ['openDirectory'] })
    )
    expect(store.relinkComic).toHaveBeenCalledWith(
      '/old/A',
      expect.objectContaining({ folderPath: newDir, title: 'New' })
    )
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('取消选择时不改动', async () => {
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: true, filePaths: [] })

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, '/old/A')).toEqual({ ok: false, reason: 'canceled' })
    expect(store.relinkComic).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('目标没有图片时提示', async () => {
    const root = makeTempRoot()
    const empty = makeDir(root, 'Empty')
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [empty] })

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, '/old/A')).toEqual({ ok: false, reason: 'no-images' })
    expect(store.relinkComic).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('目标重复时提示', async () => {
    const root = makeTempRoot()
    const newDir = makeComicDir(root, 'New', ['1.webp'])
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newDir] })
    store.relinkComic.mockReturnValue('duplicate')

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, '/old/A')).toEqual({ ok: false, reason: 'duplicate' })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('找不到记录或正常卷不打开选择框', async () => {
    const empty = makeCtx(snapshot([]))
    registerIpc(empty.ctx)
    expect(await mocks.handlers.get('comic:relink')!({}, '/old/A')).toEqual({
      ok: false,
      reason: 'not-found'
    })
    expect(openDialog).not.toHaveBeenCalled()

    mocks.handlers.clear()
    const comic = comicRecord('/old/A', false)
    const normal = makeCtx(snapshot([comic], [seriesRecord('/old', [comic])]))
    registerIpc(normal.ctx)
    expect(await mocks.handlers.get('comic:relink')!({}, '/old/A')).toEqual({
      ok: false,
      reason: 'not-missing'
    })
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('移除丢失记录成功后推送', async () => {
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    store.removeComic.mockReturnValue(true)

    await mocks.handlers.get('comic:remove')!({}, '/old/A')
    expect(store.removeComic).toHaveBeenCalledWith('/old/A')
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('清理全部丢失后返回数量并推送', () => {
    const comic = comicRecord('/old/A', true)
    const lib = snapshot([comic], [seriesRecord('/old', [comic])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    store.removeMissingComics.mockReturnValue(2)

    expect(mocks.handlers.get('comic:removeMissing')!({})).toBe(2)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })
})


describe('series reorder', () => {
  it('validates and broadcasts a successful reorder', () => {
    const lib = snapshot([], [seriesRecord('/r/Series', [])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const handler = mocks.handlers.get('series:reorderVolumes')!
    const paths = ['/r/Series/Vol 2', '/r/Series/Vol 1']

    expect(handler({}, '/r/Series', paths)).toBe(true)
    expect(store.reorderVolumes).toHaveBeenCalledWith('/r/Series', paths)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)

    expect(handler({}, '/r/Series', ['/r/Series/Vol 1', 1])).toBe(false)
    expect(store.reorderVolumes).toHaveBeenCalledTimes(1)
  })
})


describe('series relink IPC', () => {
  function oldSeriesSnapshot(): LibrarySnapshot {
    const comics = [
      comicRecord('/old/Series/Vol 1', true, '/old/Series'),
      comicRecord('/old/Series/Vol 2', true, '/old/Series')
    ]
    return snapshot(comics, [seriesRecord('/old/Series', comics)])
  }

  it('scans the selected folder and broadcasts on success', async () => {
    const root = makeTempRoot()
    const newSeries = makeDir(root, 'Series')
    const vol1 = makeComicDir(newSeries, 'Vol 1', ['1.webp'])
    const vol2 = makeComicDir(newSeries, 'Vol 2', ['2.webp'])
    const lib = oldSeriesSnapshot()
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newSeries] })
    store.relinkSeries.mockReturnValue({ ok: true, movedVolumes: 2 })

    const handler = mocks.handlers.get('series:relink')!
    expect(await handler({}, '/old/Series')).toEqual({ ok: true, movedVolumes: 2 })

    expect(openDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: ['openDirectory'],
        defaultPath: '/old'
      })
    )
    expect(store.relinkSeries).toHaveBeenCalledWith(
      '/old/Series',
      expect.arrayContaining([
        expect.objectContaining({ folderPath: vol1, seriesPath: newSeries }),
        expect.objectContaining({ folderPath: vol2, seriesPath: newSeries })
      ])
    )
    const relinkCall = store.relinkSeries.mock.calls[0] as unknown as [
      string,
      { folderPath: string; seriesPath: string }[]
    ]
    expect(relinkCall[1]).toHaveLength(2)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('treats a selected folder with direct images as a single volume', async () => {
    const root = makeTempRoot()
    const newComic = makeComicDir(root, 'Moved', ['1.webp'])
    const lib = oldSeriesSnapshot()
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newComic] })
    store.relinkSeries.mockReturnValue({ ok: true, movedVolumes: 1 })

    expect(await mocks.handlers.get('series:relink')!({}, '/old/Series')).toEqual({
      ok: true,
      movedVolumes: 1
    })
    expect(store.relinkSeries).toHaveBeenCalledWith('/old/Series', [
      expect.objectContaining({ folderPath: newComic, seriesPath: newComic })
    ])
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('returns canceled without scanning or broadcasting', async () => {
    const { ctx, store } = makeCtx(oldSeriesSnapshot())
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: true, filePaths: [] })

    expect(await mocks.handlers.get('series:relink')!({}, '/old/Series')).toEqual({
      ok: false,
      reason: 'canceled'
    })
    expect(store.relinkSeries).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('maps store failures without broadcasting', async () => {
    const root = makeTempRoot()
    const newSeries = makeDir(root, 'Series')
    const { ctx, store } = makeCtx(oldSeriesSnapshot())
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newSeries] })
    store.relinkSeries.mockReturnValue({
      ok: false,
      reason: 'no-matching-volumes'
    })

    expect(await mocks.handlers.get('series:relink')!({}, '/old/Series')).toEqual({
      ok: false,
      reason: 'no-matching-volumes'
    })
    expect(store.relinkSeries).toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('returns missing when the selected folder is unavailable', async () => {
    const missing = join(makeTempRoot(), 'gone')
    const { ctx, store } = makeCtx(oldSeriesSnapshot())
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [missing] })

    expect(await mocks.handlers.get('series:relink')!({}, '/old/Series')).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(store.relinkSeries).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('maps a not-found store result without broadcasting', async () => {
    const root = makeTempRoot()
    const directory = makeDir(root, 'Series')
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [directory] })
    store.relinkSeries.mockReturnValue({ ok: false, reason: 'not-found' })

    expect(await mocks.handlers.get('series:relink')!({}, '/old/Series')).toEqual({
      ok: false,
      reason: 'not-found'
    })
    expect(store.relinkSeries).toHaveBeenCalledWith('/old/Series', [])
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('rejects a non-string series path without opening the picker', async () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)

    expect(await mocks.handlers.get('series:relink')!({}, 42)).toEqual({
      ok: false,
      reason: 'not-found'
    })
    expect(openDialog).not.toHaveBeenCalled()
    expect(store.relinkSeries).not.toHaveBeenCalled()
  })
})


describe('series metadata IPC', () => {
  it('returns metadata detail for a valid path', () => {
    const detail = metadataDetail('/r/Series', {
      customTitle: '海境物语',
      author: '作者甲',
      year: 2018,
      status: 'completed',
      tags: ['奇幻'],
      tagsManual: true,
      autoYear: 2017,
      autoAuthor: '自动作者',
      autoTags: ['冒险']
    })
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.getSeriesMetadata.mockReturnValue(detail)
    const handler = mocks.handlers.get('series:metadata')!

    expect(handler({}, '/r/Series')).toEqual(detail)
    expect(store.getSeriesMetadata).toHaveBeenCalledWith('/r/Series')
    expect(handler({}, 42)).toBeNull()
    expect(store.getSeriesMetadata).toHaveBeenCalledTimes(1)
  })

  it('broadcasts after a full metadata update', () => {
    const lib = snapshot([], [seriesRecord('/r/Series', [])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const metadata = {
      customTitle: '海境物语',
      author: '作者甲',
      year: 2018,
      status: 'completed' as const,
      tags: ['奇幻', '科幻'],
      tagsMode: 'manual' as const
    }

    mocks.handlers.get('series:update')!({}, '/r/Series', metadata)

    expect(store.updateSeries).toHaveBeenCalledWith('/r/Series', metadata)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)
  })

  it('ignores malformed metadata payloads', () => {
    const lib = snapshot([], [seriesRecord('/r/Series', [])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const handler = mocks.handlers.get('series:update')!
    const invalid = [
      null,
      { author: 1 },
      { customTitle: 1 },
      { year: '2018' },
      { year: 2018.5 },
      { status: 'unknown' },
      { tags: [1] },
      { tagsMode: 'both' }
    ]

    for (const metadata of invalid) handler({}, '/r/Series', metadata)
    handler({}, 42, { author: '作者' })

    expect(store.updateSeries).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })
})


describe('bookmarks IPC', () => {
  it('lists and toggles bookmarks', () => {
    const lib = snapshot([], [seriesRecord('/r/Series', [])])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const bookmark: Bookmark = {
      id: 1,
      pageIndex: 2,
      locator: null,
      label: null,
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    store.getBookmarks.mockReturnValue([bookmark])
    store.toggleBookmark.mockReturnValue([bookmark])

    expect(mocks.handlers.get('bookmarks:get')!({}, '/r/Vol 1')).toEqual([bookmark])
    expect(store.getBookmarks).toHaveBeenCalledWith('/r/Vol 1')
    expect(mocks.handlers.get('bookmarks:toggle')!({}, '/r/Vol 1', 2)).toEqual([bookmark])
    expect(store.toggleBookmark).toHaveBeenCalledWith('/r/Vol 1', 2, null, null)
    expect(mocks.handlers.get('bookmarks:toggle')!({}, '/r/Vol 1', 1.5)).toEqual([])
  })
})


describe('page size IPC', () => {
  it('returns dimensions for an allowed page', async () => {
    const root = makeTempRoot()
    const file = join(root, 'page.png')
    await sharp({
      create: { width: 12, height: 34, channels: 3, background: '#9F4F48' }
    })
      .png()
      .toFile(file)
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.hasPage.mockImplementation(ref => ref === file)
    const handler = mocks.handlers.get('page:size')!
    expect(await handler({}, file)).toEqual({ width: 12, height: 34 })
    expect(await handler({}, '/tmp/itsuka-missing-page.png')).toBeNull()
  })

  it('allows archive refs through the archive session access', async () => {
    const { ctx, store, archives } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const ref = archivePageRef('session-1', 0)
    store.hasPage.mockReturnValue(false)
    archives.hasPage.mockImplementation(value => value === ref)
    expect(await mocks.handlers.get('page:size')!({}, ref)).toEqual({
      width: 12,
      height: 34
    })
    expect(mocks.assetSize).toHaveBeenCalledWith(ref)
  })

  it('rejects archive refs when neither store nor session grants access', async () => {
    const { ctx, store, archives } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.hasPage.mockReturnValue(false)
    archives.hasPage.mockReturnValue(false)
    expect(
      await mocks.handlers.get('page:size')!({}, archivePageRef('missing', 0))
    ).toBeNull()
    expect(mocks.assetSize).not.toHaveBeenCalled()
  })
})

describe('document volume open IPC', () => {
  it('opens pdf and epub-image volumes through the page reader', () => {
    const pdfRef = pdfPageRef('/r/Book.pdf', 0)
    const pdf = fullComic('/r/Book.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfRef]
    })
    const pdfSeries = seriesRecord('/r/Series', [pdf])
    const pdfCtx = makeCtx(snapshot([pdf], [pdfSeries]))
    registerIpc(pdfCtx.ctx)
    pdfCtx.store.getComic.mockReturnValue(pdf)
    pdfCtx.store.getPageState.mockReturnValue(
      pageState({ imagePaths: [pdfRef], pageCount: 1 })
    )
    expect(mocks.handlers.get('comic:open')!({}, '/r/Book.pdf')).toMatchObject({
      kind: 'pdf',
      reader: 'pages',
      pageCount: 1,
      imagePaths: [pdfRef]
    })

    mocks.handlers.clear()
    const epub = fullComic('/r/Comic.epub', {
      kind: 'epub',
      epubMode: 'images',
      pageCount: 2,
      imagePaths: ['epub:/r/Comic.epub#0']
    })
    const epubCtx = makeCtx(snapshot([epub], [seriesRecord('/r/Series', [epub])]))
    registerIpc(epubCtx.ctx)
    epubCtx.store.getComic.mockReturnValue(epub)
    epubCtx.store.getPageState.mockReturnValue(
      pageState({ imagePaths: ['epub:/r/Comic.epub#0'], pageCount: 2 })
    )
    expect(mocks.handlers.get('comic:open')!({}, '/r/Comic.epub')).toMatchObject({
      kind: 'epub',
      epubMode: 'images',
      reader: 'pages',
      pageCount: 2
    })
  })

  it('opens reflowable epub volumes through the epub reader', () => {
    const epub = fullComic('/r/Novel.epub', {
      kind: 'epub',
      epubMode: 'reflowable',
      pageCount: 10,
      progress: 0.42,
      imagePaths: [],
      locator: 'epubcfi(/6/8)'
    })
    const { ctx, store } = makeCtx(
      snapshot([epub], [seriesRecord('/r/Series', [epub])])
    )
    registerIpc(ctx)
    store.getComic.mockReturnValue(epub)
    store.getPageState.mockReturnValue(
      pageState({ pageCount: 10, progress: 0.42 })
    )
    const result = mocks.handlers.get('comic:open')!({}, '/r/Novel.epub')
    expect(result).toMatchObject({
      kind: 'epub',
      epubMode: 'reflowable',
      reader: 'epub',
      pageCount: 10,
      progress: 0.42,
      locator: 'epubcfi(/6/8)',
      imagePaths: []
    })
  })

  it('refuses issue, missing and volumes with no pages at all', () => {
    const cases: Array<{
      comic: Partial<ComicRecord>
      state: ComicPageState | null
    }> = [
      { comic: { issue: 'pdf-invalid' }, state: pageState({ pageCount: 1 }) },
      { comic: { isMissing: true }, state: pageState({ pageCount: 1 }) },
      { comic: {}, state: null },
      // 全部页行都没了且没有隐藏行:没有任何内容可恢复,仍然拒绝
      { comic: {}, state: pageState({ pageCount: 0, hiddenPages: [] }) }
    ]
    for (const item of cases) {
      mocks.handlers.clear()
      const comic = fullComic('/r/Bad.pdf', { kind: 'pdf', pageCount: 1, ...item.comic })
      const { ctx, store } = makeCtx(
        snapshot([comic], [seriesRecord('/r/Series', [comic])])
      )
      registerIpc(ctx)
      store.getComic.mockReturnValue(comic)
      store.getPageState.mockReturnValue(item.state)
      expect(mocks.handlers.get('comic:open')!({}, '/r/Bad.pdf')).toBeNull()
    }
  })

  it('opens a volume whose every page is hidden instead of refusing', () => {
    const comic = fullComic('/r/Series/Vol 1')
    const series = seriesRecord('/r/Series', [comic])
    const { ctx, store } = makeCtx(snapshot([comic], [series]))
    registerIpc(ctx)
    store.getComic.mockReturnValue(comic)
    store.getPageState.mockReturnValue(
      pageState({
        imagePaths: [],
        pageCount: 0,
        hiddenPages: [hiddenPage('/r/Series/Vol 1/1.webp', 0)]
      })
    )

    const result = mocks.handlers.get('comic:open')!({}, '/r/Series/Vol 1')
    expect(result).toMatchObject({
      folderPath: '/r/Series/Vol 1',
      reader: 'pages',
      pageCount: 0,
      lastPageIndex: 0,
      imagePaths: []
    })
  })

  it('skips missing and issue volumes when picking the next volume', () => {
    const current = fullComic('/r/Series/1.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/1.pdf', 0)]
    })
    const missing = fullComic('/r/Series/2.pdf', {
      kind: 'pdf',
      isMissing: true,
      pageCount: 1
    })
    const issue = fullComic('/r/Series/3.epub', {
      kind: 'epub',
      issue: 'epub-drm',
      pageCount: 0
    })
    const next = fullComic('/r/Series/4.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/4.pdf', 0)]
    })
    const series = seriesRecord('/r/Series', [current, missing, issue, next])
    const { ctx, store } = makeCtx(snapshot([current, missing, issue, next], [series]))
    registerIpc(ctx)
    store.getComic.mockReturnValue(current)
    store.getPageState.mockReturnValue(
      pageState({
        imagePaths: [pdfPageRef('/r/Series/1.pdf', 0)],
        pageCount: 1
      })
    )
    expect(mocks.handlers.get('comic:open')!({}, '/r/Series/1.pdf')).toMatchObject({
      nextVolume: { folderPath: '/r/Series/4.pdf', title: '第 4 卷' }
    })
  })
})

describe('comic open visibility and adjacent volumes IPC', () => {
  it('returns visible pages and previous/next volumes skipping missing and issue', () => {
    const prev = fullComic('/r/Series/0.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/0.pdf', 0)]
    })
    const prevMissing = fullComic('/r/Series/0m.pdf', { kind: 'pdf', isMissing: true })
    const prevIssue = fullComic('/r/Series/0i.epub', { kind: 'epub', issue: 'epub-drm' })
    const current = fullComic('/r/Series/3.pdf', {
      kind: 'pdf',
      pageCount: 3,
      imagePaths: [
        pdfPageRef('/r/Series/3.pdf', 0),
        pdfPageRef('/r/Series/3.pdf', 1),
        pdfPageRef('/r/Series/3.pdf', 2)
      ],
      lastPageIndex: 2
    })
    const nextMissing = fullComic('/r/Series/4.pdf', {
      kind: 'pdf',
      isMissing: true,
      pageCount: 1
    })
    const nextIssue = fullComic('/r/Series/5.epub', {
      kind: 'epub',
      issue: 'epub-drm',
      pageCount: 0
    })
    const next = fullComic('/r/Series/6.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/6.pdf', 0)]
    })
    const series = seriesRecord('/r/Series', [
      prev,
      prevMissing,
      prevIssue,
      current,
      nextMissing,
      nextIssue,
      next
    ])
    const bookmark: Bookmark = {
      id: 1,
      pageIndex: 1,
      locator: null,
      label: null,
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    const { ctx, store } = makeCtx(
      snapshot(
        [prev, prevMissing, prevIssue, current, nextMissing, nextIssue, next],
        [series]
      )
    )
    registerIpc(ctx)
    store.getComic.mockReturnValue(current)
    store.getPageState.mockReturnValue(
      pageState({
        imagePaths: [pdfPageRef('/r/Series/3.pdf', 0), pdfPageRef('/r/Series/3.pdf', 2)],
        pageCount: 2,
        lastPageIndex: 1,
        bookmarks: [bookmark],
        hiddenPages: [hiddenPage(pdfPageRef('/r/Series/3.pdf', 1), 1)]
      })
    )

    expect(
      mocks.handlers.get('comic:open')!({}, '/r/Series/3.pdf')
    ).toMatchObject({
      imagePaths: [pdfPageRef('/r/Series/3.pdf', 0), pdfPageRef('/r/Series/3.pdf', 2)],
      pageCount: 2,
      lastPageIndex: 1,
      bookmarks: [bookmark],
      previousVolume: { folderPath: '/r/Series/0.pdf', title: '第 1 卷' },
      nextVolume: { folderPath: '/r/Series/6.pdf', title: '第 7 卷' }
    })
  })

  it('returns null adjacent volumes at series boundaries', () => {
    const first = fullComic('/r/Series/A.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/A.pdf', 0)]
    })
    const last = fullComic('/r/Series/B.pdf', {
      kind: 'pdf',
      pageCount: 1,
      imagePaths: [pdfPageRef('/r/Series/B.pdf', 0)]
    })
    const series = seriesRecord('/r/Series', [first, last])
    const { ctx, store } = makeCtx(snapshot([first, last], [series]))
    registerIpc(ctx)
    store.getComic.mockReturnValue(first)
    store.getPageState.mockReturnValue(
      pageState({ imagePaths: [pdfPageRef('/r/Series/A.pdf', 0)], pageCount: 1 })
    )
    const result = mocks.handlers.get('comic:open')!({}, '/r/Series/A.pdf')
    expect(result).toMatchObject({ previousVolume: null })
    expect(result).toMatchObject({
      nextVolume: { folderPath: '/r/Series/B.pdf', title: '第 2 卷' }
    })
  })
})

describe('page visibility IPC', () => {
  it('lists hidden pages for a volume', () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const hidden = [hiddenPage('/r/Vol/1.webp', 0)]
    store.getHiddenPages.mockReturnValue(hidden)

    expect(mocks.handlers.get('comic:hiddenPages')!({}, '/r/Vol')).toEqual(hidden)
    expect(store.getHiddenPages).toHaveBeenCalledWith('/r/Vol')
  })

  it('returns an empty list for malformed hidden-pages input', () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const handler = mocks.handlers.get('comic:hiddenPages')!

    expect(handler({}, 42)).toEqual([])
    expect(handler({}, null)).toEqual([])
    expect(handler({})).toEqual([])
    expect(store.getHiddenPages).not.toHaveBeenCalled()
  })

  it('delegates hide, restore and restore-all to the store and broadcasts on success', () => {
    const lib = snapshot([])
    const { ctx, store } = makeCtx(lib)
    registerIpc(ctx)
    const ok: PageVisibilityResult = {
      ok: true,
      state: pageState({ imagePaths: ['/r/Vol/1.webp'], pageCount: 1 })
    }
    store.hidePages.mockReturnValue(ok)
    store.restorePages.mockReturnValue(ok)
    store.restoreAllHiddenPages.mockReturnValue(ok)
    const refs = ['/r/Vol/2.webp']

    expect(
      mocks.handlers.get('comic:hidePages')!({}, '/r/Vol', refs, 0)
    ).toEqual(ok)
    expect(store.hidePages).toHaveBeenCalledWith('/r/Vol', refs, 0)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', lib)

    expect(
      mocks.handlers.get('comic:restorePages')!({}, '/r/Vol', refs, 2)
    ).toEqual(ok)
    expect(store.restorePages).toHaveBeenCalledWith('/r/Vol', refs, 2)
    expect(mocks.send).toHaveBeenCalledTimes(2)

    expect(
      mocks.handlers.get('comic:restoreAllHiddenPages')!({}, '/r/Vol', 1)
    ).toEqual(ok)
    expect(store.restoreAllHiddenPages).toHaveBeenCalledWith('/r/Vol', 1)
    expect(mocks.send).toHaveBeenCalledTimes(3)
    expect(mocks.send).toHaveBeenLastCalledWith('library:changed', lib)
  })

  it('returns store failures unchanged without broadcasting', () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const notFound: PageVisibilityResult = { ok: false, reason: 'not-found' }
    store.hidePages.mockReturnValue(notFound)
    store.restorePages.mockReturnValue(notFound)
    store.restoreAllHiddenPages.mockReturnValue(notFound)
    const refs = ['/r/Vol/2.webp']

    expect(
      mocks.handlers.get('comic:hidePages')!({}, '/r/Vol', refs, 0)
    ).toEqual(notFound)
    expect(
      mocks.handlers.get('comic:restorePages')!({}, '/r/Vol', refs, 2)
    ).toEqual(notFound)
    expect(
      mocks.handlers.get('comic:restoreAllHiddenPages')!({}, '/r/Vol', 1)
    ).toEqual(notFound)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('rejects malformed visibility arguments without touching the store', () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const invalid = { ok: false, reason: 'invalid' as const }

    const hide = mocks.handlers.get('comic:hidePages')!
    const restore = mocks.handlers.get('comic:restorePages')!
    const restoreAll = mocks.handlers.get('comic:restoreAllHiddenPages')!

    // 非字符串路径
    expect(hide({}, 42, ['/r/Vol/1.webp'], 0)).toEqual(invalid)
    expect(restore({}, null, ['/r/Vol/1.webp'], 0)).toEqual(invalid)
    expect(restoreAll({}, 42, 0)).toEqual(invalid)
    // 页引用不是数组、为空或含非字符串
    expect(hide({}, '/r/Vol', '1.webp', 0)).toEqual(invalid)
    expect(hide({}, '/r/Vol', [], 0)).toEqual(invalid)
    expect(hide({}, '/r/Vol', [1], 0)).toEqual(invalid)
    expect(restore({}, '/r/Vol', ['ok', null], 0)).toEqual(invalid)
    // 索引不是整数
    expect(hide({}, '/r/Vol', ['/r/Vol/1.webp'], 1.5)).toEqual(invalid)
    expect(hide({}, '/r/Vol', ['/r/Vol/1.webp'], '0')).toEqual(invalid)
    expect(restore({}, '/r/Vol', ['/r/Vol/1.webp'], NaN)).toEqual(invalid)
    expect(restoreAll({}, '/r/Vol', 2.5)).toEqual(invalid)
    expect(restoreAll({}, '/r/Vol', null)).toEqual(invalid)

    expect(store.hidePages).not.toHaveBeenCalled()
    expect(store.restorePages).not.toHaveBeenCalled()
    expect(store.restoreAllHiddenPages).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })
})

describe('read epub IPC', () => {
  it('returns an ArrayBuffer for library epubs', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.epub')
    writeFileSync(file, 'epub-bytes')
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.hasEpub.mockReturnValue(true)
    const result = (await mocks.handlers.get('comic:readEpub')!({}, file)) as ArrayBuffer
    expect(result).toBeInstanceOf(ArrayBuffer)
    expect(result.byteLength).toBe(10)
  })

  it('rejects non-library and non-epub paths', async () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.hasEpub.mockReturnValue(false)
    expect(await mocks.handlers.get('comic:readEpub')!({}, '/nope.epub')).toBeNull()
    expect(await mocks.handlers.get('comic:readEpub')!({}, 3)).toBeNull()
  })
})

describe('page size and progress IPC for documents', () => {
  it('uses getAssetSize for page refs and rejects library-external refs', async () => {
    const ref = pdfPageRef('/r/Book.pdf', 0)
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    store.hasPage.mockReturnValue(true)
    const handler = mocks.handlers.get('page:size')!
    expect(await handler({}, ref)).toEqual({ width: 12, height: 34 })
    expect(mocks.assetSize).toHaveBeenCalledWith(ref)

    store.hasPage.mockReturnValue(false)
    expect(await handler({}, ref)).toBeNull()
    expect(mocks.assetSize).toHaveBeenCalledTimes(1)
  })

  it('passes locator and label through bookmark and progress handlers', () => {
    const { ctx, store } = makeCtx(snapshot([]))
    registerIpc(ctx)
    mocks.handlers.get('bookmarks:toggle')!(
      {},
      '/r/Novel.epub',
      3,
      'epubcfi(/6/8)',
      '第三章'
    )
    expect(store.toggleBookmark).toHaveBeenCalledWith(
      '/r/Novel.epub',
      3,
      'epubcfi(/6/8)',
      '第三章'
    )

    mocks.handlers.get('progress:save')!(
      {},
      '/r/Novel.epub',
      3,
      0.42,
      false,
      'epubcfi(/6/8)'
    )
    expect(store.saveProgress).toHaveBeenCalledWith(
      '/r/Novel.epub',
      3,
      0.42,
      false,
      'epubcfi(/6/8)'
    )
  })
})

describe('relink document IPC', () => {
  it('uses an openFile dialog for pdf volumes', async () => {
    const root = makeTempRoot()
    const pdf = join(root, 'book.pdf')
    await writePdf(pdf, [{ width: 100, height: 100 }])
    const comic = fullComic('/old/Book.pdf', {
      kind: 'pdf',
      isMissing: true,
      pageCount: 1
    })
    const { ctx, store } = makeCtx(
      snapshot([comic], [seriesRecord('/old', [comic])])
    )
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [pdf] })
    store.relinkComic.mockReturnValue('ok')

    expect(await mocks.handlers.get('comic:relink')!({}, '/old/Book.pdf')).toEqual({
      ok: true
    })
    expect(openDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: ['openFile'],
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      })
    )
    expect(store.relinkComic).toHaveBeenCalledWith(
      '/old/Book.pdf',
      expect.objectContaining({ folderPath: pdf, kind: 'pdf' })
    )
  })
})
