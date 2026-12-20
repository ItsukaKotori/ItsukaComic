import { describe, it, expect } from 'vitest'
import {
  comicDisplayAuthor,
  bookmarkDisplayLabel,
  comicDisplayTitle,
  issueDisplayLabel,
  seriesDisplayAuthor,
  seriesKindLabel,
  seriesDisplayTitle,
  volumeDisplayTitle,
  volumeFolderName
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

  const cases: Array<[string, Parameters<typeof volumeDisplayTitle>, string]> = [
    [
      'numeric number with matching Title and Series',
      [{ number: '1', volume: '1', comicTitle: '作品', comicSeries: '作品' }, 0, '作品'],
      '第 1 卷'
    ],
    [
      'fractional number keeps raw text and appends title',
      [{ number: '1.5', comicTitle: '番外', comicSeries: '作品' }, 1, '作品'],
      '第 1.5 卷 · 番外'
    ],
    [
      'special number renders raw and appends title',
      [{ number: 'Extra', comicTitle: '后日谈', comicSeries: '作品' }, 3, '作品'],
      'Extra · 后日谈'
    ],
    ['special number without title', [{ number: 'Extra' }, 3], 'Extra'],
    ['no number falls back to position', [{}, 2], '第 3 卷'],
    ['volume is fallback when number is blank', [{ number: '  ', volume: '2.5' }, 0], '第 2.5 卷'],
    ['leading zeros are preserved', [{ number: '01' }, 0], '第 01 卷'],
    [
      'title equal to comicSeries is not appended even if series folder differs',
      [{ number: '1', comicTitle: ' 作品 ', comicSeries: '作品' }, 0, '系列文件夹'],
      '第 1 卷'
    ],
    [
      'title equal to series display title is not appended',
      [{ number: '1', comicTitle: 'Series', comicSeries: '其他' }, 0, 'series'],
      '第 1 卷'
    ],
    [
      'customTitle overrides number and title suffix',
      [{ customTitle: ' 特别篇 ', number: '1.5', comicTitle: '番外' }, 0],
      '特别篇'
    ]
  ]

  it.each(cases)('%s', (_name, args, expected) => {
    expect(volumeDisplayTitle(...args)).toBe(expected)
  })
})


describe('issueDisplayLabel', () => {
  it('maps known issue codes and falls back to a generic label', () => {
    expect(issueDisplayLabel('pdf-password')).toBe('PDF 已加密')
    expect(issueDisplayLabel('pdf-invalid')).toBe('PDF 无法读取')
    expect(issueDisplayLabel('pdf-timeout')).toBe('PDF 读取超时')
    expect(issueDisplayLabel('epub-drm')).toBe('EPUB 有 DRM 保护')
    expect(issueDisplayLabel('epub-invalid')).toBe('EPUB 无法解析')
    expect(issueDisplayLabel('epub-empty')).toBe('EPUB 没有可读页面')
    expect(issueDisplayLabel('other')).toBe('无法打开')
    expect(issueDisplayLabel(null)).toBe('无法打开')
  })
})


describe('bookmarkDisplayLabel', () => {
  it('includes the percentage with or without a chapter title', () => {
    expect(bookmarkDisplayLabel('第二章', 0.423)).toBe('第二章 · 42%')
    expect(bookmarkDisplayLabel('', 0.05)).toBe('位置 5%')
    expect(bookmarkDisplayLabel('  ', 1)).toBe('位置 100%')
  })
})


describe('seriesKindLabel', () => {
  it('lists non-image volume kinds once', () => {
    expect(
      seriesKindLabel({
        volumes: [
          { kind: 'pdf' },
          { kind: 'epub' },
          { kind: 'images' },
          { kind: 'pdf' }
        ]
      } as never)
    ).toBe('PDF / EPUB')
    expect(seriesKindLabel({ volumes: [{ kind: 'images' }] } as never)).toBe('')
  })
})

describe('volumeFolderName', () => {
  it('uses the last path segment for folders and file names for documents', () => {
    expect(volumeFolderName('/comics/Series/1243230')).toBe('1243230')
    expect(volumeFolderName('/comics/Series/1243230/')).toBe('1243230')
    expect(volumeFolderName('/comics/Series/第2卷.pdf')).toBe('第2卷.pdf')
    expect(volumeFolderName('/comics/Series/第3卷.epub')).toBe('第3卷.epub')
    expect(volumeFolderName('')).toBe('')
    expect(volumeFolderName('/')).toBe('')
  })
})
