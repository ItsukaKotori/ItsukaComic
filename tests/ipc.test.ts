import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dialog } from 'electron'
import type { ComicSummary, LibrarySnapshot } from '@shared/types'
import { makeComicDir, makeDir, makeTempRoot, makeArchive } from './helpers/fixtures'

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

function comicRecord(folderPath: string, isMissing: boolean): ComicSummary {
  return {
    folderPath,
    title: folderPath.split('/').pop() ?? folderPath,
    customTitle: null,
    author: '',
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

function makeCtx(snapshot: LibrarySnapshot) {
  const store = {
    getSnapshot: vi.fn(() => snapshot),
    removeWatchedFolder: vi.fn(),
    addWatchedFolder: vi.fn(),
    applyScan: vi.fn(),
    saveProgress: vi.fn(),
    getComic: vi.fn(),
    setComicCover: vi.fn(() => true),
    relinkComic: vi.fn(() => 'ok'),
    removeComic: vi.fn(() => true),
    removeMissingComics: vi.fn(() => 1)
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
    const snapshot: LibrarySnapshot = { watchedFolders: [], comics: [] }
    const { ctx, store, watcher } = makeCtx(snapshot)
    registerIpc(ctx)

    const handler = mocks.handlers.get('library:removeWatchedFolder')!
    handler({}, '/comics')

    expect(store.removeWatchedFolder).toHaveBeenCalledWith('/comics')
    expect(watcher.watch).toHaveBeenCalledWith([])
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })

  it('打开漫画时单独取页路径', () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/r/A', false)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    store.getComic.mockReturnValue({
      ...comicRecord('/r/A', false),
      imagePaths: ['/r/A/1.webp', '/r/A/2.webp'],
      lastPageIndex: 3
    })

    const result = mocks.handlers.get('comic:open')!({}, '/r/A')
    expect(result).toEqual({
      folderPath: '/r/A',
      title: 'A',
      author: '',
      imagePaths: ['/r/A/1.webp', '/r/A/2.webp'],
      lastPageIndex: 3
    })
    expect(store.getComic).toHaveBeenCalledWith('/r/A')
  })

  it('设置封面成功后推送 library:changed', () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/r/A', false)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    store.setComicCover.mockReturnValue(true)

    expect(
      mocks.handlers.get('comic:setCover')!({}, '/r/A', '/r/A/2.webp')
    ).toBe(true)
    expect(store.setComicCover).toHaveBeenCalledWith('/r/A', '/r/A/2.webp')
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })

  it('设置封面失败时不推送', () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/r/A', false)]
    }
    const { ctx, store } = makeCtx(snapshot)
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
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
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
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })

  it('丢失压缩包用文件选择器重新定位', async () => {
    const root = makeTempRoot()
    const cbz = await makeArchive(root, 'New.cbz', { '2.webp': 'x', '1.webp': 'x' })
    const oldPath = '/old/A.cbz'
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord(oldPath, true)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [cbz] })
    store.relinkComic.mockReturnValue('ok')

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, oldPath)).toEqual({ ok: true })

    expect(openDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: ['openFile'],
        filters: [
          expect.objectContaining({ extensions: ['cbz', 'zip'] })
        ]
      })
    )
    expect(store.relinkComic).toHaveBeenCalledWith(
      oldPath,
      expect.objectContaining({
        folderPath: cbz,
        title: 'New',
        imagePaths: expect.arrayContaining([expect.stringContaining('zip:')])
      })
    )
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })

  it('取消选择时不改动', async () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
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
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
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
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    openDialog.mockResolvedValue({ canceled: false, filePaths: [newDir] })
    store.relinkComic.mockReturnValue('duplicate')

    const handler = mocks.handlers.get('comic:relink')!
    expect(await handler({}, '/old/A')).toEqual({ ok: false, reason: 'duplicate' })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('找不到记录或正常漫画不打开选择框', async () => {
    const empty: LibrarySnapshot = { watchedFolders: [], comics: [] }
    const first = makeCtx(empty)
    registerIpc(first.ctx)
    expect(await mocks.handlers.get('comic:relink')!({}, '/old/A')).toEqual({
      ok: false,
      reason: 'not-found'
    })
    expect(openDialog).not.toHaveBeenCalled()

    mocks.handlers.clear()
    const normal: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', false)]
    }
    const second = makeCtx(normal)
    registerIpc(second.ctx)
    expect(await mocks.handlers.get('comic:relink')!({}, '/old/A')).toEqual({
      ok: false,
      reason: 'not-missing'
    })
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('移除丢失记录成功后推送', async () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    store.removeComic.mockReturnValue(true)

    await mocks.handlers.get('comic:remove')!({}, '/old/A')
    expect(store.removeComic).toHaveBeenCalledWith('/old/A')
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })

  it('清理全部丢失后返回数量并推送', () => {
    const snapshot: LibrarySnapshot = {
      watchedFolders: [],
      comics: [comicRecord('/old/A', true)]
    }
    const { ctx, store } = makeCtx(snapshot)
    registerIpc(ctx)
    store.removeMissingComics.mockReturnValue(2)

    expect(mocks.handlers.get('comic:removeMissing')!({})).toBe(2)
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })
})
