import { BrowserWindow, dialog, ipcMain } from 'electron'
import { statSync } from 'fs'
import { readFile } from 'fs/promises'
import { dirname } from 'path'
import type {
  ComicMetadata,
  LibrarySnapshot,
  PageVisibilityResult,
  RelinkResult,
  SeriesMetadataUpdate,
  SeriesRelinkResult
} from '@shared/types'
import { seriesDisplayAuthor, seriesDisplayTitle, volumeDisplayTitle } from '@shared/comicMeta'
import type { LibraryStore } from './libraryStore'
import type { WatcherService } from './watcherService'
import { scanSeriesFolder, scanComicFolder, scanVolumePath, scanWatchedRoot } from './scannerService'
import { getAssetSize } from './pageSource'

export interface MainContext {
  store: LibraryStore
  watcher: WatcherService
  refreshAll(): Promise<void>
  archives?: { hasPage(ref: string): boolean }
}

function isSeriesMetadataUpdate(value: unknown): value is SeriesMetadataUpdate {
  if (!value || typeof value !== 'object') return false
  const update = value as Record<string, unknown>
  return (
    (update.customTitle === undefined ||
      update.customTitle === null ||
      typeof update.customTitle === 'string') &&
    (update.author === undefined || typeof update.author === 'string') &&
    (update.year === undefined ||
      update.year === null ||
      Number.isInteger(update.year)) &&
    (update.status === undefined ||
      update.status === null ||
      update.status === 'ongoing' ||
      update.status === 'completed') &&
    (update.tags === undefined ||
      (Array.isArray(update.tags) &&
        update.tags.every(tag => typeof tag === 'string'))) &&
    (update.tagsMode === undefined ||
      update.tagsMode === 'manual' ||
      update.tagsMode === 'auto')
  )
}

/**
 * 隐藏/恢复通道的参数校验:字符串路径、非空字符串数组、整数索引。
 * 恶意或畸形的 IPC 参数一律返回 invalid,绝不让处理器抛出异常。
 */
function isValidVisibilityRequest(
  folderPath: unknown,
  pageRefs: unknown,
  currentVisibleIndex: unknown
): boolean {
  return (
    typeof folderPath === 'string' &&
    Array.isArray(pageRefs) &&
    pageRefs.length > 0 &&
    pageRefs.every(ref => typeof ref === 'string') &&
    Number.isInteger(currentVisibleIndex)
  )
}

