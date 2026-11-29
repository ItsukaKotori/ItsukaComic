import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WheelEvent as ReactWheelEvent } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  ChevronRight,
  Image as ImageIcon,
  X
} from 'lucide-react'
import {
  buildSpreads,
  clampPageIndex,
  clampZoom,
  FALLBACK_PAGE_ASPECT,
  isFinishedAt,
  layoutSpread,
  MAX_ZOOM,
  MIN_ZOOM,
  pageProgress,
  pageStepProgress,
  spreadIndexForPage
} from '@shared/readerMath'
import type { OpenComicResult, PageSize } from '@shared/types'
import { isDocRef } from '@shared/pageRef'
import { saveReaderProgress } from '@shared/readerPersistence'
import { api, comicUrl } from '../api'
import { cn } from '../lib/cn'
import { ReaderPage } from './ReaderPage'

const READING_MODE_KEY = 'itsuka.reading-mode'
const READING_DIRECTION_KEY = 'itsuka.reading-direction'
const ZOOM_STEP = 0.25
type ReadingMode = 'scroll' | 'page' | 'double'
type ReadingDirection = 'rtl' | 'ltr'

function readerPrefKey(volumePath: string, key: string): string {
  return `itsuka.reader.${encodeURIComponent(volumePath)}.${key}`
}

function storedPref(volumePath: string, key: string): string | null {
  try {
    return localStorage.getItem(readerPrefKey(volumePath, key))
  } catch {
    return null
  }
}

function initialReadingMode(volumePath: string): ReadingMode {
  const stored = storedPref(volumePath, 'mode')
  if (stored === 'page' || stored === 'double' || stored === 'scroll') return stored
  try {
    const global = localStorage.getItem(READING_MODE_KEY)
    return global === 'page' || global === 'double' ? global : 'scroll'
  } catch {
    return 'scroll'
  }
}

function initialReadingDirection(volumePath: string): ReadingDirection {
  const stored = storedPref(volumePath, 'direction')
  if (stored === 'ltr' || stored === 'rtl') return stored
  try {
    return localStorage.getItem(READING_DIRECTION_KEY) === 'ltr' ? 'ltr' : 'rtl'
  } catch {
    return 'rtl'
  }
}

function initialZoom(volumePath: string): number {
  const stored = Number.parseFloat(storedPref(volumePath, 'zoom') ?? '')
  return Number.isFinite(stored) ? clampZoom(stored) : 1
}

function ReaderHeader() {
  return <div className="h-[92px]" aria-hidden="true" />
}

function motionBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

