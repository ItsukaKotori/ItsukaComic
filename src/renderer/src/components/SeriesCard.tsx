import { useRef, type MouseEvent, type ReactNode } from 'react'
import { ArrowRight, BookOpen, ChevronDown, Pencil } from 'lucide-react'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import {
  continueTarget,
  seriesHasIssue,
  seriesHasMissing,
  seriesIsFinished,
  seriesIsMissing,
  seriesReadCount,
  isNewVolume,
  newVolumeCount
} from '@shared/seriesView'
import { NewBadge } from './NewBadge'
import {
  seriesDisplayAuthor,
  seriesDisplayTitle,
  seriesKindLabel,
  volumeDisplayTitle,
  volumeFolderName
} from '@shared/comicMeta'
import { useImageFallback } from '../lib/useImageFallback'
import { cn } from '../lib/cn'

const STACK_POSITIONS = [
  { left: 0, top: 0, rotate: 0, zIndex: 30 },
  { left: 12, top: 5, rotate: 1.8, zIndex: 20 },
  { left: 24, top: 11, rotate: 3.6, zIndex: 10 }
]

function SeriesCover({
  volume,
  position,
  className
}: {
  volume: ComicSummary
  position: (typeof STACK_POSITIONS)[number]
  className?: string
}) {
  const cover = useImageFallback(volume.coverPath, { width: 480 })

  return (
    <span
      className={cn(
        'absolute h-[200px] w-[150px] overflow-hidden rounded-cover border border-line-2 bg-paper-3 shadow-cover',
        className
      )}
      style={{
        left: position.left,
        top: position.top,
        zIndex: position.zIndex,
        transform: `rotate(${position.rotate}deg)`
      }}
    >
      {cover.src && !cover.failed ? (
        <img
          src={cover.src}
          alt={`${volume.title}封面`}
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
    </span>
  )
}

export function SeriesCard({
  series,
  onOpenVolume,
  onEdit,
  onOpenVolumes,
  onRelinkSeries
}: {
  series: SeriesSummary
  onOpenVolume(volumePath: string): void
  onEdit?(): void
  onOpenVolumes?(anchor: HTMLElement, trigger: HTMLElement): void
  onRelinkSeries?(): void
}) {
  const stackRef = useRef<HTMLDivElement>(null)
  const target = continueTarget(series)
  const finished = seriesIsFinished(series)
  const missing = seriesIsMissing(series)
  const someMissing = seriesHasMissing(series)
  const someIssue = seriesHasIssue(series)
  const read = seriesReadCount(series)
  const newCount = newVolumeCount(series)
  const total = series.volumes.length
  const title = seriesDisplayTitle(series)
  const author = seriesDisplayAuthor(series)
  const percent = target ? Math.round(target.volume.progress * 100) : 0
  const targetLabel = target ? volumeDisplayTitle(target.volume, target.index, title) : ''
  const stack = series.volumes.slice(0, 3)

  let primaryLabel = missing ? '全部卷已丢失' : '暂无可用卷'
  if (target) {
    if (finished) primaryLabel = `重读 · ${targetLabel}`
    else if (target.volume.progress > 0) primaryLabel = `接着看 · ${targetLabel}`
    else if (read > 0) primaryLabel = `继续 · ${targetLabel}`
    else primaryLabel = `开始阅读 · ${targetLabel}`
  }

  const meta = missing
    ? '全部卷已丢失'
    : finished
      ? `${total} 卷 · 已读完`
      : `${total} 卷 · ${read > 0 ? `已读 ${read} 卷` : '未读'}${
          target && target.volume.progress > 0
            ? ` · ${targetLabel} ${percent}%`
            : ''
        }${someMissing ? ' · 部分缺失' : ''}${someIssue ? ' · 部分无法打开' : ''}`
  const subtitle = author ? `${author} · ${meta}` : meta
  const kindLabel = seriesKindLabel(series)

  return (
    <div className="group flex min-w-0 flex-col items-center text-left">
      <div className="relative">
        <div
          ref={stackRef}
          className="relative h-[214px] w-[176px] transition-transform duration-200 group-hover:-translate-y-[3px]"
        >
          {[...stack].reverse().map(volume => {
            const position =
              STACK_POSITIONS[stack.indexOf(volume)] ?? STACK_POSITIONS[0]
            return (
              <SeriesCover
                key={volume.folderPath}
                volume={volume}
                position={position}
              />
            )
          })}
          {someMissing && (
            <span className="absolute right-3 top-3 z-40 rounded-stamp border border-line-2 bg-paper-2 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[.04em] text-muted">
              {missing ? '已丢失' : '部分缺失'}
            </span>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              aria-label={`编辑《${title}》的系列信息`}
              className="absolute left-2 top-2 z-40 flex size-7 items-center justify-center rounded-[3px] border border-line bg-paper-2/95 text-tea opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
            >
              <Pencil aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <button
        type="button"
        disabled={!target}
        onClick={() => target && onOpenVolume(target.volume.folderPath)}
        aria-label={
          target
            ? `打开《${title}》${volumeDisplayTitle(target.volume, target.index, title)}`
            : `《${title}》${missing ? '的卷已丢失' : '暂无可用卷'}`
        }
        className={cn(
          'mt-2.5 block w-full max-w-[230px] truncate text-center font-display text-[15px] font-semibold leading-snug tracking-[.03em] transition-colors',
          target
            ? 'text-ink hover:underline decoration-line-2 underline-offset-4'
            : 'cursor-default text-muted'
        )}
      >
        {title}
      </button>
      <div className="mt-1 h-[14px] max-w-[230px] truncate font-mono text-[9px] tracking-[.04em] text-muted/80">
        {target ? (
          <span title={target.volume.folderPath}>
            {volumeFolderName(target.volume.folderPath)}
          </span>
        ) : null}
      </div>
      <div className="mt-1 flex w-full max-w-[240px] items-center justify-center gap-1.5 text-[10.5px] text-muted">
        {newCount > 0 && <NewBadge count={newCount} />}
        {kindLabel && (
          <span className="flex-none rounded-[2px] border border-line px-1 py-0.5 font-mono text-[8px] leading-none tracking-[.06em]">
            {kindLabel}
          </span>
        )}
        <span className="truncate">{subtitle}</span>
      </div>

      <div
        className="mt-2 flex w-[132px] gap-[3px]"
        aria-hidden="true"
        title={`${read} / ${total} 卷已读完`}
      >
        {series.volumes.map(volume => (
          <span
            key={volume.folderPath}
            className={cn(
              'h-[3px] flex-1 overflow-hidden rounded-[1px]',
              volume.isMissing
                ? 'bg-line/60'
                : isNewVolume(series, volume)
                  ? 'bg-tea/30'
                  : 'bg-line'
            )}
          >
            {!volume.isMissing && (volume.isFinished || volume.progress > 0) && (
              <span
                className="block h-full bg-tea"
                style={{ width: `${volume.isFinished ? 100 : volume.progress * 100}%` }}
              />
            )}
          </span>
        ))}
      </div>

      <div className="mt-2.5 flex flex-col items-center gap-1.5">
        {missing && onRelinkSeries ? (
          <button
            type="button"
            onClick={onRelinkSeries}
            aria-label={`重新关联系列《${title}》`}
            className="flex h-8 items-center gap-1.5 rounded-button border border-tea px-3 text-[10.5px] font-medium text-tea transition-colors hover:bg-tea hover:text-paper-2"
          >
            重新关联系列
          </button>
        ) : (
          <button
            type="button"
            disabled={!target}
            onClick={() => target && onOpenVolume(target.volume.folderPath)}
            title={primaryLabel}
            className={cn(
              'flex h-8 max-w-[min(240px,100%)] min-w-0 items-center gap-1.5 rounded-button px-3 text-[10.5px] font-medium transition-colors',
              target
                ? 'bg-tea text-paper-2 hover:bg-tea-hi'
                : 'cursor-default bg-line text-muted'
            )}
          >
            <span className="min-w-0 truncate">{primaryLabel}</span>
            {target && (
              <ArrowRight
                aria-hidden="true"
                strokeWidth={1.9}
                className="size-3 flex-none"
              />
            )}
          </button>
        )}
        <VolumeActionRow
          label={someMissing ? '管理卷' : `全部 ${total} 卷`}
          reserved={!(total > 1 || someMissing) || !onOpenVolumes}
          onOpen={
            onOpenVolumes
              ? event =>
                  onOpenVolumes(
                    stackRef.current ?? event.currentTarget,
                    event.currentTarget
                  )
              : undefined
          }
        />
      </div>
    </div>
  )
}

/**
 * The action row is the same element in every card, including the invisible
 * reserve used by single-volume series. Virtualized rows stay uniform without
 * duplicating the real button's typography and padding in another component.
 */
function VolumeActionRow({
  label,
  reserved,
  onOpen
}: {
  label: string
  reserved: boolean
  onOpen?: (event: MouseEvent<HTMLButtonElement>) => void
}): ReactNode {
  return (
    <button
      type="button"
      disabled={reserved}
      aria-hidden={reserved || undefined}
      tabIndex={reserved ? -1 : undefined}
      onClick={reserved ? undefined : onOpen}
      className={cn(
        'flex items-center gap-1 px-1 py-0.5 text-[10px]',
        reserved ? 'invisible' : 'text-muted transition-colors hover:text-tea'
      )}
    >
      {label}
      <ChevronDown aria-hidden="true" strokeWidth={2} className="size-3" />
    </button>
  )
}
