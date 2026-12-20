import { describe, it, expect } from 'vitest'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import {
  countSeriesByFolder,
  continueTarget,
  getCurrentSeries,
  getSeriesCounts,
  getShelfView,
  getVisibleSeries,
  seriesAddedAt,
  seriesHasMissing,
  seriesIsFinished,
  seriesIsMissing,
  seriesIsReading,
  seriesLastReadAt,
  seriesReadCount,
  seriesHasIssue,
  isNewVolume,
  newVolumeCount,
  seriesMatchesQuery
} from '@shared/seriesView'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-11-23T12:00:00.000Z').getTime()

function at(daysAgo: number): string {
  return new Date(NOW - daysAgo * DAY).toISOString()
}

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
    addedAt: at(30),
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

const sea = series(
  '/lib/sea',
  '海境',
  [
    volume('/lib/sea', 'Vol 1', {
      customTitle: '第一卷',
      progress: 1,
      isFinished: true,
      lastReadAt: at(2),
      addedAt: at(10)
    }),
    volume('/lib/sea', 'Vol 2', {
      progress: 0.64,
      lastPageIndex: 64,
      lastReadAt: at(1),
      addedAt: at(9)
    }),
    volume('/lib/sea', 'Vol 3', { addedAt: at(8) })
  ],
  { customTitle: '海境物语', author: '作者甲' }
)

const mountains = series('/lib/mountains', '远山', [
  volume('/lib/mountains', 'Vol 1', {
    progress: 0.2,
    lastPageIndex: 20,
    lastReadAt: at(3),
    addedAt: at(5)
  }),
  volume('/lib/mountains', 'Vol 2', { addedAt: at(6) })
])

const finished = series(
  '/lib/finished',
  '读完的',
  [
    volume('/lib/finished', 'Vol 1', {
      progress: 1,
      isFinished: true,
      lastReadAt: at(6),
      addedAt: at(1)
    }),
    volume('/lib/finished', 'Vol 2', {
      progress: 1,
      isFinished: true,
      lastReadAt: at(5),
      addedAt: at(2)
    })
  ],
  { author: '作者乙' }
)

const missing = series('/lib/missing', '失落的', [
  volume('/lib/missing', 'Vol 1', {
    progress: 0.5,
    isMissing: true,
    lastReadAt: null,
    addedAt: at(3)
  })
])

const unread = series('/lib/unread', '未读的', [
  volume('/lib/unread', 'Vol 1', { addedAt: at(4) }),
  volume('/lib/unread', 'Vol 2', { addedAt: at(7) })
])

const all = [sea, mountains, finished, missing, unread]

describe('series summary', () => {
  it('counts finished volumes, last read and added timestamps', () => {
    expect(seriesReadCount(sea)).toBe(1)
    expect(seriesLastReadAt(sea)).toBe(at(1))
    expect(seriesAddedAt(sea)).toBe(at(10))
    expect(seriesIsFinished(sea)).toBe(false)
    expect(seriesIsMissing(sea)).toBe(false)
    expect(seriesIsReading(sea)).toBe(true)
  })

  it('a series is finished only when every volume is finished', () => {
    expect(seriesIsFinished(finished)).toBe(true)
    expect(seriesIsFinished(mountains)).toBe(false)
    expect(seriesIsReading(finished)).toBe(false)
  })

  it('a fully missing series is missing and not reading', () => {
    expect(seriesIsMissing(missing)).toBe(true)
    expect(seriesIsReading(missing)).toBe(false)
    expect(seriesHasMissing(missing)).toBe(true)
  })

  it('detects a partially missing series', () => {
    const partial = series('/lib/partial', 'Partial', [
      volume('/lib/partial', 'Vol 1', { isMissing: true }),
      volume('/lib/partial', 'Vol 2')
    ])
    expect(seriesIsMissing(partial)).toBe(false)
    expect(seriesHasMissing(partial)).toBe(true)
    expect(seriesHasMissing(sea)).toBe(false)
  })

  it('an unread series is not reading', () => {
    expect(seriesIsReading(unread)).toBe(false)
    expect(seriesIsFinished(unread)).toBe(false)
  })
})

