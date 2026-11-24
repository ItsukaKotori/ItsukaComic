import { describe, it, expect } from 'vitest'
import { comicDisplayAuthor, comicDisplayTitle } from '@shared/comicMeta'

describe('comicDisplayTitle', () => {
  it('自定义书名优先并去掉首尾空格', () => {
    expect(comicDisplayTitle({ title: '文件夹名', customTitle: ' 银河英雄传说 ' })).toBe(
      '银河英雄传说'
    )
  })

  it('没有自定义书名时回退到文件夹名', () => {
    expect(comicDisplayTitle({ title: '文件夹名', customTitle: null })).toBe('文件夹名')
    expect(comicDisplayTitle({ title: '文件夹名' })).toBe('文件夹名')
    expect(comicDisplayTitle({ title: '文件夹名', customTitle: '   ' })).toBe('文件夹名')
  })
})

describe('comicDisplayAuthor', () => {
  it('作者去掉首尾空格', () => {
    expect(comicDisplayAuthor({ author: ' 押井守 ' })).toBe('押井守')
  })

  it('没有作者时为空字符串', () => {
    expect(comicDisplayAuthor({})).toBe('')
    expect(comicDisplayAuthor({ author: '   ' })).toBe('')
  })
})
