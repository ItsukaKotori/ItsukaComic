import { describe, expect, it } from 'vitest'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import {
  allVolumes,
  flatFilterCounts,
  flattenVolumes,
  volumeReadingState
} from '@shared/libraryFlat'
import { countYears, type SeriesFilterState } from '@shared/libraryFilters'

function volume(
  folderPath: string,
  title: string,
  overrides: Partial<ComicSummary> = {}
): ComicSummary {
  return {
    folderPath,
    seriesPath: '/lib/Series',
    title,
    customTitle: null,
    comicTitle: null,
    comicSeries: null,
    number: null,
    count: null,
    volume: null,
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

function series(
  path: string,
  title: string,
  volumes: ComicSummary[],
  overrides: Partial<SeriesSummary> = {}
): SeriesSummary {
  return {
    seriesPath: path,
    title,
    customTitle: null,
    author: '',
    year: null,
    status: null,
    tags: [],
    volumes,
    ...overrides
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
  statuses: [],
  newOnly: false
}

describe('volumeReadingState', () => {
  it('classifies unread, reading, finished, and missing volumes', () => {
    expect(volumeReadingState(volume('/lib/A/1', '1'))).toBe('unread')
    expect(volumeReadingState(volume('/lib/A/2', '2', { progress: 0.4 }))).toBe('reading')
    expect(
      volumeReadingState(volume('/lib/A/3', '3', { progress: 0, lastReadAt: '2026-01-02' }))
    ).toBe('reading')
    expect(
      volumeReadingState(volume('/lib/A/4', '4', { progress: 1, isFinished: true }))
    ).toBe('finished')
    expect(
      volumeReadingState(volume('/lib/A/5', '5', { isMissing: true, isFinished: true }))
    ).toBeNull()
  })
})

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

  it('filters reading state per volume instead of per series', () => {
    const mixedProgress = series('/lib/A', 'Alpha', [
      volume('/lib/A/1', 'Vol 1', {
        progress: 1,
        isFinished: true,
        lastReadAt: '2026-01-01'
      }),
      volume('/lib/A/2', 'Vol 2', { progress: 0.5, lastReadAt: '2026-01-02' }),
      volume('/lib/A/3', 'Vol 3'),
      volume('/lib/A/4', 'Vol 4', { isMissing: true })
    ])

    expect(
      flattenVolumes([mixedProgress], { ...filters, reading: ['finished'] }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/1'])
    expect(
      flattenVolumes([mixedProgress], { ...filters, reading: ['reading'] }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/2'])
    expect(
      flattenVolumes([mixedProgress], { ...filters, reading: ['unread'] }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/3'])
    expect(
      flattenVolumes(
        [mixedProgress],
        { ...filters, reading: ['unread', 'finished'] },
        'title'
      ).map(item => item.volume.folderPath)
    ).toEqual(['/lib/A/1', '/lib/A/3'])
  })

  it('filters format per volume, including volumes inside mixed series', () => {
    const mixed = series('/lib/M', 'Mixed', [
      volume('/lib/M/1', 'Img Vol', { kind: 'images' }),
      volume('/lib/M/2.pdf', 'Pdf Vol', { kind: 'pdf' }),
      volume('/lib/M/3.epub', 'Epub Vol', { kind: 'epub' }),
      volume('/lib/M/4.pdf', 'Missing Pdf', { kind: 'pdf', isMissing: true })
    ])

    expect(
      flattenVolumes([mixed], { ...filters, formats: ['pdf'] }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/M/4.pdf', '/lib/M/2.pdf'])
    expect(
      flattenVolumes([mixed], { ...filters, formats: ['images', 'epub'] }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/M/3.epub', '/lib/M/1'])
    expect(flattenVolumes([mixed], { ...filters, formats: ['mixed'] }, 'title')).toEqual([])
  })

  it('matches query against series metadata for all volumes, or only matching volumes for volume fields', () => {
    const a = series(
      '/lib/A',
      'Alpha',
      [
        volume('/lib/A/dir-one', 'Episode 1'),
        volume('/lib/A/dir-two', 'Episode 2', { customTitle: '特别篇' }),
        volume('/lib/A/raw-folder-3', 'Episode 3', { author: '独立客串' })
      ],
      { author: '主作者', tags: ['奇幻'] }
    )
    const b = series('/lib/B', 'Beta', [volume('/lib/B/1', 'Episode 1')])

    // Series title / author / tag match all volumes of that series
    expect(
      flattenVolumes([a, b], { ...filters, query: 'alpha' }, 'title')
        .map(item => item.volume.folderPath)
        .sort()
    ).toEqual(['/lib/A/dir-one', '/lib/A/dir-two', '/lib/A/raw-folder-3'])
    expect(
      flattenVolumes([a, b], { ...filters, query: '主作者' }, 'title')
    ).toHaveLength(3)
    expect(
      flattenVolumes([a, b], { ...filters, query: '奇幻' }, 'title')
    ).toHaveLength(3)

    // Series query still intersects with volume-level reading/format filters
    const mixedSeries = series('/lib/C', 'Gamma', [
      volume('/lib/C/1', 'One', { isFinished: true, progress: 1 }),
      volume('/lib/C/2', 'Two', { kind: 'pdf' })
    ])
    expect(
      flattenVolumes(
        [mixedSeries],
        { ...filters, query: 'gamma', reading: ['unread'], formats: ['pdf'] },
        'title'
      ).map(item => item.volume.folderPath)
    ).toEqual(['/lib/C/2'])

    // Volume title / customTitle / folderName / display title / volume author match only that volume
    expect(
      flattenVolumes([a, b], { ...filters, query: 'episode 2' }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/dir-two'])
    expect(
      flattenVolumes([a, b], { ...filters, query: '特别篇' }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/dir-two'])
    expect(
      flattenVolumes([a, b], { ...filters, query: 'raw-folder-3' }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/raw-folder-3'])
    expect(
      flattenVolumes([a, b], { ...filters, query: '第 3 卷' }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/raw-folder-3'])
    expect(
      flattenVolumes([a, b], { ...filters, query: '独立客串' }, 'title').map(
        item => item.volume.folderPath
      )
    ).toEqual(['/lib/A/raw-folder-3'])
  })

  it('combines series-level filters (tags, year, author, status) with volume-level filters', () => {
    const a = series(
      '/lib/A',
      'Alpha',
      [
        volume('/lib/A/1', 'Vol 1', { isFinished: true, progress: 1 }),
        volume('/lib/A/2', 'Vol 2')
      ],
      { tags: ['恋爱'], year: 2020, author: '作者甲', status: 'ongoing' }
    )
    const b = series(
      '/lib/B',
      'Beta',
      [volume('/lib/B/1', 'Vol 1')],
      { tags: ['科幻'], year: 2010, author: '作者乙', status: 'completed' }
    )

    const items = flattenVolumes(
      [a, b],
      {
        ...filters,
        tags: ['恋爱'],
        yearMin: 2019,
        authors: ['作者甲'],
        statuses: ['ongoing'],
        reading: ['unread']
      },
      'title'
    )
    expect(items.map(item => item.volume.folderPath)).toEqual(['/lib/A/2'])
  })
})

describe('new volume filter', () => {
  it('shows only volumes added since the series was last read', () => {
    const ongoing = series('/lib/N', 'New', [
      volume('/lib/N/1', 'Vol 1', { lastReadAt: '2026-06-01', progress: 0.5 }),
      volume('/lib/N/2', 'Vol 2', { addedAt: '2026-07-01' }),
      volume('/lib/N/3', 'Vol 3', { addedAt: '2026-07-02' })
    ])
    const neverRead = series('/lib/F', 'Fresh', [
      volume('/lib/F/1', 'Vol 1', { addedAt: '2026-07-01' })
    ])
    const items = flattenVolumes([ongoing, neverRead], { ...filters, newOnly: true }, 'title')
    expect(items.map(item => item.volume.folderPath)).toEqual(['/lib/N/2', '/lib/N/3'])
    expect(flatFilterCounts(allVolumes([ongoing, neverRead])).newOnly).toBe(2)
  })
})

describe('flatFilterCounts and countYears', () => {
  it('counts tags, authors, statuses, reading states, formats, and years per volume', () => {
    const a = series(
      '/lib/A',
      'Alpha',
      [
        volume('/lib/A/1', 'Vol 1', { isFinished: true, progress: 1 }),
        volume('/lib/A/2', 'Vol 2', { kind: 'pdf', progress: 0.4, lastReadAt: '2026-01-01' }),
        volume('/lib/A/3', 'Vol 3', { kind: 'epub', isMissing: true })
      ],
      { tags: ['奇幻', '奇幻'], author: '作者甲', year: 2021, status: 'ongoing' }
    )
    const b = series(
      '/lib/B',
      'Beta',
      [volume('/lib/B/1', 'Vol 1')],
      { tags: [], author: '', year: null, status: null }
    )

    const items = allVolumes([a, b])
    expect(flatFilterCounts(items)).toEqual({
      tags: { 奇幻: 3 },
      untagged: 1,
      authors: { 作者甲: 3 },
      unknownAuthor: 1,
      statuses: { ongoing: 3, completed: 0, unknown: 1 },
      reading: { unread: 1, reading: 1, finished: 1 },
      formats: { images: 2, pdf: 1, epub: 1, mixed: 0 },
      newOnly: 0
    })

    expect(countYears(items.map(item => item.series.year))).toEqual({
      '2020s': 3,
      '2010s': 0,
      '2000s': 0,
      '1990s': 0,
      earlier: 0,
      unknown: 1
    })

    expect(countYears([2025, 2015, 2005, 1995, 1985, null])).toEqual({
      '2020s': 1,
      '2010s': 1,
      '2000s': 1,
      '1990s': 1,
      earlier: 1,
      unknown: 1
    })
  })
})

describe('flat view performance', () => {
  it('flattens and counts 5,000 series / 20,000 volumes quickly', () => {
    const many: SeriesSummary[] = []
    for (let index = 0; index < 5000; index++) {
      const path = `/lib/series-${index}`
      const volumes: ComicSummary[] = []
      for (let v = 0; v < 4; v++) {
        volumes.push(
          volume(`${path}/vol-${v + 1}`, `Vol ${v + 1}`, {
            seriesPath: path,
            kind: v === 3 ? 'pdf' : 'images',
            progress: v === 0 ? 1 : v === 1 ? 0.5 : 0,
            isFinished: v === 0,
            lastReadAt: v < 2 ? '2026-01-01T00:00:00.000Z' : null
          })
        )
      }
      many.push(
        series(path, `Series ${index}`, volumes, {
          author: `Author ${index % 50}`,
          year: index % 11 === 0 ? null : 1990 + (index % 40),
          status: index % 2 === 0 ? 'ongoing' : 'completed',
          tags: index % 5 === 0 ? [] : ['Common', `Tag ${index % 20}`]
        })
      )
    }

    const active = { ...filters, reading: ['unread' as const], formats: ['images' as const] }
    flattenVolumes(many, active, 'title')
    const timings: number[] = []
    let result = [] as ReturnType<typeof flattenVolumes>
    for (let run = 0; run < 3; run++) {
      const start = performance.now()
      result = flattenVolumes(many, active, 'title')
      flatFilterCounts(result)
      timings.push(performance.now() - start)
    }
    expect(result).toHaveLength(5000)
    expect(Math.min(...timings)).toBeLessThan(150)
  })
})


it('matches imported volume fields in flat search', () => {
  const entry = series('/lib/special', '作品', [
    volume('/lib/special/Vol 2', 'Vol 2', { number: 'Extra', comicTitle: '篇外' })
  ])
  expect(flattenVolumes([entry], { ...filters, query: 'extra' }, 'title')).toHaveLength(1)
  expect(flattenVolumes([entry], { ...filters, query: '篇外' }, 'title')).toHaveLength(1)
})
