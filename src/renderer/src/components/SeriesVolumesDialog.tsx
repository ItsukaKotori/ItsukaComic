import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowRight,
  ArrowUpDown,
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
import { Button } from './ui/Button'
import { Coverflow } from './Coverflow'
import { NewBadge } from './NewBadge'

function volumeStatus(volume: ComicSummary): string {
  if (volume.issue) return '无法打开'
  if (volume.isMissing) return '已丢失'
  if (volume.isFinished) return '已读完'
  if (volume.progress > 0) return `${Math.round(volume.progress * 100)}% · 在读`
  return '未读'
}

function volumeStatusText(volume: ComicSummary): string {
  return volume.issue ? issueDisplayLabel(volume.issue) : volumeStatus(volume)
}

function statusDotClass(volume: ComicSummary): string {
  if (volume.issue || volume.isMissing) return 'bg-muted/45'
  if (volume.isFinished) return 'bg-moss'
  if (volume.progress > 0) return 'bg-tea'
  return 'bg-line-2'
}

function VolumeStatus({ volume }: { volume: ComicSummary }) {
  return (
    <span className="inline-flex flex-none items-center gap-1.5 text-ink-2">
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full', statusDotClass(volume))}
      />
      {volumeStatusText(volume)}
    </span>
  )
}

