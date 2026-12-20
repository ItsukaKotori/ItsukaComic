import { useCallback, useEffect, useRef, useState } from 'react'
import ePub from 'epubjs'
import type { Book, Location, NavItem, Rendition } from 'epubjs'
import {
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  Keyboard,
  List,
  ListTree,
  Minus,
  Plus,
  X
} from 'lucide-react'
import type { Bookmark, ComicSummary, OpenComicResult } from '@shared/types'
import { bookmarkDisplayLabel, volumeFolderName } from '@shared/comicMeta'
import { carryReaderPrefs } from '@shared/readerPrefs'
import { api } from '../api'
import { cn } from '../lib/cn'
import { useReadingTimer } from '../lib/useReadingTimer'
import { VolumeBoundaryPrompt } from './VolumeBoundaryPrompt'
import { ReaderVolumeDrawer } from './ReaderVolumeDrawer'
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

type TextStyle = 'paper' | 'sepia' | 'night'
type ReadingDirection = 'rtl' | 'ltr'

interface TocEntry {
  label: string
  href: string
  depth: number
}

const THEMES: Record<TextStyle, Record<string, Record<string, string>>> = {
  paper: {
    body: { background: '#F5EEE2', color: '#2A241C' },
    a: { color: '#9F4F48' },
    img: { 'max-width': '100%', height: 'auto' }
  },
  sepia: {
    body: { background: '#EADCC4', color: '#3B3024' },
    a: { color: '#97624F' },
    img: { 'max-width': '100%', height: 'auto' }
  },
  night: {
    body: { background: '#1C1917', color: '#E7DED0' },
    a: { color: '#D9A096' },
    img: { 'max-width': '100%', height: 'auto' }
  }
}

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

function initialDirection(
  volumePath: string,
  fixed: boolean
): ReadingDirection {
  const stored = storedPref(volumePath, 'direction')
  if (stored === 'rtl' || stored === 'ltr') return stored
  return fixed ? 'rtl' : 'ltr'
}

function initialTheme(volumePath: string): TextStyle {
  const stored = storedPref(volumePath, 'theme')
  return stored === 'sepia' || stored === 'night' ? stored : 'paper'
}

function initialFontSize(volumePath: string): number {
  const value = Number(storedPref(volumePath, 'font'))
  return Number.isFinite(value) && value >= 80 && value <= 160 ? value : 100
}

function flattenToc(items: NavItem[], depth = 0): TocEntry[] {
  const out: TocEntry[] = []
  for (const item of items) {
    if (item.href) out.push({ label: item.label || '未命名章节', href: item.href, depth })
    if (item.subitems?.length) out.push(...flattenToc(item.subitems, depth + 1))
  }
  return out
}

function bookDirection(book: Book): ReadingDirection | null {
  const metadata = (
    book as unknown as {
      packaging?: { metadata?: { direction?: string } }
    }
  ).packaging?.metadata
  return metadata?.direction === 'rtl' || metadata?.direction === 'ltr'
    ? metadata.direction
    : null
}

