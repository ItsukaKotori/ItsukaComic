import { describe, it, expect } from 'vitest'
import {
  buildSpreads,
  clampPageIndex,
  clampScrollStep,
  clampZoom,
  DEFAULT_SCROLL_STEP,
  isWidePage,
  MAX_SCROLL_STEP,
  MAX_ZOOM,
  MIN_SCROLL_STEP,
  MIN_ZOOM,
  scrollStepPx,
  pageProgress,
  pageStepProgress,
  FALLBACK_PAGE_ASPECT,
  isFinishedAt,
  layoutSpread,
  spreadIndexForPage,
  WIDE_PAGE_ASPECT
} from '@shared/readerMath'

describe('pageProgress', () => {
  it('顶部为 0', () => {
    expect(pageProgress(0, 5000, 1000)).toBe(0)
  })
  it('中间为比例', () => {
    expect(pageProgress(1000, 5000, 1000)).toBeCloseTo(0.25)
  })
  it('到底为 1', () => {
    expect(pageProgress(4000, 5000, 1000)).toBe(1)
  })
  it('超界 clamp 到 1,负值 clamp 到 0', () => {
    expect(pageProgress(99999, 5000, 1000)).toBe(1)
    expect(pageProgress(-5, 5000, 1000)).toBe(0)
  })
  it('无滚动空间返回 0', () => {
    expect(pageProgress(0, 1000, 1000)).toBe(0)
    expect(pageProgress(100, 0, 1000)).toBe(0)
  })
})

it('FALLBACK_PAGE_ASPECT 是 4:3 宽高比', () => {
  expect(FALLBACK_PAGE_ASPECT).toBeCloseTo(4 / 3)
})

describe('clampPageIndex', () => {
  it('夹在 0 到 total-1 之间', () => {
    expect(clampPageIndex(-1, 5)).toBe(0)
    expect(clampPageIndex(2, 5)).toBe(2)
    expect(clampPageIndex(9, 5)).toBe(4)
  })

  it('空漫画返回 0', () => {
    expect(clampPageIndex(0, 0)).toBe(0)
    expect(clampPageIndex(3, 0)).toBe(0)
  })
})

describe('pageStepProgress', () => {
  it('第一页 0，最后一页 1，中间按页数', () => {
    expect(pageStepProgress(0, 5)).toBe(0)
    expect(pageStepProgress(2, 5)).toBe(0.5)
    expect(pageStepProgress(4, 5)).toBe(1)
  })

  it('单页为 1，空漫画为 0', () => {
    expect(pageStepProgress(0, 1)).toBe(1)
    expect(pageStepProgress(0, 0)).toBe(0)
  })

  it('越界索引被夹住', () => {
    expect(pageStepProgress(-3, 5)).toBe(0)
    expect(pageStepProgress(99, 5)).toBe(1)
  })
})

describe('clampZoom', () => {
  it('夹在最小/最大之间并保留两位', () => {
    expect(MIN_ZOOM).toBe(0.5)
    expect(MAX_ZOOM).toBe(4)
    expect(clampZoom(0.1)).toBe(0.5)
    expect(clampZoom(9)).toBe(4)
    expect(clampZoom(1.234)).toBe(1.23)
    expect(clampZoom(1.25)).toBe(1.25)
  })

  it('NaN 回到 100%，Infinity 夹到上限', () => {
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(4)
  })
})

describe('isFinishedAt', () => {
  it('末页在可视范围内且进度 ≥ 0.99 才算读完', () => {
    expect(isFinishedAt(1, 2, 1)).toBe(true)
    expect(isFinishedAt(0, 2, 1)).toBe(false)
    expect(isFinishedAt(1, 2, 0.98)).toBe(false)
  })
  it('空漫画不算读完', () => {
    expect(isFinishedAt(0, 0, 1)).toBe(false)
  })
})

describe('isWidePage', () => {
  it('未知宽高比和竖图不算横图', () => {
    expect(isWidePage(null)).toBe(false)
    expect(isWidePage(undefined)).toBe(false)
    expect(isWidePage(0.7)).toBe(false)
    expect(isWidePage(WIDE_PAGE_ASPECT - 0.01)).toBe(false)
  })

  it('达到阈值算横图', () => {
    expect(WIDE_PAGE_ASPECT).toBe(1.2)
    expect(isWidePage(WIDE_PAGE_ASPECT)).toBe(true)
    expect(isWidePage(1.5)).toBe(true)
  })
})

describe('buildSpreads', () => {
  it('封面单独一屏，之后成对，末页单独', () => {
    expect(buildSpreads(6, [])).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 2 },
      { start: 3, end: 4 },
      { start: 5, end: 5 }
    ])
  })

  it('横图独占一屏，前一页也保持单独', () => {
    const aspects = [0.7, 0.7, 1.5, 0.7, 0.7, 0.7]
    expect(buildSpreads(6, aspects)).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 },
      { start: 2, end: 2 },
      { start: 3, end: 4 },
      { start: 5, end: 5 }
    ])
  })

  it('末页横图独占', () => {
    expect(buildSpreads(4, [0.7, 0.7, 0.7, 1.5])).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 2 },
      { start: 3, end: 3 }
    ])
  })

  it('未知宽高比按普通竖页成对', () => {
    expect(buildSpreads(4, [null, null, null, null])).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 2 },
      { start: 3, end: 3 }
    ])
  })

  it('单页、空库和不足一屏的页数', () => {
    expect(buildSpreads(0, [])).toEqual([])
    expect(buildSpreads(1, [0.7])).toEqual([{ start: 0, end: 0 }])
    expect(buildSpreads(2, [0.7, 0.7])).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 }
    ])
  })
})

