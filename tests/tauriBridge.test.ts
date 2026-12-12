import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn()
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))

import { installTauriBridge } from '../src/renderer/src/tauri/bridge'

type BridgeWindow = { window: { comic: ComicApi } }

function bridge(): ComicApi {
  return (globalThis as unknown as BridgeWindow).window.comic
}

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.listen.mockReset()
  mocks.listen.mockResolvedValue(() => {})
  vi.stubGlobal('window', {})
})

describe('installTauriBridge', () => {
  it('routes getLibrary through the get_library command', async () => {
    const snapshot: LibrarySnapshot = {
      series: [],
      comics: [],
      watchedFolders: []
    }
    mocks.invoke.mockResolvedValue(snapshot)

    await installTauriBridge()

    await expect(bridge().getLibrary()).resolves.toBe(snapshot)
    expect(mocks.invoke).toHaveBeenCalledWith('get_library')
  })

  it('rejects unimplemented async methods but keeps subscriptions synchronous', async () => {
    await installTauriBridge()

    await expect(bridge().getPageFailure('/x')).rejects.toThrow(
      'not implemented in tauri yet: getPageFailure'
    )
    expect(typeof bridge().onLibraryChanged(() => {})).toBe('function')
  })

  it('is never a thenable and returns undefined for unknown non-string properties', async () => {
    await installTauriBridge()
    const api = bridge() as unknown as Record<PropertyKey, unknown>

    expect(api.then).toBeUndefined()
    expect(typeof api.then).not.toBe('function')
    expect(api[Symbol('unknown')]).toBeUndefined()
    await expect(Promise.resolve(api)).resolves.toBe(api)
  })

  it('routes addWatchedFolder, removeWatchedFolder and refreshAll through Tauri commands', async () => {
    mocks.invoke
      .mockResolvedValueOnce('/comics')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)

    await installTauriBridge()

    await expect(bridge().addWatchedFolder()).resolves.toBe('/comics')
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, 'add_watched_folder')

    await expect(bridge().addWatchedFolder()).resolves.toBeNull()
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'add_watched_folder')

    await expect(bridge().removeWatchedFolder('/comics')).resolves.toBeUndefined()
    expect(mocks.invoke).toHaveBeenNthCalledWith(3, 'remove_watched_folder', {
      path: '/comics'
    })

    await expect(bridge().refreshAll()).resolves.toBeUndefined()
    expect(mocks.invoke).toHaveBeenNthCalledWith(4, 'refresh_all')
  })

  it('routes onLibraryChanged through listen(library:changed) and cleans up on unlisten', async () => {
    let eventHandler: ((event: { payload: LibrarySnapshot }) => void) | undefined
    const unlistenSpy = vi.fn()
    mocks.listen.mockImplementation(async (_event, handler) => {
      eventHandler = handler as (event: { payload: LibrarySnapshot }) => void
      return unlistenSpy
    })

    await installTauriBridge()

    const received: LibrarySnapshot[] = []
    const off = bridge().onLibraryChanged(snapshot => received.push(snapshot))
    expect(typeof off).toBe('function')
    expect(mocks.listen).toHaveBeenCalledWith('library:changed', expect.any(Function))

    // Wait for listen() promise to settle
    await Promise.resolve()

    const first: LibrarySnapshot = {
      watchedFolders: ['/comics'],
      comics: [],
      series: []
    }
    eventHandler?.({ payload: first })
    expect(received).toEqual([first])

    off()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)

    // Subsequent events or duplicate unlisten calls are ignored
    eventHandler?.({ payload: { watchedFolders: [], comics: [], series: [] } })
    expect(received).toEqual([first])
    off()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
  })

  it('unregisters the Tauri listener if unlisten is called before listen resolves', async () => {
    let resolveListen!: (unlisten: () => void) => void
    let eventHandler: ((event: { payload: LibrarySnapshot }) => void) | undefined
    const unlistenSpy = vi.fn()
    mocks.listen.mockImplementation((_event, handler) => {
      eventHandler = handler as (event: { payload: LibrarySnapshot }) => void
      return new Promise<() => void>(resolve => {
        resolveListen = resolve
      })
    })

    await installTauriBridge()

    const received: LibrarySnapshot[] = []
    const off = bridge().onLibraryChanged(snapshot => received.push(snapshot))
    off()

    resolveListen(unlistenSpy)
    await Promise.resolve()

    expect(unlistenSpy).toHaveBeenCalledTimes(1)
    eventHandler?.({ payload: { watchedFolders: [], comics: [], series: [] } })
    expect(received).toEqual([])
  })

  it('throws synchronously from getPathForFile', async () => {
    await installTauriBridge()

    expect(() => bridge().getPathForFile({} as File)).toThrow(
      'not implemented in tauri yet: getPathForFile'
    )
  })
})