export function ReaderView(props: {
  detail: OpenComicResult
  onExit(): void
  onOpenVolume(volumePath: string): void
}) {
  const { detail, onExit, onOpenVolume } = props
  const temporary = detail.temporary === true
  const total = detail.imagePaths.length
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const initialIndex = Math.min(
    Math.max(detail.lastPageIndex, 0),
    Math.max(total - 1, 0)
  )
  const [aspects, setAspects] = useState<(number | null)[]>(
    () => detail.imagePaths.map(() => null)
  )
  const [pageSizes, setPageSizes] = useState<(PageSize | null)[]>(() =>
    detail.imagePaths.map(() => null)
  )
  const [mode, setMode] = useState<ReadingMode>(() => initialReadingMode(detail.folderPath))
  const [direction, setDirection] = useState<ReadingDirection>(() =>
    initialReadingDirection(detail.folderPath)
  )
  const [pageIndex, setPageIndex] = useState(initialIndex)
  const [failedPages, setFailedPages] = useState<Record<number, boolean>>({})
  const [coverNotice, setCoverNotice] = useState<string | null>(null)
  const [chromeVisible, setChromeVisible] = useState(mode === 'scroll')
  const [progress, setProgress] = useState(detail.progress)
  const [zoom, setZoom] = useState(() => initialZoom(detail.folderPath))
  const [bookmarks, setBookmarks] = useState<number[]>(() =>
    detail.bookmarks.map(item => item.pageIndex)
  )
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [jumpOpen, setJumpOpen] = useState(false)
  const [jumpValue, setJumpValue] = useState('')
  const [jumpPage, setJumpPage] = useState(1)
  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight
  }))
  const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  const pageViewportRef = useRef<HTMLDivElement>(null)
  const pageIndexRef = useRef(initialIndex)
  const endIndexRef = useRef(initialIndex)
  const progressRef = useRef(0)
  const lastPaintRef = useRef(0)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const coverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrolledRef = useRef(false)
  const wheelDeltaRef = useRef(0)
  const wheelArmedRef = useRef(true)
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const modeRef = useRef(mode)

  const handlePageSize = useCallback(
    (index: number, size: PageSize) => {
      if (size.width <= 0 || size.height <= 0) return
      const aspect = size.width / size.height
      setAspects(prev => {
        if (prev[index] === aspect) return prev
        const next = [...prev]
        next[index] = aspect
        return next
      })
      setPageSizes(prev => {
        const current = prev[index]
        if (current?.width === size.width && current?.height === size.height) {
          return prev
        }
        const next = [...prev]
        next[index] = size
        return next
      })
    },
    []
  )

  const spreads = useMemo(() => buildSpreads(total, aspects), [total, aspects])
  const spreadIndex = mode === 'double' ? spreadIndexForPage(spreads, pageIndex) : -1
  const activeSpread = spreadIndex >= 0 ? (spreads[spreadIndex] ?? null) : null
  const pagedSpread =
    mode === 'double' ? activeSpread : mode === 'page' ? { start: pageIndex, end: pageIndex } : null
  const pagedLayout = useMemo(
    () =>
      pagedSpread
        ? layoutSpread(
            pagedSpread,
            aspects,
            { width: viewport.w, height: viewport.h },
            zoom
          )
        : null,
    [pagedSpread, aspects, viewport, zoom]
  )

  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  useEffect(() => {
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'mode'), mode)
      localStorage.setItem(READING_MODE_KEY, mode)
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [mode, detail.folderPath])

  useEffect(() => {
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'direction'), direction)
      localStorage.setItem(READING_DIRECTION_KEY, direction)
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [direction, detail.folderPath])

  useEffect(() => {
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'zoom'), String(zoom))
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [zoom, detail.folderPath])

  useEffect(() => {
    setFailedPages({})
  }, [detail.folderPath, pageIndex])

  useEffect(() => {
    const onResize = (): void => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    pageViewportRef.current?.scrollTo({ top: 0, left: 0 })
  }, [pageIndex, direction])

  useEffect(() => {
    if (mode === 'scroll') return
    const el = pageViewportRef.current
    if (!el) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const step = event.deltaY < 0 ? 0.1 : -0.1
      setZoom(current => clampZoom(current + step))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [mode])

  useEffect(() => {
    if (mode === 'scroll') return
    const index =
      mode === 'double' ? (activeSpread?.end ?? pageIndexRef.current) : pageIndexRef.current
    const p = pageStepProgress(index, total)
    progressRef.current = p
    endIndexRef.current = index
    setProgress(p)
  }, [mode, total, activeSpread])

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current)
      if (coverTimerRef.current) clearTimeout(coverTimerRef.current)
    }
  }, [])

  const handleScrollerRef = useCallback((ref: HTMLElement | Window | null) => {
    const el = ref instanceof HTMLElement ? ref : null
    scrollerRef.current = el
    setScrollerEl(el)
  }, [])

  const paintProgress = useCallback((markScrolled: boolean, force = false) => {
    const el = scrollerRef.current
    if (!el) return
    const p = pageProgress(el.scrollTop, el.scrollHeight, el.clientHeight)
    if (markScrolled) scrolledRef.current = true
    progressRef.current = p
    const now = Date.now()
    if (force || now - lastPaintRef.current > 200) {
      lastPaintRef.current = now
      setProgress(p)
    }
  }, [])

  // 尺寸探测:图片卷保持全量分批;文档页只探测初始页和邻近页,其余由 ReaderPage 回填
  useEffect(() => {
    if (detail.imagePaths.length === 0) return
    let cancelled = false
    const target = initialIndex
    const isDocumentVolume = detail.kind !== 'images'
    const offsets = isDocumentVolume ? [-2, -1, 1, 2] : [-1, 1]
    const near = offsets
      .map(offset => target + offset)
      .filter(
        index =>
          index >= 0 && index < detail.imagePaths.length && index !== target
      )

    const apply = (index: number, width: number, height: number): void => {
      if (cancelled || width <= 0 || height <= 0) return
      handlePageSize(index, { width, height })
    }

    const probe = (index: number) =>
      new Promise<void>(resolve => {
        const ref = detail.imagePaths[index]
        if (isDocRef(ref)) {
          void api
            .getPageSize(ref)
            .then(size => {
              if (size) apply(index, size.width, size.height)
            })
            .catch(() => {})
            .finally(resolve)
          return
        }

        const img = new Image()
        const fallback = (): void => {
          void api
            .getPageSize(ref)
            .then(size => {
              if (size) apply(index, size.width, size.height)
            })
            .catch(() => {})
            .finally(resolve)
        }
        img.onload = () => {
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            apply(index, img.naturalWidth, img.naturalHeight)
            resolve()
          } else {
            fallback()
          }
        }
        img.onerror = fallback
        img.src = comicUrl(ref)
      })

    void (async () => {
      await probe(target)
      if (cancelled) return
      await Promise.all(near.map(probe))
      if (cancelled || isDocumentVolume) return
      const skip = new Set([target, ...near])
      const rest = detail.imagePaths.map((_, i) => i).filter(i => !skip.has(i))
      for (let k = 0; k < rest.length; k += 8) {
        if (cancelled) return
        await Promise.all(rest.slice(k, k + 8).map(probe))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [detail, initialIndex, handlePageSize])

  useEffect(() => {
    if (!scrollerEl) return
    const raf = requestAnimationFrame(() => paintProgress(false, true))
    const settle = setTimeout(() => paintProgress(false, true), 300)
    const onScroll = (): void => {
      paintProgress(true)
      scheduleSave()
    }
    scrollerEl.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(settle)
      scrollerEl.removeEventListener('scroll', onScroll)
    }
  }, [scrollerEl, paintProgress])

  function scheduleSave(): void {
    // 节流而非纯防抖:持续翻页时也保证至少每秒落盘一次
    if (saveTimerRef.current) return
    saveTimerRef.current = setTimeout(flushSave, 1000)
  }

  function flushSave(): void {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (!scrolledRef.current) return
    const index =
      modeRef.current === 'double' ? endIndexRef.current : pageIndexRef.current
    const finished = isFinishedAt(endIndexRef.current, total, progressRef.current)
    void saveReaderProgress(api, detail, index, progressRef.current, finished)
  }

  async function exitReader(): Promise<void> {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    try {
      if (scrolledRef.current) {
        const index =
          modeRef.current === 'double' ? endIndexRef.current : pageIndexRef.current
        const finished = isFinishedAt(
          endIndexRef.current,
          detail.imagePaths.length,
          progressRef.current
        )
        await saveReaderProgress(
          api,
          detail,
          index,
          progressRef.current,
          finished
        )
      }
    } finally {
      onExit()
    }
  }

  function goToPage(target: number): void {
    const next = clampPageIndex(target, total)
    if (next === pageIndexRef.current) return
    pageIndexRef.current = next
    endIndexRef.current = next
    setPageIndex(next)
    const p = pageStepProgress(next, total)
    progressRef.current = p
    setProgress(p)
    scrolledRef.current = true
    scheduleSave()
  }

  function goToSpread(target: number): void {
    if (spreads.length === 0) return
    const current = spreadIndexForPage(spreads, pageIndexRef.current)
    const next = Math.min(Math.max(target, 0), spreads.length - 1)
    if (next === current) return
    const spread = spreads[next]
    pageIndexRef.current = spread.start
    endIndexRef.current = spread.end
    setPageIndex(spread.start)
    const p = pageStepProgress(spread.end, total)
    progressRef.current = p
    setProgress(p)
    scrolledRef.current = true
    scheduleSave()
  }

  function currentBookmarkIndex(): number {
    if (mode !== 'double') return pageIndexRef.current
    const spread = spreads[spreadIndexForPage(spreads, pageIndexRef.current)]
    return spread?.start ?? pageIndexRef.current
  }

  function jumpToPage(target: number): void {
    const index = clampPageIndex(target, total)
    if (mode === 'scroll') {
      virtuosoRef.current?.scrollToIndex({ index, align: 'start' })
      pageIndexRef.current = index
      endIndexRef.current = index
      setPageIndex(index)
      const p = pageStepProgress(index, total)
      progressRef.current = p
      setProgress(p)
      scrolledRef.current = true
      scheduleSave()
    } else if (mode === 'double') {
      goToSpread(spreadIndexForPage(spreads, index))
    } else {
      goToPage(index)
    }
    setJumpOpen(false)
    setBookmarksOpen(false)
  }

  function openJump(): void {
    setBookmarksOpen(false)
    setJumpOpen(true)
    const current = pageIndexRef.current + 1
    setJumpValue(String(current))
    setJumpPage(current)
  }

  function openBookmarks(): void {
    setJumpOpen(false)
    setBookmarksOpen(true)
  }

  function switchMode(next: ReadingMode): void {
    if (next === mode) return

    if (mode === 'double' && activeSpread) {
      pageIndexRef.current = activeSpread.end
      endIndexRef.current = activeSpread.end
      setPageIndex(activeSpread.end)
    }

    if (next === 'double') {
      const spread = spreads[spreadIndexForPage(spreads, pageIndexRef.current)]
      if (spread) {
        pageIndexRef.current = spread.start
        endIndexRef.current = spread.end
        setPageIndex(spread.start)
        const p = pageStepProgress(spread.end, total)
        progressRef.current = p
        setProgress(p)
      }
    } else if (next === 'page') {
      const index = pageIndexRef.current
      const p = pageStepProgress(index, total)
      progressRef.current = p
      endIndexRef.current = index
      setProgress(p)
    }

    setChromeVisible(next === 'scroll')
    setMode(next)
  }

  function zoomIn(): void {
    setZoom(current => clampZoom(current + ZOOM_STEP))
  }

  function zoomOut(): void {
    setZoom(current => clampZoom(current - ZOOM_STEP))
  }

  function showNotice(text: string): void {
    setCoverNotice(text)
    if (coverTimerRef.current) clearTimeout(coverTimerRef.current)
    coverTimerRef.current = setTimeout(() => setCoverNotice(null), 2200)
  }

  async function setCover(): Promise<void> {
    if (temporary) {
      showNotice('临时查看不保存封面')
      return
    }
    const index =
      mode === 'double'
        ? (activeSpread?.start ?? pageIndexRef.current)
        : pageIndexRef.current
    const pagePath = detail.imagePaths[index]
    if (!pagePath) return
    const ok = await api.setComicCover(detail.folderPath, pagePath)
    showNotice(ok ? '已设为封面' : '设置封面失败')
  }

  async function toggleCurrentBookmark(): Promise<void> {
    if (temporary) {
      showNotice('临时查看不保存书签')
      return
    }
    const index = currentBookmarkIndex()
    const next = await api.toggleBookmark(detail.folderPath, index)
    setBookmarks(next.map(item => item.pageIndex))
    const added = next.some(item => item.pageIndex === index)
    showNotice(
      added ? `已为第 ${index + 1} 页加书签` : `已移除第 ${index + 1} 页书签`
    )
  }

  async function removeBookmark(index: number): Promise<void> {
    if (temporary) {
      showNotice('临时查看不保存书签')
      return
    }
    if (!bookmarks.includes(index)) return
    const next = await api.toggleBookmark(detail.folderPath, index)
    setBookmarks(next.map(item => item.pageIndex))
    showNotice(`已移除第 ${index + 1} 页书签`)
  }

  function handlePageWheel(event: ReactWheelEvent<HTMLDivElement>): void {
    const raw =
      Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    const delta = event.deltaMode === 1 ? raw * 16 : raw
    if (!delta) return

    wheelDeltaRef.current += delta
    if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current)
    wheelTimerRef.current = setTimeout(() => {
      wheelArmedRef.current = true
      wheelDeltaRef.current = 0
    }, 200)

    if (!wheelArmedRef.current) return
    if (Math.abs(wheelDeltaRef.current) < 30) return

    const step = wheelDeltaRef.current > 0 ? 1 : -1
    wheelArmedRef.current = false
    wheelDeltaRef.current = 0
    if (mode === 'double') {
      goToSpread(spreadIndexForPage(spreads, pageIndexRef.current) + step)
    } else {
      goToPage(pageIndexRef.current + step)
    }
  }

  // 键盘:单页/双页翻页 / 连续翻滚 / 首尾 / 退出
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return

      if (jumpOpen || bookmarksOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setJumpOpen(false)
          setBookmarksOpen(false)
        }
        return
      }

      if (
        target?.closest('button, a') &&
        (e.key === ' ' || e.key === 'Enter')
      ) {
        return
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key.toLowerCase() === 'g') {
          e.preventDefault()
          openJump()
          return
        }
        if (e.key.toLowerCase() === 'b') {
          e.preventDefault()
          if (temporary) {
            showNotice('临时查看不保存书签')
          } else {
            void toggleCurrentBookmark()
          }
          return
        }
      }

      if (mode !== 'scroll') {
        if (e.metaKey || e.ctrlKey) {
          if (e.key === '=' || e.key === '+') {
            e.preventDefault()
            zoomIn()
            return
          }
          if (e.key === '-') {
            e.preventDefault()
            zoomOut()
            return
          }
          if (e.key === '0') {
            e.preventDefault()
            setZoom(1)
            return
          }
        }

        const rtl = mode === 'double' && direction === 'rtl'
        let step = 0
        if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') step = 1
        else if (e.key === 'ArrowUp' || e.key === 'PageUp') step = -1
        else if (e.key === 'ArrowRight') step = rtl ? -1 : 1
        else if (e.key === 'ArrowLeft') step = rtl ? 1 : -1

        if (step !== 0) {
          e.preventDefault()
          if (mode === 'double') {
            goToSpread(spreadIndexForPage(spreads, pageIndexRef.current) + step)
          } else {
            goToPage(pageIndexRef.current + step)
          }
          return
        }

        switch (e.key) {
          case 'Home':
            e.preventDefault()
            if (mode === 'double') goToSpread(0)
            else goToPage(0)
            break
          case 'End':
            e.preventDefault()
            if (mode === 'double') goToSpread(spreads.length - 1)
            else goToPage(total - 1)
            break
          case 'Escape':
            void exitReader()
            break
        }
        return
      }

      const screen = window.innerHeight * 0.9
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight':
        case 'PageDown':
        case ' ':
          e.preventDefault()
          virtuosoRef.current?.scrollBy({ top: screen, behavior: motionBehavior() })
          break
        case 'ArrowUp':
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault()
          virtuosoRef.current?.scrollBy({ top: -screen, behavior: motionBehavior() })
          break
        case 'Home':
          e.preventDefault()
          virtuosoRef.current?.scrollTo({ top: 0 })
          break
        case 'End':
          e.preventDefault()
          virtuosoRef.current?.scrollToIndex({
            index: total - 1,
            align: 'end'
          })
          break
        case 'Escape':
          void exitReader()
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail, mode, direction, onExit, total, spreads, jumpOpen, bookmarksOpen])

  // 卸载兜底保存
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (!scrolledRef.current) return
      const index =
        modeRef.current === 'double' ? endIndexRef.current : pageIndexRef.current
      const finished = isFinishedAt(endIndexRef.current, detail.imagePaths.length, progressRef.current)
      void saveReaderProgress(api, detail, index, progressRef.current, finished)
    }
  }, [detail])

  // 窗口隐藏/退出前尽力落盘(Cmd+Q 等不经过组件卸载)
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') flushSave()
    }
    const onUnload = (): void => flushSave()
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [detail])

  if (detail.imagePaths.length === 0) {
    void exitReader()
    return null
  }

  const pageLabel =
    mode === 'double' && activeSpread
      ? activeSpread.start === activeSpread.end
        ? `${activeSpread.start + 1}`
        : `${activeSpread.start + 1}–${activeSpread.end + 1}`
      : `${pageIndex + 1}`
  const nextVolume = detail.nextVolume
  const bookmarked = bookmarks.includes(currentBookmarkIndex())

  return (
    <div
      className="relative h-screen overflow-hidden bg-reader text-paper [color-scheme:dark]"
      onClick={() => setChromeVisible(v => !v)}
      onWheel={event => {
        if (mode === 'page' || mode === 'double') {
          if (event.ctrlKey || zoom > 1) return
          handlePageWheel(event)
          return
        }
        const scroller = scrollerRef.current
        if (!scroller) return
        if (event.target instanceof Node && scroller.contains(event.target)) return
        const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
        scroller.scrollTop += delta
      }}
    >
      {mode === 'scroll' ? (
        <Virtuoso
          ref={virtuosoRef}
          data={detail.imagePaths}
          initialTopMostItemIndex={pageIndex}
          scrollerRef={handleScrollerRef}
          className="reader-scroll"
          style={{ height: '100%' }}
          components={{ Header: ReaderHeader }}
          itemContent={(index, path) => (
            <div className="flex justify-center px-6 pb-5">
              <div
                className="page relative w-[min(680px,100%)] overflow-hidden bg-paper shadow-[0_0_0_1px_rgba(245,238,226,.06),0_40px_100px_-40px_rgba(0,0,0,.9)]"
                style={{ aspectRatio: String(aspects[index] ?? FALLBACK_PAGE_ASPECT) }}
              >
                <ReaderPage
                  path={path}
                  size={pageSizes[index] ?? null}
                  alt={`第 ${index + 1} 页`}
                  loading="lazy"
                  className="h-full w-full"
                  imageClassName="h-full w-full object-contain"
                  onSize={size => handlePageSize(index, size)}
                />
              </div>
            </div>
          )}
          rangeChanged={range => {
            setPageIndex(range.startIndex)
            pageIndexRef.current = range.startIndex
            endIndexRef.current = range.endIndex
            requestAnimationFrame(() => paintProgress(false, true))
            scheduleSave()
          }}
        />
      ) : pagedLayout ? (
        <div ref={pageViewportRef} className="absolute inset-0 overflow-auto">
          <div className="flex min-h-full min-w-full">
            {mode === 'page' ? (
              <div
                key={pageIndex}
                className="m-auto animate-page-in"
                style={{ width: pagedLayout.width, height: pagedLayout.height }}
              >
                {failedPages[pageIndex] ? (
                  <div className="flex h-full w-full items-center justify-center border border-paper/10 bg-paper text-[12px] tracking-[.06em] text-muted">
                    这一页无法加载
                  </div>
                ) : (
                  <ReaderPage
                    path={detail.imagePaths[pageIndex]}
                    size={pageSizes[pageIndex] ?? null}
                    alt={`第 ${pageIndex + 1} 页`}
                    className="h-full w-full shadow-[0_0_0_1px_rgba(245,238,226,.06),0_40px_100px_-40px_rgba(0,0,0,.9)]"
                    imageClassName="h-full w-full object-contain"
                    onSize={size => handlePageSize(pageIndex, size)}
                    onError={() =>
                      setFailedPages(current => ({ ...current, [pageIndex]: true }))
                    }
                  />
                )}
              </div>
            ) : (
              <div
                key={pagedLayout.pages.map(page => page.index).join('-')}
                className="m-auto animate-page-in shadow-[0_0_0_1px_rgba(245,238,226,.06),0_40px_100px_-40px_rgba(0,0,0,.9)]"
                style={{ width: pagedLayout.width, height: pagedLayout.height }}
              >
                <div
                  className={cn(
                    'flex h-full bg-reader',
                    direction === 'rtl' && 'flex-row-reverse'
                  )}
                  style={{ gap: pagedLayout.pages.length > 1 ? 1 : 0 }}
                >
                  {pagedLayout.pages.map(page => (
                    <div
                      key={page.index}
                      className="relative h-full overflow-hidden bg-paper"
                      style={{ width: page.width }}
                    >
                      {failedPages[page.index] ? (
                        <div className="flex h-full w-full items-center justify-center text-[11px] tracking-[.06em] text-muted">
                          这一页无法加载
                        </div>
                      ) : (
                        <ReaderPage
                          path={detail.imagePaths[page.index]}
                          size={pageSizes[page.index] ?? null}
                          alt={`第 ${page.index + 1} 页`}
                          className="h-full w-full"
                          imageClassName="h-full w-full object-contain"
                          onSize={size => handlePageSize(page.index, size)}
                          onError={() =>
                            setFailedPages(current => ({
                              ...current,
                              [page.index]: true
                            }))
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {chromeVisible && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-paper/10">
            <div
              className="h-full bg-tea-soft"
              style={{ width: `${progress * 100}%` }}
            />
          </div>

          <div
            className="app-drag absolute inset-x-0 top-0 z-10 flex h-[98px] items-center gap-4 bg-gradient-to-b from-reader/95 via-reader/70 to-transparent pl-24 pr-7 pt-5"
            onClick={event => event.stopPropagation()}
          >
            <button
              type="button"
              className="app-no-drag flex size-[34px] flex-none items-center justify-center rounded-full border border-paper/20 text-paper transition-colors hover:bg-paper/10 focus-visible:outline-paper"
              aria-label="返回书架"
              onClick={event => {
                event.stopPropagation()
                void exitReader()
              }}
            >
              <ArrowLeft aria-hidden="true" strokeWidth={1.7} className="size-4" />
            </button>

            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-display text-[16px] tracking-[.1em]">
                  {detail.seriesTitle} · {detail.volumeTitle}
                </span>
                {temporary && (
                  <span className="flex-none rounded-[2px] border border-tea-soft/40 bg-tea/20 px-1.5 py-0.5 text-[8.5px] tracking-[.1em] text-tea-soft">
                    临时
                  </span>
                )}
              </span>
              <span className="truncate text-[10px] text-[#B7AA96]">
                {detail.author ? `${detail.author} · ` : ''}
                {mode === 'scroll'
                  ? '连续滚动 · 条漫模式'
                  : mode === 'page'
                    ? '单页 · 每划一下翻一页'
                    : `双页 · ${direction === 'rtl' ? '右开本' : '左开本'}`}
              </span>
            </span>

            <span className="ml-auto flex flex-none items-center gap-3.5 text-[11.5px]">
              <span
                role="group"
                aria-label="阅读模式"
                className="app-no-drag flex items-center rounded-[2px] border border-paper/20 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={mode === 'scroll'}
                  onClick={() => switchMode('scroll')}
                  className={cn(
                    'rounded-[1px] px-2 py-1 text-[9px] transition-colors focus-visible:outline-paper',
                    mode === 'scroll'
                      ? 'bg-paper/15 text-paper'
                      : 'text-paper/45 hover:text-paper/75'
                  )}
                >
                  连续
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'page'}
                  onClick={() => switchMode('page')}
                  className={cn(
                    'rounded-[1px] px-2 py-1 text-[9px] transition-colors focus-visible:outline-paper',
                    mode === 'page'
                      ? 'bg-paper/15 text-paper'
                      : 'text-paper/45 hover:text-paper/75'
                  )}
                >
                  单页
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'double'}
                  onClick={() => switchMode('double')}
                  className={cn(
                    'rounded-[1px] px-2 py-1 text-[9px] transition-colors focus-visible:outline-paper',
                    mode === 'double'
                      ? 'bg-paper/15 text-paper'
                      : 'text-paper/45 hover:text-paper/75'
                  )}
                >
                  双页
                </button>
              </span>
              {mode === 'double' && (
                <span
                  role="group"
                  aria-label="翻页方向"
                  className="app-no-drag flex items-center rounded-[2px] border border-paper/20 p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={direction === 'rtl'}
                    aria-label="右开本，从右往左阅读"
                    onClick={() => setDirection('rtl')}
                    className={cn(
                      'rounded-[1px] px-2 py-1 text-[9px] transition-colors focus-visible:outline-paper',
                      direction === 'rtl'
                        ? 'bg-paper/15 text-paper'
                        : 'text-paper/45 hover:text-paper/75'
                    )}
                  >
                    右开
                  </button>
                  <button
                    type="button"
                    aria-pressed={direction === 'ltr'}
                    aria-label="左开本，从左往右阅读"
                    onClick={() => setDirection('ltr')}
                    className={cn(
                      'rounded-[1px] px-2 py-1 text-[9px] transition-colors focus-visible:outline-paper',
                      direction === 'ltr'
                        ? 'bg-paper/15 text-paper'
                        : 'text-paper/45 hover:text-paper/75'
                    )}
                  >
                    左开
                  </button>
                </span>
              )}
              {mode !== 'scroll' && (
                <span
                  role="group"
                  aria-label="缩放"
                  className="app-no-drag flex items-center rounded-[2px] border border-paper/20 p-0.5"
                >
                  <button
                    type="button"
                    onClick={zoomOut}
                    disabled={zoom <= MIN_ZOOM}
                    aria-label="缩小"
                    className="flex h-6 w-6 items-center justify-center rounded-[1px] text-[12px] leading-none text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(1)}
                    aria-label="重置为 100%"
                    className="min-w-9 px-1 text-center text-[9px] tabular-nums text-paper/80 transition-colors hover:text-paper focus-visible:outline-paper"
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={zoomIn}
                    disabled={zoom >= MAX_ZOOM}
                    aria-label="放大"
                    className="flex h-6 w-6 items-center justify-center rounded-[1px] text-[12px] leading-none text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                  >
                    +
                  </button>
                </span>
              )}
              {!temporary && (
                <button
                  type="button"
                  onClick={() => void setCover()}
                  aria-label="将当前页设为封面"
                  title="设为封面"
                  className="app-no-drag flex size-[26px] flex-none items-center justify-center rounded-[2px] border border-paper/20 text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
                >
                  <ImageIcon aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
                </button>
              )}
              {!temporary && (
                <button
                  type="button"
                  onClick={() => void toggleCurrentBookmark()}
                  aria-label={bookmarked ? '移除当前页书签' : '为当前页加书签'}
                  aria-pressed={bookmarked}
                  title={bookmarked ? '移除书签（B）' : '加书签（B）'}
                  className={cn(
                    'app-no-drag flex size-[26px] flex-none items-center justify-center rounded-[2px] border transition-colors focus-visible:outline-paper',
                    bookmarked
                      ? 'border-tea-soft/50 bg-tea/25 text-tea-soft'
                      : 'border-paper/20 text-paper/70 hover:bg-paper/10 hover:text-paper'
                  )}
                >
                  <BookmarkIcon
                    aria-hidden="true"
                    strokeWidth={1.6}
                    fill={bookmarked ? 'currentColor' : 'none'}
                    className="size-3.5"
                  />
                </button>
              )}
              {!temporary && nextVolume && (
                <button
                  type="button"
                  onClick={() => {
                    flushSave()
                    onOpenVolume(nextVolume.folderPath)
                  }}
                  aria-label={`打开下一卷：${nextVolume.title}`}
                  title={`下一卷：${nextVolume.title}`}
                  className="app-no-drag flex h-[26px] flex-none items-center gap-1 rounded-[2px] border border-paper/20 px-2 text-[9.5px] text-paper/75 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
                >
                  下一卷
                  <ChevronRight aria-hidden="true" strokeWidth={1.8} className="size-3" />
                </button>
              )}
              <span className="tabular-nums text-paper">
                {pageLabel} <span className="text-[#B7AA96]">/ {total}</span>
              </span>
              <span className="rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8.5px] text-[#B7AA96]">
                ESC
              </span>
            </span>
          </div>

          <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 flex h-[84px] items-center justify-between gap-5 bg-gradient-to-t from-reader/95 to-transparent px-7 text-[10px] text-[#C9B9AC]">
            <div className="pointer-events-auto flex items-center gap-4">
              <button
                type="button"
                onClick={event => {
                  event.stopPropagation()
                  openJump()
                }}
                title="跳转到页（G）"
                className="tracking-[.12em] text-paper/80 transition-colors hover:text-paper focus-visible:outline-paper"
              >
                第 {pageLabel} 页
              </button>
              {!temporary && (
                <button
                  type="button"
                  onClick={event => {
                    event.stopPropagation()
                    openBookmarks()
                  }}
                  title="书签列表（B）"
                  className="flex items-center gap-1 text-[9.5px] text-[#B7AA96] transition-colors hover:text-paper focus-visible:outline-paper"
                >
                  <BookmarkIcon aria-hidden="true" strokeWidth={1.6} className="size-3" />
                  书签 {bookmarks.length}
                </button>
              )}
            </div>
            <span className="flex items-center gap-3.5 text-[9.5px] text-[#8C8272]">
              <span>
                {mode !== 'scroll' && <span>划动 / </span>}
                <kbd className="mr-1 rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8.5px] text-[#B7AA96]">
                  空格
                </kbd>
                {mode === 'double' ? '翻屏' : '翻页'}
              </span>
              <span>
                <kbd className="mr-1 rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8.5px] text-[#B7AA96]">
                  G
                </kbd>
                跳页
                <kbd className="mx-1 rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8.5px] text-[#B7AA96]">
                  B
                </kbd>
                书签
              </span>
              <span>
                <kbd className="mr-1 rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8.5px] text-[#B7AA96]">
                  Esc
                </kbd>
                返回
              </span>
              <span>点击画面隐藏工具栏</span>
            </span>
          </div>

          <div className="pointer-events-none absolute bottom-[112px] right-[26px] top-[130px] z-10 w-0.5 overflow-hidden bg-paper/15">
            <span
              className="absolute left-0 h-16 w-0.5 bg-tea-soft"
              style={{ top: `${progress * 100}%`, transform: 'translateY(-50%)' }}
            />
          </div>

          {jumpOpen && (
            <div
              className="absolute inset-0 z-30"
              onClick={event => {
                event.stopPropagation()
                setJumpOpen(false)
              }}
            >
              <div
                className="absolute bottom-[104px] left-1/2 w-[340px] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
                onClick={event => event.stopPropagation()}
              >
                <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                  跳转到页
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    autoFocus
                    type="number"
                    min={1}
                    max={total}
                    value={jumpValue}
                    aria-label="页码"
                    onChange={event => {
                      const value = event.target.value
                      setJumpValue(value)
                      const parsed = Number(value)
                      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= total) {
                        setJumpPage(parsed)
                      }
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        jumpToPage(jumpPage - 1)
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setJumpOpen(false)
                      }
                    }}
                    className="h-9 w-20 rounded-[3px] border border-paper/20 bg-paper/10 px-2 text-[13px] text-paper outline-none transition-colors focus:border-tea-soft"
                  />
                  <span className="text-[11px] text-[#B7AA96]">/ {total}</span>
                  <button
                    type="button"
                    onClick={() => jumpToPage(jumpPage - 1)}
                    className="ml-auto h-9 rounded-button bg-tea px-4 text-[11px] font-medium text-paper-2 transition-colors hover:bg-tea-hi focus-visible:outline-paper"
                  >
                    跳转
                  </button>
                </div>
                <input
                  type="range"
                  min={1}
                  max={total}
                  value={jumpPage}
                  aria-label="页码滑块"
                  onChange={event => {
                    const next = Number(event.target.value)
                    setJumpPage(next)
                    setJumpValue(String(next))
                  }}
                  className="mt-4 w-full accent-[#D9A096]"
                />
                <div className="mt-1 flex justify-between font-mono text-[8.5px] text-[#8C8272]">
                  <span>1</span>
                  <span>{total}</span>
                </div>
                <p className="mt-2 text-[9px] text-[#8C8272]">Enter 跳转 · Esc 关闭</p>
              </div>
            </div>
          )}

          {bookmarksOpen && (
            <div
              className="absolute inset-0 z-30"
              onClick={event => {
                event.stopPropagation()
                setBookmarksOpen(false)
              }}
            >
              <div
                className="absolute bottom-[104px] left-1/2 w-[340px] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
                onClick={event => event.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                    书签
                  </div>
                  <span className="text-[9.5px] text-[#8C8272]">
                    {bookmarks.length} 个
                  </span>
                </div>
                {bookmarks.length === 0 ? (
                  <p className="mt-3 text-[11px] leading-5 text-[#B7AA96]">
                    还没有书签。按 B 或点顶部的书签按钮，把当前页记下来。
                  </p>
                ) : (
                  <div className="mt-2 max-h-[260px] overflow-y-auto">
                    {bookmarks.map(page => (
                      <div
                        key={page}
                        className="flex items-center gap-2 border-b border-paper/10 last:border-b-0"
                      >
                        <button
                          type="button"
                          onClick={() => jumpToPage(page)}
                          className="flex-1 py-2 text-left text-[12px] text-paper transition-colors hover:text-tea-soft focus-visible:outline-paper"
                        >
                          第 {page + 1} 页
                        </button>
                        <button
                          type="button"
                          aria-label={`移除第 ${page + 1} 页书签`}
                          onClick={() => void removeBookmark(page)}
                          className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
                        >
                          <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <p className="mt-2 text-[9px] text-[#8C8272]">点击书签跳转 · Esc 关闭</p>
              </div>
            </div>
          )}
        </>
      )}

      {coverNotice && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-24 left-1/2 z-30 -translate-x-1/2 rounded-[3px] border border-paper/15 bg-paper/95 px-3 py-1.5 text-[10px] tracking-[.06em] text-ink shadow-menu"
        >
          {coverNotice}
        </div>
      )}
    </div>
  )
}
