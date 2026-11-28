import type { ComicSummary } from './types'

export function comicDisplayTitle(
  comic: Pick<ComicSummary, 'title' | 'customTitle'>
): string {
  const custom = comic.customTitle?.trim()
  return custom && custom.length > 0 ? custom : comic.title
}

export function comicDisplayAuthor(comic: Pick<ComicSummary, 'author'>): string {
  return comic.author?.trim() ?? ''
}