describe('spreadIndexForPage', () => {
  const spreads = buildSpreads(6, [])

  it('找到页所在的屏', () => {
    expect(spreadIndexForPage(spreads, 0)).toBe(0)
    expect(spreadIndexForPage(spreads, 2)).toBe(1)
    expect(spreadIndexForPage(spreads, 4)).toBe(2)
    expect(spreadIndexForPage(spreads, 5)).toBe(3)
  })

  it('越界夹到首/末屏，空分屏返回 -1', () => {
    expect(spreadIndexForPage(spreads, -2)).toBe(0)
    expect(spreadIndexForPage(spreads, 99)).toBe(3)
    expect(spreadIndexForPage([], 0)).toBe(-1)
  })
})

describe('layoutSpread', () => {
  it('单页按视口等比缩放', () => {
    expect(layoutSpread({ start: 0, end: 0 }, [1], { width: 1000, height: 800 }, 1)).toEqual({
      width: 800,
      height: 800,
      pages: [{ index: 0, width: 800, height: 800 }]
    })
  })

  it('双页同高并留出书脊线', () => {
    expect(
      layoutSpread({ start: 1, end: 2 }, [1, 1, 1], { width: 1000, height: 800 }, 1, 2)
    ).toEqual({
      width: 1000,
      height: 499,
      pages: [
        { index: 1, width: 499, height: 499 },
        { index: 2, width: 499, height: 499 }
      ]
    })
  })

  it('未知宽高比回退到 4:3，缩放放大整屏', () => {
    expect(layoutSpread({ start: 0, end: 0 }, [null], { width: 1200, height: 900 }, 1)).toEqual({
      width: 1200,
      height: 900,
      pages: [{ index: 0, width: 1200, height: 900 }]
    })
    expect(layoutSpread({ start: 0, end: 0 }, [1], { width: 1000, height: 800 }, 2).height).toBe(1600)
  })
})


describe('clampScrollStep', () => {
  it('默认 90%，限制在 5%–100% 并四舍五入到整数', () => {
    expect(DEFAULT_SCROLL_STEP).toBe(90)
    expect(MIN_SCROLL_STEP).toBe(5)
    expect(MAX_SCROLL_STEP).toBe(100)
    expect(clampScrollStep(90)).toBe(90)
    expect(clampScrollStep(42.6)).toBe(43)
    expect(clampScrollStep(2)).toBe(5)
    expect(clampScrollStep(160)).toBe(100)
  })

  it('NaN 回到默认值，Infinity 夹到上限', () => {
    expect(clampScrollStep(Number.NaN)).toBe(90)
    expect(clampScrollStep(Number.POSITIVE_INFINITY)).toBe(100)
    expect(clampScrollStep(Number.NEGATIVE_INFINITY)).toBe(5)
  })
})

describe('scrollStepPx', () => {
  it('按视口高度百分比换算，越界值按限制后计算', () => {
    expect(scrollStepPx(900, 90)).toBeCloseTo(810)
    expect(scrollStepPx(800, 1)).toBeCloseTo(40)
    expect(scrollStepPx(800, 200)).toBeCloseTo(800)
  })
})

import {
  clickPagingStep,
  clickZoneForFraction,
  horizontalWheelDelta,
  readerArrowStep
} from '@shared/readerMath'

describe('direction-aware paging', () => {
  it('maps arrow keys to reading direction', () => {
    expect(readerArrowStep('ArrowRight', 'ltr')).toBe(1)
    expect(readerArrowStep('ArrowLeft', 'ltr')).toBe(-1)
    expect(readerArrowStep('ArrowRight', 'rtl')).toBe(-1)
    expect(readerArrowStep('ArrowLeft', 'rtl')).toBe(1)
  })

  it('splits the viewport into left, center and right click zones', () => {
    expect(clickZoneForFraction(0)).toBe('left')
    expect(clickZoneForFraction(0.2)).toBe('left')
    expect(clickZoneForFraction(0.5)).toBe('center')
    expect(clickZoneForFraction(0.8)).toBe('right')
    expect(clickZoneForFraction(1)).toBe('right')
    expect(clickZoneForFraction(Number.NaN)).toBe('center')
  })

  it('maps left/right zones according to reading direction and center to none', () => {
    expect(clickPagingStep('left', 'ltr')).toBe(-1)
    expect(clickPagingStep('right', 'ltr')).toBe(1)
    expect(clickPagingStep('left', 'rtl')).toBe(1)
    expect(clickPagingStep('right', 'rtl')).toBe(-1)
    expect(clickPagingStep('center', 'ltr')).toBeNull()
    expect(clickPagingStep('center', 'rtl')).toBeNull()
  })

  it('reverses horizontal trackpad deltas for rtl and keeps vertical deltas', () => {
    expect(horizontalWheelDelta(12, true, 'ltr')).toBe(12)
    expect(horizontalWheelDelta(12, true, 'rtl')).toBe(-12)
    expect(horizontalWheelDelta(-12, true, 'rtl')).toBe(12)
    expect(horizontalWheelDelta(12, false, 'rtl')).toBe(12)
    expect(horizontalWheelDelta(-12, false, 'ltr')).toBe(-12)
  })
})