export function EpubReaderView(props: {
  detail: OpenComicResult
  volumes: ComicSummary[]
  onExit(): void
  onOpenVolume(volumePath: string): void
  exitLabel?: string
}) {
  const { detail, volumes, onExit, onOpenVolume, exitLabel = '返回书架' } = props
  useReadingTimer(detail.temporary ? null : detail.folderPath)
  const fixed = detail.epubMode === 'fixed'
  const viewerRef = useRef<HTMLDivElement>(null)
  const bookRef = useRef<Book | null>(null)
  const renditionRef = useRef<Rendition | null>(null)
  const cfiRef = useRef<string | null>(detail.locator)
  const spineIndexRef = useRef(detail.lastPageIndex)
  const percentageRef = useRef(detail.progress)
  const finishedRef = useRef(detail.isFinished)
  const locationsReadyRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {})

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorText, setErrorText] = useState('这本 EPUB 无法打开。')
  const [toc, setToc] = useState<TocEntry[]>([])
  const [tocOpen, setTocOpen] = useState(false)
  const [volumesOpen, setVolumesOpen] = useState(false)
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [jumpOpen, setJumpOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [typeOpen, setTypeOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const typeBoxRef = useRef<HTMLDivElement>(null)
  const [jumpValue, setJumpValue] = useState('')
  const [jumpPercent, setJumpPercent] = useState(0)
  const [percentage, setPercentage] = useState(detail.progress)
  const [currentCfi, setCurrentCfi] = useState<string | null>(detail.locator)
  const [chapterLabel, setChapterLabel] = useState('')
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(detail.bookmarks)
  const [fontSize, setFontSize] = useState(() => initialFontSize(detail.folderPath))
  const [theme, setTheme] = useState<TextStyle>(() => initialTheme(detail.folderPath))
  const [direction, setDirection] = useState<ReadingDirection>(() =>
    initialDirection(detail.folderPath, fixed)
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [atStart, setAtStart] = useState(false)
  const [atEnd, setAtEnd] = useState(false)
  const [prevDismissed, setPrevDismissed] = useState(false)
  const [nextDismissed, setNextDismissed] = useState(false)

  useEffect(() => {
    if (!typeOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (
        event.target instanceof Node &&
        typeBoxRef.current?.contains(event.target)
      ) {
        return
      }
      setTypeOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [typeOpen])

  const flushSave = useCallback((): void => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (!cfiRef.current) return
    void api.saveProgress(
      detail.folderPath,
      spineIndexRef.current,
      percentageRef.current,
      finishedRef.current,
      cfiRef.current
    )
  }, [detail.folderPath])

  const scheduleSave = useCallback((): void => {
    if (saveTimerRef.current) return
    saveTimerRef.current = setTimeout(flushSave, 1000)
  }, [flushSave])

  const showNotice = useCallback((text: string): void => {
    setNotice(text)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setNotice(null), 2200)
  }, [])

  useEffect(() => {
    let cancelled = false
    let book: Book | null = null
    let rendition: Rendition | null = null

    const load = async (): Promise<void> => {
      setStatus('loading')
      try {
        const data = await api.readEpub(detail.folderPath)
        if (!data) throw new Error('missing epub')
        if (cancelled) return
        book = ePub(data)
        bookRef.current = book
        await book.ready
        if (cancelled) {
          if (book.isOpen) book.destroy()
          return
        }

        const navigation = await book.loaded.navigation.catch(() => null)
        if (navigation) setToc(flattenToc(navigation.toc))

        const savedDirection = storedPref(detail.folderPath, 'direction')
        const fromBook = bookDirection(book)
        const startDirection =
          savedDirection === 'rtl' || savedDirection === 'ltr'
            ? savedDirection
            : fromBook ?? (fixed ? 'rtl' : 'ltr')
        if (!fixed && startDirection !== 'ltr') {
          // reflowable text is always left-to-right
        } else {
          setDirection(startDirection)
        }

        rendition = book.renderTo(viewerRef.current!, {
          width: '100%',
          height: '100%',
          flow: 'paginated',
          spread: fixed ? 'none' : 'auto',
          layout: fixed ? 'pre-paginated' : 'reflowable',
          defaultDirection: fixed ? startDirection : 'ltr',
          allowScriptedContent: false
        })
        renditionRef.current = rendition
        for (const [name, styles] of Object.entries(THEMES)) {
          rendition.themes.register(`itsuka-${name}`, styles)
        }
        if (!fixed) {
          rendition.themes.select(`itsuka-${theme}`)
          rendition.themes.fontSize(`${fontSize}%`)
        } else {
          rendition.direction(startDirection)
        }

        const onRelocated = (location: Location): void => {
          const cfi = location.start.cfi
          cfiRef.current = cfi
          setCurrentCfi(cfi)
          spineIndexRef.current = location.start.index
          const displayed = location.start.displayed
          const totalPages = Math.max(displayed?.total ?? 1, 1)
          const pageInSection = Math.min(
            Math.max((displayed?.page ?? 1) - 1, 0),
            totalPages
          )
          let value =
            detail.pageCount > 0
              ? (location.start.index + pageInSection / totalPages) /
                detail.pageCount
              : 0
          // location.atEnd 只表示当前 spine 项结束；最后一章开头也会为 true
          if (
            location.atEnd &&
            location.start.index === detail.pageCount - 1 &&
            (displayed?.page ?? 1) >= (displayed?.total ?? 1)
          ) {
            value = 1
          }
          value = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1)
          const finished = value >= 0.995
          percentageRef.current = value
          finishedRef.current = finished
          setPercentage(value)
          setAtStart(location.start.index === 0 && (displayed?.page ?? 1) === 1)
          setAtEnd(finished)
          const navItem = bookRef.current?.navigation?.get(location.start.href)
          setChapterLabel(navItem?.label ?? '')
          scheduleSave()
        }

        rendition.on('relocated', onRelocated)
        rendition.on('keydown', (event: KeyboardEvent) => {
          keyHandlerRef.current(event)
        })

        if (detail.locator) {
          await rendition.display(detail.locator).catch(() => rendition!.display())
        } else if (fixed) {
          const section = book.spine.get(detail.lastPageIndex)
          await rendition.display(section?.href).catch(() => rendition!.display())
        } else if (detail.progress > 0) {
          await book.locations.generate(1600)
          if (cancelled) return
          locationsReadyRef.current = true
          const cfi = book.locations.cfiFromPercentage(detail.progress)
          await rendition.display(cfi).catch(() => rendition!.display())
        } else {
          await rendition.display()
        }

        if (!fixed && !cancelled && !locationsReadyRef.current) {
          void book.locations
            .generate(1600)
            .then(() => {
              if (cancelled) return
              locationsReadyRef.current = true
            })
            .catch(() => {})
        }

        if (!cancelled) setStatus('ready')
      } catch {
        if (!cancelled) {
          setErrorText('这本 EPUB 无法打开。')
          setStatus('error')
        }
      }
    }

    void load()

    return () => {
      cancelled = true
      flushSave()
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
      rendition?.destroy()
      if (book?.isOpen) book.destroy()
      renditionRef.current = null
      bookRef.current = null
    }
  }, [detail.folderPath])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || status !== 'ready' || fixed) return
    rendition.themes.select(`itsuka-${theme}`)
    rendition.themes.fontSize(`${fontSize}%`)
  }, [theme, fontSize, fixed, status])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || status !== 'ready' || !fixed) return
    rendition.direction(direction)
  }, [direction, fixed, status])

  useEffect(() => {
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'theme'), theme)
    } catch {
      // ignore unavailable storage
    }
  }, [theme, detail.folderPath])

  useEffect(() => {
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'font'), String(fontSize))
    } catch {
      // ignore unavailable storage
    }
  }, [fontSize, detail.folderPath])

  useEffect(() => {
    if (!fixed) return
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'direction'), direction)
    } catch {
      // ignore unavailable storage
    }
  }, [direction, fixed, detail.folderPath])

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
  }, [flushSave])

  // 关闭过的卷边界提示,在离开该边界后重新显示
  useEffect(() => {
    if (!atStart) setPrevDismissed(false)
  }, [atStart])
  useEffect(() => {
    if (!atEnd) setNextDismissed(false)
  }, [atEnd])

  function exit(): void {
    flushSave()
    onExit()
  }

  function switchVolume(volumePath: string): void {
    if (volumePath === detail.folderPath) {
      setVolumesOpen(false)
      return
    }
    flushSave()
    try {
      localStorage.setItem(readerPrefKey(detail.folderPath, 'theme'), theme)
      localStorage.setItem(readerPrefKey(detail.folderPath, 'font'), String(fontSize))
      localStorage.setItem(readerPrefKey(detail.folderPath, 'direction'), direction)
      carryReaderPrefs(localStorage, detail.folderPath, volumePath, [
        'theme',
        'font',
        'direction'
      ])
    } catch {
      // localStorage 不可用时仍允许切卷
    }
    setVolumesOpen(false)
    onOpenVolume(volumePath)
  }

  async function toggleBookmark(): Promise<void> {
    const cfi = cfiRef.current
    if (!cfi) return
    const label = bookmarkDisplayLabel(
      chapterLabel,
      percentageRef.current
    )
    const next = await api.toggleBookmark(
      detail.folderPath,
      spineIndexRef.current,
      cfi,
      label
    )
    const added = next.some(item => item.locator === cfi)
    setBookmarks(next)
    showNotice(added ? '已加书签' : '已移除书签')
  }

  async function removeBookmark(locator: string | null): Promise<void> {
    if (!locator) return
    const next = await api.toggleBookmark(
      detail.folderPath,
      spineIndexRef.current,
      locator,
      null
    )
    setBookmarks(next)
    showNotice('已移除书签')
  }

  function openToc(): void {
    setBookmarksOpen(false)
    setJumpOpen(false)
    setTocOpen(true)
  }

  function openBookmarks(): void {
    setTocOpen(false)
    setJumpOpen(false)
    setBookmarksOpen(true)
  }

  function openJump(): void {
    if (fixed) {
      showNotice('固定版式请用目录或翻页')
      return
    }
    if (!locationsReadyRef.current) {
      showNotice('正在建立位置索引…')
      return
    }
    setTocOpen(false)
    setBookmarksOpen(false)
    setJumpOpen(true)
    const value = Math.round(percentageRef.current * 100)
    setJumpValue(String(value))
    setJumpPercent(value)
  }

  async function jumpToPercent(value: number): Promise<void> {
    const book = bookRef.current
    const rendition = renditionRef.current
    if (!book || !rendition || !locationsReadyRef.current) return
    const cfi = book.locations.cfiFromPercentage(Math.min(Math.max(value, 0), 100) / 100)
    await rendition.display(cfi)
    setJumpOpen(false)
  }

  const temporary = detail.temporary === true
  const folderName = volumeFolderName(detail.folderPath)
  const prevVolume = temporary ? null : detail.previousVolume
  const nextVolume = temporary ? null : detail.nextVolume
  const showPrev = atStart && prevVolume !== null && !prevDismissed
  const showNext = atEnd && nextVolume !== null && !nextDismissed

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) {
        return
      }
      if (menuOpen) return

      if (
        volumesOpen &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'v'
      ) {
        event.preventDefault()
        setVolumesOpen(false)
        return
      }

      if (
        tocOpen ||
        bookmarksOpen ||
        jumpOpen ||
        volumesOpen ||
        typeOpen ||
        shortcutsOpen
      ) {
        if (event.key === 'Escape') {
          event.preventDefault()
          setTocOpen(false)
          setBookmarksOpen(false)
          setJumpOpen(false)
          setVolumesOpen(false)
          setTypeOpen(false)
          setShortcutsOpen(false)
        }
        return
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return

      const key = event.key
      if (key === 'Escape') {
        event.preventDefault()
        // 边界提示卡显示时,Esc 先关卡片而不是退出
        if (showPrev || showNext) {
          if (showPrev) setPrevDismissed(true)
          if (showNext) setNextDismissed(true)
          return
        }
        exit()
        return
      }
      if (key.toLowerCase() === 'v') {
        event.preventDefault()
        setVolumesOpen(true)
        return
      }
      if (key.toLowerCase() === 'b') {
        event.preventDefault()
        void toggleBookmark()
        return
      }
      if (key.toLowerCase() === 't') {
        event.preventDefault()
        openToc()
        return
      }
      if (key.toLowerCase() === 'g') {
        event.preventDefault()
        openJump()
        return
      }

      const rendition = renditionRef.current
      if (!rendition) return
      let next: (() => Promise<void>) | null = null
      if (key === 'ArrowRight') {
        next = direction === 'rtl' ? () => rendition.prev() : () => rendition.next()
      } else if (key === 'ArrowLeft') {
        next = direction === 'rtl' ? () => rendition.next() : () => rendition.prev()
      } else if (key === 'ArrowDown' || key === 'PageDown' || key === ' ') {
        next = () => rendition.next()
      } else if (key === 'ArrowUp' || key === 'PageUp') {
        next = () => rendition.prev()
      }
      if (next) {
        event.preventDefault()
        void next()
      }
    }
    keyHandlerRef.current = onKey
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      keyHandlerRef.current = () => {}
    }
  }, [
    tocOpen,
    bookmarksOpen,
    jumpOpen,
    volumesOpen,
    menuOpen,
    typeOpen,
    shortcutsOpen,
    direction,
    chapterLabel,
    onExit,
    flushSave,
    showPrev,
    showNext
  ])

  const percent = Math.round(percentage * 100)
  const typeLabel = fixed ? '固定版式 EPUB' : '文字 EPUB'
  const bookmarked = bookmarks.some(item => item.locator === currentCfi)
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
  const shortcutGroups: ReaderShortcutGroup[] = [
    {
      title: '阅读',
      items: [
        { keys: ['←', '→'], label: '上一页 / 下一页' },
        { keys: ['空格'], label: '下一页' }
      ]
    },
    {
      title: '导航',
      items: [
        { keys: ['T'], label: '目录' },
        { keys: ['B'], label: '书签' },
        { keys: ['G'], label: '跳到位置' },
        ...(!temporary && volumes.length > 0
          ? [{ keys: ['V'], label: '卷列表' }]
          : []),
        { keys: ['Esc'], label: '返回书架' }
      ]
    }
  ]

  return (
    <div className="relative h-screen overflow-hidden bg-reader text-paper [color-scheme:dark]">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-paper/10">
        <div className="h-full bg-tea-soft" style={{ width: `${percentage * 100}%` }} />
      </div>

      <ReaderTopBar
        title={`${detail.seriesTitle} · ${detail.volumeTitle}`}
        subtitle={
          [detail.author, folderName !== detail.volumeTitle ? folderName : typeLabel]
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
          !temporary && volumes.length > 0 ? () => setVolumesOpen(true) : undefined
        }
        exitLabel={exitLabel}
        onExit={exit}
      >
        {fixed && (
          <span
            role="group"
            aria-label="翻页方向"
            className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
          >
            <button
              type="button"
              aria-pressed={direction === 'rtl'}
              aria-label="右开本，从右往左阅读"
              onClick={() => setDirection('rtl')}
              className={readerSegmentedButton(direction === 'rtl')}
            >
              右开
            </button>
            <button
              type="button"
              aria-pressed={direction === 'ltr'}
              aria-label="左开本，从左往右阅读"
              onClick={() => setDirection('ltr')}
              className={readerSegmentedButton(direction === 'ltr')}
            >
              左开
            </button>
          </span>
        )}
        <button
          type="button"
          onClick={openToc}
          aria-label="目录"
          title="目录（T）"
          className={readerChromeButton()}
        >
          <ListTree aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void toggleBookmark()}
          aria-label="为当前位置加书签"
          aria-pressed={bookmarked}
          title="书签（B）"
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
        {!fixed && (
          <div ref={typeBoxRef} className="relative">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={typeOpen}
              aria-controls={typeOpen ? 'epub-type-settings' : undefined}
              onClick={() => setTypeOpen(open => !open)}
              aria-label="阅读设置"
              title="字号与主题"
              className={readerChromeButton(
                typeOpen ? 'border-paper/25 bg-paper/15 text-paper' : undefined
              )}
            >
              <span className="text-[10px] font-medium tracking-[.02em]">Aa</span>
            </button>
            {typeOpen && (
              <div
                id="epub-type-settings"
                role="dialog"
                aria-label="阅读设置"
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    setTypeOpen(false)
                  }
                }}
                className="absolute right-0 top-[calc(100%+10px)] z-30 w-[264px] rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                    阅读设置
                  </span>
                  <span className="font-mono text-[8.5px] text-[#8C8272]">
                    文字 EPUB
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-[10.5px] text-paper/75">字号</span>
                  <span
                    role="group"
                    aria-label="字号"
                    className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setFontSize(current => Math.max(80, current - 10))
                      }
                      disabled={fontSize <= 80}
                      aria-label="缩小字号"
                      className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                    >
                      <Minus aria-hidden="true" className="size-3" />
                    </button>
                    <span className="min-w-10 px-1 text-center text-[10px] tabular-nums text-paper/85">
                      {fontSize}%
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setFontSize(current => Math.min(160, current + 10))
                      }
                      disabled={fontSize >= 160}
                      aria-label="放大字号"
                      className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
                    >
                      <Plus aria-hidden="true" className="size-3" />
                    </button>
                  </span>
                </div>
                <div className="mt-4">
                  <div className="text-[10.5px] text-paper/75">主题</div>
                  <div
                    role="group"
                    aria-label="阅读主题"
                    className="mt-2 flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
                  >
                    {(['paper', 'sepia', 'night'] as TextStyle[]).map(item => (
                      <button
                        key={item}
                        type="button"
                        aria-pressed={theme === item}
                        onClick={() => setTheme(item)}
                        className={cn(
                          readerSegmentedButton(theme === item),
                          'flex-1 text-center'
                        )}
                      >
                        {item === 'paper'
                          ? '纸色'
                          : item === 'sepia'
                            ? '护眼'
                            : '夜间'}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-3 text-[9px] leading-4 text-[#8C8272]">
                  字号与主题按卷记住，并随切卷沿用。
                </p>
              </div>
            )}
          </div>
        )}
        <ReaderOverflowMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          items={menuItems}
        />
      </ReaderTopBar>

      <div
        ref={viewerRef}
        className="absolute inset-x-0 bottom-[58px] top-[72px] overflow-hidden bg-reader"
      />

      <ReaderBottomBar
        left={
          <>
            <span
              role="group"
              aria-label="EPUB 翻页"
              className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
            >
              <button
                type="button"
                aria-label="上一页"
                onClick={() => void renditionRef.current?.prev()}
                className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
              >
                <ChevronLeft aria-hidden="true" className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="下一页"
                onClick={() => void renditionRef.current?.next()}
                className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
              >
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </button>
            </span>
            <button
              type="button"
              onClick={openJump}
              title="跳到位置（G）"
              className={readerBottomButton(
                'font-mono tracking-[.06em] text-[10px] text-paper/85'
              )}
            >
              {percent}%
            </button>
            <button
              type="button"
              onClick={openBookmarks}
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
          </>
        }
        right={
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            aria-label="查看快捷键"
            title="快捷键"
            className={readerBottomButton('text-[#8C8272]')}
          >
            <Keyboard aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
            快捷键
          </button>
        }
      />

      <ReaderShortcutSheet
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        groups={shortcutGroups}
      />

      {tocOpen && (
        <div
          className="absolute inset-0 z-30"
          onClick={() => setTocOpen(false)}
        >
          <div
            className="absolute bottom-[72px] left-1/2 max-h-[420px] w-[380px] -translate-x-1/2 overflow-hidden rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                目录
              </div>
              <button
                type="button"
                aria-label="关闭目录"
                onClick={() => setTocOpen(false)}
                className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
              </button>
            </div>
            {toc.length === 0 ? (
              <p className="mt-3 text-[11px] leading-5 text-[#B7AA96]">
                这本书没有目录。
              </p>
            ) : (
              <div className="mt-2 max-h-[340px] overflow-y-auto">
                {toc.map(item => (
                  <button
                    key={`${item.href}:${item.label}`}
                    type="button"
                    onClick={() => {
                      setTocOpen(false)
                      void renditionRef.current?.display(item.href)
                    }}
                    className="block w-full py-2 text-left text-[12px] text-paper transition-colors hover:text-tea-soft focus-visible:outline-paper"
                    style={{ paddingLeft: `${item.depth * 14}px` }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-2 text-[9px] text-[#8C8272]">点击章节跳转 · Esc 关闭</p>
          </div>
        </div>
      )}

      {bookmarksOpen && (
        <div
          className="absolute inset-0 z-30"
          onClick={() => setBookmarksOpen(false)}
        >
          <div
            className="absolute bottom-[72px] left-1/2 max-h-[420px] w-[380px] -translate-x-1/2 overflow-hidden rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                书签
              </div>
              <span className="text-[9.5px] text-[#8C8272]">{bookmarks.length} 个</span>
            </div>
            {bookmarks.length === 0 ? (
              <p className="mt-3 text-[11px] leading-5 text-[#B7AA96]">
                还没有书签。按 B 或点顶部的书签按钮，把当前位置记下来。
              </p>
            ) : (
              <div className="mt-2 max-h-[340px] overflow-y-auto">
                {bookmarks.map(bookmark => (
                  <div
                    key={bookmark.id}
                    className="flex items-center gap-2 border-b border-paper/10 last:border-b-0"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setBookmarksOpen(false)
                        if (bookmark.locator) {
                          void renditionRef.current?.display(bookmark.locator)
                        }
                      }}
                      className="flex-1 py-2 text-left text-[12px] text-paper transition-colors hover:text-tea-soft focus-visible:outline-paper"
                    >
                      {bookmark.label ?? `第 ${bookmark.pageIndex + 1} 章`}
                    </button>
                    <button
                      type="button"
                      aria-label="移除书签"
                      onClick={() => void removeBookmark(bookmark.locator)}
                      className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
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

      {jumpOpen && (
        <div
          className="absolute inset-0 z-30"
          onClick={() => setJumpOpen(false)}
        >
          <div
            className="absolute bottom-[72px] left-1/2 w-[340px] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
            onClick={event => event.stopPropagation()}
          >
            <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
              跳到位置
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input
                autoFocus
                type="number"
                min={0}
                max={100}
                value={jumpValue}
                aria-label="阅读百分比"
                onChange={event => {
                  const value = event.target.value
                  setJumpValue(value)
                  const parsed = Number(value)
                  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
                    setJumpPercent(parsed)
                  }
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void jumpToPercent(jumpPercent)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setJumpOpen(false)
                  }
                }}
                className="h-9 w-20 rounded-[3px] border border-paper/20 bg-paper/10 px-2 text-[13px] text-paper outline-none transition-colors focus:border-tea-soft"
              />
              <span className="text-[11px] text-[#B7AA96]">%</span>
              <button
                type="button"
                onClick={() => void jumpToPercent(jumpPercent)}
                className="ml-auto h-9 rounded-button bg-tea px-4 text-[11px] font-medium text-paper-2 transition-colors hover:bg-tea-hi focus-visible:outline-paper"
              >
                跳转
              </button>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={jumpPercent}
              aria-label="阅读百分比滑块"
              onChange={event => {
                const next = Number(event.target.value)
                setJumpPercent(next)
                setJumpValue(String(next))
              }}
              className="mt-4 w-full accent-[#D9A096]"
            />
            <div className="mt-1 flex justify-between font-mono text-[8.5px] text-[#8C8272]">
              <span>0%</span>
              <span>100%</span>
            </div>
            <p className="mt-2 text-[9px] text-[#8C8272]">Enter 跳转 · Esc 关闭</p>
          </div>
        </div>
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

      {status === 'loading' && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-reader/90">
          <span className="font-display text-[13px] tracking-[.1em] text-paper/70">
            正在打开 EPUB…
          </span>
        </div>
      )}

      {status === 'error' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-reader/95 text-center">
          <p className="font-display text-[18px] tracking-[.08em] text-paper">
            {errorText}
          </p>
          <p className="text-[11px] text-[#B7AA96]">
            如果是可重排 EPUB，请确认文件没有损坏或 DRM。
          </p>
          <button
            type="button"
            onClick={exit}
            className="h-9 rounded-button bg-tea px-4 text-[12px] font-medium text-paper-2 transition-colors hover:bg-tea-hi"
          >
            {exitLabel}
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-[120px] left-1/2 z-40 -translate-x-1/2 rounded-[3px] border border-paper/15 bg-paper/95 px-3 py-1.5 text-[10px] tracking-[.06em] text-ink shadow-menu"
        >
          {notice}
        </div>
      )}
      {!detail.temporary && volumes.length > 0 && (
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
