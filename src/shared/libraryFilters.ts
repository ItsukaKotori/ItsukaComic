import type { ComicKind, SeriesSummary } from './types'
import { seriesDisplayAuthor, seriesDisplayTitle, volumeSearchTexts } from './comicMeta'
import { naturalCompare } from './naturalSort'
import {
  continueTarget,
  getCurrentSeries,
  newVolumeCount,
  seriesAddedAt,
  seriesIsFinished,
  seriesIsReading,
  seriesLastReadAt,
  type ContinueTarget
} from './seriesView'

export type SeriesReadingState = 'unread' | 'reading' | 'finished'
export type SeriesFormat = 'images' | 'pdf' | 'epub' | 'mixed'
export type SeriesSortKey = 'lastRead' | 'addedAt' | 'title' | 'year'

export interface SeriesFilterState {
  query: string
  tags: string[]
  yearMin: number | null
  yearMax: number | null
  includeUnknownYear: boolean
  includeUntagged: boolean
  reading: SeriesReadingState[]
  formats: SeriesFormat[]
  authors: string[]
  includeUnknownAuthor: boolean
  statuses: ('ongoing' | 'completed' | 'unknown')[]
  /** 只看有新卷（自上次阅读后加入且未读）的系列/卷。 */
  newOnly: boolean
  /** 平铺视图是否包含已隐藏的卷（默认不显示）。 */
  includeHidden?: boolean
}

export interface SeriesFilterCounts {
  tags: Record<string, number>
  untagged: number
  authors: Record<string, number>
  unknownAuthor: number
  statuses: Record<'ongoing' | 'completed' | 'unknown', number>
  reading: Record<SeriesReadingState, number>
  formats: Record<SeriesFormat, number>
  /** 有新卷的系列数（平铺视图下为新卷数）。 */
  newOnly: number
}

export interface YearCounts {
  '2020s': number
  '2010s': number
  '2000s': number
  '1990s': number
  earlier: number
  unknown: number
}

export function countYears(years: Iterable<number | null>): YearCounts {
  const result: YearCounts = {
    '2020s': 0,
    '2010s': 0,
    '2000s': 0,
    '1990s': 0,
    earlier: 0,
    unknown: 0
  }
  for (const year of years) {
    if (year === null) result.unknown++
    else if (year >= 2020 && year <= 2029) result['2020s']++
    else if (year >= 2010 && year <= 2019) result['2010s']++
    else if (year >= 2000 && year <= 2009) result['2000s']++
    else if (year >= 1990 && year <= 1999) result['1990s']++
    else if (year <= 1989) result.earlier++
  }
  return result
}

export interface SeriesShelfView {
  current: SeriesSummary | null
  target: ContinueTarget | null
  bandVisible: boolean
  visible: SeriesSummary[]
  visibleCount: number
}

export interface CompiledFilters {
  query: string
  tags: Set<string>
  yearMin: number | null
  yearMax: number | null
  includeUnknownYear: boolean
  includeUntagged: boolean
  reading: Set<SeriesReadingState>
  formats: Set<SeriesFormat>
  authors: Set<string>
  includeUnknownAuthor: boolean
  statuses: Set<'ongoing' | 'completed' | 'unknown'>
  new_only: boolean
}

export interface CountEntry {
  label: string
  count: number
}

export function normalizeKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function formatKey(kind: ComicKind): SeriesFormat {
  return kind
}

/** 隐藏卷在系列视图中同样不可见；没有剩余卷的系列一并隐藏。 */
export function seriesWithoutHiddenVolumes(
  series: SeriesSummary[],
  includeHidden = false
): SeriesSummary[] {
  if (includeHidden) return series
  const result: SeriesSummary[] = []
  for (const item of series) {
    const volumes = item.volumes.filter(volume => !volume.hiddenAt)
    if (volumes.length === 0) continue
    result.push(volumes.length === item.volumes.length ? item : { ...item, volumes })
  }
  return result
}

export function seriesFormats(series: SeriesSummary): Set<SeriesFormat> {
  const kinds = new Set<ComicKind>()
  for (const volume of series.volumes) kinds.add(volume.kind)
  if (kinds.size === 0) return new Set()
  if (kinds.size > 1) return new Set(['mixed'])
  return new Set([...kinds].map(formatKey))
}

