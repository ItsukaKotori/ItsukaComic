import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ComicApi, ComicInfoPatch, LibrarySnapshot } from '@shared/types'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  onDragDropEvent: vi.fn()
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ onDragDropEvent: mocks.onDragDropEvent })
}))

import { installTauriBridge } from '../src/renderer/src/tauri/bridge'

type BridgeWindow = { window: { comic: ComicApi } }

function bridge(): ComicApi {
  return (globalThis as unknown as BridgeWindow).window.comic
}

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.listen.mockReset()
  mocks.listen.mockResolvedValue(() => {})
  mocks.onDragDropEvent.mockReset()
  mocks.onDragDropEvent.mockResolvedValue(() => {})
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

  it('keeps every update method routable and subscriptions synchronous', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await expect(bridge().getUpdateStatus()).resolves.toBeUndefined()
    expect(typeof bridge().onUpdateChanged(() => {})).toBe('function')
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

describe('installTauriBridge archives', () => {
  it('routes archive methods through their commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().openArchiveDialog()
    expect(mocks.invoke).toHaveBeenLastCalledWith('open_archive_dialog')

    await bridge().openArchivePath('/tmp/a.cbz')
    expect(mocks.invoke).toHaveBeenLastCalledWith('open_archive_path', {
      path: '/tmp/a.cbz'
    })

    await bridge().saveArchiveProgress('session-1', 3)
    expect(mocks.invoke).toHaveBeenLastCalledWith('save_archive_progress', {
      sessionId: 'session-1',
      pageIndex: 3
    })

    await bridge().closeArchive('session-1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('close_archive', {
      sessionId: 'session-1'
    })

    await bridge().getPageFailure('archive:session-1#3')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_page_failure', {
      pageRef: 'archive:session-1#3'
    })

    await bridge().getRecentArchives()
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_recent_archives')

    await bridge().removeRecentArchive('/tmp/a.cbz')
    expect(mocks.invoke).toHaveBeenLastCalledWith('remove_recent_archive', {
      path: '/tmp/a.cbz'
    })

    await bridge().clearRecentArchives()
    expect(mocks.invoke).toHaveBeenLastCalledWith('clear_recent_archives')
  })

  it('routes onArchiveCommand through listen(archive:command) and cleans up', async () => {
    type CommandEvent = { payload: 'open' | 'recent' }
    let eventHandler: ((event: CommandEvent) => void) | undefined
    const unlistenSpy = vi.fn()
    mocks.listen.mockImplementation(async (_event, handler) => {
      eventHandler = handler as (event: CommandEvent) => void
      return unlistenSpy
    })

    await installTauriBridge()

    const received: string[] = []
    const off = bridge().onArchiveCommand(command => received.push(command))
    expect(mocks.listen).toHaveBeenCalledWith('archive:command', expect.any(Function))

    await Promise.resolve()
    eventHandler?.({ payload: 'open' })
    eventHandler?.({ payload: 'recent' })
    expect(received).toEqual(['open', 'recent'])

    off()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
    eventHandler?.({ payload: 'open' })
    expect(received).toEqual(['open', 'recent'])
  })
})

describe('installTauriBridge file drops', () => {
  it('forwards native drop paths and returns an unlisten', async () => {
    type DropEvent = {
      payload:
        | { type: 'enter' | 'over' | 'drop'; paths: string[]; position: { x: number; y: number } }
        | { type: 'leave' }
    }
    let eventHandler: ((event: DropEvent) => void) | undefined
    const unlistenSpy = vi.fn()
    mocks.onDragDropEvent.mockImplementation(async handler => {
      eventHandler = handler as (event: DropEvent) => void
      return unlistenSpy
    })

    await installTauriBridge()
    const received: string[][] = []
    const off = bridge().onFileDrop(paths => received.push(paths))
    expect(mocks.onDragDropEvent).toHaveBeenCalledTimes(1)

    await Promise.resolve()
    eventHandler?.({
      payload: { type: 'enter', paths: ['/tmp/a.cbz'], position: { x: 0, y: 0 } }
    })
    eventHandler?.({
      payload: { type: 'drop', paths: ['/tmp/a.cbz'], position: { x: 0, y: 0 } }
    })
    expect(received).toEqual([['/tmp/a.cbz']])

    off()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
    eventHandler?.({
      payload: { type: 'drop', paths: ['/tmp/b.cbz'], position: { x: 0, y: 0 } }
    })
    expect(received).toEqual([['/tmp/a.cbz']])
  })
})

