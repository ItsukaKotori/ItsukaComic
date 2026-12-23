import { useCallback } from 'react'
import { VirtuosoGrid } from 'react-virtuoso'
import { BookOpen, Check, Info } from 'lucide-react'
import type { ComicSummary } from '@shared/types'
import {
  seriesDisplayTitle,
  volumeDisplayTitle,
  volumeFolderName
} from '@shared/comicMeta'
import type { FlatVolume } from '@shared/libraryFlat'
import { isNewVolume } from '@shared/seriesView'
import { useImageFallback } from '../lib/useImageFallback'
import { cn } from '../lib/cn'

const VIRTUALIZE_ABOVE = 200
const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-x-[22px] gap-y-[28px]'

function volumeStatus(volume: ComicSummary, series: FlatVolume['series']): string {
  if (volume.hiddenAt) return '已隐藏'
  if (volume.isMissing) return '已丢失'
  if (volume.issue) return '无法打开'
  if (volume.isFinished) return '已读完'
  if (volume.progress > 0) return `${Math.round(volume.progress * 100)}% · 在读`
  if (isNewVolume(series, volume)) return '新卷'
  return '未读'
}

function FlatVolumeCard(props: {
  item: FlatVolume
  selectMode: boolean
  selected: boolean
  onOpenVolume(volumePath: string): void
  onOpenInfo(volumePath: string): void
  onToggleSelect(volumePath: string): void
}) {
  const { item, selectMode, selected, onOpenVolume, onOpenInfo, onToggleSelect } = props
  const { series, volume, index } = item
  const cover = useImageFallback(volume.coverPath, { width: 480 })
  const seriesTitle = seriesDisplayTitle(series)
  const title = volumeDisplayTitle(volume, index, seriesTitle)
  const disabled = volume.isMissing || Boolean(volume.issue)
  const folderName = volumeFolderName(volume.folderPath)

  const open = useCallback(() => {
    if (selectMode) {
      onToggleSelect(volume.folderPath)
      return
    }
    if (!disabled) onOpenVolume(volume.folderPath)
  }, [disabled, onOpenVolume, onToggleSelect, selectMode, volume.folderPath])

  return (
    <div className="flex min-w-0 flex-col">
      <div className="relative">
      <button
        type="button"
        onClick={open}
        disabled={!selectMode && disabled}
        aria-label={
          selectMode
            ? `${selected ? '取消选择' : '选择'}《${seriesTitle}》${title}`
            : `打开《${seriesTitle}》${title}`
        }
        aria-pressed={selectMode ? selected : undefined}
        className={cn(
          'group relative aspect-[150/200] w-full overflow-hidden rounded-cover border border-line-2 bg-paper-3 shadow-cover transition-transform',
          disabled && !selectMode ? 'cursor-default opacity-55' : 'hover:-translate-y-[3px]',
          selected && 'ring-2 ring-tea ring-offset-2 ring-offset-paper'
        )}
      >
        {cover.src && !cover.failed ? (
          <img
            src={cover.src}
            alt={`${title}封面`}
            loading="lazy"
            draggable={false}
            onError={cover.onError}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-muted/50">
            <BookOpen aria-hidden="true" strokeWidth={1.3} className="size-8" />
          </span>
        )}
        {volume.isMissing && !selectMode && (
          <span className="absolute right-2 top-2 rounded-stamp border border-line-2 bg-paper-2 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[.04em] text-muted">
            已丢失
          </span>
        )}
        {volume.hiddenAt && !selectMode && (
          <span className="absolute left-2 top-2 rounded-stamp border border-paper/40 bg-ink/65 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[.04em] text-paper backdrop-blur">
            已隐藏
          </span>
        )}
        {selectMode && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute left-2 top-2 z-10 flex size-5 items-center justify-center rounded-[3px] border transition-colors',
              selected
                ? 'border-tea bg-tea text-paper-2'
                : 'border-paper/80 bg-ink/45 text-transparent backdrop-blur'
            )}
          >
            <Check strokeWidth={2.6} className="size-3" />
          </span>
        )}
      </button>
      {!selectMode && (
        <button
          type="button"
          onClick={() => onOpenInfo(volume.folderPath)}
          aria-label={`查看《${seriesTitle}》${title}的卷信息`}
          title="卷信息"
          className="absolute bottom-2 right-2 z-10 flex size-7 items-center justify-center rounded-full border border-paper/40 bg-ink/65 text-paper shadow-menu backdrop-blur transition-colors hover:bg-ink"
        >
          <Info aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
        </button>
      )}
      </div>

      <div className="mt-2 min-w-0">
        <button
          type="button"
          disabled={!selectMode && disabled}
          onClick={open}
          className={cn(
            'block w-full truncate text-center font-display text-[14px] font-semibold leading-snug tracking-[.03em] transition-colors',
            disabled && !selectMode
              ? 'cursor-default text-muted'
              : 'text-ink hover:underline decoration-line-2 underline-offset-4'
          )}
        >
          {title}
        </button>
        <div className="mt-0.5 truncate text-center text-[10px] text-muted">
          {seriesTitle}
        </div>
        <div className="mt-1 flex items-center justify-center gap-1.5 text-[9.5px] text-muted">
          <span
            className={cn(
              'flex-none whitespace-nowrap',
              isNewVolume(series, volume) && 'font-medium text-tea'
            )}
          >
            {volumeStatus(volume, series)}
          </span>
          {folderName && (
            <span
              className="min-w-0 truncate font-mono text-[8.5px] text-muted/75"
              title={volume.folderPath}
            >
              {folderName}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

export function FlatVolumeGrid(props: {
  items: FlatVolume[]
  scrollParent: HTMLElement | null
  selectMode?: boolean
  selected?: ReadonlySet<string>
  onOpenVolume(volumePath: string): void
  onOpenInfo(volumePath: string): void
  onToggleSelect?(volumePath: string): void
}) {
  const {
    items,
    scrollParent,
    selectMode = false,
    selected,
    onOpenVolume,
    onOpenInfo,
    onToggleSelect = () => undefined
  } = props

  if (items.length <= VIRTUALIZE_ABOVE) {
    return (
      <div className={`${GRID_CLASS} pt-[22px]`}>
        {items.map(item => (
          <FlatVolumeCard
            key={item.volume.folderPath}
            item={item}
            selectMode={selectMode}
            selected={selected?.has(item.volume.folderPath) ?? false}
            onOpenVolume={onOpenVolume}
            onOpenInfo={onOpenInfo}
            onToggleSelect={onToggleSelect}
          />
        ))}
      </div>
    )
  }

  if (!scrollParent) return <div className="pt-[22px]" aria-hidden="true" />

  return (
    <div className="pt-[22px]">
      <VirtuosoGrid
        data={items}
        customScrollParent={scrollParent}
        computeItemKey={(_, item) => item.volume.folderPath}
        itemContent={(_, item) => (
          <div className="flex flex-col">
            <FlatVolumeCard
              item={item}
              selectMode={selectMode}
              selected={selected?.has(item.volume.folderPath) ?? false}
              onOpenVolume={onOpenVolume}
              onOpenInfo={onOpenInfo}
              onToggleSelect={onToggleSelect}
            />
          </div>
        )}
        listClassName={GRID_CLASS}
        itemClassName="min-w-0"
        increaseViewportBy={{ top: 600, bottom: 900 }}
      />
    </div>
  )
}
