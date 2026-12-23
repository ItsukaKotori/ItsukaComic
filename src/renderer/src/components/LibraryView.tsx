import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  FileText,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tag as TagIcon,
  X
} from 'lucide-react'
import type {
  ComicSummary,
  RelinkFailureReason,
  SeriesRelinkFailure,
  SeriesRelinkResult,
  SeriesSummary,
  TagOverview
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
  seriesWithoutHiddenVolumes,
  type SeriesFilterState,
  type SeriesSortKey
} from '@shared/libraryFilters'
import {
  SAVED_VIEWS_STORAGE_KEY,
  normalizeFilterState,
  parseSavedViews,
  removeLibraryView,
  saveLibraryView,
  serializeSavedViews,
  type SavedLibraryView
} from '@shared/libraryViews'
import { api } from '../api'
import { useImageFallback } from '../lib/useImageFallback'
import { useMediaQuery } from '../lib/useMediaQuery'
import { cn } from '../lib/cn'
import { CatStamp } from './CatStamp'
import { activeFilterCount } from './FilterChips'
import { allVolumes, flatFilterCounts, flattenVolumes } from '@shared/libraryFlat'
import {
  QUICK_VIEWS,
  activeQuickView,
  applyQuickView,
  emptyFilters,
  type QuickViewKey
} from '@shared/quickView'
import { FilterSidebar } from './FilterSidebar'
import { BatchComicInfoDialog } from './BatchComicInfoDialog'
import { BatchTagDialog } from './BatchTagDialog'
import { FlatVolumeGrid } from './FlatVolumeGrid'
import { TagManagerDialog } from './TagManagerDialog'
import { SeriesGrid } from './SeriesGrid'
import { SeriesVolumesDialog } from './SeriesVolumesDialog'
import { PageHeader } from './PageHeader'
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

function loadStoredFilters(): SeriesFilterState {
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY)
    return raw ? normalizeFilterState(JSON.parse(raw)) : emptyFilters()
  } catch {
    return emptyFilters()
  }
}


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

function loadSavedViews(): SavedLibraryView[] {
  try {
    return parseSavedViews(localStorage.getItem(SAVED_VIEWS_STORAGE_KEY))
  } catch {
    return []
  }
}

function tagColorMap(tags: readonly TagOverview[]): Record<string, string> {
  const colors: Record<string, string> = {}
  for (const tag of tags) {
    if (tag.color) colors[tag.name.trim().replace(/\s+/g, ' ').toLowerCase()] = tag.color
  }
  return colors
}

function loadStoredCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'
  } catch {
    return false
  }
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
  const volume = volumeDisplayTitle(target.volume, target.index, title)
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

