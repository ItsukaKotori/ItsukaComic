import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
  X
} from 'lucide-react'
import type {
  SeriesFilterCounts,
  SeriesFilterState,
  SeriesFormat,
  SeriesReadingState,
  YearCounts
} from '@shared/libraryFilters'
import type { SavedLibraryView } from '@shared/libraryViews'
import { cn } from '../lib/cn'
import { FilterChips, activeFilterCount } from './FilterChips'

type SeriesStatusFilter = 'ongoing' | 'completed' | 'unknown'

const READING_OPTIONS: { value: SeriesReadingState; label: string }[] = [
  { value: 'unread', label: '未读' },
  { value: 'reading', label: '在读' },
  { value: 'finished', label: '读完' }
]

const FORMAT_OPTIONS: { value: SeriesFormat; label: string }[] = [
  { value: 'images', label: '图片' },
  { value: 'pdf', label: 'PDF' },
  { value: 'epub', label: 'EPUB' },
  { value: 'mixed', label: '混合' }
]

const STATUS_OPTIONS: { value: SeriesStatusFilter; label: string }[] = [
  { value: 'ongoing', label: '连载中' },
  { value: 'completed', label: '已完结' },
  { value: 'unknown', label: '未知' }
]

const DECADES = [
  { key: '2020s', label: '2020s', min: 2020, max: 2029 },
  { key: '2010s', label: '2010s', min: 2010, max: 2019 },
  { key: '2000s', label: '2000s', min: 2000, max: 2009 },
  { key: '1990s', label: '1990s', min: 1990, max: 1999 },
  { key: 'earlier', label: '更早', min: null, max: 1989 }
] as const

const YEAR_MIN = 1900
const YEAR_MAX = 2100

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function recordCount(record: Record<string, number>, label: string): number {
  const direct = record[label]
  if (direct !== undefined) return direct
  const key = normalize(label)
  let total = 0
  for (const [name, count] of Object.entries(record)) {
    if (normalize(name) === key) total += count
  }
  return total
}

