export const FALLBACK_PAGE_ASPECT = 4 / 3
export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 4
export const WIDE_PAGE_ASPECT = 1.2
export const MIN_SCROLL_STEP = 5
export const MAX_SCROLL_STEP = 100
export const DEFAULT_SCROLL_STEP = 90

export interface Spread {
  start: number
  end: number
}

export function isWidePage(aspect: number | null | undefined): boolean {
  return typeof aspect === 'number' && Number.isFinite(aspect) && aspect >= WIDE_PAGE_ASPECT
}

/** 双页分屏:封面单独一屏,之后两页一屏;横图独占一屏,且前一页不与其配对 */
export function buildSpreads(
  total: number,
  aspects: ReadonlyArray<number | null | undefined>
): Spread[] {
  if (total <= 0) return []
  const spreads: Spread[] = [{ start: 0, end: 0 }]
  let index = 1
  while (index < total) {
    if (isWidePage(aspects[index])) {
      spreads.push({ start: index, end: index })
      index += 1
      continue
    }
    const next = index + 1
    if (next < total && !isWidePage(aspects[next])) {
      spreads.push({ start: index, end: next })
      index += 2
    } else {
      spreads.push({ start: index, end: index })
      index += 1
    }
  }
  return spreads
}

export function spreadIndexForPage(spreads: Spread[], page: number): number {
  if (spreads.length === 0) return -1
  const last = spreads.length - 1
  if (page <= spreads[0].start) return 0
  if (page >= spreads[last].end) return last

  let low = 0
  let high = last
  while (low <= high) {
    const mid = (low + high) >> 1
    const spread = spreads[mid]
    if (page < spread.start) {
      high = mid - 1
    } else if (page > spread.end) {
      low = mid + 1
    } else {
      return mid
    }
  }
  return Math.min(Math.max(low, 0), last)
}

export interface SpreadLayoutPage {
  index: number
  width: number
  height: number
}

export interface SpreadLayout {
  width: number
  height: number
  pages: SpreadLayoutPage[]
}

function usableAspect(aspect: number | null | undefined): number {
  return typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0
    ? aspect
    : FALLBACK_PAGE_ASPECT
}

/** 一屏页面的显示尺寸:双页同高,整屏按 viewport 等比缩放后再乘 zoom */
export function layoutSpread(
  spread: Spread,
  aspects: ReadonlyArray<number | null | undefined>,
  viewport: { width: number; height: number },
  zoom: number,
  gutter = 1
): SpreadLayout {
  const indexes =
    spread.start === spread.end ? [spread.start] : [spread.start, spread.end]
  const ratios = indexes.map(index => usableAspect(aspects[index]))
  const pair = ratios.length > 1
  const usableWidth = Math.max(1, viewport.width - (pair ? gutter : 0))
  const totalAspect = ratios.reduce((sum, aspect) => sum + aspect, 0)
  const baseHeight = Math.min(viewport.height, usableWidth / totalAspect)
  const height = Math.max(1, Math.floor(baseHeight * zoom))
  const pages = indexes.map((index, i) => ({
    index,
    width: Math.max(1, Math.floor(height * ratios[i])),
    height
  }))
  const width =
    pages.reduce((sum, page) => sum + page.width, 0) + (pair ? gutter : 0)
  return { width, height, pages }
}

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


export function clampScrollStep(value: number): number {
  if (Number.isNaN(value)) return DEFAULT_SCROLL_STEP
  return Math.min(Math.max(Math.round(value), MIN_SCROLL_STEP), MAX_SCROLL_STEP)
}

export function scrollStepPx(viewportHeight: number, stepPercent: number): number {
  return (viewportHeight * clampScrollStep(stepPercent)) / 100
}


export type ClickZone = 'left' | 'center' | 'right'

/** 方向键在单页/双页模式下的翻页步长：RTL 时左右方向互换 */
export function readerArrowStep(
  key: 'ArrowLeft' | 'ArrowRight',
  direction: 'rtl' | 'ltr'
): number {
  const ltr = key === 'ArrowRight' ? 1 : -1
  return direction === 'rtl' ? -ltr : ltr
}

/** 按点击位置占视口宽度的比例划分左/中/右三个区域 */
export function clickZoneForFraction(fraction: number): ClickZone {
  if (!Number.isFinite(fraction)) return 'center'
  if (fraction < 1 / 3) return 'left'
  if (fraction > 2 / 3) return 'right'
  return 'center'
}

/** 点击左右区域对应的翻页步长；中间区域返回 null（切换工具栏） */
export function clickPagingStep(
  zone: ClickZone,
  direction: 'rtl' | 'ltr'
): number | null {
  if (zone === 'center') return null
  const ltr = zone === 'right' ? 1 : -1
  return direction === 'rtl' ? -ltr : ltr
}

/** 触控板横向滑动：RTL 时方向与阅读方向一致地反转，纵向滑动不变 */
export function horizontalWheelDelta(
  delta: number,
  horizontal: boolean,
  direction: 'rtl' | 'ltr'
): number {
  if (!horizontal) return delta
  return direction === 'rtl' ? -delta : delta
}
