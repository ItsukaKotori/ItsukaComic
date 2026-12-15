import { X } from 'lucide-react'
import type {
  SeriesFilterState,
  SeriesFormat,
  SeriesReadingState
} from '@shared/libraryFilters'
import { cn } from '../lib/cn'

type SeriesStatusFilter = 'ongoing' | 'completed' | 'unknown'

const READING_LABELS: Record<SeriesReadingState, string> = {
  unread: '未读',
  reading: '在读',
  finished: '读完'
}

const FORMAT_LABELS: Record<SeriesFormat, string> = {
  images: '图片',
  pdf: 'PDF',
  epub: 'EPUB',
  mixed: '混合'
}

const STATUS_LABELS: Record<SeriesStatusFilter, string> = {
  ongoing: '连载中',
  completed: '已完结',
  unknown: '未知'
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function yearRangeLabel(min: number | null, max: number | null): string {
  if (min !== null && max !== null) return `${min}–${max}`
  if (min !== null) return `${min} 起`
  if (max !== null) return `至 ${max}`
  return ''
}

export interface ActiveFilterChip {
  key: string
  group: string
  label: string
  remove(filters: SeriesFilterState): SeriesFilterState
}

export function activeFilterChips(filters: SeriesFilterState): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = []

  for (const tag of filters.tags) {
    chips.push({
      key: `tag:${normalize(tag)}`,
      group: '标签',
      label: tag,
      remove: current => ({
        ...current,
        tags: current.tags.filter(item => normalize(item) !== normalize(tag))
      })
    })
  }

  if (filters.includeUntagged) {
    chips.push({
      key: 'untagged',
      group: '标签',
      label: '无标签',
      remove: current => ({ ...current, includeUntagged: false })
    })
  }

  if (filters.yearMin !== null || filters.yearMax !== null) {
    chips.push({
      key: 'year',
      group: '年份',
      label: yearRangeLabel(filters.yearMin, filters.yearMax),
      remove: current => ({ ...current, yearMin: null, yearMax: null })
    })
  }

  if (filters.includeUnknownYear) {
    chips.push({
      key: 'year-unknown',
      group: '年份',
      label: '未知',
      remove: current => ({ ...current, includeUnknownYear: false })
    })
  }

  if (filters.newOnly) {
    chips.push({
      key: 'new',
      group: '阅读',
      label: '有新卷',
      remove: current => ({ ...current, newOnly: false })
    })
  }

  for (const state of filters.reading) {
    chips.push({
      key: `reading:${state}`,
      group: '阅读',
      label: READING_LABELS[state],
      remove: current => ({
        ...current,
        reading: current.reading.filter(item => item !== state)
      })
    })
  }

  for (const format of filters.formats) {
    chips.push({
      key: `format:${format}`,
      group: '格式',
      label: FORMAT_LABELS[format],
      remove: current => ({
        ...current,
        formats: current.formats.filter(item => item !== format)
      })
    })
  }

  for (const author of filters.authors) {
    chips.push({
      key: `author:${normalize(author)}`,
      group: '作者',
      label: author,
      remove: current => ({
        ...current,
        authors: current.authors.filter(item => normalize(item) !== normalize(author))
      })
    })
  }

  if (filters.includeUnknownAuthor) {
    chips.push({
      key: 'author-unknown',
      group: '作者',
      label: '未知',
      remove: current => ({ ...current, includeUnknownAuthor: false })
    })
  }

  for (const status of filters.statuses) {
    chips.push({
      key: `status:${status}`,
      group: '状态',
      label: STATUS_LABELS[status],
      remove: current => ({
        ...current,
        statuses: current.statuses.filter(item => item !== status)
      })
    })
  }

  return chips
}

export function activeFilterCount(filters: SeriesFilterState): number {
  return activeFilterChips(filters).length
}

export function FilterChips({
  filters,
  onChange,
  className
}: {
  filters: SeriesFilterState
  onChange(filters: SeriesFilterState): void
  className?: string
}) {
  const chips = activeFilterChips(filters)
  if (chips.length === 0) return null

  return (
    <div
      className={cn('flex flex-wrap gap-1', className)}
      role="group"
      aria-label="已选筛选"
    >
      {chips.map(chip => (
        <button
          key={chip.key}
          type="button"
          onClick={() => onChange(chip.remove(filters))}
          aria-label={`移除筛选：${chip.group} ${chip.label}`}
          title={`移除筛选：${chip.group} ${chip.label}`}
          className="group/chip inline-flex h-6 max-w-full items-center gap-1 rounded-[2px] border border-line bg-paper-2 pl-1.5 pr-1 text-left transition-colors hover:border-tea/45 hover:text-tea"
        >
          <span className="flex-none text-[8.5px] tracking-[.06em] text-muted/85 group-hover/chip:text-tea/80">
            {chip.group}
          </span>
          <span className="min-w-0 truncate text-[10px] text-ink-2 group-hover/chip:text-tea">
            {chip.label}
          </span>
          <X
            aria-hidden="true"
            strokeWidth={2}
            className="size-2.5 flex-none text-muted/70 group-hover/chip:text-tea"
          />
        </button>
      ))}
    </div>
  )
}
