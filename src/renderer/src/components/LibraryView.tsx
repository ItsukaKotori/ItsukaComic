import { useEffect, useMemo, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Grid2X2,
  History,
  Plus,
  RefreshCw,
  Search,
  Settings
} from 'lucide-react'
import type { ComicSummary, RelinkFailureReason, SeriesSummary } from '@shared/types'
import {
  seriesDisplayAuthor,
  seriesDisplayTitle,
  volumeDisplayTitle
} from '@shared/comicMeta'
import {
  formatRelative,
  getSeriesCounts,
  getShelfView,
  seriesReadCount,
  type ContinueTarget,
  type SeriesShelfFilter,
  type SeriesSortKey
} from '@shared/seriesView'
import { api } from '../api'
import { useImageFallback } from '../lib/useImageFallback'
import { cn } from '../lib/cn'
import { BrandMark } from './BrandMark'
import { CatStamp } from './CatStamp'
import { SeriesCard } from './SeriesCard'
import { SeriesVolumesDialog } from './SeriesVolumesDialog'
import { Button } from './ui/Button'

const FILTERS: { key: SeriesShelfFilter; label: string; icon: typeof Grid2X2 }[] = [
  { key: 'all', label: '书架', icon: Grid2X2 },
  { key: 'reading', label: '在读', icon: Bookmark },
  { key: 'finished', label: '读完', icon: CheckCircle2 }
]

const SORT_OPTIONS: { key: SeriesSortKey; label: string }[] = [
  { key: 'lastRead', label: '最近阅读' },
  { key: 'addedAt', label: '添加时间' },
  { key: 'title', label: '标题' }
]

const RELINK_MESSAGES: Record<RelinkFailureReason, string> = {
  canceled: '',
  'no-images': '所选位置没有可读页面。',
  duplicate: '这个文件夹已经在书架里了。',
  'not-missing': '这一卷已经恢复，无需重新定位。',
  'not-found': '找不到这一卷的记录。'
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
  ariaExpanded
}: {
  active?: boolean
  label: string
  icon: typeof Grid2X2
  onClick(): void
  ariaLabel?: string
  id?: string
  ariaHasPopup?: 'dialog' | 'menu'
  ariaExpanded?: boolean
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
      <Icon aria-hidden="true" strokeWidth={1.6} className="size-[19px]" />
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
  onSettings(): void
  onRecentArchives(): void
  onOpenVolume(volumePath: string, returnFocus?: HTMLElement): void
  onEditSeries(series: SeriesSummary): void
  onRemoveVolume(volume: ComicSummary): void
  onRelinkVolume?(volumePath: string): Promise<void> | void
}) {
  const {
    series,
    loading,
    settingsOpen,
    onSettings,
    onRecentArchives,
    onOpenVolume,
    onEditSeries,
    onRemoveVolume,
    onRelinkVolume
  } = props
  const [filter, setFilter] = useState<SeriesShelfFilter>('all')
  const [sort, setSort] = useState<SeriesSortKey>('lastRead')
  const [search, setSearch] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [picker, setPicker] = useState<{
    seriesPath: string
    anchorEl: HTMLElement
    triggerEl: HTMLElement
  } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const counts = useMemo(() => getSeriesCounts(series), [series])
  const totalVolumes = useMemo(
    () => series.reduce((sum, item) => sum + item.volumes.length, 0),
    [series]
  )
  const { current, target, bandVisible, visible, visibleCount } = useMemo(
    () => getShelfView(series, { filter, query: search, sort }),
    [series, filter, search, sort]
  )
  const pickerSeries = picker
    ? series.find(item => item.seriesPath === picker.seriesPath) ?? null
    : null
  const hasAny = series.length > 0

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

  function changeFilter(next: SeriesShelfFilter): void {
    setFilter(next)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  async function relink(volumePath: string): Promise<void> {
    const result = await api.relinkComic(volumePath)
    if (result.ok || result.reason === 'canceled') return
    setNotice(RELINK_MESSAGES[result.reason])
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

  const shelfTitle = filter === 'reading' ? '在读' : filter === 'finished' ? '读完' : '书架'
  const shelfMeta = loading
    ? '正在整理书架…'
    : !hasAny
      ? '还没有系列'
      : filter === 'reading'
        ? `${counts.reading} 个系列在读 · 回到上次那卷`
        : filter === 'finished'
          ? `${counts.finished} 个系列已读完`
          : `${counts.total} 个系列 · ${totalVolumes} 卷 · ${counts.reading} 个在读`
  const sectionTitle =
    filter === 'reading' ? '正在读' : filter === 'finished' ? '已读完' : '全部系列'

  return (
    <div className="flex h-full animate-enter overflow-hidden bg-paper">
      <aside className="app-drag flex w-[84px] flex-none flex-col items-center bg-ink pb-[22px] pt-[54px] text-paper/60">
        <BrandMark />

        <nav aria-label="书架筛选" className="my-auto flex w-full flex-col items-center gap-[5px]">
          {FILTERS.map(item => (
            <RailButton
              key={item.key}
              active={filter === item.key}
              label={item.label}
              icon={item.icon}
              onClick={() => changeFilter(item.key)}
            />
          ))}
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
            ariaLabel="打开书架设置"
            ariaHasPopup="dialog"
            ariaExpanded={settingsOpen}
          />
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col paper-grain">
        <header className="app-drag flex flex-none items-end justify-between gap-6 px-12 pb-[18px] pt-[34px]">
          <div className="min-w-0">
            <h1 className="font-display text-[42px] font-semibold leading-none tracking-[.03em] text-ink">
              {shelfTitle}
            </h1>
            <p className="mt-2 text-[11.5px] text-muted">{shelfMeta}</p>
          </div>

          {hasAny && !loading && (
            <div className="app-no-drag flex items-center gap-[15px] pb-1">
              <label className="flex h-9 w-[222px] items-center gap-2 border-b border-line-2 text-muted transition-colors focus-within:border-tea">
                <Search aria-hidden="true" strokeWidth={1.7} className="size-3.5 flex-none" />
                <input
                  ref={searchRef}
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      setSearch('')
                      event.currentTarget.blur()
                    }
                  }}
                  placeholder="搜索系列或作者"
                  aria-label="搜索系列或作者"
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-muted"
                />
                <kbd className="flex-none rounded-[2px] border border-line px-1 py-0.5 font-mono text-[9px] leading-none text-muted">
                  ⌘F
                </kbd>
              </label>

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

        <div ref={scrollRef} className="library-scroll flex-1 overflow-y-auto px-12 pb-10 pt-2.5">
          {bandVisible && current && target && (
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
              <span className="text-[11px] text-muted">{visibleCount} 个系列</span>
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
          ) : visibleCount === 0 ? (
            <div className="flex min-h-[240px] items-center justify-center font-display text-[14px] tracking-[.06em] text-muted">
              没有匹配的系列。
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-[26px] gap-y-[32px] pt-[22px]">
              {visible.map(item => (
                <SeriesCard
                  key={item.seriesPath}
                  series={item}
                  onOpenVolume={onOpenVolume}
                  onEdit={() => onEditSeries(item)}
                  onOpenVolumes={(anchor, trigger) =>
                    setPicker({
                      seriesPath: item.seriesPath,
                      anchorEl: anchor,
                      triggerEl: trigger
                    })
                  }
                />
              ))}
            </div>
          )}
        </div>

        <SeriesVolumesDialog
          series={pickerSeries}
          open={pickerSeries !== null}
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
            const volume = pickerSeries?.volumes.find(item => item.folderPath === volumePath)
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
  )
}
