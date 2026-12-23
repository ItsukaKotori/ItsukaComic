import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import type {
  ArchivePageFailure,
  BackupEntry,
  BatchTagReport,
  BackupInspection,
  CacheClearResult,
  CacheStatus,
  ComicApi,
  ComicInfoForm,
  ComicInfoImportFile,
  ComicInfoImportPreview,
  ComicInfoImportReport,
  ComicInfoPatch,
  ComicInfoWritePreview,
  ComicInfoWriteReport,
  ComicMetadata,
  EpubAnnotation,
  EpubAnnotationInput,
  LibrarySnapshot,
  OpenArchiveResponse,
  OpenComicResult,
  ReadingSessionInput,
  ReadingStats,
  RecentArchive,
  RestoreBackupResult,
  SeriesMetadataUpdate,
  TagMutationResult,
  TagOverview,
  VolumeInfo,
  VolumeRenamePreview,
  VolumeRenameReport
} from '@shared/types'
import type { UpdateInstallResult, UpdateStatus } from '@shared/update'

type ComicHost = { comic?: ComicApi }

function notImplemented(method: string): () => Promise<never> {
  return () => Promise.reject(new Error(`not implemented in tauri yet: ${method}`))
}

export async function installTauriBridge(): Promise<void> {
  // Event subscriptions must stay synchronous: the renderer registers them
  // during mount and calls the returned function on cleanup.
  function subscribe<T>(eventName: string, listener: (payload: T) => void): () => void {
    let disposed = false
    let unlisten: UnlistenFn | null = null

    void listen<T>(eventName, event => {
      if (!disposed) {
        listener(event.payload)
      }
    })
      .then(fn => {
        if (disposed) {
          fn()
        } else {
          unlisten = fn
        }
      })
      .catch(() => {})

    return () => {
      if (disposed) return
      disposed = true
      const fn = unlisten
      unlisten = null
      fn?.()
    }
  }

  const overrides: Partial<ComicApi> = {
    getLibrary: () => invoke<LibrarySnapshot>('get_library'),
    addWatchedFolder: () => invoke<string | null>('add_watched_folder'),
    removeWatchedFolder: (path: string) => invoke<void>('remove_watched_folder', { path }),
    refreshAll: () => invoke<void>('refresh_all'),
    readEpub: async (folderPath: string) => {
      const bytes = await invoke<number[]>('read_epub', { folderPath })
      return bytes ? new Uint8Array(bytes).buffer : null
    },
    getPageSize: (pageRef: string) =>
      invoke('get_page_size', { pageRef }),
    getVolumeInfo: (folderPath: string) =>
      invoke<VolumeInfo | null>('get_volume_info', { folderPath }),
    openComic: (folderPath: string) =>
      invoke<OpenComicResult | null>('open_comic_command', { folderPath }),
    updateComic: (folderPath: string, metadata: ComicMetadata) =>
      invoke<void>('update_comic_command', { folderPath, metadata }),
    getSeriesMetadata: (seriesPath: string) =>
      invoke('get_series_metadata_command', { seriesPath }),
    updateSeries: (seriesPath: string, metadata: SeriesMetadataUpdate) =>
      invoke<void>('update_series_command', { seriesPath, metadata }),
    reorderVolumes: (seriesPath: string, volumePaths: string[]) =>
      invoke<boolean>('reorder_volumes_command', { seriesPath, volumePaths }),
    relinkSeries: (seriesPath: string) =>
      invoke('relink_series_command', { oldPath: seriesPath }),
    getBookmarks: (folderPath: string) =>
      invoke('get_bookmarks_command', { folderPath }),
    toggleBookmark: (
      folderPath: string,
      pageIndex: number,
      locator?: string | null,
      label?: string | null
    ) =>
      invoke('toggle_bookmark_command', { folderPath, pageIndex, locator, label }),
    getHiddenPages: (folderPath: string) =>
      invoke('get_hidden_pages_command', { folderPath }),
    hidePages: (folderPath: string, pageRefs: string[], currentVisibleIndex: number) =>
      invoke('hide_pages_command', { folderPath, pageRefs, currentVisibleIndex }),
    restorePages: (folderPath: string, pageRefs: string[], currentVisibleIndex: number) =>
      invoke('restore_pages_command', { folderPath, pageRefs, currentVisibleIndex }),
    restoreAllHiddenPages: (folderPath: string, currentVisibleIndex: number) =>
      invoke('restore_all_hidden_pages_command', { folderPath, currentVisibleIndex }),
    setComicCover: (folderPath: string, pagePath: string) =>
      invoke<boolean>('set_comic_cover_command', { folderPath, pagePath }),
    relinkComic: (folderPath: string) =>
      invoke('relink_comic_command', { folderPath }),
    removeComic: (folderPath: string) =>
      invoke<boolean>('remove_comic_command', { folderPath }).then(() => undefined),
    removeMissingComics: () => invoke<number>('remove_missing_comics_command'),
    saveProgress: (
      folderPath: string,
      pageIndex: number,
      progress: number,
      isFinished: boolean,
      locator?: string | null
    ) =>
      invoke<void>('save_progress_command', {
        folderPath,
        pageIndex,
        progress,
        isFinished,
        locator
      }),
    // Synchronous in ComicApi (returns string, not a Promise), so throw directly.
    getPathForFile: () => {
      throw new Error('not implemented in tauri yet: getPathForFile')
    },
    getPageFailure: (pageRef: string) =>
      invoke<ArchivePageFailure | null>('get_page_failure', { pageRef }),
    openArchiveDialog: () =>
      invoke<OpenArchiveResponse>('open_archive_dialog'),
    openArchivePath: (path: string) =>
      invoke<OpenArchiveResponse>('open_archive_path', { path }),
    saveArchiveProgress: (sessionId: string, pageIndex: number) =>
      invoke<void>('save_archive_progress', { sessionId, pageIndex }),
    closeArchive: (sessionId: string) =>
      invoke<void>('close_archive', { sessionId }),
    getRecentArchives: () =>
      invoke<RecentArchive[]>('get_recent_archives'),
    removeRecentArchive: (path: string) =>
      invoke<void>('remove_recent_archive', { path }),
    clearRecentArchives: () => invoke<void>('clear_recent_archives'),
    previewVolumeRenames: (seriesPath: string) =>
      invoke<VolumeRenamePreview[]>('preview_volume_renames_command', { seriesPath }),
    applyVolumeRenames: (seriesPath: string) =>
      invoke<VolumeRenameReport>('apply_volume_renames_command', { seriesPath }),
    listBackups: () => invoke<BackupEntry[]>('list_backups_command'),
    createBackup: (preferences: Record<string, string>) =>
      invoke<BackupEntry>('create_backup_command', { preferences }),
    pickBackupFile: () =>
      invoke<BackupInspection | null>('pick_backup_file'),
    restoreBackup: (backupPath: string, preferences: Record<string, string>) =>
      invoke<RestoreBackupResult>('restore_backup_command', {
        backupPath,
        preferences
      }),
    deleteBackup: (path: string) =>
      invoke<void>('delete_backup_command', { path }),
    revealBackup: (path: string) => invoke<void>('reveal_backup', { path }),
    recordReadingTime: (session: ReadingSessionInput, volumePath: string) =>
      invoke<void>('record_reading_time', {
        volumePath,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        seconds: session.seconds
      }),
    getReadingStats: (since: string) =>
      invoke<ReadingStats>('get_reading_stats', { since }),
    getCacheStatus: () => invoke<CacheStatus>('get_cache_status'),
    setCacheLimit: (limitBytes: number) =>
      invoke<CacheStatus>('set_cache_limit', { limitBytes }),
    clearCache: () => invoke<CacheClearResult>('clear_cache'),
    readComicInfoForm: (folderPath: string) =>
      invoke<ComicInfoForm>('read_comic_info_form', { folderPath }),
    writeComicInfo: (folderPath: string, patch: ComicInfoPatch) =>
      invoke<ComicInfoWriteReport>('write_comic_info', { folderPath, patch }),
    previewSeriesComicInfo: (
      seriesPath: string,
      patch: ComicInfoPatch,
      autoNumber: boolean
    ) =>
      invoke<ComicInfoWritePreview[]>('preview_series_comic_info', {
        seriesPath,
        patch,
        autoNumber
      }),
    writeSeriesComicInfo: (
      seriesPath: string,
      patch: ComicInfoPatch,
      autoNumber: boolean
    ) =>
      invoke<ComicInfoWriteReport>('write_series_comic_info', {
        seriesPath,
        patch,
        autoNumber
      }),
    previewComicInfoImport: (folderPath: string, xml: string) =>
      invoke<ComicInfoImportPreview>('preview_comic_info_import', {
        folderPath,
        xml
      }),
    pickComicInfoFile: (folderPath: string) =>
      invoke<ComicInfoImportFile | null>('pick_comic_info_file', { folderPath }),
    importComicInfo: (folderPath: string, xml: string) =>
      invoke<ComicInfoImportReport>('import_comic_info', { folderPath, xml }),
    getEpubAnnotations: (volumePath: string) =>
      invoke<EpubAnnotation[]>('get_epub_annotations', { volumePath }),
    saveEpubAnnotation: (volumePath: string, annotation: EpubAnnotationInput) =>
      invoke<EpubAnnotation>('save_epub_annotation', { volumePath, annotation }),
    deleteEpubAnnotation: (id: number) =>
      invoke<boolean>('delete_epub_annotation', { id }),
    getTagOverview: () =>
      invoke<TagOverview[]>('get_tag_overview_command'),
    setTagColor: (name: string, color: string | null) =>
      invoke<TagMutationResult>('set_tag_color_command', { name, color }),
    renameTag: (oldName: string, newName: string) =>
      invoke<TagMutationResult>('rename_tag_command', { oldName, newName }),
    mergeTags: (from: string, to: string) =>
      invoke<TagMutationResult>('merge_tags_command', { from, to }),
    deleteTag: (name: string) =>
      invoke<TagMutationResult>('delete_tag_command', { name }),
    batchSetRead: (volumePaths: string[], read: boolean) =>
      invoke<number>('batch_set_read_command', { volumePaths, read }),
    batchAddTags: (volumePaths: string[], tags: string[]) =>
      invoke<BatchTagReport>('batch_add_tags_command', { volumePaths, tags }),
    batchRemoveTags: (volumePaths: string[], tags: string[]) =>
      invoke<BatchTagReport>('batch_remove_tags_command', { volumePaths, tags }),
    batchSetHidden: (volumePaths: string[], hidden: boolean) =>
      invoke<number>('batch_set_hidden_command', { volumePaths, hidden }),
    onLibraryChanged: (listener: (snapshot: LibrarySnapshot) => void) =>
      subscribe('library:changed', listener),
    onArchiveCommand: (listener: (command: 'open' | 'recent') => void) =>
      subscribe('archive:command', listener),
    getUpdateStatus: () => invoke<UpdateStatus>('get_update_status'),
    checkForUpdates: () => invoke<UpdateStatus>('check_for_updates'),
    downloadUpdate: () => invoke<UpdateStatus>('download_update'),
    cancelUpdateDownload: () =>
      invoke<UpdateStatus>('cancel_update_download').then(() => undefined),
    setAutoCheckUpdates: (enabled: boolean) =>
      invoke<UpdateStatus>('set_auto_check_updates', { enabled }),
    openUpdateRelease: () => invoke<void>('open_update_release'),
    showDownloadedUpdate: () => invoke<void>('show_downloaded_update'),
    installDownloadedUpdate: () =>
      invoke<UpdateInstallResult>('install_downloaded_update'),
    onFileDragActive: (listener: (active: boolean) => void) => {
      let disposed = false
      let unlisten: UnlistenFn | null = null

      void getCurrentWebviewWindow()
        .onDragDropEvent(event => {
          if (disposed) return
          switch (event.payload.type) {
            case 'enter':
            case 'over':
              listener(true)
              break
            case 'leave':
            case 'drop':
              listener(false)
              break
          }
        })
        .then(fn => {
          if (disposed) {
            fn()
          } else {
            unlisten = fn
          }
        })
        .catch(() => {})

      return () => {
        if (disposed) return
        disposed = true
        const fn = unlisten
        unlisten = null
        fn?.()
      }
    },
    onFileDrop: (listener: (paths: string[]) => void) => {
      let disposed = false
      let unlisten: UnlistenFn | null = null

      void getCurrentWebviewWindow()
        .onDragDropEvent(event => {
          if (!disposed && event.payload.type === 'drop') {
            listener(event.payload.paths)
          }
        })
        .then(fn => {
          if (disposed) {
            fn()
          } else {
            unlisten = fn
          }
        })
        .catch(() => {})

      return () => {
        if (disposed) return
        disposed = true
        const fn = unlisten
        unlisten = null
        fn?.()
      }
    },
    onUpdateChanged: (listener: (status: UpdateStatus) => void) =>
      subscribe('update:changed', listener)
  }

  const bridge = new Proxy(overrides, {
    get(target, property, receiver) {
      if (typeof property === 'string' && property in target) {
        return Reflect.get(target, property, receiver)
      }
      if (typeof property !== 'string' || property === 'then') return undefined
      return notImplemented(property)
    }
  }) as ComicApi

  // In the webview `globalThis.window` is the page window; tests run without a
  // DOM, so fall back to assigning directly on the global object.
  const host = ((globalThis as { window?: ComicHost }).window ?? globalThis) as ComicHost
  host.comic = bridge
}
