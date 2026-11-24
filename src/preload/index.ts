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
  saveProgress: (folderPath, pageIndex, progress, isFinished) =>
    ipcRenderer.invoke('progress:save', folderPath, pageIndex, progress, isFinished),
  onLibraryChanged: listener => {
    const handler = (_e: IpcRendererEvent, snapshot: LibrarySnapshot) => listener(snapshot)
    ipcRenderer.on('library:changed', handler)
    return () => {
      ipcRenderer.removeListener('library:changed', handler)
    }
  }
}

contextBridge.exposeInMainWorld('comic', api)
