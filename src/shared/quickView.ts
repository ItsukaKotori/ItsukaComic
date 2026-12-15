import type { SeriesFilterState, SeriesSortKey } from './libraryFilters'

export const QUICK_VIEWS: { key: QuickViewKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'unread', label: '未读' },
  { key: 'reading', label: '在读' },
  { key: 'recent', label: '最近添加' },
  { key: 'new', label: '有新卷' }
]

export type QuickViewKey = 'all' | 'unread' | 'reading' | 'recent' | 'new'

/** 根据当前筛选与排序推断激活的快捷视图；都不匹配时为 `all`。 */
export function activeQuickView(
  filters: SeriesFilterState,
  sort: SeriesSortKey
): QuickViewKey {
  const singleReading = filters.reading.length === 1 && !filters.newOnly
  if (filters.newOnly && filters.reading.length === 0) return 'new'
  if (singleReading && filters.reading[0] === 'unread') return 'unread'
  if (singleReading && filters.reading[0] === 'reading') return 'reading'
  if (sort === 'addedAt' && filters.reading.length === 0 && !filters.newOnly) {
    return 'recent'
  }
  return 'all'
}

/** 应用快捷视图：只改阅读状态、新卷开关和排序，不动标签/年份/作者等其它筛选。 */
export function applyQuickView(
  key: QuickViewKey,
  filters: SeriesFilterState,
  sort: SeriesSortKey
): { filters: SeriesFilterState; sort: SeriesSortKey } {
  switch (key) {
    case 'unread':
      return { filters: { ...filters, reading: ['unread'], newOnly: false }, sort }
    case 'reading':
      return { filters: { ...filters, reading: ['reading'], newOnly: false }, sort }
    case 'recent':
      return {
        filters: { ...filters, reading: [], newOnly: false },
        sort: 'addedAt'
      }
    case 'new':
      return { filters: { ...filters, reading: [], newOnly: true }, sort }
    case 'all':
      return { filters: { ...filters, reading: [], newOnly: false }, sort }
  }
}