export function seriesIsUnread(series: SeriesSummary): boolean {
  let available = 0
  for (const volume of series.volumes) {
    if (volume.isMissing) continue
    available++
    if (volume.isFinished || volume.progress > 0 || volume.lastReadAt !== null) {
      return false
    }
  }
  return available > 0
}

export function compileFilters(filters: SeriesFilterState): CompiledFilters {
  const tags = new Set<string>()
  for (const tag of filters.tags) {
    const key = normalizeKey(tag)
    if (key) tags.add(key)
  }

  const authors = new Set<string>()
  for (const author of filters.authors) {
    const key = normalizeKey(author)
    if (key) authors.add(key)
  }

  return {
    query: filters.query.trim().toLowerCase(),
    tags,
    yearMin: filters.yearMin,
    yearMax: filters.yearMax,
    includeUnknownYear: filters.includeUnknownYear,
    includeUntagged: filters.includeUntagged,
    reading: new Set(filters.reading),
    formats: new Set(filters.formats),
    authors,
    includeUnknownAuthor: filters.includeUnknownAuthor,
    statuses: new Set(filters.statuses),
    new_only: filters.newOnly
  }
}

function seriesTagKeys(series: SeriesSummary): Set<string> {
  const keys = new Set<string>()
  for (const tag of series.tags) {
    const key = normalizeKey(tag)
    if (key) keys.add(key)
  }
  return keys
}

export function matchesSeriesQueryMeta(series: SeriesSummary, query: string): boolean {
  if (!query) return true
  const title = seriesDisplayTitle(series).toLowerCase()
  if (title.includes(query) || series.title.toLowerCase().includes(query)) return true
  if (seriesDisplayAuthor(series).toLowerCase().includes(query)) return true
  return series.tags.some(tag => tag.toLowerCase().includes(query))
}

function matchesQuery(series: SeriesSummary, query: string): boolean {
  if (matchesSeriesQueryMeta(series, query)) return true
  return series.volumes.some((volume, index) => {
    if (volume.title.toLowerCase().includes(query)) return true
    return volumeSearchTexts(volume, index, seriesDisplayTitle(series)).some(text =>
      text.includes(query)
    )
  })
}

export function matchesSeriesMetaFilters(
  series: SeriesSummary,
  filters: CompiledFilters
): boolean {
  if (filters.tags.size > 0 || filters.includeUntagged) {
    const tags = seriesTagKeys(series)
    if (tags.size === 0) {
      if (!filters.includeUntagged) return false
    } else {
      if (filters.tags.size === 0) return false
      for (const tag of filters.tags) {
        if (!tags.has(tag)) return false
      }
    }
  }

  const hasYearRange = filters.yearMin !== null || filters.yearMax !== null
  if (hasYearRange || filters.includeUnknownYear) {
    const year = series.year ?? null
    if (year === null) {
      if (!filters.includeUnknownYear) return false
    } else {
      if (!hasYearRange) return false
      if (filters.yearMin !== null && year < filters.yearMin) return false
      if (filters.yearMax !== null && year > filters.yearMax) return false
    }
  }

  if (filters.authors.size > 0 || filters.includeUnknownAuthor) {
    const author = seriesDisplayAuthor(series)
    if (!author) {
      if (!filters.includeUnknownAuthor) return false
    } else {
      if (filters.authors.size === 0) return false
      if (!filters.authors.has(normalizeKey(author))) return false
    }
  }

  if (filters.statuses.size > 0) {
    const status =
      series.status === 'ongoing' || series.status === 'completed'
        ? series.status
        : 'unknown'
    if (!filters.statuses.has(status)) return false
  }

  if (filters.new_only && newVolumeCount(series) === 0) return false

  return true
}

function matchesCompiled(series: SeriesSummary, filters: CompiledFilters): boolean {
  if (!matchesSeriesMetaFilters(series, filters)) return false

  if (filters.reading.size > 0) {
    const matches =
      (filters.reading.has('finished') && seriesIsFinished(series)) ||
      (filters.reading.has('reading') && seriesIsReading(series)) ||
      (filters.reading.has('unread') && seriesIsUnread(series))
    if (!matches) return false
  }

  if (filters.formats.size > 0) {
    let matches = false
    for (const format of seriesFormats(series)) {
      if (filters.formats.has(format)) {
        matches = true
        break
      }
    }
    if (!matches) return false
  }

  return matchesQuery(series, filters.query)
}

