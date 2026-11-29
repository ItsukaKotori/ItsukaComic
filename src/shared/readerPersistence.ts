import type { ComicApi, OpenComicResult } from './types'

type ProgressApi = Pick<ComicApi, 'saveProgress' | 'saveArchiveProgress'>
type ProgressDetail = Pick<
  OpenComicResult,
  'folderPath' | 'temporary' | 'sessionId'
>

export function saveReaderProgress(
  api: ProgressApi,
  detail: ProgressDetail,
  pageIndex: number,
  progress: number,
  isFinished: boolean
): Promise<void> {
  if (detail.temporary && detail.sessionId) {
    return api.saveArchiveProgress(detail.sessionId, pageIndex)
  }
  return api.saveProgress(
    detail.folderPath,
    pageIndex,
    progress,
    isFinished
  )
}
