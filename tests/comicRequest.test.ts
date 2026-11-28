import { describe, it, expect } from 'vitest'
import { parseComicRequest } from '../src/main/comicRequest'

describe('parseComicRequest', () => {
  it('解析 comic://f/ 下的绝对路径', () => {
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png')).toEqual({ filePath: '/tmp/a.png' })
  })
  it('host 非 f 拒绝', () => {
    expect(parseComicRequest('comic://other/%2Ftmp%2Fa.png')).toEqual({ status: 400 })
  })
  it('非绝对路径拒绝', () => {
    expect(parseComicRequest('comic://f/relative.png')).toEqual({ status: 400 })
  })
  it('非法百分号编码返回 400 而不抛错', () => {
    expect(parseComicRequest('comic://f/%')).toEqual({ status: 400 })
    expect(parseComicRequest('comic://f/%zz')).toEqual({ status: 400 })
  })
})
