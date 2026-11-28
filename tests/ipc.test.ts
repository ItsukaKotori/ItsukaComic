import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dialog } from 'electron'
import type { Bookmark, ComicSummary, LibrarySnapshot, SeriesSummary } from '@shared/types'
import { join } from 'path'
import sharp from 'sharp'
import { makeComicDir, makeDir, makeTempRoot } from './helpers/fixtures'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const send = vi.fn()
  return { handlers, send }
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
    volumes,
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
    reorderVolumes: vi.fn(() => true),
    getBookmarks: vi.fn((): Bookmark[] => []),
    toggleBookmark: vi.fn((): Bookmark[] => []),
    hasPage: vi.fn(() => true),
    hasCover: vi.fn(() => true),
    hasEpub: vi.fn(() => true),
    hasImage: vi.fn(() => true)
  }
  const watcher = { watch: vi.fn() }
  return {
    ctx: {
      store: store as unknown as LibraryStore,
      watcher: watcher as unknown as WatcherService,
      refreshAll: vi.fn()
    },
    store,
    watcher
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.send.mockClear()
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

  it('打开卷时单独取页路径并返回系列信息', () => {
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
      imagePaths: ['/r/Vol 1/1.webp', '/r/Vol 1/2.webp'],
      lastPageIndex: 3,
      locator: null
    })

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
      pageCount: 0,
      progress: 0,
      isFinished: false,
      locator: null,
      imagePaths: ['/r/Vol 1/1.webp', '/r/Vol 1/2.webp'],
      lastPageIndex: 3,
      bookmarks: [],
      nextVolume: null
    })
    expect(store.getBookmarks).toHaveBeenCalledWith('/r/Vol 1')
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
    const { ctx } = makeCtx(snapshot([]))
    registerIpc(ctx)
    const handler = mocks.handlers.get('page:size')!
    expect(await handler({}, file)).toEqual({ width: 12, height: 34 })
    expect(await handler({}, '/tmp/itsuka-missing-page.png')).toBeNull()
  })
})
