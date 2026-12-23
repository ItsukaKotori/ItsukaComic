import type { ComicSummary, SeriesSummary } from './types'
import {
  seriesDisplayAuthor,
  seriesDisplayTitle,
  volumeFolderName,
  volumeSearchTexts
} from './comicMeta'
import { naturalCompare } from './naturalSort'
import { compareVolumeSort } from './volumeSort'
import { isNewVolume } from './seriesView'
import {
  compileFilters,
  countEntry,
  countRecord,
  matchesSeriesMetaFilters,
  matchesSeriesQueryMeta,
  normalizeKey,
  type CountEntry,
  type SeriesFilterCounts,
  type SeriesFilterState,
  type SeriesReadingState,
  type SeriesSortKey
} from './libraryFilters'

export interface FlatVolume {
  series: SeriesSummary
  volume: ComicSummary
  index: number
}

export function volumeReadingState(volume: ComicSummary): SeriesReadingState | null {
  if (volume.isMissing) return null
  if (volume.isFinished) return 'finished'
  if (volume.progress > 0 || volume.lastReadAt !== null) return 'reading'
  return 'unread'
}

function matchesVolumeQuery(
  volume: ComicSummary,
  index: number,
  seriesTitle: string,
  query: string
): boolean {
  if (volume.title.toLowerCase().includes(query)) return true
  if (
    volumeSearchTexts(volume, index, seriesTitle).some(text => text.includes(query))
  ) {
    return true
  }
  const folder = volumeFolderName(volume.folderPath).toLowerCase()
  if (folder.length > 0 && folder.includes(query)) return true
  const author = volume.author?.trim().toLowerCase() ?? ''
  return author.length > 0 && author.includes(query)
}

/** 展开全部卷（不筛选、不排序），用于平铺视图下的全库筛选统计。 */
export function allVolumes(series: readonly SeriesSummary[]): FlatVolume[] {
  const items: FlatVolume[] = []
  for (const item of series) {
    for (let index = 0; index < item.volumes.length; index++) {
      items.push({ series: item, volume: item.volumes[index], index })
    }
  }
  return items
}

/**
 * 平铺视图筛选与排序：
 * - 标签、年份、作者、系列状态按系列判断；
 * - 阅读状态、格式按卷判断；
 * - 搜索词命中系列元数据时返回该系列符合其余条件的卷，否则按卷标题/自定义名/目录名/卷作者匹配。
 */
export function flattenVolumes(
  series: readonly SeriesSummary[],
  filters: SeriesFilterState,
  sort: SeriesSortKey
): FlatVolume[] {
  const compiled = compileFilters(filters)
  const items: FlatVolume[] = []

  const includeHidden = filters.includeHidden === true
  for (const item of series) {
    if (!matchesSeriesMetaFilters(item, compiled)) continue
    const seriesQueryHit =
      compiled.query.length === 0 || matchesSeriesQueryMeta(item, compiled.query)

    for (let index = 0; index < item.volumes.length; index++) {
      const volume = item.volumes[index]
      if (volume.hiddenAt && !includeHidden) continue
      if (compiled.reading.size > 0) {
        const state = volumeReadingState(volume)
        if (!state || !compiled.reading.has(state)) continue
      }
      if (compiled.formats.size > 0 && !compiled.formats.has(volume.kind)) {
        continue
      }
      if (compiled.new_only && !isNewVolume(item, volume)) {
        continue
      }
      if (
        !seriesQueryHit &&
        !matchesVolumeQuery(volume, index, seriesDisplayTitle(item), compiled.query)
      ) {
        continue
      }
      items.push({ series: item, volume, index })
    }
  }

  items.sort((left, right) => {
    switch (sort) {
      case 'lastRead': {
        const a = left.volume.lastReadAt ?? ''
        const b = right.volume.lastReadAt ?? ''
        if (a !== b) return a < b ? 1 : -1
        break
      }
      case 'addedAt': {
        if (left.volume.addedAt !== right.volume.addedAt) {
          return left.volume.addedAt < right.volume.addedAt ? 1 : -1
        }
        break
      }
      case 'year': {
        const a = left.series.year ?? -1
        const b = right.series.year ?? -1
        if (a !== b) return a > b ? -1 : 1
        break
      }
      case 'title':
        break
    }
    if (left.series !== right.series) {
      const seriesOrder = naturalCompare(
        seriesDisplayTitle(left.series),
        seriesDisplayTitle(right.series)
      )
      if (seriesOrder !== 0) return seriesOrder
    }
    return compareVolumeSort(left.volume, right.volume)
  })
  return items
}

/** 按卷统计平铺视图下各筛选项的数量。 */
export function flatFilterCounts(items: readonly FlatVolume[]): SeriesFilterCounts {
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

  for (const { series, volume } of items) {
    const seenTags = new Set<string>()
    for (const tag of series.tags) {
      const key = normalizeKey(tag)
      if (!key || seenTags.has(key)) continue
      seenTags.add(key)
      countEntry(tagCounts, tag)
    }
    if (seenTags.size === 0) counts.untagged++

    const author = seriesDisplayAuthor(series)
    if (author) countEntry(authorCounts, author)
    else counts.unknownAuthor++

    const status =
      series.status === 'ongoing' || series.status === 'completed'
        ? series.status
        : 'unknown'
    counts.statuses[status]++

    const reading = volumeReadingState(volume)
    if (reading) counts.reading[reading]++
    if (isNewVolume(series, volume)) counts.newOnly++

    counts.formats[volume.kind]++
  }

  counts.tags = countRecord(tagCounts)
  counts.authors = countRecord(authorCounts)
  return counts
}
