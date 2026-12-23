import { describe, expect, it } from 'vitest'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import {
  filterCounts,
  filterSeries,
  getShelfView,
  seriesFormats,
  seriesIsUnread,
  seriesMatchesFilters,
  seriesWithoutHiddenVolumes,
  type SeriesFilterState
} from '@shared/libraryFilters'

const ADDED = '2026-01-01T00:00:00.000Z'

function volume(
  seriesPath: string,
  name: string,
  overrides: Partial<ComicSummary> = {}
): ComicSummary {
  return {
    folderPath: `${seriesPath}/${name}`,
    seriesPath,
    title: name,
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
    pageCount: 100,
    lastPageIndex: 0,
    progress: 0,
    lastReadAt: null,
    isFinished: false,
    isMissing: false,
    addedAt: ADDED,
    ...overrides
  }
}

function series(
  seriesPath: string,
  title: string,
  volumes: ComicSummary[],
  overrides: Partial<SeriesSummary> = {}
): SeriesSummary {
  return {
    seriesPath,
    title,
    customTitle: null,
    author: '',
    year: null,
    status: null,
    tags: [],
    volumes,
    ...overrides
  }
}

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

function paths(items: SeriesSummary[]): string[] {
  return items.map(item => item.seriesPath)
}

const finishedImage = series(
  '/lib/star',
  '星海',
  [
    volume('/lib/star', 'Vol 1', {
      progress: 1,
      lastPageIndex: 100,
      lastReadAt: '2026-05-01T00:00:00.000Z',
      isFinished: true
    }),
    volume('/lib/star', 'Vol 2', {
      progress: 1,
      lastPageIndex: 100,
      lastReadAt: '2026-05-02T00:00:00.000Z',
      isFinished: true
    })
  ],
  {
    customTitle: '星海物语',
    author: '作者甲',
    year: 2020,
    status: 'completed',
    tags: ['奇幻', '完结']
  }
)

const readingImage = series(
  '/lib/dragon',
  '龙途',
  [
    volume('/lib/dragon', 'Vol 1', {
      progress: 0.5,
      lastPageIndex: 50,
      lastReadAt: '2026-06-01T00:00:00.000Z'
    }),
    volume('/lib/dragon', 'Vol 2', { customTitle: '特别篇' })
  ],
  {
    author: '作者乙',
    year: 2018,
    status: 'ongoing',
    tags: ['奇幻', '冒险']
  }
)

const unreadPdf = series(
  '/lib/docs',
  '文档集',
  [volume('/lib/docs', 'Vol 1', { kind: 'pdf' })],
  { tags: ['科幻'] }
)

const unreadEpub = series(
  '/lib/essays',
  '随笔',
  [volume('/lib/essays', 'Vol 1', { kind: 'epub' })],
  { author: '作者甲', year: 2015, status: 'ongoing' }
)

const finishedMixed = series(
  '/lib/twins',
  '双生',
  [
    volume('/lib/twins', 'Vol 1', {
      progress: 1,
      lastPageIndex: 100,
      lastReadAt: '2026-04-01T00:00:00.000Z',
      isFinished: true
    }),
    volume('/lib/twins', 'Vol 2', {
      kind: 'pdf',
      progress: 1,
      lastPageIndex: 100,
      lastReadAt: '2026-04-02T00:00:00.000Z',
      isFinished: true
    })
  ],
  { author: '作者乙', year: 2022, status: 'completed', tags: ['奇幻'] }
)

const allMissing = series(
  '/lib/lost',
  '失落',
  [
    volume('/lib/lost', 'Vol 1', {
      progress: 0.5,
      lastPageIndex: 50,
      lastReadAt: '2026-03-01T00:00:00.000Z',
      isMissing: true
    })
  ],
  { tags: ['珍藏'] }
)

const all = [
  finishedImage,
  readingImage,
  unreadPdf,
  unreadEpub,
  finishedMixed,
  allMissing
]

describe('seriesFormats', () => {
  it('returns one kind for a single-format series', () => {
    expect(seriesFormats(finishedImage)).toEqual(new Set(['images']))
    expect(seriesFormats(unreadPdf)).toEqual(new Set(['pdf']))
    expect(seriesFormats(unreadEpub)).toEqual(new Set(['epub']))
  })

  it('returns mixed when more than one kind exists', () => {
    expect(seriesFormats(finishedMixed)).toEqual(new Set(['mixed']))
  })

  it('counts missing volumes when computing formats', () => {
    const withMissingPdf = series('/lib/mixed-missing', 'Mixed', [
      volume('/lib/mixed-missing', 'Vol 1'),
      volume('/lib/mixed-missing', 'Vol 2', { kind: 'pdf', isMissing: true })
    ])
    expect(seriesFormats(withMissingPdf)).toEqual(new Set(['mixed']))
    expect(seriesFormats(allMissing)).toEqual(new Set(['images']))
  })

  it('returns an empty set for a series without volumes', () => {
    expect(seriesFormats(series('/lib/empty', 'Empty', []))).toEqual(new Set())
  })
})