function VolumeKind({ volume }: { volume: ComicSummary }) {
  const label = volumeKindLabel(volume.kind)
  if (!label) return null
  return (
    <span className="flex-none rounded-[2px] border border-line px-1.5 py-0.5 font-mono text-[8px] leading-none tracking-[.06em] text-muted">
      {label}
    </span>
  )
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
  const openDisabled = Boolean(selected.isMissing || selected.issue)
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
              <Button
                variant="icon"
                aria-label="关闭卷选择"
                title="关闭（Esc）"
                className="absolute right-3.5 top-3.5 size-8"
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>

            <div className="pr-10">
              <div className="font-mono text-[9px] tracking-[.16em] text-muted">
                系列 · {series.volumes.length} 卷
              </div>
              <Dialog.Title className="mt-1.5 truncate font-display text-[26px] font-semibold leading-tight tracking-[.04em] text-ink">
                {seriesTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-[11.5px] leading-5 text-muted">
                {reorderMode
                  ? '调整卷顺序 · 拖动行或使用上下箭头'
                  : `已读 ${read} / ${series.volumes.length} 卷`}
              </Dialog.Description>
              <div
                className="mt-3 flex w-full gap-[3px]"
                role="img"
                aria-label={`已读 ${read} / ${series.volumes.length} 卷`}
              >
                {series.volumes.map((volume, index) => (
                  <span
                    key={volume.folderPath}
                    aria-hidden="true"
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

            <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-line pt-3.5">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 className="font-display text-[12px] font-semibold tracking-[.05em] text-ink-2">
                  全部 {series.volumes.length} 卷
                </h3>
                {!reorderMode && (
                  <span className="text-[9.5px] text-muted">
                    拖动封面或使用方向键切换
                  </span>
                )}
              </div>
              {!reorderMode && (
                <Button
                  variant="outline"
                  onClick={startReorder}
                  className="h-8 gap-1.5 px-2.5 text-[10.5px]"
                >
                  <ArrowUpDown aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                  调整顺序
                </Button>
              )}
            </div>

            {reorderMode ? (
              <>
                <div className="mt-2.5 max-h-[336px] overflow-y-auto rounded-[5px] border border-line bg-paper/50">
                  {ordered.map((volume, index) => {
                    const label = volumeDisplayTitle(volume, index, seriesTitle)
                    const folderName = volumeFolderName(volume.folderPath)
                    return (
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
                          'flex items-center gap-3 border-b border-line px-3 py-2.5 transition-colors last:border-b-0 hover:bg-ink/[0.025]',
                          draggingIndex === index && 'opacity-55'
                        )}
                      >
                        <GripVertical
                          aria-hidden="true"
                          className="size-3.5 flex-none cursor-grab text-muted/60"
                        />
                        <VolumeThumb volume={volume} index={index} seriesTitle={seriesTitle} />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 truncate font-display text-[13px] font-semibold tracking-[.03em] text-ink">
                              {label}
                            </span>
                            {isNewVolume(series, volume) && <NewBadge />}
                            <VolumeKind volume={volume} />
                          </div>
                          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[9.5px] text-muted">
                            <VolumeStatus volume={volume} />
                            {folderName && (
                              <>
                                <span aria-hidden="true" className="text-muted/40">
                                  /
                                </span>
                                <span
                                  className="min-w-0 truncate font-mono text-[9px] text-muted/75"
                                  title={volume.folderPath}
                                >
                                  {folderName}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-none items-center gap-1.5">
                          {onOpenInfo && (
                            <button
                              type="button"
                              aria-label={`查看${label}的卷信息`}
                              title="卷信息"
                              onClick={() => onOpenInfo(volume.folderPath)}
                              className="flex size-8 items-center justify-center rounded-[3px] border border-line bg-paper text-muted transition-colors hover:border-tea hover:text-tea"
                            >
                              <Info aria-hidden="true" className="size-3.5" />
                            </button>
                          )}
                          <div className="flex items-center overflow-hidden rounded-[3px] border border-line bg-paper">
                            <button
                              type="button"
                              aria-label={`上移${label}`}
                              disabled={index === 0}
                              onClick={() => moveVolume(index, index - 1)}
                              className="flex size-8 items-center justify-center border-r border-line text-muted transition-colors hover:bg-ink/5 hover:text-tea disabled:cursor-default disabled:opacity-30"
                            >
                              <ChevronUp aria-hidden="true" className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`下移${label}`}
                              disabled={index === ordered.length - 1}
                              onClick={() => moveVolume(index, index + 1)}
                              className="flex size-8 items-center justify-center text-muted transition-colors hover:bg-ink/5 hover:text-tea disabled:cursor-default disabled:opacity-30"
                            >
                              <ChevronDown aria-hidden="true" className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {orderError && (
                  <p
                    role="alert"
                    className="mt-2.5 rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
                  >
                    {orderError}
                  </p>
                )}

                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3.5">
                  <p className="max-w-[380px] text-[10px] leading-4 text-muted">
                    顺序会决定续读、上一卷 / 下一卷和封面堆叠，不改变卷标题。
                  </p>
                  <div className="flex flex-none items-center gap-2">
                    <Button
                      variant="ghost"
                      onClick={() => setReorderMode(false)}
                      disabled={savingOrder}
                    >
                      取消
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() => void saveOrder()}
                      disabled={savingOrder}
                      className="h-9 px-4 text-[12px]"
                    >
                      {savingOrder ? '保存中…' : '保存顺序'}
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <>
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

                <section
                  aria-label="当前选中的卷"
                  className="mt-0.5 rounded-[5px] border border-line bg-paper/70 px-4 py-3"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <h4 className="min-w-0 truncate font-display text-[18px] font-semibold leading-snug tracking-[.03em] text-ink">
                          {selectedLabel}
                        </h4>
                        {isNewVolume(series, selected) && <NewBadge />}
                        <VolumeKind volume={selected} />
                      </div>
                      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-muted">
                        <span className="inline-flex flex-none items-center gap-1.5 text-ink-2">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 rounded-full',
                              statusDotClass(selected)
                            )}
                          />
                          {selected.issue ? issueDisplayLabel(selected.issue) : status}
                        </span>
                        {volumeFolderName(selected.folderPath) && (
                          <>
                            <span aria-hidden="true" className="text-muted/40">
                              /
                            </span>
                            <span
                              className="min-w-0 truncate font-mono text-[9.5px] tracking-[.04em] text-muted"
                              title={selected.folderPath}
                            >
                              {volumeFolderName(selected.folderPath)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <span
                      className="flex-none pt-0.5 font-mono text-[10px] tracking-[.08em] text-muted"
                      aria-label={`第 ${selectedIndex + 1} 卷，共 ${series.volumes.length} 卷`}
                    >
                      {selectedIndex + 1} / {series.volumes.length}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {onOpenInfo && (
                        <Button
                          variant="outline"
                          aria-label={`查看${selectedLabel}的卷信息`}
                          onClick={() => onOpenInfo(selected.folderPath)}
                          className="h-8 gap-1.5 px-2.5 text-[10.5px]"
                        >
                          <Info aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                          卷信息
                        </Button>
                      )}
                      {selected.isMissing && (
                        <>
                          {onRelinkVolume && (
                            <Button
                              variant="outline"
                              onClick={() => onRelinkVolume(selected.folderPath)}
                              className="h-8 border-tea/40 px-2.5 text-[10.5px] text-tea hover:border-tea hover:bg-tea/5 hover:text-tea-hi"
                            >
                              重新定位
                            </Button>
                          )}
                          {onRemoveVolume && (
                            <Button
                              variant="ghost"
                              onClick={() => onRemoveVolume(selected.folderPath)}
                              className="h-8 px-2.5 text-[10.5px] text-muted hover:bg-ink/5 hover:text-ink"
                            >
                              移除记录
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                    <Button
                      variant="primary"
                      disabled={openDisabled}
                      onClick={handleOpen}
                      className={cn(
                        'h-9 gap-1.5 px-4 text-[12px]',
                        openDisabled &&
                          'bg-line text-muted opacity-100 hover:bg-line disabled:opacity-100'
                      )}
                    >
                      {primaryLabel}
                      {!openDisabled && (
                        <ArrowRight
                          aria-hidden="true"
                          strokeWidth={1.9}
                          className="size-3.5"
                        />
                      )}
                    </Button>
                  </div>
                </section>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
