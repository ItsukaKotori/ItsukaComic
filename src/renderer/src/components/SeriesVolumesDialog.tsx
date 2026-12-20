import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Info,
  X
} from 'lucide-react'
import type { ComicSummary, SeriesSummary } from '@shared/types'
import {
  continueTarget,
  isNewVolume,
  seriesIsFinished,
  seriesReadCount
} from '@shared/seriesView'
import {
  issueDisplayLabel,
  seriesDisplayTitle,
  volumeDisplayTitle,
  volumeFolderName,
  volumeKindLabel
} from '@shared/comicMeta'
import { api } from '../api'
import { cn } from '../lib/cn'
import { useImageFallback } from '../lib/useImageFallback'
import { Coverflow } from './Coverflow'
import { NewBadge } from './NewBadge'

function volumeStatus(volume: ComicSummary): string {
  if (volume.issue) return '无法打开'
  if (volume.isMissing) return '已丢失'
  if (volume.isFinished) return '已读完'
  if (volume.progress > 0) return `${Math.round(volume.progress * 100)}% · 在读`
  return '未读'
}

function VolumeThumb({ volume, index, seriesTitle }: { volume: ComicSummary; index: number; seriesTitle?: string }) {
  const cover = useImageFallback(volume.coverPath, { width: 480 })

  return (
    <div className="h-[54px] w-[40px] flex-none overflow-hidden rounded-[3px] border border-line-2 bg-paper-3">
      {cover.src && !cover.failed ? (
        <img
          src={cover.src}
          alt={`${volumeDisplayTitle(volume, index, seriesTitle)}封面`}
          loading="lazy"
          draggable={false}
          onError={cover.onError}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-muted/50">
          <BookOpen aria-hidden="true" strokeWidth={1.3} className="size-4" />
        </div>
      )}
    </div>
  )
}