describe('seriesIsUnread', () => {
  it('is true when no available volume has progress or a read timestamp', () => {
    expect(seriesIsUnread(unreadPdf)).toBe(true)
    expect(seriesIsUnread(unreadEpub)).toBe(true)
  })

  it('is false once a volume has progress or a read timestamp', () => {
    expect(seriesIsUnread(readingImage)).toBe(false)
    expect(seriesIsUnread(finishedImage)).toBe(false)
  })

  it('excludes all-missing and empty series', () => {
    expect(seriesIsUnread(allMissing)).toBe(false)
    expect(seriesIsUnread(series('/lib/empty', 'Empty', []))).toBe(false)
  })

  it('uses available volumes for a partially missing series', () => {
    const partial = series('/lib/partial', 'Partial', [
      volume('/lib/partial', 'Vol 1'),
      volume('/lib/partial', 'Vol 2', { isMissing: true })
    ])
    expect(seriesIsUnread(partial)).toBe(true)
  })
})

describe('seriesMatchesFilters and filterSeries', () => {
  it('requires every selected tag (AND), case-insensitively', () => {
    expect(
      paths(filterSeries(all, filters({ tags: ['奇幻', '完结'] })))
    ).toEqual(['/lib/star'])

    const tagged = series('/lib/tagged', 'Tagged', [volume('/lib/tagged', 'Vol 1')], {
      tags: ['Fantasy', 'Adventure']
    })
    expect(
      filterSeries([tagged], filters({ tags: [' fantasy ', 'ADVENTURE'] }))
    ).toHaveLength(1)
    expect(filterSeries([tagged], filters({ tags: ['fantasy', 'missing'] }))).toHaveLength(0)
  })

  it('combines filter groups with AND', () => {
    const result = filterSeries(
      all,
      filters({
        tags: ['奇幻'],
        yearMin: 2019,
        yearMax: 2021,
        formats: ['images']
      })
    )
    expect(paths(result)).toEqual(['/lib/star'])
  })

  it('combines reading states with OR', () => {
    expect(
      paths(filterSeries(all, filters({ reading: ['unread', 'finished'] })))
    ).toEqual(['/lib/star', '/lib/docs', '/lib/essays', '/lib/twins'])
  })

  it('combines formats, authors and statuses with OR inside each group', () => {
    expect(
      paths(filterSeries(all, filters({ formats: ['pdf', 'epub'] })))
    ).toEqual(['/lib/docs', '/lib/essays'])

    expect(
      paths(filterSeries(all, filters({ authors: ['作者甲'] })))
    ).toEqual(['/lib/star', '/lib/essays'])

    expect(
      paths(filterSeries(all, filters({ statuses: ['ongoing', 'unknown'] })))
    ).toEqual(['/lib/dragon', '/lib/docs', '/lib/essays', '/lib/lost'])
  })

  it('filters by an inclusive year range and excludes unknown years by default', () => {
    const result = filterSeries(all, filters({ yearMin: 2015, yearMax: 2020 }))
    expect(paths(result)).toEqual(['/lib/star', '/lib/dragon', '/lib/essays'])
    expect(
      paths(filterSeries(all, filters({ yearMin: 2015, yearMax: 2020, includeUnknownYear: true })))
    ).toEqual(['/lib/star', '/lib/dragon', '/lib/docs', '/lib/essays', '/lib/lost'])
  })

  it('supports one-sided year bounds and unknown-year-only filtering', () => {
    expect(paths(filterSeries(all, filters({ yearMin: 2020 })))).toEqual([
      '/lib/star',
      '/lib/twins'
    ])
    expect(paths(filterSeries(all, filters({ yearMax: 2018 })))).toEqual([
      '/lib/dragon',
      '/lib/essays'
    ])
    expect(paths(filterSeries(all, filters({ includeUnknownYear: true })))).toEqual([
      '/lib/docs',
      '/lib/lost'
    ])
  })

  it('handles the untagged option as an alternative inside the tag group', () => {
    expect(paths(filterSeries(all, filters({ includeUntagged: true })))).toEqual([
      '/lib/essays'
    ])
    expect(
      paths(filterSeries(all, filters({ tags: ['奇幻'], includeUntagged: true })))
    ).toEqual(['/lib/star', '/lib/dragon', '/lib/essays', '/lib/twins'])
    expect(filterSeries(all, filters({ tags: ['珍藏'] }))).toEqual([allMissing])
  })

  it('handles unknown authors and combines them with selected authors', () => {
    expect(
      paths(filterSeries(all, filters({ includeUnknownAuthor: true })))
    ).toEqual(['/lib/docs', '/lib/lost'])
    expect(
      paths(filterSeries(all, filters({ authors: ['作者甲'], includeUnknownAuthor: true })))
    ).toEqual(['/lib/star', '/lib/docs', '/lib/essays', '/lib/lost'])
  })

  it('maps null status to unknown', () => {
    expect(paths(filterSeries(all, filters({ statuses: ['unknown'] })))).toEqual([
      '/lib/docs',
      '/lib/lost'
    ])
    expect(
      paths(filterSeries(all, filters({ statuses: ['ongoing', 'completed'] })))
    ).toEqual(['/lib/star', '/lib/dragon', '/lib/essays', '/lib/twins'])
  })

  it('excludes all-missing series from every reading filter but still matches its format', () => {
    for (const reading of [['unread'], ['reading'], ['finished']] as const) {
      expect(filterSeries([allMissing], filters({ reading: [...reading] }))).toEqual([])
    }
    expect(filterSeries([allMissing], filters())).toEqual([allMissing])
    expect(
      paths(filterSeries(all, filters({ formats: ['images'] })))
    ).toEqual(['/lib/star', '/lib/dragon', '/lib/lost'])
  })

  it('matches title, author, tags and volume titles in the query', () => {
    expect(paths(filterSeries(all, filters({ query: '星海物语' })))).toEqual(['/lib/star'])
    expect(paths(filterSeries(all, filters({ query: ' 星海 ' })))).toEqual(['/lib/star'])
    expect(paths(filterSeries(all, filters({ query: '作者乙' })))).toEqual([
      '/lib/dragon',
      '/lib/twins'
    ])
    expect(paths(filterSeries(all, filters({ query: '科幻' })))).toEqual(['/lib/docs'])
    expect(paths(filterSeries(all, filters({ query: '特别篇' })))).toEqual(['/lib/dragon'])
    expect(paths(filterSeries(all, filters({ query: 'vol 2' })))).toEqual([
      '/lib/star',
      '/lib/dragon',
      '/lib/twins'
    ])
    expect(filterSeries(all, filters({ query: '不存在' }))).toEqual([])
  })

  it('combines the query with the other filter groups', () => {
    expect(
      paths(filterSeries(all, filters({ query: '作者乙', tags: ['奇幻'] })))
    ).toEqual(['/lib/dragon', '/lib/twins'])
    expect(
      paths(filterSeries(all, filters({ query: '作者乙', tags: ['完结'] })))
    ).toEqual([])
  })

  it('returns a new array without mutating the input order', () => {
    const input = [readingImage, finishedImage]
    const result = filterSeries(input, filters())
    expect(result).not.toBe(input)
    expect(paths(result)).toEqual(['/lib/dragon', '/lib/star'])
    expect(paths(input)).toEqual(['/lib/dragon', '/lib/star'])
  })
})