describe('continueTarget', () => {
  it('prefers the most recently read in-progress volume', () => {
    expect(continueTarget(sea)?.volume.folderPath).toBe('/lib/sea/Vol 2')
    expect(continueTarget(sea)?.index).toBe(1)
    expect(continueTarget(mountains)?.volume.folderPath).toBe('/lib/mountains/Vol 1')
  })

  it('falls back to the first unfinished volume, then the first volume', () => {
    const next = series('/lib/next', 'Next', [
      volume('/lib/next', 'Vol 1', { progress: 1, isFinished: true }),
      volume('/lib/next', 'Vol 2'),
      volume('/lib/next', 'Vol 3')
    ])
    expect(continueTarget(next)?.volume.folderPath).toBe('/lib/next/Vol 2')

    const done = series('/lib/done', 'Done', [
      volume('/lib/done', 'Vol 1', { progress: 1, isFinished: true })
    ])
    expect(continueTarget(done)?.index).toBe(0)
  })

  it('skips missing volumes', () => {
    const withMissing = series('/lib/gap', 'Gap', [
      volume('/lib/gap', 'Vol 1', { progress: 1, isFinished: true }),
      volume('/lib/gap', 'Vol 2', { isMissing: true }),
      volume('/lib/gap', 'Vol 3')
    ])
    expect(continueTarget(withMissing)?.volume.folderPath).toBe('/lib/gap/Vol 3')
    expect(continueTarget(missing)).toBeNull()
  })

  it('returns the first volume for an unread series', () => {
    expect(continueTarget(unread)?.volume.folderPath).toBe('/lib/unread/Vol 1')
    expect(continueTarget(unread)?.index).toBe(0)
  })
})

describe('getSeriesCounts', () => {
  it('counts series, excluding missing/finished from reading', () => {
    expect(getSeriesCounts(all)).toEqual({ total: 5, reading: 2, finished: 1 })
  })
})

describe('getCurrentSeries', () => {
  it('picks the most recently read reading series', () => {
    expect(getCurrentSeries(all)?.seriesPath).toBe('/lib/sea')
  })

  it('returns null when nothing is reading', () => {
    expect(getCurrentSeries([finished, unread, missing])).toBeNull()
  })
})

describe('getShelfView', () => {
  it('shows the current series band in the all view', () => {
    const view = getShelfView(all, { filter: 'all', query: '', sort: 'lastRead' })
    expect(view.current?.seriesPath).toBe('/lib/sea')
    expect(view.target?.volume.folderPath).toBe('/lib/sea/Vol 2')
    expect(view.bandVisible).toBe(true)
    expect(view.visibleCount).toBe(5)
  })

  it('hides the band for finished filter', () => {
    const view = getShelfView(all, { filter: 'finished', query: '', sort: 'lastRead' })
    expect(view.bandVisible).toBe(false)
    expect(view.visible.map(s => s.seriesPath)).toEqual(['/lib/finished'])
  })

  it('keeps the band when the query matches the current series', () => {
    const view = getShelfView(all, { filter: 'all', query: '海境物语', sort: 'lastRead' })
    expect(view.bandVisible).toBe(true)
    expect(view.visible.map(s => s.seriesPath)).toEqual(['/lib/sea'])
  })

  it('hides the band when the query misses the current series', () => {
    const view = getShelfView(all, { filter: 'all', query: '远山', sort: 'lastRead' })
    expect(view.bandVisible).toBe(false)
    expect(view.visible.map(s => s.seriesPath)).toEqual(['/lib/mountains'])
  })

  it('reading filter returns started, unfinished series', () => {
    const view = getShelfView(all, { filter: 'reading', query: '', sort: 'lastRead' })
    expect(view.visible.map(s => s.seriesPath).sort()).toEqual([
      '/lib/mountains',
      '/lib/sea'
    ])
    expect(view.visibleCount).toBe(2)
  })
})

