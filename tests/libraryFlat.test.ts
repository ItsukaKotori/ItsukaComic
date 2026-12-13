import { describe, expect, it } from 'vitest'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import { flattenVolumes } from '@shared/libraryFlat'
import type { SeriesFilterState } from '@shared/libraryFilters'

function volume(folderPath: string, title: string, overrides: Partial<ComicSummary> = {}): ComicSummary {
  return {
    folderPath,
    seriesPath: '/lib/Series',
    title,
    customTitle: null,
    author: '',
    kind: 'images',
    epubMode: null,
    issue: null,
    coverPath: null,
    pageCount: 1,
    lastPageIndex: 0,
    progress: 0,
    lastReadAt: null,
    isFinished: false,
    isMissing: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  } as ComicSummary
}

function series(path: string, title: string, volumes: ComicSummary[]): SeriesSummary {
  return {
    seriesPath: path,
    title,
    customTitle: null,
    author: '',
    year: null,
    status: null,
    tags: [],
    volumes
  } as SeriesSummary
}

const filters: SeriesFilterState = {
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
  statuses: []
}

describe('flattenVolumes', () => {
  it('flattens every volume with its series and index', () => {
    const items = flattenVolumes(
      [
        series('/lib/A', 'A', [volume('/lib/A/1', '1'), volume('/lib/A/2', '2')]),
        series('/lib/B', 'B', [volume('/lib/B/1', '1')])
      ],
      filters,
      'title'
    )
    expect(items.map(item => item.volume.folderPath)).toEqual([
      '/lib/A/1',
      '/lib/A/2',
      '/lib/B/1'
    ])
    expect(items[0].series.seriesPath).toBe('/lib/A')
    expect(items[1].index).toBe(1)
  })

  it('sorts by last read, added time, title and year', () => {
    const a = series('/lib/A', 'A', [
      volume('/lib/A/1', '1', { lastReadAt: '2026-01-01', addedAt: '2026-01-01' })
    ])
    const b = series('/lib/B', 'B', [
      volume('/lib/B/1', '1', { lastReadAt: '2026-02-01', addedAt: '2026-02-01' })
    ])
    expect(flattenVolumes([a, b], filters, 'lastRead')[0].series.title).toBe('B')
    expect(flattenVolumes([a, b], filters, 'addedAt')[0].series.title).toBe('B')
    expect(flattenVolumes([b, a], filters, 'title')[0].series.title).toBe('A')
    const old = { ...a, year: 2000 } as SeriesSummary
    const newer = { ...b, year: 2020 } as SeriesSummary
    expect(flattenVolumes([old, newer], filters, 'year')[0].series.title).toBe('B')
  })

  it('respects series filters before flattening', () => {
    const a = series('/lib/A', 'Alpha', [volume('/lib/A/1', '1')])
    const b = series('/lib/B', 'Beta', [volume('/lib/B/1', '1')])
    const items = flattenVolumes([a, b], { ...filters, query: 'alpha' }, 'title')
    expect(items).toHaveLength(1)
    expect(items[0].series.title).toBe('Alpha')
  })
})
