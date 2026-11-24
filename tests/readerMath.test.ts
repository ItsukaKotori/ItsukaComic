import { describe, it, expect } from 'vitest'
import {
  clampPageIndex,
  clampZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  pageProgress,
  pageStepProgress,
  FALLBACK_PAGE_ASPECT,
  isFinishedAt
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