describe('search and sort', () => {
  it('matches custom series title, author, raw title and volume folder title', () => {
    const byCustom = getVisibleSeries(all, { filter: 'all', query: '海境物语', sort: 'lastRead' })
    expect(byCustom.map(s => s.seriesPath)).toEqual(['/lib/sea'])

    const byAuthor = getVisibleSeries(all, { filter: 'all', query: ' 作者甲 ', sort: 'lastRead' })
    expect(byAuthor.map(s => s.seriesPath)).toEqual(['/lib/sea'])

    const byRaw = getVisibleSeries(all, { filter: 'all', query: '海境', sort: 'lastRead' })
    expect(byRaw.map(s => s.seriesPath)).toEqual(['/lib/sea'])

    const byVolume = getVisibleSeries(all, { filter: 'all', query: 'Vol 2', sort: 'lastRead' })
    expect(byVolume.map(s => s.seriesPath).sort()).toEqual(['/lib/finished', '/lib/mountains', '/lib/sea', '/lib/unread'])
  })

  it('sorts by series last read, then added time', () => {
    const byLast = getVisibleSeries(all, { filter: 'all', query: '', sort: 'lastRead' })
    expect(byLast.slice(0, 3).map(s => s.seriesPath)).toEqual([
      '/lib/sea',
      '/lib/mountains',
      '/lib/finished'
    ])

    const byAdded = getVisibleSeries(all, { filter: 'all', query: '', sort: 'addedAt' })
    expect(byAdded.slice(0, 3).map(s => s.seriesPath)).toEqual([
      '/lib/finished',
      '/lib/missing',
      '/lib/mountains'
    ])
  })

  it('sorts titles naturally using the custom title', () => {
    const latin = [
      series('/lib/b', 'Beta', [volume('/lib/b', 'Vol 1')]),
      series('/lib/a10', 'Alpha 10', [volume('/lib/a10', 'Vol 1')]),
      series('/lib/a2', 'Alpha 2', [volume('/lib/a2', 'Vol 1')])
    ]
    expect(
      getVisibleSeries(latin, { filter: 'all', query: '', sort: 'title' }).map(s => s.title)
    ).toEqual(['Alpha 2', 'Alpha 10', 'Beta'])
  })
})

describe('countSeriesByFolder', () => {
  it('counts series under nested watched folders', () => {
    const nested = [
      series('/lib/A', 'A', [volume('/lib/A', 'Vol 1')]),
      series('/lib/A/sub', 'Sub', [volume('/lib/A/sub', 'Vol 1')]),
      series('/lib/B', 'B', [volume('/lib/B', 'Vol 1')])
    ]
    const counts = countSeriesByFolder(nested, ['/lib', '/lib/A'])
    expect(counts.get('/lib')).toBe(3)
    expect(counts.get('/lib/A')).toBe(2)
  })
})

