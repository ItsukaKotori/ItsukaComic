import type { ComicSummary } from '@shared/types'
import { comicDisplayAuthor, comicDisplayTitle } from '@shared/comicMeta'
import { naturalCompare } from '@shared/naturalSort'

export type ShelfFilter = 'all' | 'reading' | 'finished'
export type SortKey = 'lastRead' | 'addedAt' | 'title'

const DAY = 24 * 60 * 60 * 1000

function isReading(comic: ComicSummary): boolean {
  return !comic.isMissing && !comic.isFinished && comic.progress > 0
}

function isFinished(comic: ComicSummary): boolean {
  return !comic.isMissing && comic.isFinished
}

export function comicMatchesQuery(comic: ComicSummary, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return (
    comicDisplayTitle(comic).toLowerCase().includes(q) ||
    comic.title.toLowerCase().includes(q) ||
    comicDisplayAuthor(comic).toLowerCase().includes(q)
  )
}

function byLastRead(a: ComicSummary, b: ComicSummary): number {
  return (
    (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? '') ||
    b.addedAt.localeCompare(a.addedAt)
  )
}

export function getComicCounts(comics: ComicSummary[]): {
  total: number
  reading: number
  finished: number
} {
  let reading = 0
  let finished = 0
  for (const comic of comics) {
    if (isReading(comic)) reading++
    if (isFinished(comic)) finished++
  }
  return { total: comics.length, reading, finished }
}

export function getCurrentComic(comics: ComicSummary[]): ComicSummary | null {
  const reading = comics.filter(isReading).sort(byLastRead)
  return reading[0] ?? null
}

export interface ShelfView {
  current: ComicSummary | null
  bandVisible: boolean
  visible: ComicSummary[]
  visibleCount: number
}

export function getShelfView(
  comics: ComicSummary[],
  opts: { filter: ShelfFilter; query: string; sort: SortKey }
): ShelfView {
  const current = getCurrentComic(comics)
  const bandVisible =
    current !== null &&
    opts.filter !== 'finished' &&
    comicMatchesQuery(current, opts.query)
  const visible = getVisibleComics(comics, opts)
  return {
    current,
    bandVisible,
    visible,
    visibleCount: visible.length
  }
}

export function countComicsByFolder(
  comics: ComicSummary[],
  folders: string[]
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const folder of folders) counts.set(folder, 0)
  for (const comic of comics) {
    for (const folder of folders) {
      const prefix = folder.endsWith('/') ? folder : `${folder}/`
      if (comic.folderPath === folder || comic.folderPath.startsWith(prefix)) {
        counts.set(folder, (counts.get(folder) ?? 0) + 1)
      }
    }
  }
  return counts
}

export function getVisibleComics(
  comics: ComicSummary[],
  opts: {
    filter: ShelfFilter
    query: string
    sort: SortKey
  }
): ComicSummary[] {
  const visible = comics.filter(comic => {
    const stateOk =
      opts.filter === 'all' ||
      (opts.filter === 'reading' && isReading(comic)) ||
      (opts.filter === 'finished' && isFinished(comic))
    return stateOk && comicMatchesQuery(comic, opts.query)
  })

  if (opts.sort === 'title') {
    return visible.sort((a, b) =>
      naturalCompare(comicDisplayTitle(a), comicDisplayTitle(b))
    )
  }
  if (opts.sort === 'addedAt') {
    return visible.sort((a, b) => b.addedAt.localeCompare(a.addedAt))
  }
  return visible.sort(byLastRead)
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
