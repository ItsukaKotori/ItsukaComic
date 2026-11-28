import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

const api: ComicApi = {
  getLibrary: () => ipcRenderer.invoke('library:get'),
  addWatchedFolder: () => ipcRenderer.invoke('library:addWatchedFolder'),
  removeWatchedFolder: path => ipcRenderer.invoke('library:removeWatchedFolder', path),
  refreshAll: () => ipcRenderer.invoke('library:refresh'),
  openComic: folderPath => ipcRenderer.invoke('comic:open', folderPath),
  updateComic: (folderPath, metadata) =>
    ipcRenderer.invoke('comic:update', folderPath, metadata),
  updateSeries: (seriesPath, metadata) =>
    ipcRenderer.invoke('series:update', seriesPath, metadata),
  reorderVolumes: (seriesPath, volumePaths) =>
    ipcRenderer.invoke('series:reorderVolumes', seriesPath, volumePaths),
  getBookmarks: folderPath => ipcRenderer.invoke('bookmarks:get', folderPath),
  toggleBookmark: (folderPath, pageIndex, locator, label) =>
    ipcRenderer.invoke('bookmarks:toggle', folderPath, pageIndex, locator, label),
  getPageSize: folderPath => ipcRenderer.invoke('page:size', folderPath),
  readEpub: folderPath => ipcRenderer.invoke('comic:readEpub', folderPath),
  setComicCover: (folderPath, pagePath) =>
    ipcRenderer.invoke('comic:setCover', folderPath, pagePath),
  relinkComic: folderPath => ipcRenderer.invoke('comic:relink', folderPath),
  removeComic: folderPath => ipcRenderer.invoke('comic:remove', folderPath),
  removeMissingComics: () => ipcRenderer.invoke('comic:removeMissing'),
  saveProgress: (folderPath, pageIndex, progress, isFinished, locator) =>
    ipcRenderer.invoke('progress:save', folderPath, pageIndex, progress, isFinished, locator),
  onLibraryChanged: listener => {
    const handler = (_e: IpcRendererEvent, snapshot: LibrarySnapshot) => listener(snapshot)
    ipcRenderer.on('library:changed', handler)
    return () => {
      ipcRenderer.removeListener('library:changed', handler)
    }
  }
}

contextBridge.exposeInMainWorld('comic', api)