describe('installTauriBridge drag state', () => {
  it('forwards enter/over as active and leave/drop as inactive', async () => {
    type DropEvent = {
      payload:
        | { type: 'enter' | 'over' | 'drop'; paths: string[]; position: { x: number; y: number } }
        | { type: 'leave' }
    }
    let eventHandler: ((event: DropEvent) => void) | undefined
    mocks.onDragDropEvent.mockImplementation(async handler => {
      eventHandler = handler as (event: DropEvent) => void
      return () => {}
    })

    await installTauriBridge()
    const active: boolean[] = []
    const off = bridge().onFileDragActive(value => active.push(value))
    await Promise.resolve()

    eventHandler?.({ payload: { type: 'enter', paths: [], position: { x: 0, y: 0 } } })
    eventHandler?.({ payload: { type: 'over', paths: [], position: { x: 0, y: 0 } } })
    eventHandler?.({ payload: { type: 'leave' } })
    eventHandler?.({
      payload: { type: 'drop', paths: ['/tmp/a.cbz'], position: { x: 0, y: 0 } }
    })

    expect(active).toEqual([true, true, false, false])
    off()
  })
})

describe('installTauriBridge drop unlisten', () => {
  it('unregisters a native drag listener if unlisten is called before it resolves', async () => {
    let resolveListener!: (unlisten: () => void) => void
    const unlistenSpy = vi.fn()
    mocks.onDragDropEvent.mockImplementation(
      () =>
        new Promise<() => void>(resolve => {
          resolveListener = resolve
        })
    )

    await installTauriBridge()
    const off = bridge().onFileDrop(() => {})
    off()

    resolveListener(unlistenSpy)
    await Promise.resolve()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
  })
})

describe('installTauriBridge updates', () => {
  it('routes update methods through their commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().getUpdateStatus()
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_update_status')

    await bridge().checkForUpdates()
    expect(mocks.invoke).toHaveBeenLastCalledWith('check_for_updates')

    await bridge().downloadUpdate()
    expect(mocks.invoke).toHaveBeenLastCalledWith('download_update')

    await bridge().cancelUpdateDownload()
    expect(mocks.invoke).toHaveBeenLastCalledWith('cancel_update_download')

    await bridge().setAutoCheckUpdates(false)
    expect(mocks.invoke).toHaveBeenLastCalledWith('set_auto_check_updates', {
      enabled: false
    })

    await bridge().openUpdateRelease()
    expect(mocks.invoke).toHaveBeenLastCalledWith('open_update_release')

    await bridge().showDownloadedUpdate()
    expect(mocks.invoke).toHaveBeenLastCalledWith('show_downloaded_update')
  })

  it('listens to update:changed and forwards the payload', async () => {
    type StatusEvent = { payload: { phase: string } }
    let eventHandler: ((event: StatusEvent) => void) | undefined
    const unlistenSpy = vi.fn()
    mocks.listen.mockImplementation(async (_event, handler) => {
      eventHandler = handler as (event: StatusEvent) => void
      return unlistenSpy
    })

    await installTauriBridge()
    const received: { phase: string }[] = []
    const off = bridge().onUpdateChanged(status => received.push(status))
    await Promise.resolve()

    eventHandler?.({ payload: { phase: 'available' } })
    expect(received).toEqual([{ phase: 'available' }])
    off()
    expect(unlistenSpy).toHaveBeenCalledTimes(1)
  })
})

describe('installTauriBridge volume renames', () => {
  it('routes preview and apply through their commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().previewVolumeRenames('/comics/Series')
    expect(mocks.invoke).toHaveBeenLastCalledWith('preview_volume_renames_command', {
      seriesPath: '/comics/Series'
    })

    await bridge().applyVolumeRenames('/comics/Series')
    expect(mocks.invoke).toHaveBeenLastCalledWith('apply_volume_renames_command', {
      seriesPath: '/comics/Series'
    })
  })
})