describe('installTauriBridge interactions', () => {
  it('routes library interaction methods through their commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().openComic('/lib/vol')
    expect(mocks.invoke).toHaveBeenLastCalledWith('open_comic_command', {
      folderPath: '/lib/vol'
    })

    await bridge().hidePages('/lib/vol', ['/p/1.webp'], 2)
    expect(mocks.invoke).toHaveBeenLastCalledWith('hide_pages_command', {
      folderPath: '/lib/vol',
      pageRefs: ['/p/1.webp'],
      currentVisibleIndex: 2
    })

    await bridge().toggleBookmark('/lib/vol', 1, 'epubcfi(/6/2)', 'Chapter')
    expect(mocks.invoke).toHaveBeenLastCalledWith('toggle_bookmark_command', {
      folderPath: '/lib/vol',
      pageIndex: 1,
      locator: 'epubcfi(/6/2)',
      label: 'Chapter'
    })

    await bridge().saveProgress('/lib/vol', 0, 0.5, false, null)
    expect(mocks.invoke).toHaveBeenLastCalledWith('save_progress_command', {
      folderPath: '/lib/vol',
      pageIndex: 0,
      progress: 0.5,
      isFinished: false,
      locator: null
    })
  })
})

describe('installTauriBridge relink and removal', () => {
  it('routes relink, removal, and metadata methods', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().relinkSeries('/lib/series')
    expect(mocks.invoke).toHaveBeenLastCalledWith('relink_series_command', {
      oldPath: '/lib/series'
    })

    await bridge().relinkComic('/lib/vol')
    expect(mocks.invoke).toHaveBeenLastCalledWith('relink_comic_command', {
      folderPath: '/lib/vol'
    })

    await bridge().removeMissingComics()
    expect(mocks.invoke).toHaveBeenLastCalledWith('remove_missing_comics_command')

    await bridge().removeComic('/lib/vol')
    expect(mocks.invoke).toHaveBeenLastCalledWith('remove_comic_command', {
      folderPath: '/lib/vol'
    })

    await bridge().getSeriesMetadata('/lib/series')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_series_metadata_command', {
      seriesPath: '/lib/series'
    })
  })
})


describe('installTauriBridge page size', () => {
  it('routes getPageSize through get_page_size', async () => {
    mocks.invoke.mockResolvedValue({ width: 120, height: 240 })
    await installTauriBridge()
    await expect(bridge().getPageSize('/lib/page.webp')).resolves.toEqual({
      width: 120,
      height: 240
    })
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_page_size', {
      pageRef: '/lib/page.webp'
    })
  })
})

describe('installTauriBridge readEpub', () => {
  it('routes readEpub and converts bytes to ArrayBuffer', async () => {
    mocks.invoke.mockResolvedValue([1, 2, 3])
    await installTauriBridge()
    const buffer = await bridge().readEpub('/lib/book.epub')
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect([...new Uint8Array(buffer!)]).toEqual([1, 2, 3])
    expect(mocks.invoke).toHaveBeenLastCalledWith('read_epub', {
      folderPath: '/lib/book.epub'
    })
  })
})
