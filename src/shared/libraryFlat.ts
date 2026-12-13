import type { ComicSummary, SeriesSummary } from './types'
import { seriesDisplayTitle, volumeDisplayTitle } from './comicMeta'
import { naturalCompare } from './naturalSort'
import {
  filterSeries,
  type SeriesFilterState,
  type SeriesSortKey
} from './libraryFilters'

export interface FlatVolume {
  series: SeriesSummary
  volume: ComicSummary
  index: number
}

/** 把筛选后的系列摊平成卷列表；每卷保留所属系列与在系列内的序号。 */
export function flattenVolumes(
  series: SeriesSummary[],
  filters: SeriesFilterState,
  sort: SeriesSortKey
): FlatVolume[] {
  const items: FlatVolume[] = []
  for (const item of filterSeries(series, filters)) {
    item.volumes.forEach((volume, index) => {
      items.push({ series: item, volume, index })
    })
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
    const seriesOrder = naturalCompare(
      seriesDisplayTitle(left.series),
      seriesDisplayTitle(right.series)
    )
    if (seriesOrder !== 0) return seriesOrder
    return naturalCompare(
      volumeDisplayTitle(left.volume, left.index),
      volumeDisplayTitle(right.volume, right.index)
    )
  })
  return items
}
