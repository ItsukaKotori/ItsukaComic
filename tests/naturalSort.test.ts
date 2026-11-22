import { describe, it, expect } from 'vitest'
import { naturalCompare, naturalSortStrings } from '@shared/naturalSort'

describe('naturalCompare', () => {
  it('数字按数值比较', () => {
    expect(naturalCompare('2.jpg', '10.jpg')).toBeLessThan(0)
    expect(naturalCompare('10.jpg', '2.jpg')).toBeGreaterThan(0)
  })
  it('页序典型用例', () => {
    const sorted = naturalSortStrings(['img10.jpg', 'img2.jpg', 'img1.jpg'])
    expect(sorted).toEqual(['img1.jpg', 'img2.jpg', 'img10.jpg'])
  })
  it('前导零:数值相等时位数少者在前', () => {
    expect(naturalCompare('a1.jpg', 'a01.jpg')).toBeLessThan(0)
  })
  it('多位数字', () => {
    const sorted = naturalSortStrings(['p9.jpg', 'p10.jpg', 'p100.jpg', 'p1.jpg'])
    expect(sorted).toEqual(['p1.jpg', 'p9.jpg', 'p10.jpg', 'p100.jpg'])
  })
  it('不区分大小写', () => {
    expect(naturalCompare('B.jpg', 'a.jpg')).toBeGreaterThan(0)
  })
  it('混合字母数字', () => {
    const sorted = naturalSortStrings(['ch2-3.jpg', 'ch2-10.jpg'])
    expect(sorted).toEqual(['ch2-3.jpg', 'ch2-10.jpg'])
  })
  it('相等返回 0', () => {
    expect(naturalCompare('same.jpg', 'same.jpg')).toBe(0)
  })
  it('前缀短的在前', () => {
    expect(naturalCompare('a.jpg', 'ab.jpg')).toBeLessThan(0)
  })
})
