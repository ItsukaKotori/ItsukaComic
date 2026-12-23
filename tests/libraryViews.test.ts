import { describe, expect, it } from 'vitest'
import { emptyFilters } from '@shared/quickView'
import {
  parseSavedViews,
  removeLibraryView,
  saveLibraryView,
  serializeSavedViews
} from '@shared/libraryViews'

describe('saved library views', () => {
  it('parses only valid views and normalizes filters', () => {
    const raw = JSON.stringify([
      {
        id: 'a',
        name: '  未读  ',
        sort: 'title',
        createdAt: '2026-01-01T00:00:00.000Z',
        filters: {
          query: '  海贼 ',
          tags: ['A', 'a', '', 'B'],
          reading: ['unread', 'bogus', 'unread'],
          yearMin: 1900,
          yearMax: 9999,
          includeHidden: true
        }
      },
      { id: 'a', name: 'duplicate id' },
      { id: '', name: 'no id' },
      { id: 'b', name: 'bad sort', sort: 'nope', filters: null },
      'junk'
    ])
    const views = parseSavedViews(raw)
    expect(views).toHaveLength(2)
    expect(views[0].name).toBe('未读')
    expect(views[0].sort).toBe('title')
    expect(views[0].filters.query).toBe('  海贼 ')
    expect(views[0].filters.tags).toEqual(['A', 'B'])
    expect(views[0].filters.reading).toEqual(['unread'])
    expect(views[0].filters.yearMin).toBe(1900)
    expect(views[0].filters.yearMax).toBeNull()
    expect(views[0].filters.includeHidden).toBe(true)
    expect(views[1].sort).toBe('lastRead')
    expect(views[1].filters).toEqual(emptyFilters())
  })

  it('returns empty for corrupt storage', () => {
    expect(parseSavedViews(null)).toEqual([])
    expect(parseSavedViews('not json')).toEqual([])
    expect(parseSavedViews('{"a":1}')).toEqual([])
  })

  it('saves, overwrites same-name views and removes by id', () => {
    const filters = { ...emptyFilters(), query: 'foo' }
    const created = saveLibraryView([], '  我的   视图 ', filters, 'addedAt', 'id1', '2026-01-01')
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ id: 'id1', name: '我的 视图', sort: 'addedAt' })
    expect(created[0].filters.query).toBe('foo')

    const updated = saveLibraryView(created, '我的 视图', { ...filters, query: 'bar' }, 'title', 'id2', '2026-01-02')
    expect(updated).toHaveLength(1)
    expect(updated[0].id).toBe('id1')
    expect(updated[0].filters.query).toBe('bar')
    expect(updated[0].sort).toBe('title')

    expect(saveLibraryView(updated, '   ', filters, 'title', 'id3', '2026-01-03')).toEqual(updated)
    const second = saveLibraryView(updated, '另一视图', filters, 'lastRead', 'id4', '2026-01-04')
    expect(second).toHaveLength(2)
    expect(removeLibraryView(second, 'id1').map(view => view.id)).toEqual(['id4'])
    expect(parseSavedViews(serializeSavedViews(second))).toEqual(second)
  })
})
