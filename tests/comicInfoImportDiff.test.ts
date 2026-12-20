import { describe, expect, it } from 'vitest'
import { COMIC_INFO_FIELDS } from '@shared/comicInfoFields'
import { renderedDiffGroups, renderedDiffStatus } from '@shared/comicInfoImportDiff'
import type { ComicInfoImportPreview } from '@shared/types'

function preview(changes: ComicInfoImportPreview['changes']): ComicInfoImportPreview {
  return { changes } as ComicInfoImportPreview
}

describe('renderedDiffStatus', () => {
  it('maps field change records including genres alias to rendered status', () => {
    const p = preview([
      { field: 'title', from: 'A', to: 'B' },
      { field: 'month', from: null, to: '1' },
      { field: 'notes', from: 'old', to: null },
      { field: 'genres', from: 'x', to: 'x, y' }
    ])
    const byKey = (key: string) => COMIC_INFO_FIELDS.find(field => field.key === key)!
    expect(renderedDiffStatus(p, byKey('title'))).toBe('modified')
    expect(renderedDiffStatus(p, byKey('month'))).toBe('added')
    expect(renderedDiffStatus(p, byKey('notes'))).toBe('removed')
    expect(renderedDiffStatus(p, byKey('genre'))).toBe('modified')
    expect(renderedDiffStatus(p, byKey('volume'))).toBe('unchanged')
  })
})

describe('renderedDiffGroups', () => {
  it('groups changed or non-empty fields and fills missing change records by value presence', () => {
    const p = preview([
      { field: 'title', from: 'A', to: 'B' },
      { field: 'genres', from: 'x', to: 'x, y' },
      { field: 'month', from: null, to: '1' },
      { field: 'notes', from: 'old', to: null }
    ])
    const groups = renderedDiffGroups(
      { title: 'A', genre: ['x'], notes: 'old', series: 'S', tags: [] },
      { title: 'B', genre: ['x', 'y'], month: '1', tags: [] },
      p
    )
    expect(groups.map(group => group.id)).toEqual(['basic', 'publication', 'content'])
    expect(groups[0].rows.map(row => [row.field.key, row.status])).toEqual([
      ['title', 'modified'],
      ['series', 'removed'],
      ['genre', 'modified']
    ])
    expect(groups[1].rows.map(row => [row.field.key, row.status])).toEqual([
      ['month', 'added']
    ])
    expect(groups[2].rows.map(row => [row.field.key, row.status])).toEqual([
      ['notes', 'removed']
    ])
  })
})
