import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { ComicMetadata, LibrarySnapshot } from '@shared/types'
import { comicDisplayAuthor, comicDisplayTitle } from '@shared/comicMeta'
import type { LibraryStore } from './libraryStore'
import type { WatcherService } from './watcherService'
import { scanWatchedRoot } from './scannerService'

export interface MainContext {
  store: LibraryStore
  watcher: WatcherService
  refreshAll(): void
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
    ctx.store.applyScan(scanWatchedRoot(path), [path])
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
    const comic = ctx.store.getSnapshot().comics.find(c => c.folderPath === folderPath)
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
