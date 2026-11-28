import { describe, it, expect } from 'vitest'
import {
  comicDisplayAuthor,
  comicDisplayTitle,
  seriesDisplayAuthor,
  seriesDisplayTitle,
  volumeDisplayTitle
} from '@shared/comicMeta'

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


describe('seriesDisplayTitle', () => {
  it('prefers a trimmed custom title, then the folder name', () => {
    expect(seriesDisplayTitle({ title: '漫画', customTitle: ' 海境物语 ' })).toBe('海境物语')
    expect(seriesDisplayTitle({ title: '漫画', customTitle: null })).toBe('漫画')
    expect(seriesDisplayTitle({ title: '漫画', customTitle: '   ' })).toBe('漫画')
  })
})

describe('seriesDisplayAuthor', () => {
  it('trims the author and falls back to empty', () => {
    expect(seriesDisplayAuthor({ author: ' 作者甲 ' })).toBe('作者甲')
    expect(seriesDisplayAuthor({})).toBe('')
  })
})

describe('volumeDisplayTitle', () => {
  it('uses a custom volume title or the positional label', () => {
    expect(volumeDisplayTitle({ customTitle: ' 番外 ' }, 0)).toBe('番外')
    expect(volumeDisplayTitle({ customTitle: null }, 0)).toBe('第 1 卷')
    expect(volumeDisplayTitle({}, 6)).toBe('第 7 卷')
  })
})