export function SeriesVolumesDialog({
  series,
  open,
  anchorEl,
  triggerEl,
  onClose,
  onOpenVolume,
  onOpenInfo,
  onRelinkVolume,
  onRemoveVolume,
  onReordered
}: {
  series: SeriesSummary | null
  open: boolean
  anchorEl: HTMLElement | null
  triggerEl?: HTMLElement | null
  onClose(): void
  onOpenVolume(volumePath: string): void
  onOpenInfo?(volumePath: string): void
  onRelinkVolume?(volumePath: string): void
  onRemoveVolume?(volumePath: string): void
  onReordered?(): void
}) {
  const modalRef = useRef<HTMLDivElement>(null)
  const initialIndex = series ? (continueTarget(series)?.index ?? 0) : 0
  const [selectedIndex, setSelectedIndex] = useState(initialIndex)
  const [reorderMode, setReorderMode] = useState(false)
  const [ordered, setOrdered] = useState<ComicSummary[]>([])
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [savingOrder, setSavingOrder] = useState(false)
  const [orderError, setOrderError] = useState<string | null>(null)

  useLayoutEffect(() => {
    if (series) setSelectedIndex(initialIndex)
    // reset only when switching series, not when progress metadata updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series?.seriesPath])

  useEffect(() => {
    setReorderMode(false)
    setOrderError(null)
  }, [series?.seriesPath])

  useEffect(() => {
    if (series && selectedIndex >= series.volumes.length) {
      setSelectedIndex(Math.max(0, series.volumes.length - 1))
    }
  }, [series, selectedIndex])

  useLayoutEffect(() => {
    if (!open || !series || !anchorEl || !modalRef.current) return
    const modal = modalRef.current
    const rect = modal.getBoundingClientRect()
    const anchor = anchorEl.getBoundingClientRect()
    const finalLeft = rect.left + rect.width / 2 - modal.offsetWidth / 2
    const finalTop = rect.top + rect.height / 2 - modal.offsetHeight / 2
    const originX = anchor.left + anchor.width / 2 - finalLeft
    const originY = anchor.top + anchor.height / 2 - finalTop
    modal.style.transformOrigin = `${originX}px ${originY}px`
  }, [open, series, anchorEl, reorderMode])

  if (!series || series.volumes.length === 0) return null

  const seriesTitle = seriesDisplayTitle(series)
  const selected = series.volumes[Math.min(selectedIndex, series.volumes.length - 1)]
  const target = continueTarget(series)
  const read = seriesReadCount(series)
  const finished = seriesIsFinished(series)
  const selectedLabel = volumeDisplayTitle(selected, selectedIndex, seriesTitle)
  const status = volumeStatus(selected)
  const isTarget = target?.index === selectedIndex
  let primaryLabel = `打开${selectedLabel}`
  if (selected.issue) {
    primaryLabel = '无法打开'
  } else if (selected.isMissing) {
    primaryLabel = '卷已丢失'
  } else if (isTarget) {
    if (finished) primaryLabel = `重读 · ${selectedLabel}`
    else if (selected.progress > 0) primaryLabel = `接着看 · ${selectedLabel}`
    else if (read > 0) primaryLabel = `继续 · ${selectedLabel}`
    else primaryLabel = `开始阅读 · ${selectedLabel}`
  }

  function handleOpen(): void {
    if (!selected || selected.isMissing || selected.issue) return
    onOpenVolume(selected.folderPath)
    onClose()
  }

  function startReorder(): void {
    if (!series) return
    setOrdered(series.volumes)
    setReorderMode(true)
    setOrderError(null)
  }

  function moveVolume(from: number, to: number): void {
    if (to < 0 || to >= ordered.length || from === to) return
    setOrdered(current => {
      const next = [...current]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  async function saveOrder(): Promise<void> {
    if (!series || savingOrder) return
    setSavingOrder(true)
    setOrderError(null)
    try {
      const ok = await api.reorderVolumes(
        series.seriesPath,
        ordered.map(volume => volume.folderPath)
      )
      if (!ok) {
        setOrderError('保存失败，请重试。')
        return
      }
      onReordered?.()
      onClose()
    } catch {
      setOrderError('保存失败，请重试。')
    } finally {
      setSavingOrder(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={value => { if (!value) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-ink/55 backdrop-blur-[2.5px] data-[state=open]:animate-fade-in" />
        <Dialog.Content
          onPointerDown={event => {
            if (event.target === event.currentTarget) onClose()
          }}
          onCloseAutoFocus={event => {
            if (triggerEl?.isConnected) {
              event.preventDefault()
              triggerEl.focus({ preventScroll: true })
            }
          }}
          className="fixed inset-0 z-40 flex items-center justify-center p-6 outline-none"
        >
          <div
            ref={modalRef}
            className="paper-grain relative w-[760px] max-w-full animate-modal-in rounded-[8px] border border-line-2 bg-paper-2 p-7 shadow-sheet"
          >
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭卷选择"
                title="关闭（Esc）"
                className="absolute right-3.5 top-3.5 flex size-8 items-center justify-center rounded-full border border-line bg-paper text-muted transition-colors hover:border-tea hover:text-tea"
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </button>
            </Dialog.Close>

            <div className="pr-10">
              <div className="font-mono text-[8.5px] tracking-[.16em] text-muted">
                系列 · {series.volumes.length} 卷
              </div>
              <Dialog.Title className="mt-1.5 font-display text-[26px] font-semibold leading-tight tracking-[.04em] text-ink">
                {seriesDisplayTitle(series)}
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-[11px] leading-5 text-muted">
                {reorderMode
                  ? `调整卷顺序 · 共 ${series.volumes.length} 卷`
                  : `已读 ${read} / ${series.volumes.length} 卷 · ${selectedLabel} ${status}`}
              </Dialog.Description>
              <div className="mt-2.5 flex w-[280px] gap-[3px]" aria-hidden="true">
                {series.volumes.map((volume, index) => (
                  <span
                    key={volume.folderPath}
                    className={cn(
                      'h-[3px] flex-1 overflow-hidden rounded-[1px]',
                      volume.isMissing ? 'bg-line/60' : 'bg-line',
                      !reorderMode &&
                        index === selectedIndex &&
                        'outline outline-1 outline-tea/35 outline-offset-1'
                    )}
                  >
                    {!volume.isMissing && (volume.isFinished || volume.progress > 0) && (
                      <span
                        className="block h-full bg-tea"
                        style={{
                          width: `${volume.isFinished ? 100 : volume.progress * 100}%`
                        }}
                      />
                    )}
                  </span>
                ))}
              </div>
            </div>

            {reorderMode ? (
              <>
                <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-line pt-2.5">
                  <span className="font-display text-[11.5px] font-semibold tracking-[.05em] text-ink-2">
                    调整卷顺序
                  </span>
                  <span className="text-[9.5px] text-muted">
                    拖动行或使用上下箭头
                  </span>
                </div>

                <div className="mt-2 max-h-[320px] overflow-y-auto rounded-[4px] border border-line">
                  {ordered.map((volume, index) => (
                    <div
                      key={volume.folderPath}
                      draggable
                      onDragStart={() => setDraggingIndex(index)}
                      onDragOver={event => event.preventDefault()}
                      onDrop={event => {
                        event.preventDefault()
                        if (draggingIndex !== null) moveVolume(draggingIndex, index)
                        setDraggingIndex(null)
                      }}
                      onDragEnd={() => setDraggingIndex(null)}
                      className={cn(
                        'flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0',
                        draggingIndex === index && 'opacity-55'
                      )}
                    >
                      <GripVertical
                        aria-hidden="true"
                        className="size-3.5 flex-none cursor-grab text-muted/60"
                      />
                      <VolumeThumb volume={volume} index={index} seriesTitle={seriesTitle} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-display text-[13px] font-semibold tracking-[.03em] text-ink">
                          {volumeDisplayTitle(volume, index, seriesTitle)}
                        </div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[9.5px] text-muted">
                          <span className="flex-none whitespace-nowrap">{volumeStatus(volume)}</span>
                          {isNewVolume(series, volume) && <NewBadge />}
                          {volumeFolderName(volume.folderPath) && (
                            <span
                              className="min-w-0 truncate font-mono text-[9px] text-muted/75"
                              title={volume.folderPath}
                            >
                              {volumeFolderName(volume.folderPath)}
                            </span>
                          )}
                        </div>
                      </div>
                      {onOpenInfo && (
                        <button
                          type="button"
                          aria-label={`查看${volumeDisplayTitle(volume, index, seriesTitle)}的卷信息`}
                          title="卷信息"
                          onClick={() => onOpenInfo(volume.folderPath)}
                          className="flex size-7 items-center justify-center rounded-[3px] border border-line text-muted transition-colors hover:border-tea hover:text-tea"
                        >
                          <Info aria-hidden="true" className="size-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`上移${volumeDisplayTitle(volume, index, seriesTitle)}`}
                        disabled={index === 0}
                        onClick={() => moveVolume(index, index - 1)}
                        className="flex size-7 items-center justify-center rounded-[3px] border border-line text-muted transition-colors hover:border-tea hover:text-tea disabled:cursor-default disabled:opacity-30"
                      >
                        <ChevronUp aria-hidden="true" className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`下移${volumeDisplayTitle(volume, index, seriesTitle)}`}
                        disabled={index === ordered.length - 1}
                        onClick={() => moveVolume(index, index + 1)}
                        className="flex size-7 items-center justify-center rounded-[3px] border border-line text-muted transition-colors hover:border-tea hover:text-tea disabled:cursor-default disabled:opacity-30"
                      >
                        <ChevronDown aria-hidden="true" className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="mt-3 flex items-center justify-between gap-4 border-t border-line pt-3.5">
                  <span className="text-[10px] leading-4 text-muted">
                    顺序会决定续读、上一卷 / 下一卷和封面堆叠，不改变卷标题。
                  </span>
                  <div className="flex flex-none items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setReorderMode(false)}
                      className="h-9 rounded-button px-3 text-[11px] text-muted transition-colors hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveOrder()}
                      disabled={savingOrder}
                      className="flex h-9 items-center rounded-button bg-tea px-4 text-[12px] font-medium text-paper-2 transition-colors hover:bg-tea-hi disabled:cursor-default disabled:opacity-60"
                    >
                      {savingOrder ? '保存中…' : '保存顺序'}
                    </button>
                  </div>
                </div>
                {orderError && <p className="mt-2 text-[10px] text-tea">{orderError}</p>}
              </>
            ) : (
              <>
                <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-line pt-2.5">
                  <span className="font-display text-[11.5px] font-semibold tracking-[.05em] text-ink-2">
                    全部 {series.volumes.length} 卷
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={startReorder}
                      className="text-[10px] text-tea transition-colors hover:text-tea-hi hover:underline underline-offset-2"
                    >
                      调整顺序
                    </button>
                    <span className="flex items-center gap-1.5 text-[9.5px] text-muted">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        aria-hidden="true"
                        className="size-3.5"
                      >
                        <path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4" />
                      </svg>
                      按住封面左右拖动
                    </span>
                  </div>
                </div>

                <Coverflow
                  key={`${series.seriesPath}:${series.volumes.length}`}
                  volumes={series.volumes}
                  initialIndex={initialIndex}
                  seriesTitle={seriesTitle}
                  onSelect={setSelectedIndex}
                  onOpen={index => {
                    const volume = series.volumes[index]
                    if (!volume || volume.isMissing || volume.issue) return
                    onOpenVolume(volume.folderPath)
                    onClose()
                  }}
                />

                <div className="mt-1 flex items-center justify-between gap-4 border-t border-line pt-3.5">
                  <div className="flex min-w-0 items-baseline gap-2.5">
                    <span className="flex-none whitespace-nowrap font-display text-[16px] font-semibold leading-tight tracking-[.04em] text-ink">
                      {selectedLabel}
                    </span>
                    <span className="flex-none whitespace-nowrap text-[11px] text-muted">
                      {selected.issue ? issueDisplayLabel(selected.issue) : status}
                    </span>
                    {isNewVolume(series, selected) && <NewBadge />}
                    {volumeKindLabel(selected.kind) && (
                      <span className="flex-none whitespace-nowrap rounded-[2px] border border-line px-1.5 py-0.5 font-mono text-[8px] tracking-[.06em] text-muted">
                        {volumeKindLabel(selected.kind)}
                      </span>
                    )}
                    {onOpenInfo && (
                      <button
                        type="button"
                        aria-label={`查看${selectedLabel}的卷信息`}
                        title="卷信息"
                        onClick={() => onOpenInfo(selected.folderPath)}
                        className="flex size-6 flex-none items-center justify-center rounded-[3px] border border-line text-muted transition-colors hover:border-tea hover:text-tea"
                      >
                        <Info aria-hidden="true" className="size-3" />
                      </button>
                    )}
                    {volumeFolderName(selected.folderPath) && (
                      <span
                        className="min-w-0 truncate font-mono text-[9.5px] tracking-[.04em] text-muted"
                        title={selected.folderPath}
                      >
                        {volumeFolderName(selected.folderPath)}
                      </span>
                    )}
                    <span className="flex-none whitespace-nowrap font-mono text-[9.5px] tracking-[.06em] text-muted">
                      {selectedIndex + 1} / {series.volumes.length}
                    </span>
                  </div>
                  <div className="flex flex-none items-center gap-3">
                    {selected.isMissing && (
                      <div className="flex items-center gap-2.5">
                        {onRelinkVolume && (
                          <button
                            type="button"
                            onClick={() => onRelinkVolume(selected.folderPath)}
                            className="text-[10px] text-tea transition-colors hover:text-tea-hi hover:underline underline-offset-2"
                          >
                            重新定位
                          </button>
                        )}
                        {onRemoveVolume && (
                          <button
                            type="button"
                            onClick={() => onRemoveVolume(selected.folderPath)}
                            className="text-[10px] text-muted transition-colors hover:text-tea"
                          >
                            移除记录
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={selected.isMissing || selected.issue !== null}
                      onClick={handleOpen}
                      className={cn(
                        'flex h-9 items-center gap-1.5 rounded-button px-4 text-[12px] font-medium transition-colors',
                        selected.isMissing || selected.issue
                          ? 'cursor-default bg-line text-muted'
                          : 'bg-tea text-paper-2 hover:bg-tea-hi'
                      )}
                    >
                      {primaryLabel}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
