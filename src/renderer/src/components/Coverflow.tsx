import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen } from 'lucide-react'
import type { ComicSummary } from '@shared/types'
import {
  FLOW_ITEM_WIDTH,
  FLOW_STEP,
  coverflowTransform,
  nearestVolumeIndex
} from '@shared/coverflow'
import { useImageFallback } from '../lib/useImageFallback'
import { volumeDisplayTitle } from '@shared/comicMeta'
import { cn } from '../lib/cn'

const FLOW_DURATION = 240

function FlowCover({ volume, index, seriesTitle }: { volume: ComicSummary; index: number; seriesTitle?: string }) {
  const cover = useImageFallback(volume.coverPath, { width: 480 })

  return (
    <div className="relative h-full w-full overflow-hidden rounded-cover border border-line-2 bg-paper-3 shadow-cover">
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
          <BookOpen aria-hidden="true" strokeWidth={1.3} className="size-8" />
        </div>
      )}
      <span className="absolute bottom-1.5 left-2 z-10 font-mono text-[9px] tracking-[.08em] text-paper/80 [text-shadow:0_1px_4px_rgba(0,0,0,.45)]">
        {volumeDisplayTitle(volume, index, seriesTitle)}
      </span>
      {volume.issue && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-reader/45">
          <span className="rounded-stamp border border-paper/40 bg-paper-2/90 px-2 py-0.5 text-[9px] tracking-[.06em] text-muted">
            无法打开
          </span>
        </div>
      )}
      {volume.isMissing && !volume.issue && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-reader/55">
          <span className="rounded-stamp border border-paper/40 bg-paper-2/90 px-2 py-0.5 text-[9px] tracking-[.06em] text-muted">
            已丢失
          </span>
        </div>
      )}
    </div>
  )
}

