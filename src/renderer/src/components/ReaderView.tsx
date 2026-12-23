import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, WheelEvent as ReactWheelEvent } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import {
  ArrowUpDown,
  Bookmark as BookmarkIcon,
  EyeOff,
  Image as ImageIcon,
  Keyboard,
  List,
  RotateCcw,
  X
} from 'lucide-react'
import {
  buildSpreads,
  clampPageIndex,
  clampScrollStep,
  clampZoom,
  clickPagingStep,
  clickZoneForFraction,
  FALLBACK_PAGE_ASPECT,
  horizontalWheelDelta,
  isFinishedAt,
  layoutSpread,
  MAX_ZOOM,
  MIN_ZOOM,
  pageProgress,
  pageStepProgress,
  readerArrowStep,
  scrollStepPx,
  spreadIndexForPage
} from '@shared/readerMath'
import type {
  ComicPageState,
  ComicSummary,
  OpenComicResult,
  PageSize
} from '@shared/types'
import type { HiddenPage } from '@shared/hiddenPages'
import { isDocRef } from '@shared/pageRef'
import { saveReaderProgress } from '@shared/readerPersistence'
import {
  carryReaderPrefs,
  clearVolumeReaderPrefs,
  DEFAULT_READER_PREFS,
  getReaderDefaults,
  parseReadingDirection,
  parseReadingMode,
  parseScrollStep,
  parseZoomPref,
  READER_VOLUME_PREF_KEYS,
  readerPrefKey,
  type ReaderDefaults,
  type ReadingDirection,
  type ReadingMode
} from '@shared/readerPrefs'
import {
  MAX_PRELOAD_CACHE,
  planPreloadTargets,
  trimPreloadCache
} from '@shared/readerPreload'
import { api, comicUrl } from '../api'
import { volumeFolderName } from '@shared/comicMeta'
import { cn } from '../lib/cn'
import { useReadingTimer } from '../lib/useReadingTimer'
import { ReaderPage } from './ReaderPage'
import { VolumeBoundaryPrompt } from './VolumeBoundaryPrompt'
import { HiddenPagesDialog } from './HiddenPagesDialog'
import { ReaderVolumeDrawer } from './ReaderVolumeDrawer'
import { ScrollStepControls } from './ScrollStepControls'
import {
  ReaderBottomBar,
  ReaderOverflowMenu,
  ReaderShortcutSheet,
  ReaderTopBar,
  readerBottomButton,
  readerChromeButton,
  readerSegmentedButton,
  type ReaderMenuItem,
  type ReaderShortcutGroup
} from './ReaderChrome'

const ZOOM_STEP = 0.25

/** 撤销隐藏的浮动提示:记录刚隐藏的页引用与提示文案 */
interface UndoNotice {
  refs: string[]
  text: string
}

function storedPref(volumePath: string, key: string): string | null {
  try {
    return localStorage.getItem(readerPrefKey(volumePath, key))
  } catch {
    return null
  }
}

function readReaderDefaults(): ReaderDefaults {
  try {
    return getReaderDefaults(localStorage)
  } catch {
    return DEFAULT_READER_PREFS
  }
}

function initialScrollStepOverride(volumePath: string): number | null {
  return parseScrollStep(storedPref(volumePath, 'scroll-step'))
}

function ReaderHeader() {
  return <div className="h-[76px]" aria-hidden="true" />
}

function motionBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