describe('continueTarget with custom order and issues', () => {
  it('uses the stored volume order instead of title order', () => {
    const custom = series('/lib/custom', 'Custom', [
      volume('/lib/custom', 'Vol B', { progress: 0.4, lastReadAt: at(1) }),
      volume('/lib/custom', 'Vol A', { progress: 0, lastReadAt: null })
    ])
    expect(continueTarget(custom)?.volume.folderPath).toBe('/lib/custom/Vol B')
    expect(continueTarget(custom)?.index).toBe(0)
  })

  it('skips issue volumes and returns null when none are readable', () => {
    const withIssue = series('/lib/issues', 'Issues', [
      volume('/lib/issues', 'Broken', { issue: 'pdf-invalid', progress: 0 }),
      volume('/lib/issues', 'Readable', { progress: 0.5 })
    ])
    expect(continueTarget(withIssue)?.index).toBe(1)
    expect(continueTarget(withIssue)?.volume.folderPath).toBe('/lib/issues/Readable')

    const allIssue = series('/lib/issues2', 'Issues2', [
      volume('/lib/issues2', 'A', { issue: 'pdf-invalid' }),
      volume('/lib/issues2', 'B', { issue: 'epub-drm' })
    ])
    expect(continueTarget(allIssue)).toBeNull()
    expect(seriesHasIssue(allIssue)).toBe(true)
  })

  it('skips issue volumes in the post-finished fallback loop', () => {
    const finishedThenIssue = series('/lib/fallback', 'Fallback', [
      volume('/lib/fallback', 'Done', { isFinished: true, progress: 1 }),
      volume('/lib/fallback', 'Broken', { issue: 'pdf-invalid' }),
      volume('/lib/fallback', 'Next', { progress: 0, lastReadAt: null })
    ])
    expect(continueTarget(finishedThenIssue)?.index).toBe(2)
    expect(continueTarget(finishedThenIssue)?.volume.folderPath).toBe(
      '/lib/fallback/Next'
    )

    const issueFirst = series('/lib/issue-first', 'IssueFirst', [
      volume('/lib/issue-first', 'Broken', { issue: 'epub-drm' }),
      volume('/lib/issue-first', 'Next', { progress: 0, lastReadAt: null })
    ])
    expect(continueTarget(issueFirst)?.index).toBe(1)
  })
})

describe('new volumes', () => {
  it('marks volumes added after the series was last read and still unread', () => {
    const ongoing = series('/lib/ongoing', '连载', [
      volume('/lib/ongoing', 'Vol 1', { lastReadAt: at(10), progress: 0.5 }),
      volume('/lib/ongoing', 'Vol 2', { addedAt: at(3) }),
      volume('/lib/ongoing', 'Vol 3', { addedAt: at(1) })
    ])
    const [v1, v2, v3] = ongoing.volumes
    expect(isNewVolume(ongoing, v1)).toBe(false)
    expect(isNewVolume(ongoing, v2)).toBe(true)
    expect(isNewVolume(ongoing, v3)).toBe(true)
    expect(newVolumeCount(ongoing)).toBe(2)
  })

  it('does not mark volumes of a series that was never read', () => {
    const unread = series('/lib/unread', '未读', [
      volume('/lib/unread', 'Vol 1', { addedAt: at(1) })
    ])
    expect(isNewVolume(unread, unread.volumes[0])).toBe(false)
    expect(newVolumeCount(unread)).toBe(0)
  })

  it('does not mark volumes added before the last read, or missing/finished ones', () => {
    const item = series('/lib/mixed', '混合', [
      volume('/lib/mixed', 'Old', { addedAt: at(30) }),
      volume('/lib/mixed', 'Read', { lastReadAt: at(5), progress: 1, isFinished: true }),
      volume('/lib/mixed', 'Gone', { addedAt: at(1), isMissing: true }),
      volume('/lib/mixed', 'Done', { addedAt: at(1), isFinished: true, progress: 1 })
    ])
    for (const vol of item.volumes) expect(isNewVolume(item, vol)).toBe(false)
    expect(newVolumeCount(item)).toBe(0)
  })

  it('stops marking once the reader comes back to the series', () => {
    const before = series('/lib/back', '回来', [
      volume('/lib/back', 'Vol 1', { lastReadAt: at(10) }),
      volume('/lib/back', 'Vol 2', { addedAt: at(3) })
    ])
    expect(newVolumeCount(before)).toBe(1)
    const after = {
      ...before,
      volumes: [
        { ...before.volumes[0], lastReadAt: at(0) },
        before.volumes[1]
      ]
    } as SeriesSummary
    expect(newVolumeCount(after)).toBe(0)
  })
})


it('matches imported volume fields through series query', () => {
  const entry = series('/lib/special', '作品', [
    volume('/lib/special', 'Vol 1', { number: '1.5', comicTitle: '后日谈' })
  ])
  expect(seriesMatchesQuery(entry, '1.5')).toBe(true)
  expect(seriesMatchesQuery(entry, '后日谈')).toBe(true)
})