export function LibraryView(props: {
  series: SeriesSummary[]
  loading: boolean
  active?: boolean
  onSettings(): void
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
    active = true,
    onSettings,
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
  const [savedViews, setSavedViews] = useState<SavedLibraryView[]>(loadSavedViews)
  const [tagColors, setTagColors] = useState<Record<string, string>>({})
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set())
  const [batchTagMode, setBatchTagMode] = useState<'add' | 'remove' | null>(null)
  const [batchComicOpen, setBatchComicOpen] = useState(false)
  const [picker, setPicker] = useState<{
    seriesPath: string
    anchorEl: HTMLElement
    triggerEl: HTMLElement
  } | null>(null)
  const narrow = useMediaQuery('(max-width: 1099px)')
  const searchRef = useRef<HTMLInputElement>(null)
  const filterToggleRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const relinkSeriesPendingRef = useRef(false)
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const attachScroll = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    setScrollEl(node)
  }, [])

  const shelfSeries = useMemo(
    () => seriesWithoutHiddenVolumes(series, filters.includeHidden === true),
    [series, filters.includeHidden]
  )
  const { current, target, bandVisible, visible, visibleCount } = useMemo(
    () => getShelfView(shelfSeries, { filters, sort }),
    [shelfSeries, filters, sort]
  )
  const flatItems = useMemo(
    () => (viewMode === 'flat' ? flattenVolumes(series, filters, sort) : []),
    [series, filters, sort, viewMode]
  )
  const allFlatItems = useMemo(() => allVolumes(series), [series])
  const hiddenCount = useMemo(
    () => allFlatItems.filter(item => item.volume.hiddenAt).length,
    [allFlatItems]
  )
  const selectedFlatItems = useMemo(
    () => flatItems.filter(item => selectedPaths.has(item.volume.folderPath)),
    [flatItems, selectedPaths]
  )
  const selectedImagePaths = useMemo(
    () =>
      selectedFlatItems
        .filter(item => item.volume.kind === 'images')
        .map(item => item.volume.folderPath),
    [selectedFlatItems]
  )
  const resultCount = viewMode === 'flat' ? flatItems.length : visibleCount
  const counts = useMemo(
    () => (viewMode === 'flat' ? flatFilterCounts(flatItems) : filterCounts(visible)),
    [viewMode, flatItems, visible]
  )
  const allCounts = useMemo(
    () => (viewMode === 'flat' ? flatFilterCounts(allFlatItems) : filterCounts(shelfSeries)),
    [viewMode, allFlatItems, shelfSeries]
  )
  const batchTagSuggestions = useMemo(() => {
    if (batchTagMode === 'add') return Object.keys(allCounts.tags)
    const result: string[] = []
    const seen = new Set<string>()
    for (const item of selectedFlatItems) {
      for (const tag of item.series.tags) {
        const key = tag.trim().replace(/\s+/g, ' ').toLowerCase()
        if (!key || seen.has(key)) continue
        seen.add(key)
        result.push(tag.trim())
      }
    }
    return result
  }, [batchTagMode, allCounts.tags, selectedFlatItems])
  const yearCounts = useMemo(
    () =>
      countYears(
        viewMode === 'flat'
          ? flatItems.map(item => item.series.year)
          : visible.map(item => item.year)
      ),
    [viewMode, flatItems, visible]
  )
  const shelfCounts = useMemo(() => getSeriesCounts(shelfSeries), [shelfSeries])
  const totalVolumes = useMemo(
    () => series.reduce((sum, item) => sum + item.volumes.length, 0),
    [series]
  )
  const shelfTotalVolumes = useMemo(
    () => shelfSeries.reduce((sum, item) => sum + item.volumes.length, 0),
    [shelfSeries]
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
    ? shelfSeries.find(item => item.seriesPath === picker.seriesPath) ?? null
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
      localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, serializeSavedViews(savedViews))
    } catch {
      // localStorage may be unavailable; saved views stay in memory
    }
  }, [savedViews])

  useEffect(() => {
    let active = true
    void api
      .getTagOverview()
      .then(tags => {
        if (active) setTagColors(tagColorMap(tags))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [series])

  useEffect(() => {
    if (viewMode !== 'flat') {
      setSelectMode(false)
      setBatchTagMode(null)
      setBatchComicOpen(false)
    }
  }, [viewMode])

  useEffect(() => {
    if (selectedPaths.size === 0) return
    const available = new Set(flatItems.map(item => item.volume.folderPath))
    setSelectedPaths(current => {
      let changed = false
      const next = new Set<string>()
      for (const path of current) {
        if (available.has(path)) next.add(path)
        else changed = true
      }
      return changed ? next : current
    })
  }, [flatItems, selectedPaths])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      // localStorage may be unavailable; the session state still works
    }
  }, [collapsed])

  useEffect(() => {
    if (!narrow || !active) setDrawerOpen(false)
  }, [narrow, active])

  useEffect(() => {
    if (!narrow || !drawerOpen || !active) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      setDrawerOpen(false)
      requestAnimationFrame(() => filterToggleRef.current?.focus())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, drawerOpen, active])

  useEffect(() => {
    if (!narrow || !drawerOpen || !active) return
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
  }, [narrow, drawerOpen, active])

  useEffect(() => {
    if (!active) return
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
  }, [active])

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

  function handleSaveView(name: string): boolean {
    const trimmed = name.trim()
    if (!trimmed) return false
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setSavedViews(current =>
      saveLibraryView(current, trimmed, filters, sort, id, new Date().toISOString())
    )
    setNotice(`已保存视图「${trimmed}」`)
    return true
  }

  function applySavedView(view: SavedLibraryView): void {
    setFilters(normalizeFilterState(view.filters))
    setSort(view.sort)
    setNotice(`已应用视图「${view.name}」`)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function deleteSavedView(id: string): void {
    const target = savedViews.find(view => view.id === id)
    setSavedViews(current => removeLibraryView(current, id))
    if (target) setNotice(`已删除视图「${target.name}」`)
  }

  function toggleSelected(path: string): void {
    setSelectedPaths(current => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function exitSelectMode(): void {
    setSelectMode(false)
    setSelectedPaths(new Set())
    setBatchTagMode(null)
    setBatchComicOpen(false)
  }

  async function batchSetRead(read: boolean): Promise<void> {
    if (selectedPaths.size === 0) return
    try {
      const count = await api.batchSetRead([...selectedPaths], read)
      setNotice(`已标记 ${count} 卷为${read ? '已读' : '未读'}`)
      setSelectedPaths(new Set())
    } catch {
      setNotice('批量更新阅读状态失败，请重试。')
    }
  }

  async function batchSetHidden(hidden: boolean): Promise<void> {
    if (selectedPaths.size === 0) return
    try {
      const count = await api.batchSetHidden([...selectedPaths], hidden)
      setNotice(hidden ? `已隐藏 ${count} 卷` : `已恢复显示 ${count} 卷`)
      setSelectedPaths(new Set())
    } catch {
      setNotice('批量隐藏操作失败，请重试。')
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
          : `${shelfCounts.total} 个系列 · ${shelfTotalVolumes} 卷 · ${shelfCounts.reading} 个在读`
  const sectionTitle = filtersActive
    ? '筛选结果'
    : viewMode === 'flat'
      ? '全部卷'
      : '全部系列'

  return (
    <div className="relative flex h-full animate-enter overflow-hidden">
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
          savedViews={savedViews}
          tagColors={tagColors}
          onApplyView={applySavedView}
          onDeleteView={deleteSavedView}
          onSaveView={handleSaveView}
          onManageTags={() => setTagManagerOpen(true)}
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
            savedViews={savedViews}
            tagColors={tagColors}
            onApplyView={view => {
              applySavedView(view)
              closeDrawer()
            }}
            onDeleteView={deleteSavedView}
            onSaveView={handleSaveView}
            onManageTags={() => {
              setTagManagerOpen(true)
              closeDrawer()
            }}
            onChange={changeFilters}
            onClear={clearFilters}
            onCollapse={closeSidebar}
          />
        </>
      )}

      <div className="relative isolate z-0 flex min-w-0 flex-1 flex-col paper-grain">
        <PageHeader
          eyebrow="LIBRARY"
          title="书架"
          meta={shelfMeta}
          actions={
            hasAny && !loading ? (
              <>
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
              </>
            ) : undefined
          }
        />

        {hasAny && !loading && (
          <div className="flex flex-none flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line px-12 py-1.5">
            <div
              role="group"
              aria-label="快捷视图"
              className="flex flex-wrap items-center gap-x-5 gap-y-1"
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
                      'relative h-7 text-[11px] tracking-[.05em] transition-colors',
                      active ? 'text-ink' : 'text-muted hover:text-ink'
                    )}
                  >
                    {view.label}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 left-0 right-0 h-[2px] bg-tea"
                      />
                    )}
                  </button>
                )
              })}
            </div>

            <div className="flex items-center gap-3">
              {(hiddenCount > 0 || filters.includeHidden) && (
                <button
                  type="button"
                  aria-pressed={filters.includeHidden === true}
                  onClick={() => {
                    setFilters(current => ({
                      ...current,
                      includeHidden: !current.includeHidden
                    }))
                    scrollRef.current?.scrollTo({ top: 0 })
                  }}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-[2px] border px-2 text-[9.5px] transition-colors',
                    filters.includeHidden
                      ? 'border-tea bg-tea text-paper-2'
                      : 'border-line-2 text-muted hover:text-ink'
                  )}
                >
                  {filters.includeHidden ? (
                    <Eye aria-hidden="true" strokeWidth={1.7} className="size-3" />
                  ) : (
                    <EyeOff aria-hidden="true" strokeWidth={1.7} className="size-3" />
                  )}
                  {filters.includeHidden ? `已显示隐藏 (${hiddenCount})` : `显示已隐藏 (${hiddenCount})`}
                </button>
              )}

              {viewMode === 'flat' && flatItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (selectMode) exitSelectMode()
                    else setSelectMode(true)
                  }}
                  aria-pressed={selectMode}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-[2px] border px-2 text-[9.5px] transition-colors',
                    selectMode
                      ? 'border-ink bg-ink text-paper-2'
                      : 'border-line-2 text-muted hover:text-ink'
                  )}
                >
                  {selectMode ? (
                    <X aria-hidden="true" strokeWidth={1.8} className="size-3" />
                  ) : (
                    <Check aria-hidden="true" strokeWidth={1.9} className="size-3" />
                  )}
                  {selectMode ? '退出多选' : '批量管理'}
                </button>
              )}

              <span
                role="group"
                aria-label="书架展示方式"
                className="flex h-7 flex-none items-center rounded-[2px] border border-line-2 p-0.5"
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
                    className="group flex h-7 items-center gap-1.5 bg-transparent px-0.5 text-[11.5px] text-ink-2 transition-colors hover:text-ink"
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
            </div>
          </div>
        )}

        {viewMode === 'flat' && selectMode && hasAny && !loading && (
          <div
            role="region"
            aria-label="批量操作"
            className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-paper-2 px-12 py-2"
          >
            <span className="text-[10.5px] text-ink-2">
              已选 <strong className="font-mono text-tea">{selectedPaths.size}</strong> 卷
            </span>
            <button
              type="button"
              onClick={() => {
                if (selectedPaths.size === flatItems.length) {
                  setSelectedPaths(new Set())
                } else {
                  setSelectedPaths(new Set(flatItems.map(item => item.volume.folderPath)))
                }
              }}
              className="text-[10px] text-muted underline-offset-2 transition-colors hover:text-tea hover:underline"
            >
              {selectedPaths.size === flatItems.length && flatItems.length > 0
                ? '取消全选'
                : '全选当前'}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => void batchSetRead(true)}
                className="h-7 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                标记已读
              </button>
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => void batchSetRead(false)}
                className="h-7 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                标记未读
              </button>
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => setBatchTagMode('add')}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                <TagIcon aria-hidden="true" strokeWidth={1.7} className="size-3" />
                添加标签
              </button>
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => setBatchTagMode('remove')}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                <TagIcon aria-hidden="true" strokeWidth={1.7} className="size-3" />
                移除标签
              </button>
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => void batchSetHidden(true)}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                <EyeOff aria-hidden="true" strokeWidth={1.7} className="size-3" />
                隐藏
              </button>
              <button
                type="button"
                disabled={selectedPaths.size === 0}
                onClick={() => void batchSetHidden(false)}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                <Eye aria-hidden="true" strokeWidth={1.7} className="size-3" />
                恢复显示
              </button>
              <button
                type="button"
                disabled={selectedImagePaths.length === 0}
                title={
                  selectedImagePaths.length === 0
                    ? '只有图片卷可写入 ComicInfo.xml'
                    : `为 ${selectedImagePaths.length} 个图片卷写入`
                }
                onClick={() => setBatchComicOpen(true)}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-line-2 px-2.5 text-[9.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 disabled:opacity-40"
              >
                <FileText aria-hidden="true" strokeWidth={1.7} className="size-3" />
                写入 ComicInfo
              </button>
            </div>

            <button
              type="button"
              onClick={exitSelectMode}
              className="ml-auto text-[9.5px] text-muted transition-colors hover:text-tea"
            >
              结束多选
            </button>
          </div>
        )}

          <div
            ref={attachScroll}
            className="library-scroll flex-1 overflow-y-auto px-12 pb-10 pt-3"
          >
            {continueBandVisible && current && target && (
              <ContinueCard
                series={current}
                target={target}
                onOpen={() => onOpenVolume(target.volume.folderPath)}
              />
            )}

            {hasAny && !loading && (
              <div className="mt-7 flex items-baseline justify-between gap-4 border-b border-line pb-3">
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
                    新卷按 ComicInfo 卷号排序，之后可自定义顺序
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
                selectMode={selectMode}
                selected={selectedPaths}
                onToggleSelect={toggleSelected}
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

          {batchTagMode && selectedPaths.size > 0 && (
            <BatchTagDialog
              mode={batchTagMode}
              volumePaths={[...selectedPaths]}
              suggestions={batchTagSuggestions}
              onClose={() => setBatchTagMode(null)}
              onDone={message => {
                setNotice(message)
                setSelectedPaths(new Set())
              }}
            />
          )}

          {batchComicOpen && selectedImagePaths.length > 0 && (
            <BatchComicInfoDialog
              volumePaths={selectedImagePaths}
              onClose={() => setBatchComicOpen(false)}
              onDone={message => {
                setNotice(message)
                setSelectedPaths(new Set())
              }}
            />
          )}

          {tagManagerOpen && (
            <TagManagerDialog
              onClose={() => setTagManagerOpen(false)}
              onChanged={tags => setTagColors(tagColorMap(tags))}
            />
          )}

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
  )
}