describe('new volume filter', () => {
  const withNew = series(
    '/lib/new',
    '新作',
    [
      volume('/lib/new', 'Vol 1', { lastReadAt: '2026-06-01T00:00:00.000Z', progress: 0.5 }),
      volume('/lib/new', 'Vol 2', { addedAt: '2026-07-01T00:00:00.000Z' })
    ],
    { author: '作者丙' }
  )
  const neverRead = series('/lib/fresh', '新番', [
    volume('/lib/fresh', 'Vol 1', { addedAt: '2026-07-01T00:00:00.000Z' })
  ])

  it('keeps only series with volumes added since their last read', () => {
    const result = filterSeries([...all, withNew, neverRead], filters({ newOnly: true }))
    expect(paths(result)).toEqual(['/lib/new'])
    expect(seriesMatchesFilters(readingImage, filters({ newOnly: true }))).toBe(false)
  })

  it('combines with other groups and reports counts', () => {
    expect(
      paths(filterSeries([...all, withNew], filters({ newOnly: true, authors: ['作者丙'] })))
    ).toEqual(['/lib/new'])
    expect(filterSeries([...all, withNew], filters({ newOnly: true, authors: ['作者甲'] }))).toEqual([])
    expect(filterCounts([...all, withNew, neverRead]).newOnly).toBe(1)
    expect(filterCounts(all).newOnly).toBe(0)
  })

  it('contributes to the active filter chips', () => {
    expect(filterSeries([withNew], filters({ newOnly: false }))).toHaveLength(1)
  })
})

