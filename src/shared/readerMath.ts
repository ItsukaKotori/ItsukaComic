export const FALLBACK_PAGE_ASPECT = 4 / 3
export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 4

export function clampZoom(value: number): number {
  if (Number.isNaN(value)) return 1
  return Math.min(Math.max(Math.round(value * 100) / 100, MIN_ZOOM), MAX_ZOOM)
}

export function clampPageIndex(index: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(Math.max(index, 0), total - 1)
}

/** 单页模式下按页码换算进度:第一页 0,最后一页 1 */
export function pageStepProgress(index: number, total: number): number {
  if (total <= 0) return 0
  if (total === 1) return 1
  return clampPageIndex(index, total) / (total - 1)
}

export function pageProgress(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const denom = scrollHeight - clientHeight
  if (denom <= 0) return 0
  const p = scrollTop / denom
  return Math.min(Math.max(p, 0), 1)
}

/** 读到最后一页且滚动到底部时判为读完 */
export function isFinishedAt(endIndex: number, pageCount: number, progress: number): boolean {
  return pageCount > 0 && endIndex >= pageCount - 1 && progress >= 0.99
}
