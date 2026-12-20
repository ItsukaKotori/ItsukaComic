import { describe, expect, it } from 'vitest'
import {
  comicInfoImportStatusText,
  formatByteSize,
  formatImportFieldStats,
  importFieldStats,
  removedUnknownElements
} from '@shared/comicInfoImport'

describe('import presentation helpers', () => {
  it('formats byte sizes and import field stats', () => {
    expect(formatByteSize(0)).toBe('0 B')
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(2458)).toBe('2.4 KB')
    expect(formatByteSize(1024 * 1024 * 2)).toBe('2.0 MB')

    const stats = importFieldStats([
      { field: 'title', from: 'A', to: 'B' },
      { field: 'month', from: null, to: '1' },
      { field: 'notes', from: 'x', to: null }
    ])
    expect(stats).toEqual({ added: 1, removed: 1, modified: 1 })
    expect(formatImportFieldStats(stats)).toBe('修改 1 · 新增 1 · 删除 1')
    expect(formatImportFieldStats({ added: 0, removed: 0, modified: 0 })).toBe('')
  })

  it('finds unknown elements removed by replacement using case-insensitive multiset diff', () => {
    expect(removedUnknownElements(['Custom', 'Pages', 'pages'], ['custom'])).toEqual([
      'Pages',
      'pages'
    ])
    expect(removedUnknownElements(['A'], ['a', 'B'])).toEqual([])
    expect(removedUnknownElements([], ['A'])).toEqual([])
  })

  it('maps import status to concise Chinese copy', () => {
    expect(comicInfoImportStatusText('create')).toBe('将新建 ComicInfo.xml')
    expect(comicInfoImportStatusText('replace')).toBe('将整体替换现有 ComicInfo.xml')
    expect(comicInfoImportStatusText('unchanged')).toBe('内容与现有文件一致')
    expect(comicInfoImportStatusText('error')).toBe('内容需要修正')
  })
})
