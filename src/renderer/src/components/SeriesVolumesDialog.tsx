import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { SeriesSummary } from '@shared/types'
import {
  continueTarget,
  seriesIsFinished,
  seriesReadCount
} from '@shared/seriesView'
import {
  seriesDisplayTitle,
  volumeDisplayTitle
} from '@shared/comicMeta'
import { cn } from '../lib/cn'
import { Coverflow } from './Coverflow'

export function SeriesVolumesDialog({
  series,
  open,
  anchorEl,
  triggerEl,
  onClose,
  onOpenVolume,
  onRelinkVolume,
  onRemoveVolume
}: {
  series: SeriesSummary | null
  open: boolean
  anchorEl: HTMLElement | null
  triggerEl?: HTMLElement | null
  onClose(): void
  onOpenVolume(volumePath: string): void
  onRelinkVolume?(volumePath: string): void
  onRemoveVolume?(volumePath: string): void
}) {
  const modalRef = useRef<HTMLDivElement>(null)
  const initialIndex = series ? (continueTarget(series)?.index ?? 0) : 0
  const [selectedIndex, setSelectedIndex] = useState(initialIndex)

  useLayoutEffect(() => {
    if (series) setSelectedIndex(initialIndex)
    // reset only when switching series, not when progress metadata updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  }, [open, series, anchorEl])

  if (!series || series.volumes.length === 0) return null

  const selected = series.volumes[Math.min(selectedIndex, series.volumes.length - 1)]
  const target = continueTarget(series)
  const read = seriesReadCount(series)
  const finished = seriesIsFinished(series)
  const selectedLabel = volumeDisplayTitle(selected, selectedIndex)
  const percent = Math.round(selected.progress * 100)
  const status = selected.isMissing
    ? '已丢失'
    : selected.isFinished
      ? '已读完'
      : selected.progress > 0
        ? `${percent}% · 在读`
        : '未读'
  const isTarget = target?.index === selectedIndex
  let primaryLabel = `打开${selectedLabel}`
  if (selected.isMissing) {
    primaryLabel = '卷已丢失'
  } else if (isTarget) {
    if (finished) primaryLabel = `重读 · ${selectedLabel}`
    else if (selected.progress > 0) primaryLabel = `接着看 · ${selectedLabel}`
    else if (read > 0) primaryLabel = `继续 · ${selectedLabel}`
    else primaryLabel = `开始阅读 · ${selectedLabel}`
  }

  function handleOpen(): void {
    if (!selected || selected.isMissing) return
    onOpenVolume(selected.folderPath)
    onClose()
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
                已读 {read} / {series.volumes.length} 卷 · {selectedLabel} {status}
              </Dialog.Description>
              <div className="mt-2.5 flex w-[280px] gap-[3px]" aria-hidden="true">
                {series.volumes.map((volume, index) => (
                  <span
                    key={volume.folderPath}
                    className={cn(
                      'h-[3px] flex-1 overflow-hidden rounded-[1px]',
                      volume.isMissing ? 'bg-line/60' : 'bg-line',
                      index === selectedIndex && 'outline outline-1 outline-tea/35 outline-offset-1'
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

            <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-line pt-2.5">
              <span className="font-display text-[11.5px] font-semibold tracking-[.05em] text-ink-2">
                全部 {series.volumes.length} 卷
              </span>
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

            <Coverflow
              key={`${series.seriesPath}:${series.volumes.length}`}
              volumes={series.volumes}
              initialIndex={initialIndex}
              onSelect={setSelectedIndex}
              onOpen={index => {
                const volume = series.volumes[index]
                if (!volume || volume.isMissing) return
                onOpenVolume(volume.folderPath)
                onClose()
              }}
            />

            <div className="mt-1 flex items-center justify-between gap-4 border-t border-line pt-3.5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <span className="font-display text-[16px] font-semibold leading-tight tracking-[.04em] text-ink">
                  {selectedLabel}
                </span>
                <span className="text-[11px] text-muted">{status}</span>
                <span className="font-mono text-[9.5px] tracking-[.06em] text-muted">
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
                  disabled={selected.isMissing}
                  onClick={handleOpen}
                  className={cn(
                    'flex h-9 items-center gap-1.5 rounded-button px-4 text-[12px] font-medium transition-colors',
                    selected.isMissing
                      ? 'cursor-default bg-line text-muted'
                      : 'bg-tea text-paper-2 hover:bg-tea-hi'
                  )}
                >
                  {primaryLabel}
                </button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