describe('installTauriBridge maintenance', () => {
  it('routes backup and cache commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    const preferences = { 'itsuka.library-view': 'flat' }
    await bridge().listBackups()
    expect(mocks.invoke).toHaveBeenLastCalledWith('list_backups_command')

    await bridge().createBackup(preferences)
    expect(mocks.invoke).toHaveBeenLastCalledWith('create_backup_command', {
      preferences
    })

    await bridge().pickBackupFile()
    expect(mocks.invoke).toHaveBeenLastCalledWith('pick_backup_file')

    await bridge().restoreBackup('/data/backups/a.zip', preferences)
    expect(mocks.invoke).toHaveBeenLastCalledWith('restore_backup_command', {
      backupPath: '/data/backups/a.zip',
      preferences
    })

    await bridge().deleteBackup('/data/backups/a.zip')
    expect(mocks.invoke).toHaveBeenLastCalledWith('delete_backup_command', {
      path: '/data/backups/a.zip'
    })

    await bridge().revealBackup('/data/backups/a.zip')
    expect(mocks.invoke).toHaveBeenLastCalledWith('reveal_backup', {
      path: '/data/backups/a.zip'
    })

    await bridge().getCacheStatus()
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_cache_status')

    const session = {
      startedAt: '2026-12-15T10:00:00.000Z',
      endedAt: '2026-12-15T10:00:30.000Z',
      seconds: 30
    }
    await bridge().recordReadingTime(session, '/lib/A/v1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('record_reading_time', {
      volumePath: '/lib/A/v1',
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      seconds: 30
    })

    await bridge().getReadingStats('2026-12-02T00:00:00.000Z')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_reading_stats', {
      since: '2026-12-02T00:00:00.000Z'
    })

    await bridge().setCacheLimit(1024)
    expect(mocks.invoke).toHaveBeenLastCalledWith('set_cache_limit', {
      limitBytes: 1024
    })

    await bridge().clearCache()
    expect(mocks.invoke).toHaveBeenLastCalledWith('clear_cache')
  })
})

describe('installTauriBridge comic info editing', () => {
  it('routes the form, single write and series write commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()

    await bridge().readComicInfoForm('/comics/Series/Vol 1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('read_comic_info_form', {
      folderPath: '/comics/Series/Vol 1'
    })

    const patch: ComicInfoPatch = {
      title: 'New',
      series: null,
      number: null,
      count: null,
      volume: null,
      writer: null,
      penciller: null,
      publisher: null,
      year: null,
      summary: null,
      genres: null,
      tags: ['a'],
      language: null,
      status: null,
      format: null,
      month: null,
      day: null,
      imprint: null,
      web: null,
      gtin: null,
      isbn: null,
      digital: null,
      alternateSeries: null,
      alternateNumber: null,
      alternateCount: null,
      storyArc: null,
      storyArcNumber: null,
      seriesGroup: null,
      inker: null,
      colorist: null,
      letterer: null,
      coverArtist: null,
      editor: null,
      translator: null,
      ageRating: null,
      manga: null,
      blackAndWhite: null,
      characters: null,
      teams: null,
      locations: null,
      mainCharacterOrTeam: null,
      notes: null,
      scanInformation: null
    }
    await bridge().writeComicInfo('/comics/Series/Vol 1', patch)
    expect(mocks.invoke).toHaveBeenLastCalledWith('write_comic_info', {
      folderPath: '/comics/Series/Vol 1',
      patch
    })

    await bridge().previewSeriesComicInfo('/comics/Series', patch, true)
    expect(mocks.invoke).toHaveBeenLastCalledWith('preview_series_comic_info', {
      seriesPath: '/comics/Series',
      patch,
      autoNumber: true
    })

    await bridge().writeSeriesComicInfo('/comics/Series', patch, false)
    expect(mocks.invoke).toHaveBeenLastCalledWith('write_series_comic_info', {
      seriesPath: '/comics/Series',
      patch,
      autoNumber: false
    })
  })
})

describe('installTauriBridge volume info', () => {
  it('routes getVolumeInfo through get_volume_info', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()
    await bridge().getVolumeInfo('/comics/Series/Vol 1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_volume_info', {
      folderPath: '/comics/Series/Vol 1'
    })
  })
})

describe('installTauriBridge comic info import', () => {
  it('routes preview, picker and import commands', async () => {
    mocks.invoke.mockResolvedValue(undefined)
    await installTauriBridge()
    const xml = '<ComicInfo><Title>x</Title></ComicInfo>'

    await bridge().previewComicInfoImport('/comics/Series/Vol 1', xml)
    expect(mocks.invoke).toHaveBeenLastCalledWith('preview_comic_info_import', {
      folderPath: '/comics/Series/Vol 1',
      xml
    })

    await bridge().pickComicInfoFile('/comics/Series/Vol 1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('pick_comic_info_file', {
      folderPath: '/comics/Series/Vol 1'
    })

    await bridge().importComicInfo('/comics/Series/Vol 1', xml)
    expect(mocks.invoke).toHaveBeenLastCalledWith('import_comic_info', {
      folderPath: '/comics/Series/Vol 1',
      xml
    })
  })
})