export function registerIpc(ctx: MainContext): void {
  // 隐藏/恢复会重算书架渲染的可见页字段(last_page_index/progress/is_finished 及隐藏页过滤后的页数),
  // 成功后与 comic:setCover 一样推送 library:changed;失败(含 invalid/not-found/last-page)不推送。
  const visibilityChange = (
    perform: () => PageVisibilityResult
  ): PageVisibilityResult => {
    const result = perform()
    if (result.ok) broadcastLibraryChanged(ctx.store.getSnapshot())
    return result
  }

  ipcMain.handle('library:get', () => ctx.store.getSnapshot())

  ipcMain.handle('library:addWatchedFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择漫画根文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    ctx.store.addWatchedFolder(path)
    ctx.watcher.watch(ctx.store.getSnapshot().watchedFolders)
    ctx.store.applyScan(await scanWatchedRoot(path), [path])
    broadcastLibraryChanged(ctx.store.getSnapshot())
    return path
  })

  ipcMain.handle('library:removeWatchedFolder', (_e, path: string) => {
    ctx.store.removeWatchedFolder(path)
    ctx.watcher.watch(ctx.store.getSnapshot().watchedFolders)
    broadcastLibraryChanged(ctx.store.getSnapshot())
  })

  ipcMain.handle('library:refresh', () => {
    ctx.refreshAll()
  })

  ipcMain.handle('comic:open', (_e, folderPath: string) => {
    const comic = ctx.store.getComic(folderPath)
    if (!comic || comic.isMissing || comic.issue !== null) {
      return null
    }
    // 页相关字段取可见页状态(隐藏页过滤后),系列等元数据仍取原始记录。
    // 全部页都被隐藏(扫描/重链合并可能造成)仍可打开,阅读器提供恢复入口;
    // 没有任何页行的卷才拒绝。
    const state = ctx.store.getPageState(folderPath)
    if (!state || (state.pageCount === 0 && state.hiddenPages.length === 0)) {
      return null
    }
    const series = ctx.store
      .getSnapshot()
      .series.find(item => item.seriesPath === comic.seriesPath)
    const index = series
      ? series.volumes.findIndex(volume => volume.folderPath === comic.folderPath)
      : 0
    const adjacent = (direction: 1 | -1) => {
      if (!series || index < 0) return null
      const candidates =
        direction === 1 ? series.volumes.slice(index + 1) : series.volumes.slice(0, index)
      const volume =
        direction === 1
          ? candidates.find(item => !item.isMissing && !item.issue)
          : candidates.findLast(item => !item.isMissing && !item.issue)
      if (!volume) return null
      const volumeIndex = series.volumes.findIndex(
        item => item.folderPath === volume.folderPath
      )
      return {
        folderPath: volume.folderPath,
        title: volumeDisplayTitle(volume, Math.max(volumeIndex, 0))
      }
    }
    const reader =
      comic.kind === 'epub' &&
      (comic.epubMode === 'fixed' || comic.epubMode === 'reflowable')
        ? 'epub'
        : 'pages'
    return {
      folderPath: comic.folderPath,
      seriesPath: comic.seriesPath,
      title: comic.title,
      seriesTitle: series ? seriesDisplayTitle(series) : comic.seriesPath,
      volumeTitle: volumeDisplayTitle(comic, Math.max(index, 0)),
      author: series ? seriesDisplayAuthor(series) : '',
      kind: comic.kind,
      epubMode: comic.epubMode,
      reader,
      pageCount: state.pageCount,
      progress: state.progress,
      isFinished: state.isFinished,
      locator: comic.locator,
      imagePaths: reader === 'epub' ? [] : state.imagePaths,
      lastPageIndex: state.lastPageIndex,
      bookmarks: state.bookmarks,
      previousVolume: adjacent(-1),
      nextVolume: adjacent(1)
    }
  })

  ipcMain.handle('comic:hiddenPages', (_e, folderPath: string) => {
    if (typeof folderPath !== 'string') return []
    return ctx.store.getHiddenPages(folderPath)
  })

  ipcMain.handle(
    'comic:hidePages',
    (_e, folderPath: string, pageRefs: string[], currentVisibleIndex: number) => {
      if (!isValidVisibilityRequest(folderPath, pageRefs, currentVisibleIndex)) {
        return { ok: false, reason: 'invalid' }
      }
      return visibilityChange(() =>
        ctx.store.hidePages(folderPath, pageRefs, currentVisibleIndex)
      )
    }
  )

  ipcMain.handle(
    'comic:restorePages',
    (_e, folderPath: string, pageRefs: string[], currentVisibleIndex: number) => {
      if (!isValidVisibilityRequest(folderPath, pageRefs, currentVisibleIndex)) {
        return { ok: false, reason: 'invalid' }
      }
      return visibilityChange(() =>
        ctx.store.restorePages(folderPath, pageRefs, currentVisibleIndex)
      )
    }
  )

  ipcMain.handle(
    'comic:restoreAllHiddenPages',
    (_e, folderPath: string, currentVisibleIndex: number) => {
      if (
        typeof folderPath !== 'string' ||
        !Number.isInteger(currentVisibleIndex)
      ) {
        return { ok: false, reason: 'invalid' }
      }
      return visibilityChange(() =>
        ctx.store.restoreAllHiddenPages(folderPath, currentVisibleIndex)
      )
    }
  )

  ipcMain.handle('comic:readEpub', async (_e, folderPath: string) => {
    if (typeof folderPath !== 'string' || !ctx.store.hasEpub(folderPath)) {
      return null
    }
    try {
      const buffer = await readFile(folderPath)
      return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength
      ) as ArrayBuffer
    } catch {
      return null
    }
  })

  ipcMain.handle('comic:update', (_e, folderPath: string, metadata: ComicMetadata) => {
    if (
      typeof folderPath !== 'string' ||
      !metadata ||
      (metadata.customTitle !== null && typeof metadata.customTitle !== 'string') ||
      typeof metadata.author !== 'string'
    ) {
      return
    }
    ctx.store.updateComic(folderPath, metadata)
    broadcastLibraryChanged(ctx.store.getSnapshot())
  })

  ipcMain.handle('series:metadata', (_e, seriesPath: string) => {
    if (typeof seriesPath !== 'string') return null
    return ctx.store.getSeriesMetadata(seriesPath)
  })

  ipcMain.handle(
    'series:update',
    (_e, seriesPath: string, metadata: SeriesMetadataUpdate) => {
      if (typeof seriesPath !== 'string' || !isSeriesMetadataUpdate(metadata)) {
        return
      }
      ctx.store.updateSeries(seriesPath, metadata)
      broadcastLibraryChanged(ctx.store.getSnapshot())
    }
  )

  ipcMain.handle(
    'series:reorderVolumes',
    (_e, seriesPath: string, volumePaths: string[]) => {
      if (
        typeof seriesPath !== 'string' ||
        !Array.isArray(volumePaths) ||
        volumePaths.some(path => typeof path !== 'string')
      ) {
        return false
      }
      const ok = ctx.store.reorderVolumes(seriesPath, volumePaths)
      if (ok) broadcastLibraryChanged(ctx.store.getSnapshot())
      return ok
    }
  )

  ipcMain.handle(
    'series:relink',
    async (_e, oldPath: string): Promise<SeriesRelinkResult> => {
      if (typeof oldPath !== 'string') {
        return { ok: false, reason: 'not-found' }
      }
      const result = await dialog.showOpenDialog({
        title: '选择系列的新文件夹',
        properties: ['openDirectory'],
        defaultPath: dirname(oldPath)
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, reason: 'canceled' }
      }

      const directory = result.filePaths[0]
      let isDirectory = false
      try {
        isDirectory = statSync(directory).isDirectory()
      } catch {
        return { ok: false, reason: 'missing' }
      }
      if (!isDirectory) return { ok: false, reason: 'missing' }

      // A series can be its own single volume (e.g. a watched comic folder).
      // In that case the selected folder has images directly, not child volumes.
      const scanned = await scanSeriesFolder(directory)
      if (scanned.length === 0) {
        const single = scanComicFolder(directory)
        if (single) scanned.push(single)
      }

      const relink = ctx.store.relinkSeries(oldPath, scanned)
      if (!relink.ok) return relink
      broadcastLibraryChanged(ctx.store.getSnapshot())
      return relink
    }
  )

  ipcMain.handle('bookmarks:get', (_e, folderPath: string) => {
    if (typeof folderPath !== 'string') return []
    return ctx.store.getBookmarks(folderPath)
  })

  ipcMain.handle(
    'bookmarks:toggle',
    (
      _e,
      folderPath: string,
      pageIndex: number,
      locator: string | null = null,
      label: string | null = null
    ) => {
      if (
        typeof folderPath !== 'string' ||
        !Number.isInteger(pageIndex) ||
        (locator !== null && typeof locator !== 'string') ||
        (label !== null && typeof label !== 'string')
      ) {
        return []
      }
      return ctx.store.toggleBookmark(folderPath, pageIndex, locator, label)
    }
  )

  ipcMain.handle('page:size', async (_e, pageRef: string) => {
    if (typeof pageRef !== 'string') return null
    if (!ctx.store.hasPage(pageRef) && !ctx.archives?.hasPage(pageRef)) return null
    return getAssetSize(pageRef)
  })

  ipcMain.handle('comic:setCover', (_e, folderPath: string, pagePath: string) => {
    if (typeof folderPath !== 'string' || typeof pagePath !== 'string') return false
    if (!ctx.store.setComicCover(folderPath, pagePath)) return false
    broadcastLibraryChanged(ctx.store.getSnapshot())
    return true
  })

  ipcMain.handle(
    'comic:relink',
    async (_e, folderPath: string): Promise<RelinkResult> => {
      if (typeof folderPath !== 'string') return { ok: false, reason: 'not-found' }
      const comic = ctx.store
        .getSnapshot()
        .comics.find(item => item.folderPath === folderPath)
      if (!comic) return { ok: false, reason: 'not-found' }
      if (!comic.isMissing) return { ok: false, reason: 'not-missing' }

      const isDocument = comic.kind === 'pdf' || comic.kind === 'epub'
      const result = await dialog.showOpenDialog({
        title: isDocument ? '选择这一卷的新文件' : '选择这一卷的新文件夹',
        properties: isDocument ? ['openFile'] : ['openDirectory'],
        filters:
          comic.kind === 'pdf'
            ? [{ name: 'PDF', extensions: ['pdf'] }]
            : comic.kind === 'epub'
              ? [{ name: 'EPUB', extensions: ['epub'] }]
              : undefined,
        defaultPath: dirname(folderPath)
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, reason: 'canceled' }
      }
      const scanned = await scanVolumePath(result.filePaths[0])
      if (!scanned) return { ok: false, reason: 'no-images' }

      const outcome = ctx.store.relinkComic(folderPath, scanned)
      if (outcome !== 'ok') return { ok: false, reason: outcome }
      broadcastLibraryChanged(ctx.store.getSnapshot())
      return { ok: true }
    }
  )

  ipcMain.handle('comic:remove', (_e, folderPath: string) => {
    if (typeof folderPath !== 'string') return
    if (!ctx.store.removeComic(folderPath)) return
    broadcastLibraryChanged(ctx.store.getSnapshot())
  })

  ipcMain.handle('comic:removeMissing', () => {
    const removed = ctx.store.removeMissingComics()
    if (removed > 0) broadcastLibraryChanged(ctx.store.getSnapshot())
    return removed
  })

  ipcMain.handle(
    'progress:save',
    (
      _e,
      folderPath: string,
      pageIndex: number,
      progress: number,
      isFinished: boolean,
      locator: string | null = null
    ) => {
      if (locator !== null && typeof locator !== 'string') return
      ctx.store.saveProgress(folderPath, pageIndex, progress, isFinished, locator)
      broadcastLibraryChanged(ctx.store.getSnapshot())
    }
  )
}

export function broadcastLibraryChanged(snapshot: LibrarySnapshot): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('library:changed', snapshot)
  }
}
