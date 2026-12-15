import type { ComicSummary, SeriesSummary } from './types'
import {
  seriesDisplayAuthor,
  seriesDisplayTitle
} from './comicMeta'
import { naturalCompare } from './naturalSort'

export type SeriesShelfFilter = 'all' | 'reading' | 'finished'
export type SeriesSortKey = 'lastRead' | 'addedAt' | 'title'

const DAY = 24 * 60 * 60 * 1000

export interface ContinueTarget {
  volume: ComicSummary
  index: number
}

export interface SeriesShelfView {
  current: SeriesSummary | null
  target: ContinueTarget | null
  bandVisible: boolean
  visible: SeriesSummary[]
  visibleCount: number
}

function lastReadAt(series: SeriesSummary): string | null {
  let latest: string | null = null
  for (const volume of series.volumes) {
    if (volume.lastReadAt && (!latest || volume.lastReadAt > latest)) {
      latest = volume.lastReadAt
    }
  }
  return latest
}

function addedAt(series: SeriesSummary): string {
  let earliest = ''
  for (const volume of series.volumes) {
    if (!earliest || volume.addedAt < earliest) earliest = volume.addedAt
  }
  return earliest
}

export function seriesReadCount(series: SeriesSummary): number {
  return series.volumes.filter(volume => !volume.isMissing && volume.isFinished).length
}

export function seriesIsFinished(series: SeriesSummary): boolean {
  return (
    series.volumes.length > 0 &&
    series.volumes.every(volume => !volume.isMissing && volume.isFinished)
  )
}

export function seriesIsMissing(series: SeriesSummary): boolean {
  return series.volumes.length > 0 && series.volumes.every(volume => volume.isMissing)
}

export function seriesHasMissing(series: SeriesSummary): boolean {
  return series.volumes.some(volume => volume.isMissing)
}

export function seriesHasIssue(series: SeriesSummary): boolean {
  return series.volumes.some(volume => volume.issue !== null)
}

export function seriesIsReading(series: SeriesSummary): boolean {
  if (seriesIsFinished(series) || seriesIsMissing(series)) return false
  return series.volumes.some(
    volume =>
      !volume.isMissing &&
      (volume.isFinished || volume.progress > 0 || volume.lastReadAt !== null)
  )
}

export function seriesLastReadAt(series: SeriesSummary): string | null {
  return lastReadAt(series)
}

export function seriesAddedAt(series: SeriesSummary): string {
  return addedAt(series)
}

/**
 * 自上次阅读这个系列后加入、且还没打开过的卷。
 * 系列从未读过时不标记（整个系列都是「未读」）；读完、读过或已丢失的卷不算新卷。
 */
export function isNewVolume(series: SeriesSummary, volume: ComicSummary): boolean {
  if (
    volume.isMissing ||
    volume.isFinished ||
    volume.progress > 0 ||
    volume.lastReadAt !== null
  ) {
    return false;
  }
  const lastRead = seriesLastReadAt(series)
  if (lastRead === null) return false
  return volume.addedAt > lastRead
}

export function newVolumeCount(series: SeriesSummary): number {
  let count = 0
  for (const volume of series.volumes) {
    if (isNewVolume(series, volume)) count++
  }
  return count
}

export function continueTarget(series: SeriesSummary): ContinueTarget | null {
  // store 已按 sort_order 返回；不要在这里按标题重排，否则自定义顺序失效
  const volumes = series.volumes
  const available = volumes
    .map((volume, index) => ({ volume, index }))
    .filter(item => !item.volume.isMissing && !item.volume.issue)
  if (available.length === 0) return null

  const inProgress = available
    .filter(item => item.volume.progress > 0 && !item.volume.isFinished)
    .sort(
      (a, b) =>
        (b.volume.lastReadAt ?? '').localeCompare(a.volume.lastReadAt ?? '') ||
        b.volume.addedAt.localeCompare(a.volume.addedAt)
    )
  if (inProgress.length > 0) return inProgress[0]

  let lastFinished = -1
  for (let index = 0; index < volumes.length; index++) {
    if (volumes[index].isFinished && !volumes[index].isMissing) lastFinished = index
  }
  for (let index = lastFinished + 1; index < volumes.length; index++) {
    if (
      !volumes[index].isMissing &&
      !volumes[index].issue &&
      !volumes[index].isFinished
    ) {
      return { volume: volumes[index], index }
    }
  }

  return available[0]
}

