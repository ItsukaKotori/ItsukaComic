import { statSync } from 'fs'
import { isAbsolute } from 'path'
import { dialog, ipcMain } from 'electron'
import { archivePageRef } from '@shared/pageRef'
import type { OpenArchiveResponse, OpenComicResult } from '@shared/types'
import { ArchiveListError, isSupportedArchivePath } from './archivePackage'
import type { ArchiveSessionInfo, ArchiveSessionManager } from './archiveSession'
import type { RecentArchivesStore } from './recentArchives'

const ARCHIVE_FILTERS = [
  { name: '漫画压缩包', extensions: ['cbz', 'zip'] }
]

export function toArchiveReaderDetail(
  info: ArchiveSessionInfo,
  resumePage: number
): OpenComicResult {
  const lastPageIndex = Math.min(
    Math.max(resumePage, 0),
    Math.max(info.pageCount - 1, 0)
  )
  return {
    folderPath: info.archivePath,
    seriesPath: '',
    title: info.displayName.replace(/\.[^.]+$/, ''),
    seriesTitle: '临时查看',
    volumeTitle: info.displayName,
    author: '',
    kind: 'archive',
    epubMode: null,
    reader: 'pages',
    imagePaths: Array.from({ length: info.pageCount }, (_value, index) =>
      archivePageRef(info.id, index)
    ),
    pageCount: info.pageCount,
    lastPageIndex,
    progress: info.pageCount > 0 ? lastPageIndex / info.pageCount : 0,
    isFinished: false,
    locator: null,
    bookmarks: [],
    nextVolume: null,
    previousVolume: null,
    temporary: true,
    sessionId: info.id,
    archivePath: info.archivePath
  }
}

export function registerArchiveIpc(deps: {
  archives: ArchiveSessionManager
  recent: RecentArchivesStore
}): void {
  async function openArchivePath(path: unknown): Promise<OpenArchiveResponse> {
    if (typeof path !== 'string' || !isSupportedArchivePath(path)) {
      return { ok: false, reason: 'unsupported' }
    }
    if (!isAbsolute(path)) return { ok: false, reason: 'missing' }

    try {
      if (!statSync(path).isFile()) return { ok: false, reason: 'missing' }
    } catch {
      return { ok: false, reason: 'missing' }
    }

    let info: ArchiveSessionInfo
    try {
      info = await deps.archives.open(path)
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof ArchiveListError ? error.reason : 'corrupt'
      }
    }

    const entry = deps.recent.recordOpen({
      path: info.archivePath,
      displayName: info.displayName,
      pageCount: info.pageCount,
      size: info.size,
      mtimeMs: info.mtimeMs
    })
    deps.archives.setLastPageIndex(info.id, entry.lastPageIndex)
    return { ok: true, detail: toArchiveReaderDetail(info, entry.lastPageIndex) }
  }

  ipcMain.handle('archive:openDialog', async () => {
    const result = await dialog.showOpenDialog({
      title: '打开压缩包',
      properties: ['openFile'],
      filters: ARCHIVE_FILTERS
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, reason: 'canceled' }
    }
    return openArchivePath(result.filePaths[0])
  })

  ipcMain.handle('archive:openPath', (_event, path: string) =>
    openArchivePath(path)
  )

  ipcMain.handle(
    'archive:saveProgress',
    (_event, sessionId: string, pageIndex: number) => {
      if (typeof sessionId !== 'string' || !Number.isInteger(pageIndex)) return
      const info = deps.archives.getInfo(sessionId)
      if (!info) return
      deps.archives.setLastPageIndex(sessionId, pageIndex)
      deps.recent.updateProgress(info.archivePath, pageIndex)
    }
  )

  ipcMain.handle('archive:close', (_event, sessionId: string) => {
    if (typeof sessionId !== 'string') return
    deps.archives.close(sessionId)
    deps.recent.flush()
  })

  ipcMain.handle('archive:pageFailure', (_event, ref: string) => {
    if (typeof ref !== 'string') return null
    return deps.archives.getPageFailure(ref)
  })

  ipcMain.handle('archive:recent:list', () => deps.recent.list())

  ipcMain.handle('archive:recent:remove', (_event, path: string) => {
    if (typeof path !== 'string') return
    deps.recent.remove(path)
  })

  ipcMain.handle('archive:recent:clear', () => {
    deps.archives.closeAll()
    deps.recent.clear()
  })
}
