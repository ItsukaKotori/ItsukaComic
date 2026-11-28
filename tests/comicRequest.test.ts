import { describe, it, expect } from 'vitest'
import { makeArchivePagePath } from '@shared/archive'
import { parseComicRequest } from '../src/main/comicRequest'

describe('parseComicRequest', () => {
  it('解析 comic://f/ 下的绝对路径', () => {
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png')).toEqual({ filePath: '/tmp/a.png' })
  })
  it('解析压缩包内页路径', () => {
    const page = makeArchivePagePath('/tmp/a.cbz', 'dir/1 #.jpg')
    expect(parseComicRequest(`comic://f/${encodeURIComponent(page)}`)).toEqual({
      archivePath: '/tmp/a.cbz',
      entryName: 'dir/1 #.jpg'
    })
  })
  it('非法压缩包页路径拒绝', () => {
    expect(parseComicRequest('comic://f/zip%3A')).toEqual({ status: 400 })
    expect(parseComicRequest('comic://f/zip%3Arelative%231.jpg')).toEqual({ status: 400 })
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