export function ReaderView(props: {
  detail: OpenComicResult
  volumes: ComicSummary[]
  onExit(): void
  onOpenVolume(volumePath: string): void
  exitLabel?: string
}) {
  const { detail, volumes, onExit, onOpenVolume, exitLabel = '返回书架' } = props
  useReadingTimer(detail.temporary ? null : detail.folderPath)
  const temporary = detail.temporary === true
  const folderName = volumeFolderName(detail.folderPath)
  const [pages, setPages] = useState<string[]>(() => [...detail.imagePaths])
  const total = pages.length
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const initialIndex = Math.min(
    Math.max(detail.lastPageIndex, 0),
    Math.max(total - 1, 0)
  )
  // 尺寸缓存以页面引用为键,页序列变化时不会错位
  const [aspectsByRef, setAspectsByRef] = useState<Map<string, number>>(
    () => new Map()
  )
  const [pageSizesByRef, setPageSizesByRef] = useState<Map<string, PageSize>>(
    () => new Map()
  )
  const defaultsRef = useRef<ReaderDefaults | null>(null)
  if (!defaultsRef.current) defaultsRef.current = readReaderDefaults()
  const readerDefaults = defaultsRef.current
  const [mode, setMode] = useState<ReadingMode>(
    () => parseReadingMode(storedPref(detail.folderPath, 'mode')) ?? readerDefaults.mode
  )
  const [modeOverride, setModeOverride] = useState(
    () => parseReadingMode(storedPref(detail.folderPath, 'mode')) !== null
  )
  const [direction, setDirection] = useState<ReadingDirection>(
    () =>
      parseReadingDirection(storedPref(detail.folderPath, 'direction')) ??
      readerDefaults.direction
  )
  const [directionOverride, setDirectionOverride] = useState(
    () => parseReadingDirection(storedPref(detail.folderPath, 'direction')) !== null
  )
  const [pageIndex, setPageIndex] = useState(initialIndex)
  const [coverNotice, setCoverNotice] = useState<string | null>(null)
  const [chromeVisible, setChromeVisible] = useState(mode === 'scroll')
  const [progress, setProgress] = useState(detail.progress)
  const [zoom, setZoom] = useState(
    () => parseZoomPref(storedPref(detail.folderPath, 'zoom')) ?? readerDefaults.zoom
  )
  const [zoomOverride, setZoomOverride] = useState(
    () => parseZoomPref(storedPref(detail.folderPath, 'zoom')) !== null
  )
  const [scrollStepDefault] = useState(() => readerDefaults.scrollStep)
  const [scrollStepOverride, setScrollStepOverride] = useState<number | null>(
    () => initialScrollStepOverride(detail.folderPath)
  )
  const clickPaging = readerDefaults.clickPaging
  const scrollStep = scrollStepOverride ?? scrollStepDefault
  const [stepOpen, setStepOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const stepBoxRef = useRef<HTMLDivElement>(null)
  const [bookmarks, setBookmarks] = useState<number[]>(() =>
    detail.bookmarks.map(item => item.pageIndex)
  )
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [volumesOpen, setVolumesOpen] = useState(false)
  const [jumpOpen, setJumpOpen] = useState(false)
  const [jumpValue, setJumpValue] = useState('')
  const [jumpPage, setJumpPage] = useState(1)
  const [prevDismissed, setPrevDismissed] = useState(false)
  const [nextDismissed, setNextDismissed] = useState(false)
  const [hiddenPages, setHiddenPages] = useState<HiddenPage[]>([])
  const [hiddenOpen, setHiddenOpen] = useState(false)
  const [undoNotice, setUndoNotice] = useState<UndoNotice | null>(null)
  // 滚动模式读到最底部(供卷末提示卡用):随滚动进度维护
  const [scrollAtEnd, setScrollAtEnd] = useState(false)
  // 普通卷挂载期才取一次隐藏列表;取回后才知道是否为全隐藏卷
  const [hiddenListLoaded, setHiddenListLoaded] = useState(false)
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
  const totalRef = useRef(total)
  const pendingNavRef = useRef<number | null>(null)
  const busyRef = useRef(false)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // applyPageState 每次自增;挂载期隐藏列表取回结果仅在 epoch 未变时生效
  const hiddenEpochRef = useRef(0)
  const probedRefsRef = useRef<Set<string>>(new Set())
  const preloadCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())

  const handlePageSize = useCallback(
    (pageRef: string, size: PageSize) => {
      if (size.width <= 0 || size.height <= 0) return
      const aspect = size.width / size.height
      setAspectsByRef(prev => {
        if (prev.get(pageRef) === aspect) return prev
        const next = new Map(prev)
        next.set(pageRef, aspect)
        return next
      })
      setPageSizesByRef(prev => {
        const current = prev.get(pageRef)
        if (current?.width === size.width && current?.height === size.height) {
          return prev
        }
        const next = new Map(prev)
        next.set(pageRef, size)
        return next
      })
    },
    []
  )

  // 布局函数仍按页下标取宽高比,这里把引用键的缓存展开成与页序列对齐的数组
  const aspects = useMemo(
    () => pages.map(page => aspectsByRef.get(page) ?? null),
    [pages, aspectsByRef]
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

  // 卸载兜底保存等挂载期闭包引用的页数,用 ref 保持实时
  useEffect(() => {
    totalRef.current = total
  }, [total])

  // 隐藏页列表:进阅读器时取一次,之后由 hide/restore 返回的状态维护。
  // 取回结果用 epoch 校验:期间若已应用过 hide/restore 状态则丢弃陈旧列表
  useEffect(() => {
    if (temporary) return
    let mounted = true
    const epoch = hiddenEpochRef.current
    void api
      .getHiddenPages(detail.folderPath)
      .then(list => {
        if (!mounted || hiddenEpochRef.current !== epoch) return
        setHiddenPages(list)
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setHiddenListLoaded(true)
      })
    return () => {
      mounted = false
    }
  }, [detail.folderPath, temporary])

  // 按卷覆盖：只有在本卷主动改过才写入，否则删除键并跟随全局默认
  useEffect(() => {
    try {
      const key = readerPrefKey(detail.folderPath, 'mode')
      if (modeOverride) localStorage.setItem(key, mode)
      else localStorage.removeItem(key)
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [mode, modeOverride, detail.folderPath])

  useEffect(() => {
    try {
      const key = readerPrefKey(detail.folderPath, 'direction')
      if (directionOverride) localStorage.setItem(key, direction)
      else localStorage.removeItem(key)
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [direction, directionOverride, detail.folderPath])

  useEffect(() => {
    try {
      const key = readerPrefKey(detail.folderPath, 'zoom')
      if (zoomOverride) localStorage.setItem(key, String(zoom))
      else localStorage.removeItem(key)
    } catch {
      // localStorage may be unavailable; the session default still works
    }
  }, [zoom, zoomOverride, detail.folderPath])

  useEffect(() => {
    try {
      const key = readerPrefKey(detail.folderPath, 'scroll-step')
      if (scrollStepOverride === null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(scrollStepOverride))
    } catch {
      // localStorage may be unavailable; the session override still works
    }
  }, [scrollStepOverride, detail.folderPath])

  useEffect(() => {
    if (!stepOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (
        event.target instanceof Node &&
        stepBoxRef.current?.contains(event.target)
      ) {
        return
      }
      setStepOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [stepOpen])

  useEffect(() => {
    if (!chromeVisible) {
      setStepOpen(false)
      setMenuOpen(false)
      setShortcutsOpen(false)
    }
    if (mode !== 'scroll') setStepOpen(false)
  }, [chromeVisible, mode])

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
      setZoomOverride(true)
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
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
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
    // 滚动模式是否到底:距底部 2px 内视为卷末(供卷边界提示与续读判定)
    setScrollAtEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 2)
    const now = Date.now()
    if (force || now - lastPaintRef.current > 200) {
      lastPaintRef.current = now
      setProgress(p)
    }
  }, [])

  // 尺寸探测:图片卷保持全量分批;文档页只探测初始页和邻近页,其余由 ReaderPage 回填
  useEffect(() => {
    if (pages.length === 0) return
    let cancelled = false
    const target = initialIndex
    const isDocumentVolume = detail.kind !== 'images'
    const offsets = isDocumentVolume ? [-2, -1, 1, 2] : [-1, 1]
    const near = offsets
      .map(offset => target + offset)
      .filter(
        index => index >= 0 && index < pages.length && index !== target
      )

    const apply = (pageRef: string, width: number, height: number): void => {
      if (cancelled || width <= 0 || height <= 0) return
      probedRefsRef.current.add(pageRef)
      handlePageSize(pageRef, { width, height })
    }

    const probe = (pageRef: string) =>
      new Promise<void>(resolve => {
        // 页序变化(隐藏/恢复)会重跑本探测;已探测过的引用直接跳过
        if (probedRefsRef.current.has(pageRef)) {
          resolve()
          return
        }
        if (isDocRef(pageRef)) {
          void api
            .getPageSize(pageRef)
            .then(size => {
              if (size) apply(pageRef, size.width, size.height)
            })
            .catch(() => {})
            .finally(resolve)
          return
        }

        const img = new Image()
        const fallback = (): void => {
          void api
            .getPageSize(pageRef)
            .then(size => {
              if (size) apply(pageRef, size.width, size.height)
            })
            .catch(() => {})
            .finally(resolve)
        }
        img.onload = () => {
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            apply(pageRef, img.naturalWidth, img.naturalHeight)
            resolve()
          } else {
            fallback()
          }
        }
        img.onerror = fallback
        img.src = comicUrl(pageRef)
      })

    void (async () => {
      await probe(pages[target])
      if (cancelled) return
      await Promise.all(near.map(index => probe(pages[index])))
      if (cancelled || isDocumentVolume) return
      const skip = new Set([target, ...near])
      const rest = pages.map((_, index) => index).filter(index => !skip.has(index))
      for (let k = 0; k < rest.length; k += 8) {
        if (cancelled) return
        await Promise.all(rest.slice(k, k + 8).map(index => probe(pages[index])))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [pages, detail.kind, initialIndex, handlePageSize])

  // 预加载下一页/下两页与前页，并限制缓存上限；换卷后清理过时任务
  useEffect(() => {
    const cache = preloadCacheRef.current
    if (mode === 'scroll') {
      for (const [key, image] of cache) {
        image.onload = null
        image.onerror = null
        image.src = ''
        cache.delete(key)
      }
      return
    }
    const center =
      mode === 'double'
        ? (activeSpread?.end ?? pageIndex)
        : pageIndex
    const targetIndexes = planPreloadTargets(center, pages.length)
    const needed = new Set<string>()
    if (pages[pageIndex]) needed.add(pages[pageIndex])
    if (mode === 'double' && activeSpread) {
      for (let i = activeSpread.start; i <= activeSpread.end; i += 1) {
        if (pages[i]) needed.add(pages[i])
      }
    }
    for (const index of targetIndexes) {
      const path = pages[index]
      if (path) needed.add(path)
    }
    trimPreloadCache(cache, needed, MAX_PRELOAD_CACHE, (_key, image) => {
      image.onload = null
      image.onerror = null
      image.src = ''
    })
    for (const index of targetIndexes) {
      const path = pages[index]
      if (!path || cache.has(path)) continue
      const image = new Image()
      image.decoding = 'async'
      image.onerror = () => {
        if (cache.get(path) === image) cache.delete(path)
      }
      cache.set(path, image)
      image.src = comicUrl(path)
    }
  }, [mode, pageIndex, pages, activeSpread])

  useEffect(() => {
    return () => {
      const cache = preloadCacheRef.current
      for (const image of cache.values()) {
        image.onload = null
        image.onerror = null
        image.src = ''
      }
      cache.clear()
    }
  }, [])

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
    const finished = isFinishedAt(
      endIndexRef.current,
      totalRef.current,
      progressRef.current
    )
    void saveReaderProgress(api, detail, index, progressRef.current, finished)
  }

  function switchVolume(volumePath: string): void {
    if (volumePath === detail.folderPath) {
      setVolumesOpen(false)
      return
    }
    flushSave()
    try {
      const write = (key: string, value: string, override: boolean): void => {
        const storageKey = readerPrefKey(detail.folderPath, key)
        if (override) localStorage.setItem(storageKey, value)
        else localStorage.removeItem(storageKey)
      }
      write('mode', mode, modeOverride)
      write('direction', direction, directionOverride)
      write('zoom', String(zoom), zoomOverride)
      write('scroll-step', String(scrollStepOverride ?? ''), scrollStepOverride !== null)
      carryReaderPrefs(localStorage, detail.folderPath, volumePath, [
        'mode',
        'direction',
        'zoom',
        'scroll-step'
      ])
    } catch {
      // localStorage 不可用时仍允许切卷
    }
    setVolumesOpen(false)
    onOpenVolume(volumePath)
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
        const finished = isFinishedAt(endIndexRef.current, total, progressRef.current)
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

  /** 当前可视锚点:单页/滚动取当前页,双页取当前跨页起始页 */
  function currentAnchorIndex(): number {
    if (mode !== 'double') return pageIndexRef.current
    const spread = spreads[spreadIndexForPage(spreads, pageIndexRef.current)]
    return spread?.start ?? pageIndexRef.current
  }

  function currentBookmarkIndex(): number {
    return currentAnchorIndex()
  }

  function jumpToPage(target: number): void {
    const index = clampPageIndex(target, total)
    if (mode === 'scroll') {
      virtuosoRef.current?.scrollToIndex({ index, align: 'start' })
      requestAnimationFrame(() => paintProgress(false, true))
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

  function turnPage(step: number): void {
    if (mode === 'double') {
      goToSpread(spreadIndexForPage(spreads, pageIndexRef.current) + step)
    } else {
      goToPage(pageIndexRef.current + step)
    }
  }

  function switchMode(next: ReadingMode, markOverride = true): void {
    if (next === mode) {
      if (markOverride) setModeOverride(true)
      return
    }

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
    setModeOverride(markOverride)
    setMode(next)
  }

  function changeDirection(next: ReadingDirection): void {
    setDirection(next)
    setDirectionOverride(true)
  }

  function changeZoom(next: number): void {
    setZoom(clampZoom(next))
    setZoomOverride(true)
  }

  function zoomIn(): void {
    setZoom(current => clampZoom(current + ZOOM_STEP))
    setZoomOverride(true)
  }

  function zoomOut(): void {
    setZoom(current => clampZoom(current - ZOOM_STEP))
    setZoomOverride(true)
  }

  const hasPrefOverrides =
    modeOverride ||
    directionOverride ||
    zoomOverride ||
    scrollStepOverride !== null

  function resetReaderPrefs(): void {
    try {
      clearVolumeReaderPrefs(localStorage, detail.folderPath, READER_VOLUME_PREF_KEYS)
    } catch {
      // localStorage 不可用时仍恢复本会话默认值
    }
    const defaults = defaultsRef.current ?? DEFAULT_READER_PREFS
    setModeOverride(false)
    setDirectionOverride(false)
    setZoomOverride(false)
    setScrollStepOverride(null)
    if (defaults.mode !== modeRef.current) switchMode(defaults.mode, false)
    setDirection(defaults.direction)
    setZoom(clampZoom(defaults.zoom))
    showNotice('已恢复默认阅读设置')
  }

  function changeScrollStep(next: number): void {
    setScrollStepOverride(clampScrollStep(next))
  }

  function resetScrollStep(): void {
    setScrollStepOverride(null)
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
    const pagePath = pages[index]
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

  /** 当前要隐藏的页引用:单页/滚动一页,双页整个跨页 */
  function currentHideRefs(): string[] {
    if (mode !== 'double') {
      const page = pages[pageIndexRef.current]
      return page ? [page] : []
    }
    const spread = spreads[spreadIndexForPage(spreads, pageIndexRef.current)]
    if (!spread) return []
    return pages.slice(spread.start, spread.end + 1)
  }

  function visibilityFailureText(
    reason: 'invalid' | 'not-found' | 'last-page'
  ): string {
    if (reason === 'last-page') return '至少保留一页'
    if (reason === 'not-found') return '卷不存在'
    return '页面状态无效'
  }

  /**
   * 应用 hide/restore 返回的可见页状态:换页序列、书签、进度与隐藏列表,
   * 并把阅读器挪到新的续读位置(导航延后到 pages 重渲染之后,见下方 effect)
   */
  function applyPageState(state: ComicPageState): void {
    hiddenEpochRef.current += 1
    totalRef.current = state.imagePaths.length
    pendingNavRef.current = state.lastPageIndex
    setPages([...state.imagePaths])
    setBookmarks(state.bookmarks.map(item => item.pageIndex))
    progressRef.current = state.progress
    setProgress(state.progress)
    setHiddenPages(state.hiddenPages)
  }

  function showUndoNotice(refs: string[], text: string): void {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
    setUndoNotice({ refs, text })
    undoTimerRef.current = setTimeout(() => setUndoNotice(null), 6000)
  }

  function clearUndoNotice(): void {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setUndoNotice(null)
  }

  async function hideCurrent(): Promise<void> {
    if (temporary || busyRef.current) return
    const refs = currentHideRefs()
    if (refs.length === 0) return
    const anchor = currentAnchorIndex()
    busyRef.current = true
    try {
      const result = await api.hidePages(detail.folderPath, refs, anchor)
      if (result.ok) {
        applyPageState(result.state)
        showUndoNotice(
          refs,
          refs.length > 1
            ? `已隐藏 ${refs.length} 页`
            : `已隐藏第 ${anchor + 1} 页`
        )
      } else {
        showNotice(visibilityFailureText(result.reason))
      }
    } catch {
      showNotice('隐藏失败')
    } finally {
      busyRef.current = false
    }
  }

  async function undoHide(): Promise<void> {
    if (busyRef.current) return
    const refs = undoNotice?.refs
    if (!refs || refs.length === 0) {
      clearUndoNotice()
      return
    }
    clearUndoNotice()
    busyRef.current = true
    try {
      const result = await api.restorePages(
        detail.folderPath,
        refs,
        currentAnchorIndex()
      )
      if (result.ok) {
        applyPageState(result.state)
      } else {
        showNotice(`恢复失败：${visibilityFailureText(result.reason)}`)
      }
    } catch {
      showNotice('恢复失败')
    } finally {
      busyRef.current = false
    }
  }

  async function restoreFromDialog(pageRef: string): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const result = await api.restorePages(
        detail.folderPath,
        [pageRef],
        currentAnchorIndex()
      )
      if (result.ok) {
        clearUndoNotice()
        applyPageState(result.state)
        if (result.state.hiddenPages.length === 0) setHiddenOpen(false)
      } else {
        showNotice(`恢复失败：${visibilityFailureText(result.reason)}`)
      }
    } catch {
      showNotice('恢复失败')
    } finally {
      busyRef.current = false
    }
  }

  async function restoreAllFromDialog(): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const result = await api.restoreAllHiddenPages(
        detail.folderPath,
        currentAnchorIndex()
      )
      if (result.ok) {
        clearUndoNotice()
        applyPageState(result.state)
        setHiddenOpen(false)
      } else {
        showNotice(`恢复失败：${visibilityFailureText(result.reason)}`)
      }
    } catch {
      showNotice('恢复失败')
    } finally {
      busyRef.current = false
    }
  }

  function handlePageWheel(event: ReactWheelEvent<HTMLDivElement>): void {
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
    const raw = horizontal ? event.deltaX : event.deltaY
    const delta = event.deltaMode === 1 ? raw * 16 : raw
    if (!delta) return
    const oriented = horizontalWheelDelta(delta, horizontal, direction)

    wheelDeltaRef.current += oriented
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
    turnPage(step)
  }

  function handleSurfaceClick(event: ReactMouseEvent<HTMLDivElement>): void {
    const target = event.target instanceof Element ? event.target : null
    if (
      target?.closest(
        'button, a, input, textarea, select, label, [role="dialog"], [role="menu"], [role="status"], header, footer'
      )
    ) {
      return
    }
    if (chromeVisible && (event.clientY < 84 || event.clientY > window.innerHeight - 68)) {
      return
    }
    if (mode === 'scroll' || !clickPaging || zoom > 1) {
      setChromeVisible(visible => !visible)
      return
    }
    const fraction = event.clientX / Math.max(window.innerWidth, 1)
    const zone = clickZoneForFraction(fraction)
    if (zone === 'center') {
      setChromeVisible(visible => !visible)
      return
    }
    const step = clickPagingStep(zone, direction)
    if (step !== null) turnPage(step)
  }

  // 卷边界:滚动模式看滚动位置,单页看当前页,双页看当前跨页
  const atStart = mode === 'double' ? spreadIndex === 0 : pageIndex === 0
  const atEnd =
    mode === 'scroll'
      ? scrollAtEnd
      : mode === 'page'
        ? pageIndex >= total - 1
        : spreads.length > 0 && spreadIndex === spreads.length - 1
  const prevVolume = temporary ? null : detail.previousVolume
  const nextVolume = temporary ? null : detail.nextVolume
  const showPrev = atStart && prevVolume !== null && !prevDismissed
  const showNext = atEnd && nextVolume !== null && !nextDismissed

  // 键盘:单页/双页翻页 / 连续翻滚 / 首尾 / 退出
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (menuOpen) return

      if (
        volumesOpen &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'v'
      ) {
        e.preventDefault()
        setVolumesOpen(false)
        return
      }

      if (
        jumpOpen ||
        bookmarksOpen ||
        hiddenOpen ||
        volumesOpen ||
        stepOpen ||
        shortcutsOpen
      ) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setJumpOpen(false)
          setBookmarksOpen(false)
          setHiddenOpen(false)
          setVolumesOpen(false)
          setStepOpen(false)
          setShortcutsOpen(false)
        }
        return
      }

      if (
        target?.closest('button, a') &&
        (e.key === ' ' || e.key === 'Enter')
      ) {
        return
      }

      // 边界提示卡显示时,Esc 先关卡片而不是退出(无页的空状态除外)
      if (e.key === 'Escape' && total > 0 && (showPrev || showNext)) {
        e.preventDefault()
        if (showPrev) setPrevDismissed(true)
        if (showNext) setNextDismissed(true)
        return
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key.toLowerCase() === 'v') {
          e.preventDefault()
          setVolumesOpen(true)
          return
        }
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
        if (e.key.toLowerCase() === 'h') {
          e.preventDefault()
          if (!e.repeat) void hideCurrent()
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
            changeZoom(1)
            return
          }
        }

        let step = 0
        if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') step = 1
        else if (e.key === 'ArrowUp' || e.key === 'PageUp') step = -1
        else if (e.key === 'ArrowRight') step = readerArrowStep('ArrowRight', direction)
        else if (e.key === 'ArrowLeft') step = readerArrowStep('ArrowLeft', direction)

        if (step !== 0) {
          e.preventDefault()
          turnPage(step)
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

      const screen = scrollStepPx(window.innerHeight, scrollStep)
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
  }, [
    detail,
    mode,
    direction,
    onExit,
    total,
    spreads,
    jumpOpen,
    bookmarksOpen,
    hiddenOpen,
    stepOpen,
    menuOpen,
    shortcutsOpen,
    scrollStep,
    showPrev,
    showNext,
    volumesOpen
  ])

  // 卸载兜底保存
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (!scrolledRef.current) return
      const index =
        modeRef.current === 'double' ? endIndexRef.current : pageIndexRef.current
      const finished = isFinishedAt(
        endIndexRef.current,
        totalRef.current,
        progressRef.current
      )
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

  // 隐藏/恢复后导航:等 pages 重渲染拿到新的 total/spreads 再挪位置,
  // 这样 goToPage/goToSpread/scrollToIndex 用的都是新页序列
  useEffect(() => {
    if (pendingNavRef.current === null) return
    const target = clampPageIndex(pendingNavRef.current, total)
    pendingNavRef.current = null
    if (mode === 'scroll') {
      virtuosoRef.current?.scrollToIndex({ index: target, align: 'start' })
      pageIndexRef.current = target
      endIndexRef.current = target
      setPageIndex(target)
      scrolledRef.current = true
      scheduleSave()
    } else if (mode === 'double') {
      goToSpread(spreadIndexForPage(spreads, target))
    } else {
      goToPage(target)
    }
  }, [pages, mode, total, spreads])

  // 关闭过的卷边界提示,在离开该边界后重新显示
  useEffect(() => {
    if (!atStart) setPrevDismissed(false)
  }, [atStart])
  useEffect(() => {
    if (!atEnd) setNextDismissed(false)
  }, [atEnd])

  if (pages.length === 0) {
    // 临时卷维持原样直接退出;普通卷等隐藏列表取回后再决定
    if (temporary) {
      void exitReader()
      return null
    }
    if (!hiddenListLoaded) return null
    if (hiddenPages.length === 0) {
      void exitReader()
      return null
    }
    // 全部页都被隐藏:给恢复入口而不是把用户困在无法打开的卷里
    return (
      <div className="relative h-screen overflow-hidden bg-reader text-paper [color-scheme:dark]">
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-reader/95 text-center">
          <p className="font-display text-[18px] tracking-[.08em] text-paper">
            此卷所有页均已隐藏
          </p>
          <p className="text-[11px] leading-5 text-[#B7AA96]">
            恢复页面后即可继续阅读，也可以打开面板逐页选择。
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void restoreAllFromDialog()}
              className="h-9 rounded-button bg-tea px-4 text-[12px] font-medium text-paper-2 transition-colors hover:bg-tea-hi focus-visible:outline-paper"
            >
              恢复全部隐藏页
            </button>
            <button
              type="button"
              onClick={() => setHiddenOpen(true)}
              className="h-9 rounded-button border border-paper/20 px-4 text-[12px] text-paper/80 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
            >
              打开隐藏页面板
            </button>
          </div>
        </div>
        <HiddenPagesDialog
          open={hiddenOpen}
          hiddenPages={hiddenPages}
          onRestore={pageRef => restoreFromDialog(pageRef)}
          onRestoreAll={() => restoreAllFromDialog()}
          onOpenChange={setHiddenOpen}
        />
      </div>
    )
  }

  const pageLabel =
    mode === 'double' && activeSpread
      ? activeSpread.start === activeSpread.end
        ? `${activeSpread.start + 1}`
        : `${activeSpread.start + 1}–${activeSpread.end + 1}`
      : `${pageIndex + 1}`
  const bookmarked = bookmarks.includes(currentBookmarkIndex())
  // 三层浮层自下而上让位:卷边界卡片(bottom-72) → 操作提示 → 撤销提示,同时出现时依次上移
  const boundaryVisible = showPrev || showNext
  const coverNoticeBottom = boundaryVisible ? 120 : 70
  const undoToastBottom = boundaryVisible
    ? coverNotice
      ? 152
      : 140
    : coverNotice
      ? 122
      : 90

  const menuItems: ReaderMenuItem[] = []
  if (!temporary && volumes.length > 0) {
    menuItems.push({
      key: 'volumes',
      label: '卷列表',
      icon: <List strokeWidth={1.6} className="size-3.5" />,
      shortcut: 'V',
      onSelect: () => setVolumesOpen(true)
    })
  }
  if (!temporary) {
    menuItems.push({
      key: 'cover',
      label: '设为封面',
      icon: <ImageIcon strokeWidth={1.6} className="size-3.5" />,
      separatorBefore: menuItems.length > 0,
      onSelect: () => void setCover()
    })
    menuItems.push({
      key: 'hide',
      label: mode === 'double' ? '隐藏这两页' : '隐藏此页',
      icon: <EyeOff strokeWidth={1.6} className="size-3.5" />,
      shortcut: 'H',
      onSelect: () => void hideCurrent()
    })
    if (hiddenPages.length > 0) {
      menuItems.push({
        key: 'hidden-pages',
        label: `隐藏页（${hiddenPages.length}）`,
        icon: <EyeOff strokeWidth={1.6} className="size-3.5" />,
        separatorBefore: true,
        onSelect: () => setHiddenOpen(true)
      })
    }
  }
  if (hasPrefOverrides) {
    menuItems.push({
      key: 'reset-prefs',
      label: '恢复默认阅读设置',
      icon: <RotateCcw strokeWidth={1.6} className="size-3.5" />,
      separatorBefore: menuItems.length > 0,
      onSelect: resetReaderPrefs
    })
  }
  const shortcutGroups: ReaderShortcutGroup[] = [
    {
      title: '阅读',
      items: [
        { keys: ['↑', '↓', '←', '→'], label: '翻页 / 滚动' },
        { keys: ['空格'], label: mode === 'double' ? '翻屏' : '翻页' }
      ]
    },
    {
      title: '导航',
      items: [
        { keys: ['G'], label: '跳转到页' },
        ...(!temporary
          ? [
              { keys: ['B'], label: '书签' },
              { keys: ['H'], label: '隐藏此页' }
            ]
          : []),
        ...(!temporary && volumes.length > 0
          ? [{ keys: ['V'], label: '卷列表' }]
          : []),
        { keys: ['Esc'], label: '返回书架' }
      ]
    }
  ]

  return (
    <div
      className="relative h-screen overflow-hidden bg-reader text-paper [color-scheme:dark]"
      onClick={handleSurfaceClick}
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
          data={pages}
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
                  size={pageSizesByRef.get(path) ?? null}
                  alt={`第 ${index + 1} 页`}
                  loading="lazy"
                  className="h-full w-full"
                  imageClassName="h-full w-full object-contain"
                  onSize={size => handlePageSize(path, size)}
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
          totalListHeightChanged={() => {
            requestAnimationFrame(() => paintProgress(false))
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
                <ReaderPage
                  path={pages[pageIndex]}
                  size={pageSizesByRef.get(pages[pageIndex]) ?? null}
                  alt={`第 ${pageIndex + 1} 页`}
                  className="h-full w-full shadow-[0_0_0_1px_rgba(245,238,226,.06),0_40px_100px_-40px_rgba(0,0,0,.9)]"
                  imageClassName="h-full w-full object-contain"
                  onSize={size => handlePageSize(pages[pageIndex], size)}
                />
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
                      <ReaderPage
                        path={pages[page.index]}
                        size={pageSizesByRef.get(pages[page.index]) ?? null}
                        alt={`第 ${page.index + 1} 页`}
                        className="h-full w-full"
                        imageClassName="h-full w-full object-contain"
                        onSize={size => handlePageSize(pages[page.index], size)}
                      />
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

          <ReaderTopBar
            title={`${detail.seriesTitle} · ${detail.volumeTitle}`}
            subtitle={
              [detail.author, folderName !== detail.volumeTitle ? folderName : null]
                .filter(Boolean)
                .join(' · ') || undefined
            }
            badge={
              temporary ? (
                <span className="flex-none rounded-[2px] border border-tea-soft/40 bg-tea/20 px-1.5 py-0.5 text-[8.5px] tracking-[.1em] text-tea-soft">
                  临时
                </span>
              ) : undefined
            }
            titleAriaLabel="打开卷列表"
            onTitleClick={
              !temporary && volumes.length > 0
                ? () => setVolumesOpen(true)
                : undefined
            }
            exitLabel={exitLabel}
            onExit={() => void exitReader()}
          >
            <span
              role="group"
              aria-label="阅读模式"
              className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
            >
              {(['scroll', 'page', 'double'] as const).map(item => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={mode === item}
                  onClick={() => switchMode(item)}
                  className={readerSegmentedButton(mode === item)}
                >
                  {item === 'scroll' ? '连续' : item === 'page' ? '单页' : '双页'}
                </button>
              ))}
            </span>
            {(mode === 'page' || mode === 'double') && (
              <span
                role="group"
                aria-label="翻页方向"
                className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={direction === 'rtl'}
                  aria-label="右开本，从右往左阅读"
                  onClick={() => changeDirection('rtl')}
                  className={readerSegmentedButton(direction === 'rtl')}
                >
                  右开
                </button>
                <button
                  type="button"
                  aria-pressed={direction === 'ltr'}
                  aria-label="左开本，从左往右阅读"
                  onClick={() => changeDirection('ltr')}
                  className={readerSegmentedButton(direction === 'ltr')}
                >
                  左开
                </button>
              </span>
            )}
            {mode === 'scroll' && (
              <div ref={stepBoxRef} className="relative">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={stepOpen}
                  aria-controls={stepOpen ? 'reader-scroll-step' : undefined}
                  title="调整连续滚动步长"
                  onClick={() => setStepOpen(open => !open)}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-[3px] border border-paper/15 bg-reader/35 px-2.5 text-[9.5px] transition-colors hover:border-paper/25 hover:bg-paper/10 hover:text-paper focus-visible:outline-paper',
                    stepOpen
                      ? 'border-paper/25 bg-paper/15 text-paper'
                      : 'text-paper/70'
                  )}
                >
                  <ArrowUpDown
                    aria-hidden="true"
                    strokeWidth={1.6}
                    className="size-3"
                  />
                  步长 <span className="tabular-nums">{scrollStep}%</span>
                </button>
                {stepOpen && (
                  <div
                    id="reader-scroll-step"
                    role="dialog"
                    aria-label="连续滚动步长"
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        setStepOpen(false)
                      }
                    }}
                    className="absolute right-0 top-[calc(100%+10px)] z-30 w-[296px] rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                        滚动步长
                      </span>
                      <span className="font-display text-[20px] font-semibold tabular-nums leading-none text-paper">
                        {scrollStep}%
                      </span>
                    </div>
                    <p className="mt-1.5 text-[9px] leading-4 text-[#8C8272]">
                      {scrollStepOverride === null
                        ? `当前卷跟随默认 · ${scrollStepDefault}%`
                        : `当前卷自定义 · 默认 ${scrollStepDefault}%`}
                    </p>
                    <div className="mt-3">
                      <ScrollStepControls
                        value={scrollStep}
                        onChange={changeScrollStep}
                        theme="dark"
                        resetLabel={`跟随默认（${scrollStepDefault}%）`}
                        resetDisabled={scrollStepOverride === null}
                        onReset={resetScrollStep}
                      />
                    </div>
                    <p className="mt-3 text-[9px] leading-4 text-[#8C8272]">
                      方向键、PageUp / PageDown 与空格按此步长滚动；5%–100%，1% 一档。
                    </p>
                  </div>
                )}
              </div>
            )}
            {mode !== 'scroll' && (
              <span
                role="group"
                aria-label="缩放"
                className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
              >
                <button
                  type="button"
                  onClick={zoomOut}
                  disabled={zoom <= MIN_ZOOM}
                  aria-label="缩小"
                  className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[12px] leading-none text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => changeZoom(1)}
                  aria-label="重置为 100%"
                  className="min-w-9 px-1 text-center text-[9.5px] tabular-nums text-paper/80 transition-colors hover:text-paper focus-visible:outline-paper"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={zoomIn}
                  disabled={zoom >= MAX_ZOOM}
                  aria-label="放大"
                  className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[12px] leading-none text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                >
                  +
                </button>
              </span>
            )}
            {!temporary && (
              <>
                <span aria-hidden="true" className="h-4 w-px bg-paper/10" />
                <button
                  type="button"
                  onClick={() => void toggleCurrentBookmark()}
                  aria-label={bookmarked ? '移除当前页书签' : '为当前页加书签'}
                  aria-pressed={bookmarked}
                  title={bookmarked ? '移除书签（B）' : '加书签（B）'}
                  className={readerChromeButton(
                    bookmarked
                      ? 'border-tea-soft/50 bg-tea/25 text-tea-soft hover:border-tea-soft/50 hover:bg-tea/30 hover:text-tea-soft'
                      : undefined
                  )}
                >
                  <BookmarkIcon
                    aria-hidden="true"
                    strokeWidth={1.6}
                    fill={bookmarked ? 'currentColor' : 'none'}
                    className="size-3.5"
                  />
                </button>
              </>
            )}
            <ReaderOverflowMenu
              open={menuOpen}
              onOpenChange={setMenuOpen}
              items={menuItems}
            />
          </ReaderTopBar>

          <ReaderBottomBar
            left={
              <>
                <button
                  type="button"
                  onClick={event => {
                    event.stopPropagation()
                    openJump()
                  }}
                  title="跳转到页（G）"
                  className={readerBottomButton(
                    'tracking-[.08em] text-[10px] text-paper/85'
                  )}
                >
                  第 {pageLabel}{' '}
                  <span className="text-[#B7AA96]">/ {total} 页</span>
                </button>
                {!temporary && (
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation()
                      openBookmarks()
                    }}
                    title="书签列表（B）"
                    className={readerBottomButton()}
                  >
                    <BookmarkIcon
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-3.5"
                    />
                    书签 {bookmarks.length}
                  </button>
                )}
                {!temporary && hiddenPages.length > 0 && (
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation()
                      setHiddenOpen(true)
                    }}
                    title="查看隐藏页"
                    className={readerBottomButton('text-tea-soft/85 hover:text-tea-soft')}
                  >
                    <EyeOff
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-3.5"
                    />
                    隐藏页 {hiddenPages.length}
                  </button>
                )}
              </>
            }
            right={
              <button
                type="button"
                onClick={event => {
                  event.stopPropagation()
                  setShortcutsOpen(true)
                }}
                aria-label="查看快捷键"
                title="快捷键"
                className={readerBottomButton('text-[#8C8272]')}
              >
                <Keyboard
                  aria-hidden="true"
                  strokeWidth={1.6}
                  className="size-3.5"
                />
                快捷键
              </button>
            }
          />

          <div className="pointer-events-none absolute bottom-[76px] right-[22px] top-[96px] z-10 w-0.5 overflow-hidden bg-paper/15">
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
                className="absolute bottom-[72px] left-1/2 w-[340px] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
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
                className="absolute bottom-[72px] left-1/2 w-[340px] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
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

          <ReaderShortcutSheet
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
            groups={shortcutGroups}
            note="点击画面可显示或隐藏工具栏"
          />
        </>
      )}

      <VolumeBoundaryPrompt
        previous={showPrev ? prevVolume : null}
        next={showNext ? nextVolume : null}
        visible={showPrev || showNext}
        onOpen={folderPath => {
          flushSave()
          switchVolume(folderPath)
        }}
        onDismiss={() => {
          if (showPrev) setPrevDismissed(true)
          if (showNext) setNextDismissed(true)
        }}
      />

      {!temporary && (
        <HiddenPagesDialog
          open={hiddenOpen}
          hiddenPages={hiddenPages}
          onRestore={pageRef => restoreFromDialog(pageRef)}
          onRestoreAll={() => restoreAllFromDialog()}
          onOpenChange={setHiddenOpen}
        />
      )}

      {undoNotice && (
        <div
          role="status"
          className="app-no-drag pointer-events-none absolute left-1/2 z-30 flex -translate-x-1/2 animate-fade-in items-center gap-2 rounded-[4px] border border-paper/15 bg-reader/90 px-2 py-1.5 text-paper shadow-menu backdrop-blur-sm"
          style={{ bottom: `${undoToastBottom}px` }}
          onClick={event => event.stopPropagation()}
          onWheel={event => event.stopPropagation()}
        >
          <span className="text-[10.5px] tracking-[.04em]">{undoNotice.text}</span>
          <span aria-hidden="true" className="text-[10.5px] text-paper/30">
            ·
          </span>
          <button
            type="button"
            onClick={() => void undoHide()}
            className="pointer-events-auto flex h-7 items-center rounded-[3px] border border-tea-soft/35 bg-tea/15 px-2.5 text-[10.5px] text-tea-soft transition-colors hover:bg-tea/30 focus-visible:outline-paper"
          >
            撤销
          </button>
        </div>
      )}

      {coverNotice && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 z-30 -translate-x-1/2 rounded-[3px] border border-paper/15 bg-paper/95 px-3 py-1.5 text-[10px] tracking-[.06em] text-ink shadow-menu"
          style={{ bottom: `${coverNoticeBottom}px` }}
        >
          {coverNotice}
        </div>
      )}
      {!temporary && volumes.length > 0 && (
        <ReaderVolumeDrawer
          open={volumesOpen}
          volumes={volumes}
          currentPath={detail.folderPath}
          seriesTitle={detail.seriesTitle}
          onClose={() => setVolumesOpen(false)}
          onSwitch={switchVolume}
        />
      )}
    </div>
  )
}