describe('filterCounts', () => {
  it('counts tags, authors and statuses from the filtered result', () => {
    const visible = filterSeries(all, filters({ reading: ['finished'] }))
    expect(filterCounts(visible)).toEqual({
      tags: { 奇幻: 2, 完结: 1 },
      untagged: 0,
      authors: { 作者甲: 1, 作者乙: 1 },
      unknownAuthor: 0,
      statuses: { ongoing: 0, completed: 2, unknown: 0 },
      reading: { unread: 0, reading: 0, finished: 2 },
      formats: { images: 1, pdf: 0, epub: 0, mixed: 1 },
      newOnly: 0
    })
  })

  it('counts untagged and unknown-author series in the visible set', () => {
    const visible = filterSeries(all, filters({ reading: ['unread'] }))
    expect(filterCounts(visible)).toEqual({
      tags: { 科幻: 1 },
      untagged: 1,
      authors: { 作者甲: 1 },
      unknownAuthor: 1,
      statuses: { ongoing: 1, completed: 0, unknown: 1 },
      reading: { unread: 2, reading: 0, finished: 0 },
      formats: { images: 0, pdf: 1, epub: 1, mixed: 0 },
      newOnly: 0
    })
  })

  it('does not double count duplicate tags within one series', () => {
    const duplicate = series('/lib/dup', 'Dup', [volume('/lib/dup', 'Vol 1')], {
      tags: ['奇幻', '奇幻'],
      author: '作者甲'
    })
    expect(filterCounts([duplicate])).toMatchObject({
      tags: { 奇幻: 1 },
      authors: { 作者甲: 1 }
    })
  })
})

describe('getShelfView', () => {
  it('returns the current series, continue target and sorted visible list', () => {
    const view = getShelfView(all, { filters: filters(), sort: 'lastRead' })
    expect(view.current?.seriesPath).toBe('/lib/dragon')
    expect(view.target?.volume.folderPath).toBe('/lib/dragon/Vol 1')
    expect(view.bandVisible).toBe(true)
    expect(view.visibleCount).toBe(6)
    expect(view.visible[0].seriesPath).toBe('/lib/dragon')
  })

  it('shows the band only when the current series matches the full filter state', () => {
    const tagged = getShelfView(all, { filters: filters({ tags: ['奇幻'] }), sort: 'lastRead' })
    expect(tagged.bandVisible).toBe(true)
    expect(tagged.visibleCount).toBe(3)

    const otherTag = getShelfView(all, { filters: filters({ tags: ['科幻'] }), sort: 'lastRead' })
    expect(otherTag.current?.seriesPath).toBe('/lib/dragon')
    expect(otherTag.bandVisible).toBe(false)
    expect(paths(otherTag.visible)).toEqual(['/lib/docs'])

    const finishedOnly = getShelfView(all, {
      filters: filters({ reading: ['finished'] }),
      sort: 'lastRead'
    })
    expect(finishedOnly.bandVisible).toBe(false)
    expect(paths(finishedOnly.visible)).toEqual(['/lib/star', '/lib/twins'])

    const query = getShelfView(all, { filters: filters({ query: '龙途' }), sort: 'lastRead' })
    expect(query.bandVisible).toBe(true)
  })

  it('hides the band when the current series does not match the query', () => {
    const view = getShelfView(all, { filters: filters({ query: '文档集' }), sort: 'lastRead' })
    expect(view.bandVisible).toBe(false)
    expect(paths(view.visible)).toEqual(['/lib/docs'])
  })

  it('sorts by year newest first with unknown years last', () => {
    const view = getShelfView(all, { filters: filters(), sort: 'year' })
    expect(view.visible.slice(0, 4).map(item => item.year)).toEqual([2022, 2020, 2018, 2015])
    expect(view.visible.slice(4).every(item => item.year === null)).toBe(true)
  })

  it('sorts titles naturally and by added time', () => {
    const latin = [
      series('/lib/b', 'Beta', [volume('/lib/b', 'Vol 1')]),
      series('/lib/a10', 'Alpha 10', [volume('/lib/a10', 'Vol 1')]),
      series('/lib/a2', 'Alpha 2', [volume('/lib/a2', 'Vol 1')])
    ]
    expect(
      getShelfView(latin, { filters: filters(), sort: 'title' }).visible.map(item => item.title)
    ).toEqual(['Alpha 2', 'Alpha 10', 'Beta'])

    const added = [
      series('/lib/old', 'Old', [volume('/lib/old', 'Vol 1', { addedAt: '2025-01-01T00:00:00.000Z' })]),
      series('/lib/new', 'New', [volume('/lib/new', 'Vol 1', { addedAt: '2026-01-01T00:00:00.000Z' })])
    ]
    expect(
      getShelfView(added, { filters: filters(), sort: 'addedAt' }).visible.map(item => item.title)
    ).toEqual(['New', 'Old'])
  })

  it('returns an empty view without a band when nothing matches', () => {
    const view = getShelfView(all, { filters: filters({ query: '不存在' }), sort: 'lastRead' })
    expect(view.visible).toEqual([])
    expect(view.visibleCount).toBe(0)
    expect(view.bandVisible).toBe(false)
  })
})

