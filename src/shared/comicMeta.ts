import type { ComicRecord } from './types'

export function comicDisplayTitle(
  comic: Pick<ComicRecord, 'title' | 'customTitle'>
): string {
  const custom = comic.customTitle?.trim()
  return custom && custom.length > 0 ? custom : comic.title
}

export function comicDisplayAuthor(comic: Pick<ComicRecord, 'author'>): string {
  return comic.author?.trim() ?? ''
}
