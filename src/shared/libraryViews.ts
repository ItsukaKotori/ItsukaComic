import type { SeriesFilterState, SeriesSortKey } from './libraryFilters'
import { emptyFilters } from './quickView'

export interface SavedLibraryView {
  id: string
  name: string
  filters: SeriesFilterState
  sort: SeriesSortKey
  createdAt: string
}

export const SAVED_VIEWS_STORAGE_KEY = 'itsuka.library-saved-views'
export const MAX_SAVED_VIEWS = 40

const READING_VALUES = ['unread', 'reading', 'finished'] as const
const FORMAT_VALUES = ['images', 'pdf', 'epub', 'mixed'] as const
const STATUS_VALUES = ['ongoing', 'completed', 'unknown'] as const
const SORT_VALUES: readonly SeriesSortKey[] = ['lastRead', 'addedAt', 'title', 'year']
const YEAR_MIN = 1900
const YEAR_MAX = 2100

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    const key = trimmed.replace(/\s+/g, ' ').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function enumList<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(value)) return []
  const allowedSet = new Set<string>(allowed)
  const result: T[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !allowedSet.has(item)) continue
    if (result.includes(item as T)) continue
    result.push(item as T)
  }
  return result
}

function storedYear(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < YEAR_MIN ||
    value > YEAR_MAX
  ) {
    return null
  }
  return value
}

/** 校验并补全本地保存的筛选状态，非法字段回退到空筛选。 */
export function normalizeFilterState(value: unknown): SeriesFilterState {
  const base = emptyFilters()
  if (!value || typeof value !== 'object') return base
  const record = value as Record<string, unknown>
  return {
    query: typeof record.query === 'string' ? record.query : '',
    tags: uniqueStrings(record.tags),
    yearMin: storedYear(record.yearMin),
    yearMax: storedYear(record.yearMax),
    includeUnknownYear: record.includeUnknownYear === true,
    includeUntagged: record.includeUntagged === true,
    reading: enumList(record.reading, READING_VALUES),
    formats: enumList(record.formats, FORMAT_VALUES),
    authors: uniqueStrings(record.authors),
    includeUnknownAuthor: record.includeUnknownAuthor === true,
    statuses: enumList(record.statuses, STATUS_VALUES),
    newOnly: record.newOnly === true,
    ...(record.includeHidden === true ? { includeHidden: true } : {})
  }
}

export function parseSavedViews(raw: string | null): SavedLibraryView[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const views: SavedLibraryView[] = []
  const seenIds = new Set<string>()
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (!id || !name || seenIds.has(id)) continue
    const sort = SORT_VALUES.includes(record.sort as SeriesSortKey)
      ? (record.sort as SeriesSortKey)
      : 'lastRead'
    const createdAt =
      typeof record.createdAt === 'string' && record.createdAt
        ? record.createdAt
        : new Date(0).toISOString()
    seenIds.add(id)
    views.push({
      id,
      name: name.slice(0, 40),
      filters: normalizeFilterState(record.filters),
      sort,
      createdAt
    })
    if (views.length >= MAX_SAVED_VIEWS) break
  }
  return views
}

export function serializeSavedViews(views: readonly SavedLibraryView[]): string {
  return JSON.stringify(views.slice(0, MAX_SAVED_VIEWS))
}

/** 同名视图（忽略大小写与多余空格）覆盖更新，否则新增；超出上限丢弃最旧的。 */
export function saveLibraryView(
  views: readonly SavedLibraryView[],
  name: string,
  filters: SeriesFilterState,
  sort: SeriesSortKey,
  id: string,
  createdAt: string
): SavedLibraryView[] {
  const trimmed = name.trim().replace(/\s+/g, ' ').slice(0, 40)
  if (!trimmed) return [...views]
  const next: SavedLibraryView = {
    id,
    name: trimmed,
    filters: normalizeFilterState(filters),
    sort,
    createdAt
  }
  const key = trimmed.toLowerCase()
  const existingIndex = views.findIndex(view => view.name.toLowerCase() === key)
  if (existingIndex >= 0) {
    const result = views.map((view, index) =>
      index === existingIndex ? { ...next, id: view.id } : view
    )
    return result
  }
  return [...views, next].slice(-MAX_SAVED_VIEWS)
}

export function removeLibraryView(
  views: readonly SavedLibraryView[],
  id: string
): SavedLibraryView[] {
  return views.filter(view => view.id !== id)
}