describe('performance', () => {
  it('filters 5,000 series in under 50ms', () => {
    const many: SeriesSummary[] = []
    for (let index = 0; index < 5000; index++) {
      const path = `/lib/series-${index}`
      const kind: ComicSummary['kind'] =
        index % 3 === 0 ? 'pdf' : index % 3 === 1 ? 'epub' : 'images'
      const volumes: ComicSummary[] = []
      for (let volumeIndex = 0; volumeIndex < 4; volumeIndex++) {
        const readState = (index + volumeIndex) % 3
        volumes.push(
          volume(path, `Vol ${volumeIndex + 1}`, {
            kind: index % 4 === 0 && volumeIndex === 3 ? 'pdf' : kind,
            progress: readState === 0 ? 0 : readState === 1 ? 0.5 : 1,
            lastReadAt: readState === 0 ? null : '2026-01-01T00:00:00.000Z',
            isFinished: readState === 2,
            isMissing: index % 17 === 0
          })
        )
      }
      many.push(
        series(path, `Series ${index}`, volumes, {
          author: `Author ${index % 50}`,
          year: index % 11 === 0 ? null : 1990 + (index % 40),
          status: index % 5 === 0 ? null : index % 5 === 1 ? 'ongoing' : 'completed',
          tags: index % 5 === 0 ? [] : ['Common', `Tag ${index % 20}`]
        })
      )
    }

    const state = filters({
      tags: ['Common', 'Tag 3'],
      yearMin: 1995,
      yearMax: 2015,
      reading: ['unread', 'reading', 'finished'],
      formats: ['images', 'pdf', 'epub', 'mixed'],
      authors: ['Author 7', 'Author 9', 'Author 13'],
      statuses: ['ongoing', 'completed', 'unknown']
    })

    // Warmup so JIT compilation is not part of the measurement.
    filterSeries(many, state)

    // Under load a single timed run can catch a scheduler stall, so measure
    // several runs and judge the fastest. A real regression slows every run.
    const timings: number[] = []
    let result: SeriesSummary[] = []
    for (let run = 0; run < 3; run++) {
      const started = performance.now()
      result = filterSeries(many, state)
      timings.push(performance.now() - started)
    }

    expect(result.length).toBeGreaterThan(0)
    expect(result.length).toBeLessThan(5000)
    expect(Math.min(...timings)).toBeLessThan(50)
  })
})


it('matches imported volume number and comic title even with customTitle', () => {
  const entry = series('/lib/special', '作品', [
    volume('/lib/special', 'Vol 1', {
      customTitle: '特别篇',
      comicTitle: '后日谈',
      comicSeries: '作品',
      number: '1.5',
      count: '4',
      volume: '1'
    }),
    volume('/lib/special', 'Vol 2', { number: 'Extra' })
  ])
  for (const query of ['1.5', '后日谈', 'extra', '4', '1.5 卷']) {
    expect(seriesMatchesFilters(entry, filters({ query }))).toBe(true)
  }
})

describe('seriesWithoutHiddenVolumes', () => {
  it('drops hidden volumes and series that become empty', () => {
    const visible = volume('/lib/A/1', '1')
    const hidden = volume('/lib/A/2', '2', { hiddenAt: '2026-12-01T00:00:00.000Z' })
    const onlyHidden = volume('/lib/B/1', '1', { hiddenAt: '2026-12-02T00:00:00.000Z' })
    const list = [
      series('/lib/A', 'A', [visible, hidden]),
      series('/lib/B', 'B', [onlyHidden])
    ]
    const filtered = seriesWithoutHiddenVolumes(list)
    expect(filtered.map(item => item.seriesPath)).toEqual(['/lib/A'])
    expect(filtered[0].volumes.map(item => item.folderPath)).toEqual(['/lib/A/1/1'])
    expect(filtered[0].volumes[0]).toBe(visible)
    expect(seriesWithoutHiddenVolumes(list, true)).toBe(list)
  })
})
