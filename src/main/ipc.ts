import { BrowserWindow, dialog, ipcMain } from 'electron'
import { dirname } from 'path'
import type { ComicMetadata, LibrarySnapshot, RelinkResult } from '@shared/types'
import { isArchivePath } from '@shared/archive'
import { comicDisplayAuthor, comicDisplayTitle } from '@shared/comicMeta'
import type { LibraryStore } from './libraryStore'
import type { WatcherService } from './watcherService'
import { scanArchive, scanComicFolder, scanWatchedRoot } from './scannerService'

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
    return {
      folderPath: comic.folderPath,
      title: comicDisplayTitle(comic),
      author: comicDisplayAuthor(comic),
      imagePaths: comic.imagePaths,
      lastPageIndex: comic.lastPageIndex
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

      const archive = isArchivePath(comic.folderPath)
      const result = await dialog.showOpenDialog({
        title: archive ? '选择漫画的新压缩包' : '选择漫画的新文件夹',
        properties: [archive ? 'openFile' : 'openDirectory'],
        filters: archive
          ? [{ name: '漫画压缩包', extensions: ['cbz', 'zip'] }]
          : undefined,
        defaultPath: dirname(folderPath)
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, reason: 'canceled' }
      }
      const selected = result.filePaths[0]
      const scanned = archive ? await scanArchive(selected) : scanComicFolder(selected)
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
    (_e, folderPath: string, pageIndex: number, progress: number, isFinished: boolean) => {
      ctx.store.saveProgress(folderPath, pageIndex, progress, isFinished)
      broadcastLibraryChanged(ctx.store.getSnapshot())
    }
  )
}

export function broadcastLibraryChanged(snapshot: LibrarySnapshot): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('library:changed', snapshot)
  }
}