export function seriesMatchesQuery(series: SeriesSummary, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (
    seriesDisplayTitle(series).toLowerCase().includes(q) ||
    series.title.toLowerCase().includes(q) ||
    seriesDisplayAuthor(series).toLowerCase().includes(q)
  ) {
    return true
  }
  return series.volumes.some(volume => {
    const custom = volume.customTitle?.trim().toLowerCase() ?? ''
    return (
      custom.includes(q) ||
      volume.title.toLowerCase().includes(q)
    )
  })
}

function byLastRead(a: SeriesSummary, b: SeriesSummary): number {
  return (
    (lastReadAt(b) ?? '').localeCompare(lastReadAt(a) ?? '') ||
    addedAt(b).localeCompare(addedAt(a))
  )
}

export function getSeriesCounts(series: SeriesSummary[]): {
  total: number
  reading: number
  finished: number
} {
  let reading = 0
  let finished = 0
  for (const item of series) {
    if (seriesIsReading(item)) reading++
    if (seriesIsFinished(item)) finished++
  }
  return { total: series.length, reading, finished }
}

export function getCurrentSeries(series: SeriesSummary[]): SeriesSummary | null {
  return (
    series
      .filter(seriesIsReading)
      .sort(byLastRead)[0] ?? null
  )
}

export function getShelfView(
  series: SeriesSummary[],
  opts: { filter: SeriesShelfFilter; query: string; sort: SeriesSortKey }
): SeriesShelfView {
  const current = getCurrentSeries(series)
  const target = current ? continueTarget(current) : null
  const bandVisible =
    current !== null &&
    opts.filter !== 'finished' &&
    seriesMatchesQuery(current, opts.query)
  const visible = getVisibleSeries(series, opts)
  return {
    current,
    target,
    bandVisible,
    visible,
    visibleCount: visible.length
  }
}

export function getVisibleSeries(
  series: SeriesSummary[],
  opts: {
    filter: SeriesShelfFilter
    query: string
    sort: SeriesSortKey
  }
): SeriesSummary[] {
  const visible = series.filter(item => {
    const stateOk =
      opts.filter === 'all' ||
      (opts.filter === 'reading' && seriesIsReading(item)) ||
      (opts.filter === 'finished' && seriesIsFinished(item))
    return stateOk && seriesMatchesQuery(item, opts.query)
  })

  if (opts.sort === 'title') {
    return visible.sort((a, b) =>
      naturalCompare(seriesDisplayTitle(a), seriesDisplayTitle(b))
    )
  }
  if (opts.sort === 'addedAt') {
    return visible.sort((a, b) => addedAt(b).localeCompare(addedAt(a)))
  }
  return visible.sort(byLastRead)
}

function isInside(path: string, directory: string): boolean {
  if (path === directory) return true
  const prefix = directory.endsWith('/') ? directory : `${directory}/`
  return path.startsWith(prefix)
}

export function countSeriesByFolder(
  series: SeriesSummary[],
  folders: string[]
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const folder of folders) counts.set(folder, 0)
  for (const item of series) {
    for (const folder of folders) {
      if (isInside(item.seriesPath, folder)) {
        counts.set(folder, (counts.get(folder) ?? 0) + 1)
      }
    }
  }
  return counts
}

export function formatRelative(iso: string | null, now = Date.now()): string {
  if (!iso) return '从未'
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return '从未'
  const diff = Math.max(0, now - time)

  if (diff < DAY) return '今天'
  if (diff < 2 * DAY) return '昨天'
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} 天前`
  if (diff < 30 * DAY) return `${Math.floor(diff / (7 * DAY))} 周前`
  if (diff < 365 * DAY) return `${Math.floor(diff / (30 * DAY))} 个月前`
  return `${Math.floor(diff / (365 * DAY))} 年前`
}
