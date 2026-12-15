import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Grid2X2,
  History,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal
} from 'lucide-react'
import type {
  ComicSummary,
  RelinkFailureReason,
  SeriesRelinkFailure,
  SeriesRelinkResult,
  SeriesSummary
} from '@shared/types'
import {
  seriesDisplayAuthor,
  seriesDisplayTitle,
  volumeDisplayTitle
} from '@shared/comicMeta'
import {
  formatRelative,
  getSeriesCounts,
  seriesReadCount,
  type ContinueTarget
} from '@shared/seriesView'
import {
  countYears,
  filterCounts,
  getShelfView,
  type SeriesFilterState,
  type SeriesSortKey
} from '@shared/libraryFilters'
import { api } from '../api'
import { useImageFallback } from '../lib/useImageFallback'
import { cn } from '../lib/cn'
import { BrandMark } from './BrandMark'
import { CatStamp } from './CatStamp'
import { activeFilterCount } from './FilterChips'
import { allVolumes, flatFilterCounts, flattenVolumes } from '@shared/libraryFlat'
import {
  QUICK_VIEWS,
  activeQuickView,
  applyQuickView,
  type QuickViewKey
} from '@shared/quickView'
import { FilterSidebar } from './FilterSidebar'
import { FlatVolumeGrid } from './FlatVolumeGrid'
import { SeriesGrid } from './SeriesGrid'
import { SeriesVolumesDialog } from './SeriesVolumesDialog'
import { Button } from './ui/Button'

const FILTER_STORAGE_KEY = 'itsuka.library-filters'
const SIDEBAR_STORAGE_KEY = 'itsuka.library-filters-collapsed'
const VIEW_STORAGE_KEY = 'itsuka.library-view'

type LibraryViewMode = 'series' | 'flat'

function loadStoredViewMode(): LibraryViewMode {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'flat' ? 'flat' : 'series'
  } catch {
    return 'series'
  }
}

const READING_VALUES = ['unread', 'reading', 'finished'] as const
const FORMAT_VALUES = ['images', 'pdf', 'epub', 'mixed'] as const
const STATUS_VALUES = ['ongoing', 'completed', 'unknown'] as const
const YEAR_MIN = 1900
const YEAR_MAX = 2100

const SORT_OPTIONS: { key: SeriesSortKey; label: string }[] = [
  { key: 'lastRead', label: '最近阅读' },
  { key: 'addedAt', label: '添加时间' },
  { key: 'title', label: '标题' },
  { key: 'year', label: '年份（新→旧）' }
]

const RELINK_MESSAGES: Record<RelinkFailureReason, string> = {
  canceled: '',
  'no-images': '所选位置没有可读页面。',
  duplicate: '这个文件夹已经在书架里了。',
  'not-missing': '这一卷已经恢复，无需重新定位。',
  'not-found': '找不到这一卷的记录。'
}

const SERIES_RELINK_MESSAGES: Record<
  Exclude<SeriesRelinkFailure, 'canceled'>,
  string
> = {
  missing: '目标文件夹不可读。',
  'not-found': '找不到这个系列。',
  duplicate: '目标位置已经是另一个系列。',
  'no-matching-volumes': '新文件夹里没有匹配的卷。'
}

function emptyFilters(): SeriesFilterState {
  return {
    query: '',
    tags: [],
    yearMin: null,
    yearMax: null,
    includeUnknownYear: false,
    includeUntagged: false,
    reading: [],
    formats: [],
    authors: [],
    includeUnknownAuthor: false,
    statuses: [],
    newOnly: false
  }
}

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

function loadStoredFilters(): SeriesFilterState {
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY)
    if (!raw) return emptyFilters()
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return emptyFilters()
    const value = parsed as Record<string, unknown>
    return {
      query: typeof value.query === 'string' ? value.query : '',
      tags: uniqueStrings(value.tags),
      yearMin: storedYear(value.yearMin),
      yearMax: storedYear(value.yearMax),
      includeUnknownYear: value.includeUnknownYear === true,
      includeUntagged: value.includeUntagged === true,
      reading: enumList(value.reading, READING_VALUES),
      formats: enumList(value.formats, FORMAT_VALUES),
      authors: uniqueStrings(value.authors),
      includeUnknownAuthor: value.includeUnknownAuthor === true,
      statuses: enumList(value.statuses, STATUS_VALUES),
      newOnly: value.newOnly === true
    }
  } catch {
    return emptyFilters()
  }
}

function loadStoredCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function useNarrowLayout(): boolean {
  const [narrow, setNarrow] = useState(() =>
    window.matchMedia('(max-width: 1099px)').matches
  )

  useEffect(() => {
    const query = window.matchMedia('(max-width: 1099px)')
    const update = (event: MediaQueryListEvent): void => setNarrow(event.matches)
    setNarrow(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  return narrow
}

function ContinueCard({
  series,
  target,
  onOpen
}: {
  series: SeriesSummary
  target: ContinueTarget
  onOpen(): void
}) {
  const coverPath =
    target.volume.coverPath ??
    series.volumes.find(volume => volume.coverPath)?.coverPath ??
    null
  const cover = useImageFallback(coverPath, { width: 480 })

  const percent = Math.round(target.volume.progress * 100)
  const title = seriesDisplayTitle(series)
  const volume = volumeDisplayTitle(target.volume, target.index)
  const author = seriesDisplayAuthor(series)
  const flowEpub =
    target.volume.kind === 'epub' && target.volume.epubMode !== 'images'
  const positionMeta = flowEpub
    ? `已读 ${Math.round(target.volume.progress * 100)}%`
    : `第 ${target.volume.lastPageIndex + 1} / ${target.volume.pageCount} 页`
  const meta = `${positionMeta} · ${formatRelative(
    target.volume.lastReadAt
  )} · 系列进度 ${seriesReadCount(series)} / ${series.volumes.length} 卷`
  const detail = author ? `${author} · ${meta}` : meta

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`继续阅读《${title}》${volume}，${detail}`}
      className="group flex h-[132px] w-full items-center gap-[22px] overflow-hidden rounded-[2px] bg-ink px-6 text-left text-paper shadow-[inset_0_1px_0_rgba(245,238,226,.06)] transition-colors hover:bg-[#2A241C] active:translate-y-px"
    >
      <span className="h-[101px] w-[76px] flex-none overflow-hidden border border-paper/25 bg-reader">
        {cover.src && !cover.failed ? (
          <img
            src={cover.src}
            alt={`《${title}》${volume}封面`}
            loading="lazy"
            draggable={false}
            onError={cover.onError}
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-paper/35">
            <BookOpen aria-hidden="true" strokeWidth={1.3} className="size-7" />
          </span>
        )}
      </span>

      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[9.5px] tracking-[.2em] text-tea-soft">最近在读</span>
        <span className="mt-1 truncate font-display text-[25px] leading-tight tracking-[.07em]">
          {title} · {volume}
        </span>
        <span className="mt-1.5 truncate text-[10.5px] text-[#B7AA96]">{detail}</span>
        <span className="mt-2.5 block h-0.5 w-[170px] bg-paper/15">
          <span className="block h-full bg-tea-soft" style={{ width: `${percent}%` }} />
        </span>
      </span>

      <span className="flex h-9 flex-none items-center gap-2 rounded-button bg-tea px-3.5 text-[11.5px] font-medium text-paper-2 transition-colors group-hover:bg-tea-hi">
        接着看
        <ArrowRight aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
      </span>
    </button>
  )
}

function RailButton({
  active,
  label,
  icon: Icon,
  onClick,
  ariaLabel,
  id,
  ariaHasPopup,
  ariaExpanded,
  dot
}: {
  active?: boolean
  label: string
  icon: typeof Grid2X2
  onClick(): void
  ariaLabel?: string
  id?: string
  ariaHasPopup?: 'dialog' | 'menu'
  ariaExpanded?: boolean
  dot?: boolean
}) {
  return (
    <button
      type="button"
      id={id}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-label={ariaLabel ?? (active ? label : `筛选：${label}`)}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      className={cn(
        'app-no-drag relative flex w-[78px] flex-col items-center gap-1.5 py-2.5 text-[9.5px] tracking-[.12em] transition-colors focus-visible:outline-paper',
        active ? 'text-paper' : 'text-paper/40 hover:text-paper/80'
      )}
    >
      <span className="relative flex">
        <Icon aria-hidden="true" strokeWidth={1.6} className="size-[19px]" />
        {dot && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 size-1.5 rounded-full bg-tea-soft ring-2 ring-ink"
          />
        )}
      </span>
      <span>{label}</span>
      {active && (
        <span className="absolute right-[-3px] top-1/2 h-[30px] w-0.5 -translate-y-1/2 bg-tea-soft" />
      )}
    </button>
  )
}

