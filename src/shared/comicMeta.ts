import type { ComicSummary, SeriesMeta } from './types'

export function comicDisplayTitle(
  comic: Pick<ComicSummary, 'title' | 'customTitle'>
): string {
  const custom = comic.customTitle?.trim()
  return custom && custom.length > 0 ? custom : comic.title
}

export function comicDisplayAuthor(comic: Pick<ComicSummary, 'author'>): string {
  return comic.author?.trim() ?? ''
}

export function seriesDisplayTitle(
  series: Pick<SeriesMeta, 'title' | 'customTitle'>
): string {
  const custom = series.customTitle?.trim()
  return custom && custom.length > 0 ? custom : series.title
}

export function seriesDisplayAuthor(series: Pick<SeriesMeta, 'author'>): string {
  return series.author?.trim() ?? ''
}

export function volumeDisplayTitle(
  volume: Pick<ComicSummary, 'customTitle'>,
  index: number
): string {
  const custom = volume.customTitle?.trim()
  return custom && custom.length > 0 ? custom : `第 ${index + 1} 卷`
}
