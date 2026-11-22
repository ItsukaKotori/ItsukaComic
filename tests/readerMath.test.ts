import { describe, it, expect } from 'vitest'
import { pageProgress, FALLBACK_PAGE_ASPECT } from '@shared/readerMath'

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