export function Coverflow({
  volumes,
  initialIndex,
  onOpen,
  onSelect,
  seriesTitle
}: {
  volumes: ComicSummary[]
  initialIndex: number
  onOpen(index: number): void
  onSelect?(index: number): void
  seriesTitle?: string
}) {
  const flowRef = useRef<HTMLDivElement>(null)
  const animRef = useRef(0)
  const draggingRef = useRef(false)
  const startXRef = useRef(0)
  const startPositionRef = useRef(initialIndex)
  const movedRef = useRef(0)
  const downIndexRef = useRef<number | null>(null)
  const [viewWidth, setViewWidth] = useState(0)
  const [position, setPosition] = useState(initialIndex)
  const [dragging, setDragging] = useState(false)

  const count = volumes.length
  const active = nearestVolumeIndex(position, count)

  useEffect(() => {
    setPosition(initialIndex)
  }, [initialIndex, volumes.length])

  useLayoutEffect(() => {
    const el = flowRef.current
    if (!el) return
    const measure = (): void => setViewWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    flowRef.current?.focus({ preventScroll: true })
    return () => cancelAnimationFrame(animRef.current)
  }, [])

  useEffect(() => {
    onSelect?.(active)
  }, [active, onSelect])

  const animateTo = useCallback(
    (target: number) => {
      cancelAnimationFrame(animRef.current)
      const start = position
      const finish = Math.max(0, Math.min(Math.max(count - 1, 0), target))
      const startTime = performance.now()

      const tick = (now: number): void => {
        const t = Math.min(1, (now - startTime) / FLOW_DURATION)
        const eased = 1 - Math.pow(1 - t, 3)
        setPosition(start + (finish - start) * eased)
        if (t < 1) {
          animRef.current = requestAnimationFrame(tick)
        } else {
          setPosition(finish)
        }
      }
      animRef.current = requestAnimationFrame(tick)
    },
    [count, position]
  )

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    draggingRef.current = true
    setDragging(true)
    movedRef.current = 0
    startXRef.current = event.clientX
    startPositionRef.current = position
    cancelAnimationFrame(animRef.current)

    const rect = event.currentTarget.getBoundingClientRect()
    const localX = event.clientX - rect.left - rect.width / 2
    const nearest = Math.round(position + localX / FLOW_STEP)
    downIndexRef.current = nearest >= 0 && nearest < count ? nearest : null
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return
    const dx = event.clientX - startXRef.current
    movedRef.current = Math.max(movedRef.current, Math.abs(dx))
    let next = startPositionRef.current - dx / FLOW_STEP
    const max = count - 1
    if (next < 0) next *= 0.35
    if (next > max) next = max + (next - max) * 0.35
    setPosition(next)
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>, cancelled = false): void {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // pointer capture may already be released
    }

    const nearest = nearestVolumeIndex(position, count)
    if (!cancelled && movedRef.current < 6 && downIndexRef.current !== null) {
      const index = downIndexRef.current
      downIndexRef.current = null
      if (index === nearest) {
        onOpen(index)
      } else {
        animateTo(index)
      }
      return
    }
    downIndexRef.current = null
    animateTo(nearest)
  }

  function step(direction: number): void {
    animateTo(active + direction)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      step(-1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      step(1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const volume = volumes[active]
      if (volume && !volume.isMissing && !volume.issue) onOpen(active)
    }
  }

  const trackTransform = viewWidth
    ? `translateX(${viewWidth / 2 - FLOW_ITEM_WIDTH / 2 - position * FLOW_STEP}px)`
    : undefined

  return (
    <div className="relative">
      <div
        ref={flowRef}
        role="listbox"
        aria-label="选择卷"
        aria-activedescendant={count > 0 ? `flow-volume-${active}` : undefined}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={event => endDrag(event, true)}
        onKeyDown={handleKeyDown}
        className={cn(
          'relative h-[270px] select-none overflow-hidden outline-none [perspective:850px] [touch-action:pan-y]',
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        )}
      >
        <div
          className="absolute left-0 top-[24px] flex gap-1 [transform-style:preserve-3d] will-change-transform"
          style={{ transform: trackTransform }}
        >
          {volumes.map((volume, index) => {
            const transform = coverflowTransform(index, position)
            const isActive = index === active
            return (
              <div
                key={volume.folderPath}
                id={`flow-volume-${index}`}
                role="option"
                aria-selected={isActive}
                className="relative h-[176px] w-[132px] flex-none [backface-visibility:hidden] [transform-origin:center] will-change-transform"
                style={{
                  transform: `translateY(${transform.y}px) translateZ(${transform.z}px) rotateY(${transform.rotate}deg) scale(${transform.scale})`,
                  opacity: transform.opacity,
                  zIndex: transform.zIndex
                }}
              >
                <div
                  className={cn(
                    'h-full w-full rounded-cover transition-shadow',
                    isActive &&
                      'shadow-[0_32px_48px_-26px_rgba(33,28,23,.82),0_0_0_1px_rgba(159,79,72,.48)]'
                  )}
                >
                  <FlowCover volume={volume} index={index} seriesTitle={seriesTitle} />
                </div>
              </div>
            )
          })}
        </div>
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-paper-2 to-transparent" />
        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-paper-2 to-transparent" />
      </div>

      <button
        type="button"
        aria-label="上一卷"
        onPointerDown={event => event.stopPropagation()}
        onClick={() => step(-1)}
        className="absolute left-2 top-1/2 z-20 flex size-8 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-paper-2/95 text-[17px] leading-none text-ink-2 transition-colors hover:border-tea hover:text-tea"
      >
        ‹
      </button>
      <button
        type="button"
        aria-label="下一卷"
        onPointerDown={event => event.stopPropagation()}
        onClick={() => step(1)}
        className="absolute right-2 top-1/2 z-20 flex size-8 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-paper-2/95 text-[17px] leading-none text-ink-2 transition-colors hover:border-tea hover:text-tea"
      >
        ›
      </button>
    </div>
  )
}
