import { BrowserWindow, dialog, ipcMain } from 'electron'
import { dirname } from 'path'
import type { ComicMetadata, LibrarySnapshot, RelinkResult, SeriesMetadata } from '@shared/types'
import { seriesDisplayAuthor, seriesDisplayTitle, volumeDisplayTitle } from '@shared/comicMeta'
import type { LibraryStore } from './libraryStore'
import type { WatcherService } from './watcherService'
import { scanComicFolder, scanWatchedRoot } from './scannerService'
import { getImageSize } from './imageSlicer'

export interface MainContext {
  store: LibraryStore
  watcher: WatcherService
  refreshAll(): Promise<void>
}

export function registerIpc(ctx: MainContext): void {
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
    if (!comic || comic.isMissing || comic.imagePaths.length === 0) return null
    const series = ctx.store
      .getSnapshot()
      .series.find(item => item.seriesPath === comic.seriesPath)
    const index = series
      ? series.volumes.findIndex(volume => volume.folderPath === comic.folderPath)
      : 0
    const next = series && index >= 0
      ? series.volumes.slice(index + 1).find(volume => !volume.isMissing) ?? null
      : null
    const nextIndex = next && series
      ? series.volumes.findIndex(volume => volume.folderPath === next.folderPath)
      : -1
    return {
      folderPath: comic.folderPath,
      seriesPath: comic.seriesPath,
      title: comic.title,
      seriesTitle: series ? seriesDisplayTitle(series) : comic.seriesPath,
      volumeTitle: volumeDisplayTitle(comic, Math.max(index, 0)),
      author: series ? seriesDisplayAuthor(series) : '',
      kind: comic.kind,
      epubMode: comic.epubMode,
      reader: 'pages',
      pageCount: comic.pageCount,
      progress: comic.progress,
      isFinished: comic.isFinished,
      locator: comic.locator,
      imagePaths: comic.imagePaths,
      lastPageIndex: comic.lastPageIndex,
      bookmarks: ctx.store.getBookmarks(comic.folderPath),
      nextVolume: next
        ? {
            folderPath: next.folderPath,
            title: volumeDisplayTitle(next, Math.max(nextIndex, 0))
          }
        : null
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

  ipcMain.handle('series:update', (_e, seriesPath: string, metadata: SeriesMetadata) => {
    if (
      typeof seriesPath !== 'string' ||
      !metadata ||
      (metadata.customTitle !== null && typeof metadata.customTitle !== 'string') ||
      typeof metadata.author !== 'string'
    ) {
      return
    }
    ctx.store.updateSeries(seriesPath, metadata)
    broadcastLibraryChanged(ctx.store.getSnapshot())
  })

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

  ipcMain.handle('page:size', async (_e, filePath: string) => {
    if (typeof filePath !== 'string' || !ctx.store.hasImage(filePath)) return null
    return getImageSize(filePath)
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

      const result = await dialog.showOpenDialog({
        title: '选择这一卷的新文件夹',
        properties: ['openDirectory'],
        defaultPath: dirname(folderPath)
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, reason: 'canceled' }
      }
      const scanned = scanComicFolder(result.filePaths[0])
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
