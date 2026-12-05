import { describe, it, expect } from 'vitest'
import {
  visiblePageRefs,
  visiblePageCount,
  visibleIndexForRaw,
  rawIndexForVisible
} from '@shared/hiddenPages'

const pages = ['p0', 'p1', 'p2', 'p3', 'p4']

describe('visiblePageRefs', () => {
  it('没有隐藏页时返回原序列', () => {
    expect(visiblePageRefs(pages, new Set())).toEqual(pages)
    expect(visiblePageRefs([], new Set())).toEqual([])
  })

  it('隐藏首/中/尾页后从序列中移除', () => {
    expect(visiblePageRefs(pages, new Set(['p0']))).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(visiblePageRefs(pages, new Set(['p2']))).toEqual(['p0', 'p1', 'p3', 'p4'])
    expect(visiblePageRefs(pages, new Set(['p4']))).toEqual(['p0', 'p1', 'p2', 'p3'])
  })

  it('全部隐藏时返回空数组', () => {
    expect(visiblePageRefs(pages, new Set(pages))).toEqual([])
  })

  it('未知隐藏引用没有影响', () => {
    expect(visiblePageRefs(pages, new Set(['missing']))).toEqual(pages)
  })
})

describe('visiblePageCount', () => {
  it('统计可见页数量', () => {
    expect(visiblePageCount(pages, new Set())).toBe(5)
    expect(visiblePageCount(pages, new Set(['p1', 'p3']))).toBe(3)
    expect(visiblePageCount(pages, new Set(pages))).toBe(0)
    expect(visiblePageCount([], new Set())).toBe(0)
  })
})

describe('visibleIndexForRaw', () => {
  it('没有隐藏页时等于原始索引', () => {
    expect(visibleIndexForRaw(pages, new Set(), 0)).toBe(0)
    expect(visibleIndexForRaw(pages, new Set(), 3)).toBe(3)
    expect(visibleIndexForRaw(pages, new Set(), 4)).toBe(4)
  })

  it('可见页返回它之前的可见页数量', () => {
    const hidden = new Set(['p1', 'p3'])
    expect(visibleIndexForRaw(pages, hidden, 0)).toBe(0)
    expect(visibleIndexForRaw(pages, hidden, 2)).toBe(1)
    expect(visibleIndexForRaw(pages, hidden, 4)).toBe(2)
  })

  it('隐藏页返回其后第一张可见页的索引', () => {
    const hidden = new Set(['p1', 'p3'])
    expect(visibleIndexForRaw(pages, hidden, 1)).toBe(1)
    expect(visibleIndexForRaw(pages, hidden, 3)).toBe(2)
  })

  it('隐藏末页返回前一张可见页的索引', () => {
    expect(visibleIndexForRaw(pages, new Set(['p4']), 4)).toBe(3)
  })

  it('越界索引夹进可见范围', () => {
    expect(visibleIndexForRaw(pages, new Set(), -1)).toBe(0)
    expect(visibleIndexForRaw(pages, new Set(), 99)).toBe(4)
    expect(visibleIndexForRaw(pages, new Set(['p4']), -1)).toBe(0)
    expect(visibleIndexForRaw(pages, new Set(['p4']), 99)).toBe(3)
  })

  it('全部隐藏时返回 0', () => {
    expect(visibleIndexForRaw(pages, new Set(pages), 2)).toBe(0)
  })

  it('空序列返回 0', () => {
    expect(visibleIndexForRaw([], new Set(), 0)).toBe(0)
  })
})

describe('rawIndexForVisible', () => {
  it('没有隐藏页时等于原始索引', () => {
    expect(rawIndexForVisible(pages, new Set(), 0)).toBe(0)
    expect(rawIndexForVisible(pages, new Set(), 4)).toBe(4)
  })

  it('返回第 N 张可见页的原始索引', () => {
    const hidden = new Set(['p1', 'p3'])
    expect(rawIndexForVisible(pages, hidden, 0)).toBe(0)
    expect(rawIndexForVisible(pages, hidden, 1)).toBe(2)
    expect(rawIndexForVisible(pages, hidden, 2)).toBe(4)
  })

  it('越界索引夹进有效范围', () => {
    const hidden = new Set(['p1', 'p3'])
    expect(rawIndexForVisible(pages, hidden, -1)).toBe(0)
    expect(rawIndexForVisible(pages, hidden, 3)).toBe(4)
    expect(rawIndexForVisible(pages, hidden, 99)).toBe(4)
    expect(rawIndexForVisible(pages, new Set(), -1)).toBe(0)
    expect(rawIndexForVisible(pages, new Set(), 99)).toBe(4)
  })

  it('全部隐藏时返回 0', () => {
    expect(rawIndexForVisible(pages, new Set(pages), 2)).toBe(0)
  })

  it('空序列返回 0', () => {
    expect(rawIndexForVisible([], new Set(), 0)).toBe(0)
  })
})
