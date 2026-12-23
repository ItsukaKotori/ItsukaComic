import { describe, expect, it } from 'vitest'
import {
  MAX_PRELOAD_CACHE,
  PRELOAD_AHEAD,
  PRELOAD_BEHIND,
  planPreloadTargets,
  trimPreloadCache
} from '@shared/readerPreload'

describe('reader preload planning', () => {
  it('plans the next two pages and previous page within bounds', () => {
    expect(PRELOAD_AHEAD).toBe(2)
    expect(PRELOAD_BEHIND).toBe(1)
    expect(planPreloadTargets(3, 10)).toEqual([4, 5, 2])
    expect(planPreloadTargets(0, 3)).toEqual([1, 2])
    expect(planPreloadTargets(9, 10)).toEqual([8])
    expect(planPreloadTargets(0, 1)).toEqual([])
    expect(planPreloadTargets(-1, 0)).toEqual([])
  })

  it('deduplicates targets and supports disabling one side', () => {
    expect(planPreloadTargets(2, 5, 2, 1)).toEqual([3, 4, 1])
    expect(planPreloadTargets(2, 5, 0, 1)).toEqual([1])
    expect(planPreloadTargets(2, 5, 2, 0)).toEqual([3, 4])
    expect(planPreloadTargets(2, 5, 2, 2)).toEqual([3, 4, 1, 0])
  })

  it('trims stale preload entries and bounds cache size', () => {
    const entries = new Map([
      ['a', 1],
      ['b', 2],
      ['c', 3],
      ['d', 4]
    ])
    expect(trimPreloadCache(entries, new Set(['b', 'd']), MAX_PRELOAD_CACHE)).toEqual([
      'a',
      'c'
    ])
    const large = new Map(Array.from({ length: 8 }, (_, i) => [`p${i}`, i]))
    expect(trimPreloadCache(large, new Set(['p0']), 3)).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'p6',
      'p7'
    ])
    expect(large.size).toBe(1)
  })
})