function Section({
  title,
  aside,
  action,
  children
}: {
  title: string
  aside?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="border-t border-line py-4 first:border-t-0 first:pt-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[9.5px] font-medium tracking-[.18em] text-muted">{title}</h3>
          {aside && <span className="font-mono text-[8.5px] text-muted/70">{aside}</span>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

function SearchField({
  value,
  onChange,
  label,
  placeholder
}: {
  value: string
  onChange(value: string): void
  label: string
  placeholder: string
}) {
  return (
    <div className="mb-2 flex h-7 items-center gap-1.5 rounded-[2px] border border-line bg-paper px-2 text-muted transition-colors focus-within:border-tea/60">
      <Search aria-hidden="true" strokeWidth={1.8} className="size-3 flex-none" />
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onChange('')
          event.currentTarget.blur()
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-[10.5px] text-ink outline-none placeholder:text-muted/70"
      />
    </div>
  )
}

function OptionRow({
  label,
  count,
  checked,
  color,
  onToggle
}: {
  label: string
  count: number
  checked: boolean
  color?: string
  onToggle(): void
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className={cn(
        'flex w-full items-center gap-2 rounded-[2px] px-1 py-[4.5px] text-left transition-colors hover:bg-ink/5',
        checked ? 'text-ink' : 'text-ink-2'
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex size-3.5 flex-none items-center justify-center rounded-[2px] border transition-colors',
          checked
            ? 'border-tea bg-tea text-paper-2'
            : 'border-line-2 bg-paper-2 text-transparent'
        )}
      >
        <Check strokeWidth={2.4} className="size-2.5" />
      </span>
      {color && (
        <span
          aria-hidden="true"
          className="size-2 flex-none rounded-full border border-line-2/60"
          style={{ backgroundColor: color }}
        />
      )}
      <span className="min-w-0 flex-1 truncate text-[10.5px]">{label}</span>
      <span
        className={cn(
          'flex-none font-mono text-[8.5px] tabular-nums',
          checked ? 'text-tea/80' : 'text-muted/70'
        )}
      >
        {count}
      </span>
    </button>
  )
}

function YearInput({
  value,
  label,
  placeholder,
  onCommit
}: {
  value: number | null
  label: string
  placeholder: string
  onCommit(value: number | null): void
}) {
  const textValue = value === null ? '' : String(value)
  const [text, setText] = useState(textValue)
  const cancelBlurRef = useRef(false)

  useEffect(() => {
    setText(textValue)
  }, [textValue])

  function commit(): void {
    const trimmed = text.trim()
    if (!trimmed) {
      setText('')
      if (value !== null) onCommit(null)
      return
    }
    const parsed = Number(trimmed)
    if (
      Number.isInteger(parsed) &&
      parsed >= YEAR_MIN &&
      parsed <= YEAR_MAX
    ) {
      if (parsed !== value) onCommit(parsed)
      return
    }
    setText(textValue)
  }

  function handleBlur(): void {
    if (cancelBlurRef.current) {
      cancelBlurRef.current = false
      return
    }
    commit()
  }

  function handleKeyDown(
    event: ReactKeyboardEvent<HTMLInputElement>
  ): void {
    if (event.key === 'Enter') {
      event.preventDefault()
      // Blur is the single commit path; committing here would make onBlur
      // commit the same stale text a second time.
      event.currentTarget.blur()
      return
    }
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancelBlurRef.current = true
    setText(textValue)
    event.currentTarget.blur()
    // If the input was not focused enough for blur to fire, do not leave the
    // guard armed for a later, unrelated blur.
    window.setTimeout(() => {
      cancelBlurRef.current = false
    }, 0)
  }

  return (
    <input
      value={text}
      onChange={event =>
        setText(event.target.value.replace(/[^0-9]/g, '').slice(0, 4))
      }
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      aria-label={label}
      inputMode="numeric"
      maxLength={4}
      autoComplete="off"
      className="h-7 min-w-0 flex-1 rounded-[2px] border border-line bg-paper px-1.5 text-center font-mono text-[10px] tabular-nums text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-tea"
    />
  )
}

export function FilterSidebar(props: {
  filters: SeriesFilterState
  counts: SeriesFilterCounts
  allCounts: SeriesFilterCounts
  yearCounts: YearCounts
  visibleCount: number
  totalCount: number
  viewMode?: 'series' | 'flat'
  mobile: boolean
  autoFocusClose?: boolean
  savedViews?: SavedLibraryView[]
  tagColors?: Record<string, string>
  onApplyView?(view: SavedLibraryView): void
  onDeleteView?(id: string): void
  onSaveView?(name: string): boolean
  onManageTags?(): void
  onChange(filters: SeriesFilterState): void
  onClear(): void
  onCollapse(): void
}) {
  const {
    filters,
    counts,
    allCounts,
    yearCounts,
    visibleCount,
    totalCount,
    viewMode = 'series',
    mobile,
    autoFocusClose,
    savedViews = [],
    tagColors = {},
    onApplyView,
    onDeleteView,
    onSaveView,
    onManageTags,
    onChange,
    onClear,
    onCollapse
  } = props

  const [tagSearch, setTagSearch] = useState('')
  const [showAllTags, setShowAllTags] = useState(false)
  const [authorSearch, setAuthorSearch] = useState('')
  const [savingView, setSavingView] = useState(false)
  const [viewName, setViewName] = useState('')
  const [viewError, setViewError] = useState<string | null>(null)

  function submitView(): void {
    const name = viewName.trim()
    if (!name) {
      setViewError('请输入视图名称。')
      return
    }
    if (!onSaveView?.(name)) {
      setViewError('无法保存视图。')
      return
    }
    setViewError(null)
    setViewName('')
    setSavingView(false)
  }

  function colorFor(tag: string): string | undefined {
    return tagColors[normalize(tag)]
  }

  const filterCount = activeFilterCount(filters)
  const allTags = useMemo(() => Object.keys(allCounts.tags), [allCounts.tags])
  const selectedTagKeys = useMemo(
    () => new Set(filters.tags.map(normalize)),
    [filters.tags]
  )
  const availableTags = useMemo(
    () => allTags.filter(tag => !selectedTagKeys.has(normalize(tag))),
    [allTags, selectedTagKeys]
  )

  const visibleTags = useMemo(() => {
    const needle = normalize(tagSearch)
    const matched = needle
      ? availableTags.filter(tag => normalize(tag).includes(needle))
      : availableTags
    const sorted = [...matched].sort(
      (a, b) =>
        recordCount(counts.tags, b) - recordCount(counts.tags, a) ||
        recordCount(allCounts.tags, b) - recordCount(allCounts.tags, a) ||
        a.localeCompare(b, 'zh-Hans')
    )
    return {
      names: needle || showAllTags ? sorted : sorted.slice(0, 12),
      total: matched.length
    }
  }, [availableTags, tagSearch, showAllTags, counts.tags, allCounts.tags])

  const allAuthors = useMemo(() => Object.keys(allCounts.authors), [allCounts.authors])
  const selectedAuthorKeys = useMemo(
    () => new Set(filters.authors.map(normalize)),
    [filters.authors]
  )
  const visibleAuthors = useMemo(() => {
    const needle = normalize(authorSearch)
    return allAuthors
      .filter(author => !selectedAuthorKeys.has(normalize(author)))
      .filter(author => !needle || normalize(author).includes(needle))
      .sort(
        (a, b) =>
          recordCount(counts.authors, b) - recordCount(counts.authors, a) ||
          recordCount(allCounts.authors, b) - recordCount(allCounts.authors, a) ||
          a.localeCompare(b, 'zh-Hans')
      )
  }, [
    allAuthors,
    selectedAuthorKeys,
    authorSearch,
    counts.authors,
    allCounts.authors
  ])

  const formatOptions = useMemo(
    () =>
      viewMode === 'flat'
        ? FORMAT_OPTIONS.filter(
            option => option.value !== 'mixed' || filters.formats.includes('mixed')
          )
        : FORMAT_OPTIONS,
    [viewMode, filters.formats]
  )

  function toggleTag(name: string): void {
    const key = normalize(name)
    const selected = filters.tags.some(tag => normalize(tag) === key)
    onChange({
      ...filters,
      tags: selected
        ? filters.tags.filter(tag => normalize(tag) !== key)
        : [...filters.tags, name]
    })
  }

  function toggleAuthor(name: string): void {
    const key = normalize(name)
    const selected = filters.authors.some(author => normalize(author) === key)
    onChange({
      ...filters,
      authors: selected
        ? filters.authors.filter(author => normalize(author) !== key)
        : [...filters.authors, name]
    })
  }

  function toggleList<T>(list: T[], value: T): T[] {
    return list.includes(value)
      ? list.filter(item => item !== value)
      : [...list, value]
  }

  function selectAllYears(): void {
    onChange({
      ...filters,
      yearMin: null,
      yearMax: null,
      includeUnknownYear: false
    })
  }

  function selectDecade(decade: (typeof DECADES)[number]): void {
    const active =
      filters.yearMin === decade.min && filters.yearMax === decade.max
    onChange({
      ...filters,
      yearMin: active ? null : decade.min,
      yearMax: active ? null : decade.max
    })
  }

  function clearAllFilters(): void {
    setTagSearch('')
    setAuthorSearch('')
    setShowAllTags(false)
    onClear()
  }

  const allYearsActive =
    filters.yearMin === null &&
    filters.yearMax === null &&
    !filters.includeUnknownYear

  return (
    <aside
      id="library-filter-sidebar"
      aria-label="筛选栏"
      className={cn(
        'flex h-full flex-col border-r border-line bg-paper-2',
        mobile
          ? 'fixed inset-y-0 left-[84px] z-40 w-[240px] max-w-[calc(100vw-84px)] shadow-sheet animate-fade-in'
          : 'relative w-[240px] flex-none'
      )}
    >
      <div className="flex flex-none items-start justify-between gap-3 px-4 pb-3 pt-[30px]">
        <div className="min-w-0">
          <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
            FILTER
          </div>
          <h2 className="mt-1 flex items-baseline gap-2 font-display text-[21px] font-semibold leading-none tracking-[.05em] text-ink">
            筛选
            <span
              className={cn(
                'rounded-[2px] px-1.5 py-0.5 font-mono text-[8.5px] font-normal tabular-nums',
                filterCount > 0
                  ? 'bg-tea text-paper-2'
                  : 'bg-line/60 text-muted'
              )}
              aria-label={`已选 ${filterCount} 项筛选`}
            >
              {filterCount}
            </span>
          </h2>
          <div className="mt-2 text-[9.5px] text-muted">
            {visibleCount} / {totalCount} {viewMode === 'flat' ? '卷' : '个系列'}
          </div>
        </div>

        <div className="flex flex-none items-center gap-1">
          <button
            type="button"
            onClick={clearAllFilters}
            disabled={filterCount === 0}
            className="h-7 rounded-[2px] px-1.5 text-[9.5px] text-ink-2 transition-colors hover:bg-ink/5 hover:text-tea disabled:pointer-events-none disabled:text-muted/35"
          >
            清空全部
          </button>
          <button
            type="button"
            autoFocus={autoFocusClose}
            onClick={onCollapse}
            aria-label={mobile ? '关闭筛选栏' : '收起筛选栏'}
            title={mobile ? '关闭筛选栏' : '收起筛选栏'}
            className="flex size-7 items-center justify-center rounded-[2px] text-muted transition-colors hover:bg-ink/5 hover:text-ink"
          >
            <PanelLeftClose
              aria-hidden="true"
              strokeWidth={1.7}
              className="size-[15px]"
            />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-1">
        {filterCount > 0 && (
          <div className="pb-3">
            <FilterChips filters={filters} onChange={onChange} />
          </div>
        )}

        <Section
          title="保存的视图"
          aside={savedViews.length > 0 ? `${savedViews.length} 个` : undefined}
        >
          {savedViews.length > 0 && (
            <div className="mb-2 space-y-0.5" role="list" aria-label="已保存的筛选视图">
              {savedViews.map(view => (
                <div
                  key={view.id}
                  role="listitem"
                  className="group flex items-center gap-1 rounded-[2px] transition-colors hover:bg-ink/5"
                >
                  <button
                    type="button"
                    onClick={() => onApplyView?.(view)}
                    title={`应用视图：${view.name}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-[5px] text-left text-[10.5px] text-ink-2 transition-colors hover:text-ink"
                  >
                    <span className="min-w-0 flex-1 truncate">{view.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteView?.(view.id)}
                    aria-label={`删除视图 ${view.name}`}
                    title="删除视图"
                    className="flex size-6 flex-none items-center justify-center rounded-[2px] text-muted/60 transition-colors hover:bg-tea/10 hover:text-tea"
                  >
                    <X aria-hidden="true" strokeWidth={1.9} className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {savingView ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  value={viewName}
                  onChange={event => {
                    setViewName(event.target.value)
                    setViewError(null)
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      submitView()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      setSavingView(false)
                      setViewError(null)
                    }
                  }}
                  placeholder="视图名称"
                  aria-label="视图名称"
                  maxLength={40}
                  className="h-7 min-w-0 flex-1 rounded-[2px] border border-line bg-paper px-2 text-[10.5px] text-ink outline-none placeholder:text-muted/60 focus:border-tea"
                />
                <button
                  type="button"
                  onClick={submitView}
                  className="h-7 flex-none rounded-[2px] bg-tea px-2 text-[9.5px] font-medium text-paper-2 transition-colors hover:bg-tea-hi"
                >
                  保存
                </button>
              </div>
              {viewError && (
                <p role="alert" className="px-0.5 text-[9.5px] text-tea">
                  {viewError}
                </p>
              )}
            </div>
          ) : (
            <button
              type="button"
              disabled={!onSaveView}
              onClick={() => {
                setSavingView(true)
                setViewError(null)
              }}
              className="flex h-7 items-center gap-1 rounded-[2px] border border-dashed border-line-2 px-2 text-[9.5px] text-muted transition-colors hover:border-tea/50 hover:text-tea disabled:opacity-40"
            >
              <Plus aria-hidden="true" strokeWidth={1.8} className="size-3" />
              保存当前筛选与排序
            </button>
          )}
        </Section>

        <Section
          title="标签"
          action={
            onManageTags ? (
              <button
                type="button"
                onClick={onManageTags}
                className="flex items-center gap-1 text-[9px] text-muted transition-colors hover:text-tea"
              >
                <Settings2 aria-hidden="true" strokeWidth={1.7} className="size-3" />
                管理
              </button>
            ) : undefined
          }
        >
          {allTags.length > 20 && (
            <SearchField
              value={tagSearch}
              onChange={setTagSearch}
              label="搜索标签"
              placeholder="搜索标签"
            />
          )}

          <div
            className="max-h-[300px] overflow-y-auto pr-1"
            role="group"
            aria-label="标签列表"
          >
            {filters.tags.map(tag => (
              <OptionRow
                key={`selected:${normalize(tag)}`}
                label={tag}
                count={recordCount(counts.tags, tag)}
                checked
                color={colorFor(tag)}
                onToggle={() => toggleTag(tag)}
              />
            ))}

            {visibleTags.names.map(tag => (
              <OptionRow
                key={tag}
                label={tag}
                count={recordCount(counts.tags, tag)}
                checked={false}
                color={colorFor(tag)}
                onToggle={() => toggleTag(tag)}
              />
            ))}
          </div>

          {allTags.length === 0 && filters.tags.length === 0 && (
            <p className="px-1 py-1 text-[10px] text-muted/70">还没有标签</p>
          )}
          {tagSearch.trim().length > 0 && visibleTags.total === 0 && (
            <p className="px-1 py-1 text-[10px] text-muted/70">没有匹配的标签</p>
          )}

          <OptionRow
            label="无标签"
            count={counts.untagged}
            checked={filters.includeUntagged}
            onToggle={() =>
              onChange({ ...filters, includeUntagged: !filters.includeUntagged })
            }
          />

          {tagSearch.trim().length === 0 && availableTags.length > 12 && (
            <button
              type="button"
              onClick={() => setShowAllTags(value => !value)}
              className="mt-1 flex items-center gap-1 px-1 py-0.5 text-[9.5px] text-muted transition-colors hover:text-tea"
            >
              {showAllTags ? (
                <ChevronUp aria-hidden="true" strokeWidth={1.8} className="size-3" />
              ) : (
                <ChevronDown aria-hidden="true" strokeWidth={1.8} className="size-3" />
              )}
              {showAllTags
                ? '收起标签'
                : `显示全部 ${availableTags.length}`}
            </button>
          )}
        </Section>

        <Section title="年份">
          <div className="mb-2 flex flex-wrap gap-1">
            <button
              type="button"
              aria-pressed={allYearsActive}
              onClick={selectAllYears}
              className={cn(
                'flex h-6 items-center gap-1 rounded-[2px] border px-1.5 text-[9.5px] transition-colors',
                allYearsActive
                  ? 'border-tea bg-tea text-paper-2'
                  : 'border-line bg-paper text-ink-2 hover:border-line-2 hover:bg-paper-3/60'
              )}
            >
              全部
              <span className="font-mono text-[8px] tabular-nums opacity-70">
                {visibleCount}
              </span>
            </button>
            {DECADES.map(decade => {
              const active =
                filters.yearMin === decade.min &&
                filters.yearMax === decade.max
              const count =
                decade.key === 'earlier'
                  ? yearCounts.earlier
                  : yearCounts[decade.key]
              return (
                <button
                  key={decade.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectDecade(decade)}
                  className={cn(
                    'flex h-6 items-center gap-1 rounded-[2px] border px-1.5 text-[9.5px] transition-colors',
                    active
                      ? 'border-tea bg-tea text-paper-2'
                      : 'border-line bg-paper text-ink-2 hover:border-line-2 hover:bg-paper-3/60'
                  )}
                >
                  {decade.label}
                  <span className="font-mono text-[8px] tabular-nums opacity-70">
                    {count}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <YearInput
              value={filters.yearMin}
              label="最早年份"
              placeholder="起"
              onCommit={value => onChange({ ...filters, yearMin: value })}
            />
            <span aria-hidden="true" className="text-[10px] text-muted">
              –
            </span>
            <YearInput
              value={filters.yearMax}
              label="最晚年份"
              placeholder="止"
              onCommit={value => onChange({ ...filters, yearMax: value })}
            />
          </div>

          <OptionRow
            label="年份未知"
            count={yearCounts.unknown}
            checked={filters.includeUnknownYear}
            onToggle={() =>
              onChange({
                ...filters,
                includeUnknownYear: !filters.includeUnknownYear
              })
            }
          />
        </Section>

        <Section title="阅读状态">
          {READING_OPTIONS.map(option => (
            <OptionRow
              key={option.value}
              label={option.label}
              count={counts.reading[option.value]}
              checked={filters.reading.includes(option.value)}
              onToggle={() =>
                onChange({
                  ...filters,
                  reading: toggleList(filters.reading, option.value)
                })
              }
            />
          ))}
          <OptionRow
            label="有新卷"
            count={counts.newOnly}
            checked={filters.newOnly}
            onToggle={() => onChange({ ...filters, newOnly: !filters.newOnly })}
          />
        </Section>

        <Section title="格式">
          {formatOptions.map(option => (
            <OptionRow
              key={option.value}
              label={option.label}
              count={counts.formats[option.value]}
              checked={filters.formats.includes(option.value)}
              onToggle={() =>
                onChange({
                  ...filters,
                  formats: toggleList(filters.formats, option.value)
                })
              }
            />
          ))}
        </Section>

        <Section
          title="作者"
          aside={allAuthors.length > 0 ? `${allAuthors.length} 位` : undefined}
        >
          {allAuthors.length > 0 && (
            <SearchField
              value={authorSearch}
              onChange={setAuthorSearch}
              label="搜索作者"
              placeholder="搜索作者"
            />
          )}

          <div
            className="max-h-[150px] overflow-y-auto"
            role="group"
            aria-label="作者列表"
          >
            {filters.authors.map(author => (
              <OptionRow
                key={`selected:${normalize(author)}`}
                label={author}
                count={recordCount(counts.authors, author)}
                checked
                onToggle={() => toggleAuthor(author)}
              />
            ))}
            {visibleAuthors.map(author => (
              <OptionRow
                key={author}
                label={author}
                count={recordCount(counts.authors, author)}
                checked={false}
                onToggle={() => toggleAuthor(author)}
              />
            ))}
            {allAuthors.length === 0 && filters.authors.length === 0 && (
              <p className="px-1 py-1 text-[10px] text-muted/70">还没有作者</p>
            )}
            {authorSearch.trim().length > 0 && visibleAuthors.length === 0 && (
              <p className="px-1 py-1 text-[10px] text-muted/70">没有匹配的作者</p>
            )}
          </div>

          <OptionRow
            label="作者未知"
            count={counts.unknownAuthor}
            checked={filters.includeUnknownAuthor}
            onToggle={() =>
              onChange({
                ...filters,
                includeUnknownAuthor: !filters.includeUnknownAuthor
              })
            }
          />
        </Section>

        <Section title="系列状态">
          {STATUS_OPTIONS.map(option => (
            <OptionRow
              key={option.value}
              label={option.label}
              count={counts.statuses[option.value]}
              checked={filters.statuses.includes(option.value)}
              onToggle={() =>
                onChange({
                  ...filters,
                  statuses: toggleList(filters.statuses, option.value)
                })
              }
            />
          ))}
        </Section>
      </div>
    </aside>
  )
}
