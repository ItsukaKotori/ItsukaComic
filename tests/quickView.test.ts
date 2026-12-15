import { describe, expect, it } from 'vitest'
import type { SeriesFilterState, SeriesSortKey } from '@shared/libraryFilters'
import {
  QUICK_VIEWS,
  activeQuickView,
  applyQuickView,
  type QuickViewKey
} from '@shared/quickView'

function filters(overrides: Partial<SeriesFilterState> = {}): SeriesFilterState {
  return {
    query: '',
    tags: [],
    yearMin: null,
    yearMax: null,
    includeUnknownYear: false,
    includeUntagged: false,
    reading: [],
    formats: [],
    authors: [],
    includeUnknownAuthor: false,
    statuses: [],
    newOnly: false,
    ...overrides
  }
}

describe('quick views', () => {
  it('exposes the five presets in display order', () => {
    expect(QUICK_VIEWS.map(view => view.key)).toEqual([
      'all',
      'unread',
      'reading',
      'recent',
      'new'
    ])
  })

  it('detects the active preset from filters and sort', () => {
    expect(activeQuickView(filters(), 'lastRead')).toBe('all')
    expect(activeQuickView(filters({ reading: ['unread'] }), 'title')).toBe('unread')
    expect(activeQuickView(filters({ reading: ['reading'] }), 'title')).toBe('reading')
    expect(activeQuickView(filters(), 'addedAt')).toBe('recent')
    expect(activeQuickView(filters({ newOnly: true }), 'title')).toBe('new')
    expect(activeQuickView(filters({ reading: ['unread', 'reading'] }), 'addedAt')).toBe(
      'all'
    )
  })

  it('applies presets without touching unrelated filters', () => {
    const base = filters({ tags: ['奇幻'], query: 'x' })
    expect(applyQuickView('unread', base, 'title')).toEqual({
      filters: { ...base, reading: ['unread'], newOnly: false },
      sort: 'title'
    })
    expect(applyQuickView('new', filters({ reading: ['unread'] }), 'title')).toEqual({
      filters: { ...filters(), reading: [], newOnly: true },
      sort: 'title'
    })
    expect(applyQuickView('recent', filters({ newOnly: true }), 'title')).toEqual({
      filters: { ...filters(), newOnly: false },
      sort: 'addedAt'
    })
    expect(
      applyQuickView('all', filters({ reading: ['reading'], newOnly: true, tags: ['奇幻'] }), 'addedAt')
    ).toEqual({ filters: filters(), sort: 'addedAt' })
  })

  it('types every preset key', () => {
    const keys: QuickViewKey[] = QUICK_VIEWS.map(view => view.key)
    expect(keys.length).toBeGreaterThan(0)
  })
})
