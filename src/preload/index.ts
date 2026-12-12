/// <reference lib="dom" />
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { ComicApi, LibrarySnapshot } from '@shared/types'
import type { UpdateStatus } from '@shared/update'

const api: ComicApi = {
  getLibrary: () => ipcRenderer.invoke('library:get'),
  addWatchedFolder: () => ipcRenderer.invoke('library:addWatchedFolder'),
  removeWatchedFolder: path => ipcRenderer.invoke('library:removeWatchedFolder', path),
  refreshAll: () => ipcRenderer.invoke('library:refresh'),
  openComic: folderPath => ipcRenderer.invoke('comic:open', folderPath),
  updateComic: (folderPath, metadata) =>
    ipcRenderer.invoke('comic:update', folderPath, metadata),
  getSeriesMetadata: seriesPath => ipcRenderer.invoke('series:metadata', seriesPath),
  updateSeries: (seriesPath, metadata) =>
    ipcRenderer.invoke('series:update', seriesPath, metadata),
  reorderVolumes: (seriesPath, volumePaths) =>
    ipcRenderer.invoke('series:reorderVolumes', seriesPath, volumePaths),
  relinkSeries: seriesPath => ipcRenderer.invoke('series:relink', seriesPath),
  getBookmarks: folderPath => ipcRenderer.invoke('bookmarks:get', folderPath),
  toggleBookmark: (folderPath, pageIndex, locator, label) =>
    ipcRenderer.invoke('bookmarks:toggle', folderPath, pageIndex, locator, label),
  getHiddenPages: folderPath => ipcRenderer.invoke('comic:hiddenPages', folderPath),
  hidePages: (folderPath, pageRefs, currentVisibleIndex) =>
    ipcRenderer.invoke('comic:hidePages', folderPath, pageRefs, currentVisibleIndex),
  restorePages: (folderPath, pageRefs, currentVisibleIndex) =>
    ipcRenderer.invoke('comic:restorePages', folderPath, pageRefs, currentVisibleIndex),
  restoreAllHiddenPages: (folderPath, currentVisibleIndex) =>
    ipcRenderer.invoke('comic:restoreAllHiddenPages', folderPath, currentVisibleIndex),
  getPageSize: folderPath => ipcRenderer.invoke('page:size', folderPath),
  getPageFailure: ref => ipcRenderer.invoke('archive:pageFailure', ref),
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
  },
  openArchiveDialog: () => ipcRenderer.invoke('archive:openDialog'),
  openArchivePath: path => ipcRenderer.invoke('archive:openPath', path),
  saveArchiveProgress: (sessionId, pageIndex) =>
    ipcRenderer.invoke('archive:saveProgress', sessionId, pageIndex),
  closeArchive: sessionId => ipcRenderer.invoke('archive:close', sessionId),
  getRecentArchives: () => ipcRenderer.invoke('archive:recent:list'),
  removeRecentArchive: path => ipcRenderer.invoke('archive:recent:remove', path),
  clearRecentArchives: () => ipcRenderer.invoke('archive:recent:clear'),
  onArchiveCommand: listener => {
    const handler = (_e: IpcRendererEvent, command: 'open' | 'recent') =>
      listener(command)
    ipcRenderer.on('archive:command', handler)
    return () => ipcRenderer.removeListener('archive:command', handler)
  },
  onFileDrop: listener => {
    const onDragOver = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    const onDrop = (event: DragEvent): void => {
      event.preventDefault()
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length === 0) return
      listener(files.map(file => webUtils.getPathForFile(file)))
    }
    const target = typeof window === 'undefined' ? null : window
    target?.addEventListener('dragover', onDragOver)
    target?.addEventListener('drop', onDrop)
    return () => {
      target?.removeEventListener('dragover', onDragOver)
      target?.removeEventListener('drop', onDrop)
    }
  },
  onFileDragActive: listener => {
    const isFileDrag = (event: DragEvent): boolean =>
      event.dataTransfer?.types.includes('Files') === true
    const onDragEnter = (event: DragEvent): void => {
      if (isFileDrag(event)) listener(true)
    }
    const onDragOver = (event: DragEvent): void => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      listener(true)
    }
    const onDragLeave = (event: DragEvent): void => {
      if (event.relatedTarget === null) listener(false)
    }
    const onDrop = (): void => listener(false)
    const onDragEnd = (): void => listener(false)
    const target = typeof window === 'undefined' ? null : window
    target?.addEventListener('dragenter', onDragEnter)
    target?.addEventListener('dragover', onDragOver)
    target?.addEventListener('dragleave', onDragLeave)
    target?.addEventListener('drop', onDrop)
    target?.addEventListener('dragend', onDragEnd)
    return () => {
      target?.removeEventListener('dragenter', onDragEnter)
      target?.removeEventListener('dragover', onDragOver)
      target?.removeEventListener('dragleave', onDragLeave)
      target?.removeEventListener('drop', onDrop)
      target?.removeEventListener('dragend', onDragEnd)
    }
  },
  getPathForFile: file => webUtils.getPathForFile(file),
  getUpdateStatus: () => ipcRenderer.invoke('update:status'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  cancelUpdateDownload: () => ipcRenderer.invoke('update:cancel'),
  setAutoCheckUpdates: enabled =>
    ipcRenderer.invoke('update:setAutoCheck', enabled),
  openUpdateRelease: () => ipcRenderer.invoke('update:openRelease'),
  showDownloadedUpdate: () => ipcRenderer.invoke('update:showDownload'),
  onUpdateChanged: listener => {
    const handler = (_e: IpcRendererEvent, status: UpdateStatus) => listener(status)
    ipcRenderer.on('update:changed', handler)
    return () => {
      ipcRenderer.removeListener('update:changed', handler)
    }
  }
}

contextBridge.exposeInMainWorld('comic', api)