export function seriesMatchesFilters(
  series: SeriesSummary,
  filters: SeriesFilterState
): boolean {
  return matchesCompiled(series, compileFilters(filters))
}

export function filterSeries(
  series: SeriesSummary[],
  filters: SeriesFilterState
): SeriesSummary[] {
  const compiled = compileFilters(filters)
  return series.filter(item => matchesCompiled(item, compiled))
}

export function countEntry(map: Map<string, CountEntry>, value: string): void {
  const label = value.trim()
  if (!label) return
  const key = normalizeKey(label)
  if (!key) return
  const entry = map.get(key)
  if (entry) entry.count++
  else map.set(key, { label, count: 1 })
}

export function countRecord(map: Map<string, CountEntry>): Record<string, number> {
  return Object.fromEntries(
    [...map.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .map(entry => [entry.label, entry.count])
  )
}

export function filterCounts(series: SeriesSummary[]): SeriesFilterCounts {
  const tagCounts = new Map<string, CountEntry>()
  const authorCounts = new Map<string, CountEntry>()
  const counts: SeriesFilterCounts = {
    tags: {},
    untagged: 0,
    authors: {},
    unknownAuthor: 0,
    statuses: { ongoing: 0, completed: 0, unknown: 0 },
    reading: { unread: 0, reading: 0, finished: 0 },
    formats: { images: 0, pdf: 0, epub: 0, mixed: 0 },
    newOnly: 0
  }

  for (const item of series) {
    const seenTags = new Set<string>()
    for (const tag of item.tags) {
      const key = normalizeKey(tag)
      if (!key || seenTags.has(key)) continue
      seenTags.add(key)
      countEntry(tagCounts, tag)
    }
    if (seenTags.size === 0) counts.untagged++

    const author = seriesDisplayAuthor(item)
    if (author) countEntry(authorCounts, author)
    else counts.unknownAuthor++

    const status =
      item.status === 'ongoing' || item.status === 'completed' ? item.status : 'unknown'
    counts.statuses[status]++

    if (newVolumeCount(item) > 0) counts.newOnly++
    if (seriesIsUnread(item)) counts.reading.unread++
    if (seriesIsReading(item)) counts.reading.reading++
    if (seriesIsFinished(item)) counts.reading.finished++

    for (const format of seriesFormats(item)) counts.formats[format]++
  }

  counts.tags = countRecord(tagCounts)
  counts.authors = countRecord(authorCounts)
  return counts
}

function sortSeries(series: SeriesSummary[], sort: SeriesSortKey): SeriesSummary[] {
  const result = [...series]
  if (sort === 'title') {
    return result.sort((a, b) =>
      naturalCompare(seriesDisplayTitle(a), seriesDisplayTitle(b))
    )
  }
  if (sort === 'addedAt') {
    return result.sort((a, b) => seriesAddedAt(b).localeCompare(seriesAddedAt(a)))
  }
  if (sort === 'year') {
    return result.sort((a, b) => {
      const yearA = a.year ?? null
      const yearB = b.year ?? null
      if (yearA === null && yearB === null) {
        return naturalCompare(seriesDisplayTitle(a), seriesDisplayTitle(b))
      }
      if (yearA === null) return 1
      if (yearB === null) return -1
      return (
        yearB - yearA ||
        naturalCompare(seriesDisplayTitle(a), seriesDisplayTitle(b))
      )
    })
  }
  return result.sort(
    (a, b) =>
      (seriesLastReadAt(b) ?? '').localeCompare(seriesLastReadAt(a) ?? '') ||
      seriesAddedAt(b).localeCompare(seriesAddedAt(a))
  )
}

export function getShelfView(
  series: SeriesSummary[],
  opts: { filters: SeriesFilterState; sort: SeriesSortKey }
): SeriesShelfView {
  const current = getCurrentSeries(series)
  const target = current ? continueTarget(current) : null
  const bandVisible =
    current !== null && seriesMatchesFilters(current, opts.filters)
  const visible = sortSeries(filterSeries(series, opts.filters), opts.sort)
  return {
    current,
    target,
    bandVisible,
    visible,
    visibleCount: visible.length
  }
}