export function LibraryView(props: {
  series: SeriesSummary[]
  loading: boolean
  settingsOpen: boolean
  hasUpdate?: boolean
  onSettings(): void
  onRecentArchives(): void
  onOpenInfo(volumePath: string): void
  onOpenVolume(volumePath: string, returnFocus?: HTMLElement): void
  onEditSeries(series: SeriesSummary): void
  onRemoveVolume(volume: ComicSummary): void
  onRelinkVolume?(volumePath: string): Promise<void> | void
  onRelinkSeries?(seriesPath: string): Promise<SeriesRelinkResult>
}) {
  const {
    series,
    loading,
    settingsOpen,
    hasUpdate = false,
    onSettings,
    onRecentArchives,
    onOpenInfo,
    onOpenVolume,
    onEditSeries,
    onRemoveVolume,
    onRelinkVolume,
    onRelinkSeries
  } = props
  const [filters, setFilters] = useState<SeriesFilterState>(loadStoredFilters)
  const [sort, setSort] = useState<SeriesSortKey>('lastRead')
  const [viewMode, setViewMode] = useState<LibraryViewMode>(loadStoredViewMode)
  const [collapsed, setCollapsed] = useState(loadStoredCollapsed)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [picker, setPicker] = useState<{
    seriesPath: string
    anchorEl: HTMLElement
    triggerEl: HTMLElement
  } | null>(null)
  const narrow = useNarrowLayout()
  const searchRef = useRef<HTMLInputElement>(null)
  const filterToggleRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const relinkSeriesPendingRef = useRef(false)
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const attachScroll = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    setScrollEl(node)
  }, [])

  const { current, target, bandVisible, visible, visibleCount } = useMemo(
    () => getShelfView(series, { filters, sort }),
    [series, filters, sort]
  )
  const flatItems = useMemo(
    () => (viewMode === 'flat' ? flattenVolumes(series, filters, sort) : []),
    [series, filters, sort, viewMode]
  )
  const allFlatItems = useMemo(
    () => (viewMode === 'flat' ? allVolumes(series) : []),
    [series, viewMode]
  )
  const resultCount = viewMode === 'flat' ? flatItems.length : visibleCount
  const counts = useMemo(
    () => (viewMode === 'flat' ? flatFilterCounts(flatItems) : filterCounts(visible)),
    [viewMode, flatItems, visible]
  )
  const allCounts = useMemo(
    () => (viewMode === 'flat' ? flatFilterCounts(allFlatItems) : filterCounts(series)),
    [viewMode, allFlatItems, series]
  )
  const yearCounts = useMemo(
    () =>
      countYears(
        viewMode === 'flat'
          ? flatItems.map(item => item.series.year)
          : visible.map(item => item.year)
      ),
    [viewMode, flatItems, visible]
  )
  const shelfCounts = useMemo(() => getSeriesCounts(series), [series])
  const totalVolumes = useMemo(
    () => series.reduce((sum, item) => sum + item.volumes.length, 0),
    [series]
  )
  const sidebarVisibleCount = viewMode === 'flat' ? flatItems.length : visibleCount
  const sidebarTotalCount = viewMode === 'flat' ? totalVolumes : shelfCounts.total
  const continueBandVisible =
    viewMode === 'flat'
      ? target !== null &&
        flatItems.some(item => item.volume.folderPath === target.volume.folderPath)
      : bandVisible
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, viewMode)
    } catch {
      // localStorage 不可用时只保留本次会话的展示方式
    }
  }, [viewMode])

  const filterCount = activeFilterCount(filters)
  const filtersActive = filterCount > 0 || filters.query.trim().length > 0
  const pickerSeries = picker
    ? series.find(item => item.seriesPath === picker.seriesPath) ?? null
    : null
  const hasAny = series.length > 0
  const sidebarOpen = narrow ? drawerOpen : !collapsed

  useEffect(() => {
    try {
      localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(filters))
    } catch {
      // localStorage may be unavailable; the session state still works
    }
  }, [filters])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      // localStorage may be unavailable; the session state still works
    }
  }, [collapsed])

  useEffect(() => {
    if (!narrow) setDrawerOpen(false)
  }, [narrow])

  useEffect(() => {
    if (!narrow || !drawerOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      setDrawerOpen(false)
      requestAnimationFrame(() => filterToggleRef.current?.focus())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, drawerOpen])

  useEffect(() => {
    if (!narrow || !drawerOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const sidebar = document.getElementById('library-filter-sidebar')
      if (!sidebar) return
      const focusables = sidebar.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !sidebar.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !sidebar.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, drawerOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        if (document.querySelector('[role="dialog"]')) return
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  function changeFilters(next: SeriesFilterState): void {
    setFilters(next)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function clearFilters(): void {
    setFilters(emptyFilters())
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function selectQuickView(key: QuickViewKey): void {
    const next = applyQuickView(key, filters, sort)
    setFilters(next.filters)
    setSort(next.sort)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function closeDrawer(): void {
    setDrawerOpen(false)
    requestAnimationFrame(() => filterToggleRef.current?.focus())
  }

  function closeSidebar(): void {
    if (narrow) {
      closeDrawer()
      return
    }
    setCollapsed(true)
    requestAnimationFrame(() => filterToggleRef.current?.focus())
  }

  function toggleSidebar(): void {
    if (narrow) {
      setDrawerOpen(open => !open)
      return
    }
    if (collapsed) {
      setCollapsed(false)
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLButtonElement>(
            '#library-filter-sidebar button[aria-label="收起筛选栏"]'
          )
          ?.focus()
      )
      return
    }
    setCollapsed(true)
    requestAnimationFrame(() => filterToggleRef.current?.focus())
  }

  async function relink(volumePath: string): Promise<void> {
    const result = await api.relinkComic(volumePath)
    if (result.ok || result.reason === 'canceled') return
    setNotice(RELINK_MESSAGES[result.reason])
  }

  async function relinkSeries(seriesPath: string): Promise<void> {
    if (relinkSeriesPendingRef.current) return
    relinkSeriesPendingRef.current = true
    try {
      const result = await (onRelinkSeries ?? api.relinkSeries)(seriesPath)
      if (result.ok) {
        setNotice(`已重新关联 ${result.movedVolumes} 卷`)
        return
      }
      if (result.reason === 'canceled') return
      setNotice(SERIES_RELINK_MESSAGES[result.reason])
    } catch {
      setNotice('重新关联失败，请重试。')
    } finally {
      relinkSeriesPendingRef.current = false
    }
  }

  async function refresh(): Promise<void> {
    if (refreshing) return
    setRefreshing(true)
    try {
      await api.refreshAll()
    } finally {
      window.setTimeout(() => setRefreshing(false), 550)
    }
  }

  const shelfMeta = loading
    ? '正在整理书架…'
    : !hasAny
      ? '还没有系列'
      : viewMode === 'flat'
        ? filtersActive
          ? `${flatItems.length} 卷 · 共 ${totalVolumes} 卷`
          : `${flatItems.length} 卷平铺展示`
        : filtersActive
          ? `${visibleCount} 个系列 · 共 ${shelfCounts.total} 个`
          : `${shelfCounts.total} 个系列 · ${totalVolumes} 卷 · ${shelfCounts.reading} 个在读`
  const sectionTitle = filtersActive
    ? '筛选结果'
    : viewMode === 'flat'
      ? '全部卷'
      : '全部系列'

  return (
    <div className="flex h-full animate-enter overflow-hidden bg-paper">
      <aside className="app-drag flex w-[84px] flex-none flex-col items-center bg-ink pb-[22px] pt-[54px] text-paper/60">
        <BrandMark />

        <nav
          aria-label="书架导航"
          className="my-auto flex w-full flex-col items-center gap-[5px]"
        >
          <RailButton
            active
            label="书架"
            icon={Grid2X2}
            onClick={() => scrollRef.current?.scrollTo({ top: 0 })}
          />
        </nav>

        <div className="flex w-full flex-col items-center gap-[5px] pb-2">
          <RailButton
            id="recent-archives-trigger"
            label="临时"
            icon={History}
            onClick={onRecentArchives}
            ariaLabel="最近临时打开"
            ariaHasPopup="dialog"
          />
        </div>

        <div className="flex w-full justify-center">
          <RailButton
            id="settings-trigger"
            label="设置"
            icon={Settings}
            onClick={onSettings}
            ariaLabel={hasUpdate ? '打开书架设置，有新版本' : '打开书架设置'}
            ariaHasPopup="dialog"
            ariaExpanded={settingsOpen}
            dot={hasUpdate}
          />
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1">
        {!narrow && !collapsed && (
          <FilterSidebar
            filters={filters}
            counts={counts}
            allCounts={allCounts}
            yearCounts={yearCounts}
            visibleCount={sidebarVisibleCount}
            totalCount={sidebarTotalCount}
            viewMode={viewMode}
            mobile={false}
            onChange={changeFilters}
            onClear={clearFilters}
            onCollapse={closeSidebar}
          />
        )}

        {narrow && drawerOpen && (
          <>
            <div
              className="fixed inset-0 z-30 animate-fade-in bg-ink/25 backdrop-blur-[1px]"
              onClick={closeDrawer}
              aria-hidden="true"
            />
            <FilterSidebar
              filters={filters}
              counts={counts}
              allCounts={allCounts}
              yearCounts={yearCounts}
              visibleCount={sidebarVisibleCount}
              totalCount={sidebarTotalCount}
              viewMode={viewMode}
              mobile
              autoFocusClose
              onChange={changeFilters}
              onClear={clearFilters}
              onCollapse={closeSidebar}
            />
          </>
        )}

        <div className="relative isolate z-0 flex min-w-0 flex-1 flex-col paper-grain">
          <header className="app-drag flex flex-none items-end justify-between gap-6 px-12 pb-[18px] pt-[34px]">
            <div className="min-w-0">
              <h1 className="font-display text-[42px] font-semibold leading-none tracking-[.03em] text-ink">
                书架
              </h1>
              <p className="mt-2 text-[11.5px] text-muted">{shelfMeta}</p>
            </div>

            {hasAny && !loading && (
              <div className="app-no-drag flex items-center gap-[15px] pb-1">
                {(narrow || collapsed) && (
                  <button
                    ref={filterToggleRef}
                    type="button"
                    onClick={toggleSidebar}
                    aria-label={sidebarOpen ? '收起筛选栏' : '展开筛选栏'}
                    aria-expanded={sidebarOpen}
                    aria-controls="library-filter-sidebar"
                    className={cn(
                      'app-no-drag flex h-9 items-center gap-1.5 rounded-[2px] px-2 text-[12px] transition-colors',
                      sidebarOpen
                        ? 'bg-ink/5 text-ink'
                        : 'text-ink-2 hover:bg-ink/5 hover:text-ink'
                    )}
                  >
                    <SlidersHorizontal
                      aria-hidden="true"
                      strokeWidth={1.7}
                      className="size-[17px] text-muted"
                    />
                    <span>筛选</span>
                    {filterCount > 0 && (
                      <span className="rounded-[2px] bg-tea px-1 py-0.5 font-mono text-[8.5px] leading-none text-paper-2">
                        {filterCount}
                      </span>
                    )}
                  </button>
                )}

                <label className="flex h-9 w-[222px] items-center gap-2 border-b border-line-2 text-muted transition-colors focus-within:border-tea">
                  <Search aria-hidden="true" strokeWidth={1.7} className="size-3.5 flex-none" />
                  <input
                    ref={searchRef}
                    value={filters.query}
                    onChange={event =>
                      setFilters(current => ({ ...current, query: event.target.value }))
                    }
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        setFilters(current => ({ ...current, query: '' }))
                        event.currentTarget.blur()
                      }
                    }}
                    placeholder="搜索系列、作者或标签"
                    aria-label="搜索系列、作者或标签"
                    autoComplete="off"
                    className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-muted"
                  />
                  <kbd className="flex-none rounded-[2px] border border-line px-1 py-0.5 font-mono text-[9px] leading-none text-muted">
                    ⌘F
                  </kbd>
                </label>

                <span
                  role="group"
                  aria-label="书架展示方式"
                  className="flex h-9 flex-none items-center rounded-[2px] border border-line-2 p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={viewMode === 'series'}
                    onClick={() => setViewMode('series')}
                    className={cn(
                      'h-full rounded-[1px] px-2 text-[9px] transition-colors',
                      viewMode === 'series'
                        ? 'bg-ink text-paper-2'
                        : 'text-muted hover:text-ink'
                    )}
                  >
                    系列
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === 'flat'}
                    onClick={() => setViewMode('flat')}
                    className={cn(
                      'h-full rounded-[1px] px-2 text-[9px] transition-colors',
                      viewMode === 'flat'
                        ? 'bg-ink text-paper-2'
                        : 'text-muted hover:text-ink'
                    )}
                  >
                    平铺
                  </button>
                </span>

                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="group flex h-9 items-center gap-1.5 bg-transparent px-0.5 text-[12.5px] text-ink-2 transition-colors hover:text-ink"
                    >
                      <span>{SORT_OPTIONS.find(item => item.key === sort)?.label}</span>
                      <ChevronDown
                        aria-hidden="true"
                        strokeWidth={1.8}
                        className="size-3 transition-transform duration-150 group-data-[state=open]:rotate-180"
                      />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      align="end"
                      sideOffset={6}
                      aria-label="排序方式"
                      className="z-50 w-[154px] rounded-[2px] border border-line bg-paper-2 p-[5px] shadow-menu data-[state=open]:animate-menu-in"
                    >
                      <DropdownMenu.RadioGroup
                        value={sort}
                        onValueChange={value => setSort(value as SeriesSortKey)}
                      >
                        {SORT_OPTIONS.map(item => (
                          <DropdownMenu.RadioItem
                            key={item.key}
                            value={item.key}
                            className="flex cursor-pointer items-center justify-between rounded-[2px] px-2.5 py-2 text-[12px] text-ink-2 outline-none transition-colors data-[highlighted]:bg-ink/5 data-[highlighted]:text-ink data-[highlighted]:outline data-[highlighted]:outline-1 data-[highlighted]:outline-tea/35 data-[state=checked]:text-tea"
                          >
                            {item.label}
                            <DropdownMenu.ItemIndicator>
                              <Check aria-hidden="true" strokeWidth={1.8} className="size-3" />
                            </DropdownMenu.ItemIndicator>
                          </DropdownMenu.RadioItem>
                        ))}
                      </DropdownMenu.RadioGroup>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>

                <Button
                  variant="icon"
                  onClick={() => void refresh()}
                  aria-label="重新扫描文件夹"
                  title="重新扫描"
                  aria-busy={refreshing}
                >
                  <RefreshCw
                    aria-hidden="true"
                    strokeWidth={1.6}
                    className={cn('size-[18px]', refreshing && 'animate-spin')}
                  />
                </Button>
              </div>
            )}
          </header>

          {hasAny && !loading && (
            <div
              role="group"
              aria-label="快捷视图"
              className="flex flex-wrap items-center gap-1.5 px-12 pb-2 pt-1"
            >
              {QUICK_VIEWS.map(view => {
                const active =
                  activeQuickView(filters, sort) === view.key &&
                  (view.key !== 'all' || !filtersActive)
                return (
                  <button
                    key={view.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectQuickView(view.key)}
                    className={cn(
                      'h-6 rounded-full border px-2.5 text-[10px] transition-colors',
                      active
                        ? 'border-tea bg-tea text-paper-2'
                        : 'border-line bg-paper text-ink-2 hover:border-line-2 hover:text-ink'
                    )}
                  >
                    {view.label}
                  </button>
                )
              })}
            </div>
          )}

          <div
            ref={attachScroll}
            className="library-scroll flex-1 overflow-y-auto px-12 pb-10 pt-2.5"
          >
            {continueBandVisible && current && target && (
              <ContinueCard
                series={current}
                target={target}
                onOpen={() => onOpenVolume(target.volume.folderPath)}
              />
            )}

            {hasAny && !loading && (
              <div className="mt-[34px] flex items-baseline justify-between gap-4 border-b border-line pb-3">
                <h2 className="font-display text-[19px] font-semibold tracking-[.05em] text-ink">
                  {sectionTitle}
                </h2>
                <span className="text-[11px] text-muted">
                  {viewMode === 'flat' ? `${flatItems.length} 卷` : `${visibleCount} 个系列`}
                </span>
              </div>
            )}

            {loading ? (
              <div className="flex min-h-full items-center justify-center">
                <span className="font-display text-[14px] tracking-[.08em] text-muted">
                  正在整理书架…
                </span>
              </div>
            ) : !hasAny ? (
              <div className="relative flex min-h-full items-center justify-center overflow-hidden">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute select-none font-display text-[280px] leading-none text-ink/[.045]"
                >
                  空
                </span>
                <div className="relative max-w-[410px] pb-5 text-center">
                  <CatStamp className="mx-auto" />
                  <h2 className="mt-4 font-display text-[30px] font-semibold tracking-[.1em] text-ink">
                    书架还是空的
                  </h2>
                  <p className="mx-auto mt-3 max-w-[350px] text-[12.5px] leading-[1.8] text-muted">
                    把系列文件夹交给它。一个系列就是一部作品，系列下的每个图片文件夹、单个 PDF 或单个 EPUB 都是一卷。
                  </p>
                  <Button variant="ink" className="mt-6" onClick={onSettings}>
                    <Plus aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
                    添加第一个系列文件夹
                  </Button>
                  <div className="mt-3.5 text-[10px] text-muted">
                    卷会按名称自然排序，之后可自定义顺序
                  </div>
                </div>
              </div>
            ) : resultCount === 0 ? (
              <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 text-center">
                <span className="font-display text-[22px] font-semibold tracking-[.06em] text-ink">
                  没有符合条件的{viewMode === 'flat' ? '卷' : '系列'}
                </span>
                <p className="text-[11.5px] leading-[1.7] text-muted">
                  试试减少筛选条件，或清空全部筛选。
                </p>
                <Button variant="ghost" onClick={clearFilters}>
                  清空筛选
                </Button>
              </div>
            ) : viewMode === 'flat' ? (
              <FlatVolumeGrid
                items={flatItems}
                scrollParent={scrollEl}
                onOpenVolume={path => onOpenVolume(path)}
                onOpenInfo={onOpenInfo}
              />
            ) : (
              <SeriesGrid
                series={visible}
                scrollParent={scrollEl}
                onOpenVolume={onOpenVolume}
                onEditSeries={onEditSeries}
                onOpenVolumes={(item, anchor, trigger) =>
                  setPicker({
                    seriesPath: item.seriesPath,
                    anchorEl: anchor,
                    triggerEl: trigger
                  })
                }
                onRelinkSeries={seriesPath => void relinkSeries(seriesPath)}
              />
            )}
          </div>

          <SeriesVolumesDialog
            series={pickerSeries}
            open={pickerSeries !== null}
            onOpenInfo={onOpenInfo}
            anchorEl={picker?.anchorEl ?? null}
            triggerEl={picker?.triggerEl ?? null}
            onClose={() => setPicker(null)}
            onOpenVolume={volumePath => {
              const trigger = picker?.triggerEl
              setPicker(null)
              onOpenVolume(volumePath, trigger ?? undefined)
            }}
            onRelinkVolume={volumePath => {
              void (onRelinkVolume ? onRelinkVolume(volumePath) : relink(volumePath))
            }}
            onRemoveVolume={volumePath => {
              const volume = pickerSeries?.volumes.find(
                item => item.folderPath === volumePath
              )
              setPicker(null)
              if (volume) onRemoveVolume(volume)
            }}
            onReordered={() => setNotice('卷顺序已保存')}
          />

          {notice && (
            <div
              role="status"
              className="absolute bottom-6 left-12 z-50 rounded-[3px] border border-line-2 bg-paper-2 px-4 py-2.5 text-[11px] text-ink shadow-menu"
            >
              {notice}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
