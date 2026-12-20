import type { ComicSummary, SeriesMeta, SeriesSummary } from './types'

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

export interface VolumeTitleInput {
  customTitle?: string | null
  comicTitle?: string | null
  comicSeries?: string | null
  number?: string | null
  volume?: string | null
}

const NUMERIC_VOLUME = /^\d+(?:\.\d+)?$/

export function effectiveVolumeNumber(
  volume: Pick<VolumeTitleInput, 'number' | 'volume'>
): string | null {
  const number = volume.number?.trim()
  if (number) return number
  const vol = volume.volume?.trim()
  return vol ? vol : null
}

export function volumeDisplayTitle(
  volume: VolumeTitleInput,
  index: number,
  seriesTitle?: string | null
): string {
  const custom = volume.customTitle?.trim()
  if (custom) return custom
  const effective = effectiveVolumeNumber(volume)
  const base = !effective
    ? `第 ${index + 1} 卷`
    : NUMERIC_VOLUME.test(effective)
      ? `第 ${effective} 卷`
      : effective
  const comicTitle = volume.comicTitle?.trim()
  if (!comicTitle) return base
  const lowerTitle = comicTitle.toLowerCase()
  const seriesField = volume.comicSeries?.trim()
  if (seriesField && seriesField.toLowerCase() === lowerTitle) return base
  const displaySeries = seriesTitle?.trim()
  if (displaySeries && displaySeries.toLowerCase() === lowerTitle) return base
  return `${base} · ${comicTitle}`
}

export interface VolumeSearchInput extends VolumeTitleInput {
  title: string
  customTitle?: string | null
  count?: string | null
}

export function volumeSearchTexts(
  volume: VolumeSearchInput,
  index: number,
  seriesTitle?: string | null
): string[] {
  const values = [
    volumeDisplayTitle(volume, index, seriesTitle),
    volumeDisplayTitle({ ...volume, customTitle: null }, index, seriesTitle),
    volume.title,
    volume.customTitle,
    volume.comicTitle,
    volume.comicSeries,
    volume.number,
    volume.volume,
    volume.count
  ]
  return values
    .map(value => value?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value))
}

/** 卷目录/文件的实际名字；用于在界面展示磁盘上的目录名。 */
export function volumeFolderName(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  const segments = trimmed.split(/[\\/]/)
  return segments[segments.length - 1] ?? ''
}

export function bookmarkDisplayLabel(
  chapter: string,
  percentage: number
): string {
  const percent = Math.round(Math.min(Math.max(percentage, 0), 1) * 100)
  const title = chapter.trim()
  return title ? `${title} · ${percent}%` : `位置 ${percent}%`
}

export function issueDisplayLabel(issue: string | null): string {
  switch (issue) {
    case 'pdf-password':
      return 'PDF 已加密'
    case 'pdf-invalid':
      return 'PDF 无法读取'
    case 'pdf-timeout':
      return 'PDF 读取超时'
    case 'epub-drm':
      return 'EPUB 有 DRM 保护'
    case 'epub-invalid':
      return 'EPUB 无法解析'
    case 'epub-empty':
      return 'EPUB 没有可读页面'
    default:
      return '无法打开'
  }
}

export function volumeKindLabel(kind: ComicSummary['kind']): string {
  if (kind === 'pdf') return 'PDF'
  if (kind === 'epub') return 'EPUB'
  return ''
}


export function seriesKindLabel(
  series: Pick<SeriesSummary, 'volumes'>
): string {
  const kinds = new Set(series.volumes.map(volume => volume.kind))
  const labels: string[] = []
  if (kinds.has('pdf')) labels.push('PDF')
  if (kinds.has('epub')) labels.push('EPUB')
  return labels.join(' / ')
}
