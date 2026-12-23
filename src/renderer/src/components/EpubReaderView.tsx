import { useCallback, useEffect, useRef, useState } from 'react'
import ePub from 'epubjs'
import type { Book, Location, NavItem, Rendition } from 'epubjs'
import {
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  Keyboard,
  List,
  ListTree,
  Minus,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type {
  Bookmark,
  ComicSummary,
  EpubAnnotation,
  OpenComicResult
} from '@shared/types'
import { bookmarkDisplayLabel, volumeFolderName } from '@shared/comicMeta'
import {
  EPUB_FONT_MAX,
  EPUB_FONT_MIN,
  EPUB_LINE_HEIGHT_MAX,
  EPUB_LINE_HEIGHT_MIN,
  EPUB_MARGIN_MAX,
  EPUB_MARGIN_MIN,
  carryReaderPrefs,
  clearVolumeReaderPrefs,
  getReaderDefaults,
  parseEpubColumns,
  parseEpubFlow,
  parseEpubFontSize,
  parseEpubLineHeight,
  parseEpubMargin,
  parseEpubTheme,
  parseReadingDirection,
  readerPrefKey,
  type EpubColumns,
  type EpubFlow,
  type EpubTextTheme,
  type ReaderDefaults,
  type ReadingDirection
} from '@shared/readerPrefs'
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

type TextStyle = EpubTextTheme

const EPUB_VOLUME_PREF_KEYS = [
  'theme',
  'font',
  'line-height',
  'margin',
  'flow',
  'columns',
  'direction'
] as const

const ANNOTATION_COLORS = ['#E9C46A', '#9F4F48', '#4E6B54', '#3E6C8E', '#7A5A8E']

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

function storedPref(volumePath: string, key: string): string | null {
  try {
    return localStorage.getItem(readerPrefKey(volumePath, key))
  } catch {
    return null
  }
}

function buildThemeCss(theme: TextStyle, lineHeight: number): string {
  const palette = THEMES[theme]
  return [
    `html, body { background: ${palette.body.background} !important; color: ${palette.body.color} !important; }`,
    `body, p, li, blockquote, div { line-height: ${lineHeight} !important; }`,
    `a { color: ${palette.a.color}; }`,
    `img { max-width: 100%; height: auto; }`
  ].join('\n')
}

function normalizeExcerpt(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

interface PrefOverrides {
  theme: boolean
  font: boolean
  lineHeight: boolean
  margin: boolean
  flow: boolean
  columns: boolean
  direction: boolean
}

function initialOverrides(volumePath: string, fixed: boolean): PrefOverrides {
  return {
    theme: !fixed && parseEpubTheme(storedPref(volumePath, 'theme')) !== null,
    font: !fixed && parseEpubFontSize(storedPref(volumePath, 'font')) !== null,
    lineHeight:
      !fixed && parseEpubLineHeight(storedPref(volumePath, 'line-height')) !== null,
    margin: !fixed && parseEpubMargin(storedPref(volumePath, 'margin')) !== null,
    flow: !fixed && parseEpubFlow(storedPref(volumePath, 'flow')) !== null,
    columns: !fixed && parseEpubColumns(storedPref(volumePath, 'columns')) !== null,
    direction: fixed && parseReadingDirection(storedPref(volumePath, 'direction')) !== null
  }
}

interface SelectionDraft {
  cfi: string
  excerpt: string
  color: string
  note: string
}

interface SearchResult {
  cfi: string
  excerpt: string
  chapter: string
}

function flattenToc(items: NavItem[], depth = 0): TocEntry[] {
  const out: TocEntry[] = []
  for (const item of items) {
    if (item.href) out.push({ label: item.label || '未命名章节', href: item.href, depth })
    if (item.subitems?.length) out.push(...flattenToc(item.subitems, depth + 1))
  }
  return out
}

function StepperRow(props: {
  label: string
  value: string
  decrementLabel: string
  incrementLabel: string
  canDecrement: boolean
  canIncrement: boolean
  onDecrement(): void
  onIncrement(): void
}) {
  const {
    label,
    value,
    decrementLabel,
    incrementLabel,
    canDecrement,
    canIncrement,
    onDecrement,
    onIncrement
  } = props
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[10.5px] text-paper/75">{label}</span>
      <span
        role="group"
        aria-label={label}
        className="flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
      >
        <button
          type="button"
          onClick={onDecrement}
          disabled={!canDecrement}
          aria-label={decrementLabel}
          className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
        >
          <Minus aria-hidden="true" className="size-3" />
        </button>
        <span className="min-w-12 px-1 text-center font-mono text-[10px] tabular-nums text-paper/85">
          {value}
        </span>
        <button
          type="button"
          onClick={onIncrement}
          disabled={!canIncrement}
          aria-label={incrementLabel}
          className="flex size-7 items-center justify-center rounded-[2px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper disabled:opacity-30 focus-visible:outline-paper"
        >
          <Plus aria-hidden="true" className="size-3" />
        </button>
      </span>
    </div>
  )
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
  const defaultsRef = useRef<ReaderDefaults>(getReaderDefaults(window.localStorage))
  const defaults = defaultsRef.current
  const appliedAnnotationsRef = useRef<Map<string, { id: number; color: string }>>(
    new Map()
  )
  const annotationClickRef = useRef<(id: number) => void>(() => {})
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchSeqRef = useRef(0)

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
  const [theme, setTheme] = useState<TextStyle>(
    () =>
      parseEpubTheme(storedPref(detail.folderPath, 'theme')) ??
      defaultsRef.current.epubTheme
  )
  const [fontSize, setFontSize] = useState(
    () =>
      parseEpubFontSize(storedPref(detail.folderPath, 'font')) ??
      defaultsRef.current.epubFontSize
  )
  const [lineHeight, setLineHeight] = useState(
    () =>
      parseEpubLineHeight(storedPref(detail.folderPath, 'line-height')) ??
      defaultsRef.current.epubLineHeight
  )
  const [margin, setMargin] = useState(
    () =>
      parseEpubMargin(storedPref(detail.folderPath, 'margin')) ??
      defaultsRef.current.epubMargin
  )
  const [flow, setFlow] = useState<EpubFlow>(
    () =>
      parseEpubFlow(storedPref(detail.folderPath, 'flow')) ??
      defaultsRef.current.epubFlow
  )
  const [columns, setColumns] = useState<EpubColumns>(
    () =>
      parseEpubColumns(storedPref(detail.folderPath, 'columns')) ??
      defaultsRef.current.epubColumns
  )
  const [direction, setDirection] = useState<ReadingDirection>(
    () =>
      parseReadingDirection(storedPref(detail.folderPath, 'direction')) ??
      defaultsRef.current.direction
  )
  const [overrides, setOverrides] = useState<PrefOverrides>(() =>
    initialOverrides(detail.folderPath, fixed)
  )
  const [annotations, setAnnotations] = useState<EpubAnnotation[]>([])
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const [editingAnnotationId, setEditingAnnotationId] = useState<number | null>(null)
  const [editingNote, setEditingNote] = useState('')
  const [editingColor, setEditingColor] = useState(ANNOTATION_COLORS[0])
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null)
  const selectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchRan, setSearchRan] = useState(false)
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

        const startDirection: ReadingDirection = fixed ? direction : 'ltr'
        const scrolled = !fixed && flow === 'scrolled'
        const renderOptions = {
          width: '100%',
          height: '100%',
          flow: scrolled ? 'scrolled' : 'paginated',
          manager: scrolled ? 'continuous' : 'default',
          spread:
            fixed || scrolled || columns === 'single' ? 'none' : 'auto',
          ...(!fixed && !scrolled && columns === 'double'
            ? { minSpreadWidth: 1 }
            : {}),
          layout: fixed ? 'pre-paginated' : 'reflowable',
          defaultDirection: fixed ? startDirection : 'ltr',
          allowScriptedContent: false
        }
        rendition = book.renderTo(viewerRef.current!, renderOptions)
        renditionRef.current = rendition
        appliedAnnotationsRef.current.clear()
        for (const name of ['paper', 'sepia', 'night'] as TextStyle[]) {
          rendition.themes.registerCss(
            `itsuka-${name}`,
            buildThemeCss(name, lineHeight)
          )
        }
        if (!fixed) {
          rendition.themes.select(`itsuka-${theme}`)
          rendition.themes.fontSize(`${fontSize}%`)
          rendition.themes.override('line-height', String(lineHeight), true)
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
        if (!fixed) {
          rendition.on('selected', (cfiRange: string, contents: unknown) => {
            if (!cfiRange) return
            try {
              const win = (contents as { window?: Window }).window
              const text = normalizeExcerpt(
                win?.getSelection()?.toString() ?? ''
              )
              if (!text) return
              setSelectionDraft({
                cfi: cfiRange,
                excerpt: text.slice(0, 1200),
                color: ANNOTATION_COLORS[0],
                note: ''
              })
            } catch {
              // 忽略无法读取选择的文档
            }
          })
        }

        const startCfi = cfiRef.current
        if (startCfi) {
          await rendition.display(startCfi).catch(() => rendition!.display())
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
      appliedAnnotationsRef.current.clear()
    }
  }, [detail.folderPath, flow, columns, margin])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || status !== 'ready' || fixed) return
    rendition.themes.registerCss(
      `itsuka-${theme}`,
      buildThemeCss(theme, lineHeight)
    )
    rendition.themes.select(`itsuka-${theme}`)
    rendition.themes.fontSize(`${fontSize}%`)
    rendition.themes.override('line-height', String(lineHeight), true)
  }, [theme, fontSize, lineHeight, fixed, status])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || status !== 'ready' || !fixed) return
    rendition.direction(direction)
  }, [direction, fixed, status])

  // 只有用户在当前卷明确修改过的偏好才写入卷级键；否则移除，让该卷跟随全局默认。
  useEffect(() => {
    const pairs: [string, boolean, string][] = fixed
      ? [['direction', overrides.direction, direction]]
      : [
          ['theme', overrides.theme, theme],
          ['font', overrides.font, String(fontSize)],
          ['line-height', overrides.lineHeight, String(lineHeight)],
          ['margin', overrides.margin, String(margin)],
          ['flow', overrides.flow, flow],
          ['columns', overrides.columns, columns]
        ]
    try {
      for (const [key, isOverride, value] of pairs) {
        const storageKey = readerPrefKey(detail.folderPath, key)
        if (isOverride) localStorage.setItem(storageKey, value)
        else localStorage.removeItem(storageKey)
      }
    } catch {
      // localStorage 不可用时仅保留本次会话的偏好
    }
  }, [
    theme,
    fontSize,
    lineHeight,
    margin,
    flow,
    columns,
    direction,
    overrides,
    fixed,
    detail.folderPath
  ])

  useEffect(() => {
    if (fixed) {
      setAnnotations([])
      return
    }
    let active = true
    void api
      .getEpubAnnotations(detail.folderPath)
      .then(list => {
        if (active) setAnnotations(list)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [detail.folderPath, fixed])

  useEffect(() => {
    const rendition = renditionRef.current
    if (!rendition || fixed || status !== 'ready') return
    const applied = appliedAnnotationsRef.current
    for (const [cfi, info] of [...applied.entries()]) {
      const next = annotations.find(item => item.cfi === cfi)
      const color = next
        ? next.color || ANNOTATION_COLORS[0]
        : null
      if (!next || color !== info.color) {
        try {
          rendition.annotations.remove(cfi, 'highlight')
        } catch {
          // 旧视图可能已销毁
        }
        applied.delete(cfi)
      }
    }
    for (const annotation of annotations) {
      if (applied.has(annotation.cfi)) continue
      const color = annotation.color || ANNOTATION_COLORS[0]
      try {
        rendition.annotations.highlight(
          annotation.cfi,
          { id: annotation.id },
          () => annotationClickRef.current(annotation.id),
          'itsuka-annotation',
          { fill: color, 'fill-opacity': '0.38' }
        )
        applied.set(annotation.cfi, { id: annotation.id, color })
      } catch {
        // 无效 CFI 或样式注入失败时跳过
      }
    }
  }, [annotations, fixed, status])

  useEffect(() => {
    if (!searchOpen) return
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [searchOpen])

  useEffect(() => {
    setSelectionDraft(null)
  }, [currentCfi])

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
      carryReaderPrefs(
        localStorage,
        detail.folderPath,
        volumePath,
        EPUB_VOLUME_PREF_KEYS
      )
    } catch {
      // localStorage 不可用时仍允许切卷
    }
    setVolumesOpen(false)
    onOpenVolume(volumePath)
  }

  function currentExcerpt(): string | null {
    const rendition = renditionRef.current
    if (!rendition) return null
    try {
      const raw = rendition.getContents() as unknown
      const list = (Array.isArray(raw) ? raw : [raw]) as {
        document?: Document
        window?: Window
        sectionIndex?: number
      }[]
      const active =
        list.find(item => item?.sectionIndex === spineIndexRef.current) ??
        list[0]
      const selected = normalizeExcerpt(
        active?.window?.getSelection()?.toString() ?? ''
      )
      if (selected) return selected.slice(0, 120)
      const text = normalizeExcerpt(
        active?.document?.body?.textContent ?? ''
      )
      return text ? text.slice(0, 80) : null
    } catch {
      return null
    }
  }

  async function toggleBookmark(): Promise<void> {
    const cfi = cfiRef.current
    if (!cfi) return
    const base = bookmarkDisplayLabel(chapterLabel, percentageRef.current)
    const excerpt = currentExcerpt()
    const label = (excerpt ? `${base} · ${excerpt}` : base).slice(0, 120)
    const next = await api.toggleBookmark(
      detail.folderPath,
      spineIndexRef.current,
      cfi,
      label
    )
    const added = next.some(item => item.locator === cfi)
    setBookmarks(next)
    showNotice(added ? '已加带摘录的书签' : '已移除书签')
  }

  function markOverride(key: keyof PrefOverrides): void {
    setOverrides(current => ({ ...current, [key]: true }))
  }

  function changeTheme(value: TextStyle): void {
    setTheme(value)
    markOverride('theme')
  }

  function changeFontSize(value: number): void {
    setFontSize(
      Math.min(EPUB_FONT_MAX, Math.max(EPUB_FONT_MIN, value))
    )
    markOverride('font')
  }

  function changeLineHeight(value: number): void {
    const clamped = Math.min(
      EPUB_LINE_HEIGHT_MAX,
      Math.max(EPUB_LINE_HEIGHT_MIN, Math.round(value * 10) / 10)
    )
    setLineHeight(clamped)
    markOverride('lineHeight')
  }

  function changeMargin(value: number): void {
    setMargin(
      Math.min(EPUB_MARGIN_MAX, Math.max(EPUB_MARGIN_MIN, Math.round(value)))
    )
    markOverride('margin')
  }

  function changeFlow(value: EpubFlow): void {
    setFlow(value)
    markOverride('flow')
  }

  function changeColumns(value: EpubColumns): void {
    setColumns(value)
    markOverride('columns')
  }

  function changeDirection(value: ReadingDirection): void {
    setDirection(value)
    markOverride('direction')
  }

  function resetReaderPrefs(): void {
    try {
      clearVolumeReaderPrefs(
        localStorage,
        detail.folderPath,
        EPUB_VOLUME_PREF_KEYS
      )
    } catch {
      // 存储不可用时仍重置本次会话
    }
    const next = defaultsRef.current
    setTheme(next.epubTheme)
    setFontSize(next.epubFontSize)
    setLineHeight(next.epubLineHeight)
    setMargin(next.epubMargin)
    setFlow(next.epubFlow)
    setColumns(next.epubColumns)
    setDirection(next.direction)
    setOverrides({
      theme: false,
      font: false,
      lineHeight: false,
      margin: false,
      flow: false,
      columns: false,
      direction: false
    })
    setTypeOpen(false)
    showNotice('已恢复默认阅读设置')
  }

  async function saveSelectionAnnotation(): Promise<void> {
    const draft = selectionDraft
    if (!draft) return
    try {
      const saved = await api.saveEpubAnnotation(detail.folderPath, {
        cfi: draft.cfi,
        excerpt: draft.excerpt,
        note: draft.note.trim() || null,
        color: draft.color
      })
      setAnnotations(current => {
        const index = current.findIndex(
          item => item.id === saved.id || item.cfi === saved.cfi
        )
        if (index >= 0) {
          const next = [...current]
          next[index] = saved
          return next
        }
        return [...current, saved]
      })
      setSelectionDraft(null)
      showNotice('已保存高亮')
    } catch {
      showNotice('保存高亮失败，请重试')
    }
  }

  async function deleteAnnotation(id: number): Promise<void> {
    try {
      const removed = await api.deleteEpubAnnotation(id)
      if (!removed) {
        showNotice('标注不存在或已删除')
      }
      setAnnotations(current => current.filter(item => item.id !== id))
      if (editingAnnotationId === id) setEditingAnnotationId(null)
      showNotice('已删除标注')
    } catch {
      showNotice('删除标注失败，请重试')
    }
  }

  async function saveAnnotationEdit(annotation: EpubAnnotation): Promise<void> {
    try {
      const saved = await api.saveEpubAnnotation(detail.folderPath, {
        cfi: annotation.cfi,
        excerpt: annotation.excerpt,
        note: editingNote.trim() || null,
        color: editingColor
      })
      setAnnotations(current =>
        current.map(item => (item.id === saved.id ? saved : item))
      )
      setEditingAnnotationId(null)
      showNotice('已更新标注')
    } catch {
      showNotice('更新标注失败，请重试')
    }
  }

  function openSearch(): void {
    if (fixed) {
      showNotice('固定版式暂不支持全文搜索')
      return
    }
    setTocOpen(false)
    setBookmarksOpen(false)
    setAnnotationsOpen(false)
    setJumpOpen(false)
    setSearchOpen(true)
  }

  async function runSearch(rawQuery: string): Promise<void> {
    const query = rawQuery.trim()
    if (!query) {
      setSearchResults([])
      setSearchRan(false)
      return
    }
    const book = bookRef.current
    if (!book) return
    const seq = ++searchSeqRef.current
    setSearchBusy(true)
    setSearchRan(true)
    try {
      type SearchableSection = {
        document?: Document
        href?: string
        load(request: unknown): Promise<unknown> | unknown
        find(text: string): { cfi: string; excerpt: string }[] | undefined
      }
      const spine = book.spine as unknown as {
        spineItems?: SearchableSection[]
      }
      const items = spine.spineItems ?? []
      const results: SearchResult[] = []
      for (const section of items) {
        if (results.length >= 80 || seq !== searchSeqRef.current) break
        try {
          if (!section.document) {
            await section.load(book.load.bind(book))
          }
          if (!section.document) continue
          const matches = section.find(query) ?? []
          const chapter =
            book.navigation?.get(section.href ?? '')?.label ?? ''
          for (const match of matches) {
            if (results.length >= 80) break
            results.push({
              cfi: match.cfi,
              excerpt: normalizeExcerpt(match.excerpt) || query,
              chapter
            })
          }
        } catch {
          // 跳过无法解析的章节
        }
      }
      if (seq === searchSeqRef.current) setSearchResults(results)
    } finally {
      if (seq === searchSeqRef.current) setSearchBusy(false)
    }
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

  annotationClickRef.current = (id: number) => {
    const target = annotations.find(item => item.id === id)
    if (!target) return
    setAnnotationsOpen(true)
    setEditingAnnotationId(target.id)
    setEditingNote(target.note ?? '')
    setEditingColor(target.color || ANNOTATION_COLORS[0])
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
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'f' &&
        !fixed
      ) {
        event.preventDefault()
        openSearch()
        return
      }

      if (
        tocOpen ||
        bookmarksOpen ||
        jumpOpen ||
        volumesOpen ||
        typeOpen ||
        shortcutsOpen ||
        annotationsOpen ||
        searchOpen ||
        selectionDraft !== null
      ) {
        if (event.key === 'Escape') {
          event.preventDefault()
          setTocOpen(false)
          setBookmarksOpen(false)
          setJumpOpen(false)
          setVolumesOpen(false)
          setTypeOpen(false)
          setShortcutsOpen(false)
          setAnnotationsOpen(false)
          setEditingAnnotationId(null)
          setSearchOpen(false)
          setSelectionDraft(null)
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
      if (key.toLowerCase() === 'f') {
        event.preventDefault()
        openSearch()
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
    annotationsOpen,
    searchOpen,
    selectionDraft,
    fixed,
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
  const hasOverrides = Object.values(overrides).some(Boolean)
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
  if (!fixed) {
    menuItems.push({
      key: 'search',
      label: '全文搜索',
      icon: <Search strokeWidth={1.6} className="size-3.5" />,
      shortcut: 'F',
      onSelect: openSearch
    })
    menuItems.push({
      key: 'annotations',
      label: '高亮与标注',
      icon: <Highlighter strokeWidth={1.6} className="size-3.5" />,
      onSelect: () => {
        setTocOpen(false)
        setBookmarksOpen(false)
        setJumpOpen(false)
        setSearchOpen(false)
        setEditingAnnotationId(null)
        setAnnotationsOpen(true)
      }
    })
  }
  if (hasOverrides) {
    menuItems.push({
      key: 'reset-prefs',
      label: '恢复默认阅读设置',
      shortcut: '↺',
      onSelect: resetReaderPrefs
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
        ...(!fixed ? [{ keys: ['F'], label: '全文搜索' }] : []),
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
          <>
            <button
              type="button"
              onClick={openSearch}
              aria-label="全文搜索"
              title="全文搜索（F）"
              className={readerChromeButton(
                searchOpen ? 'border-paper/25 bg-paper/15 text-paper' : undefined
              )}
            >
              <Search aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setTocOpen(false)
                setBookmarksOpen(false)
                setJumpOpen(false)
                setSearchOpen(false)
                setEditingAnnotationId(null)
                setAnnotationsOpen(true)
              }}
              aria-label="高亮与标注"
              title="高亮与标注"
              className={readerChromeButton(
                annotationsOpen
                  ? 'border-paper/25 bg-paper/15 text-paper'
                  : undefined
              )}
            >
              <Highlighter aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
            </button>
          </>
        )}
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
                className="absolute right-0 top-[calc(100%+10px)] z-30 max-h-[calc(100vh-130px)] w-[300px] overflow-y-auto rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                    阅读设置
                  </span>
                  <span className="font-mono text-[8.5px] text-[#8C8272]">
                    文字 EPUB
                  </span>
                </div>

                <div className="mt-3 space-y-2.5">
                  <StepperRow
                    label="字号"
                    value={`${fontSize}%`}
                    decrementLabel="缩小字号"
                    incrementLabel="放大字号"
                    canDecrement={fontSize > EPUB_FONT_MIN}
                    canIncrement={fontSize < EPUB_FONT_MAX}
                    onDecrement={() => changeFontSize(fontSize - 10)}
                    onIncrement={() => changeFontSize(fontSize + 10)}
                  />
                  <StepperRow
                    label="行距"
                    value={lineHeight.toFixed(1)}
                    decrementLabel="减小行距"
                    incrementLabel="增大行距"
                    canDecrement={lineHeight > EPUB_LINE_HEIGHT_MIN + 0.001}
                    canIncrement={lineHeight < EPUB_LINE_HEIGHT_MAX - 0.001}
                    onDecrement={() => changeLineHeight(lineHeight - 0.1)}
                    onIncrement={() => changeLineHeight(lineHeight + 0.1)}
                  />
                  <StepperRow
                    label="页边距"
                    value={`${margin}px`}
                    decrementLabel="减小页边距"
                    incrementLabel="增大页边距"
                    canDecrement={margin > EPUB_MARGIN_MIN}
                    canIncrement={margin < EPUB_MARGIN_MAX}
                    onDecrement={() => changeMargin(margin - 8)}
                    onIncrement={() => changeMargin(margin + 8)}
                  />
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
                        onClick={() => changeTheme(item)}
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

                <div className="mt-4">
                  <div className="text-[10.5px] text-paper/75">翻页方式</div>
                  <div
                    role="group"
                    aria-label="翻页方式"
                    className="mt-2 flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
                  >
                    {(
                      [
                        { value: 'paginated' as EpubFlow, label: '分页' },
                        { value: 'scrolled' as EpubFlow, label: '连续滚动' }
                      ]
                    ).map(option => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={flow === option.value}
                        onClick={() => changeFlow(option.value)}
                        className={cn(
                          readerSegmentedButton(flow === option.value),
                          'flex-1 text-center'
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] text-paper/75">分栏</span>
                    {flow === 'scrolled' && (
                      <span className="text-[9px] text-[#8C8272]">
                        连续滚动为单栏
                      </span>
                    )}
                  </div>
                  <div
                    role="group"
                    aria-label="分栏方式"
                    className="mt-2 flex items-center rounded-[3px] border border-paper/15 bg-reader/30 p-0.5"
                  >
                    {(
                      [
                        { value: 'auto' as EpubColumns, label: '自动' },
                        { value: 'single' as EpubColumns, label: '单栏' },
                        { value: 'double' as EpubColumns, label: '双栏' }
                      ]
                    ).map(option => (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={columns === option.value}
                        disabled={flow === 'scrolled'}
                        onClick={() => changeColumns(option.value)}
                        className={cn(
                          readerSegmentedButton(columns === option.value),
                          'flex-1 text-center disabled:opacity-35'
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                {hasOverrides && (
                  <button
                    type="button"
                    onClick={resetReaderPrefs}
                    className="mt-4 flex h-8 w-full items-center justify-center rounded-[3px] border border-paper/15 text-[10px] text-paper/80 transition-colors hover:border-paper/30 hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
                  >
                    恢复默认阅读设置
                  </button>
                )}

                <p className="mt-3 text-[9px] leading-4 text-[#8C8272]">
                  按卷记住修改过的设置；未修改的项跟随「设置 → 阅读」中的默认偏好。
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
        className="absolute bottom-[58px] top-[72px] overflow-hidden bg-reader"
        style={{ left: fixed ? 0 : margin, right: fixed ? 0 : margin }}
      >
        <div ref={viewerRef} className="h-full w-full" />
      </div>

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

      {searchOpen && (
        <div
          className="absolute inset-0 z-30 flex items-start justify-center bg-reader/25 pt-[84px]"
          onClick={() => setSearchOpen(false)}
        >
          <div
            role="dialog"
            aria-label="全文搜索"
            className="w-[440px] max-w-[calc(100vw-32px)] overflow-hidden rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                全文搜索
              </div>
              <button
                type="button"
                aria-label="关闭搜索"
                onClick={() => setSearchOpen(false)}
                className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
              </button>
            </div>
            <form
              className="mt-2 flex items-center gap-2"
              onSubmit={event => {
                event.preventDefault()
                void runSearch(searchQuery)
              }}
            >
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    setSearchOpen(false)
                  }
                }}
                placeholder="输入关键词搜索全文"
                aria-label="搜索关键词"
                autoComplete="off"
                className="h-9 min-w-0 flex-1 rounded-[3px] border border-paper/20 bg-paper/10 px-2.5 text-[12px] text-paper outline-none transition-colors placeholder:text-paper/35 focus:border-tea-soft"
              />
              <button
                type="submit"
                disabled={searchBusy || searchQuery.trim().length === 0}
                className="h-9 flex-none rounded-button bg-tea px-4 text-[11px] font-medium text-paper-2 transition-colors hover:bg-tea-hi disabled:opacity-40"
              >
                {searchBusy ? '搜索中…' : '搜索'}
              </button>
            </form>
            <div className="mt-2 max-h-[340px] overflow-y-auto">
              {searchBusy ? (
                <p className="py-5 text-center text-[11px] text-[#B7AA96]">
                  正在搜索全文…
                </p>
              ) : searchRan && searchResults.length === 0 ? (
                <p className="py-5 text-center text-[11px] text-[#B7AA96]">
                  没有找到与「{searchQuery.trim()}」匹配的内容。
                </p>
              ) : (
                searchResults.map((result, index) => (
                  <button
                    key={`${result.cfi}-${index}`}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false)
                      void renditionRef.current?.display(result.cfi)
                    }}
                    className="block w-full border-b border-paper/10 px-1 py-2.5 text-left transition-colors last:border-b-0 hover:bg-paper/5 focus-visible:outline-paper"
                  >
                    {result.chapter && (
                      <span className="mb-0.5 block font-mono text-[8.5px] text-[#8C8272]">
                        {result.chapter}
                      </span>
                    )}
                    <span className="line-clamp-2 text-[11.5px] leading-5 text-paper/90">
                      {result.excerpt}
                    </span>
                  </button>
                ))
              )}
            </div>
            <p className="mt-2 text-[9px] text-[#8C8272]">
              点击结果跳转 · Enter 搜索 · Esc 关闭
            </p>
          </div>
        </div>
      )}

      {annotationsOpen && (
        <div
          className="absolute inset-0 z-30"
          onClick={() => {
            setAnnotationsOpen(false)
            setEditingAnnotationId(null)
          }}
        >
          <div
            className="absolute bottom-[72px] left-1/2 max-h-[460px] w-[420px] -translate-x-1/2 overflow-hidden rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
                高亮与标注
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[9.5px] text-[#8C8272]">
                  {annotations.length} 处
                </span>
                <button
                  type="button"
                  aria-label="关闭标注列表"
                  onClick={() => {
                    setAnnotationsOpen(false)
                    setEditingAnnotationId(null)
                  }}
                  className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
                >
                  <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
                </button>
              </div>
            </div>
            {annotations.length === 0 ? (
              <p className="mt-3 text-[11px] leading-5 text-[#B7AA96]">
                在正文中选中文字即可高亮并写笔记；标注会保存在书库中。
              </p>
            ) : (
              <div className="mt-2 max-h-[360px] overflow-y-auto">
                {annotations.map(annotation => {
                  const color = annotation.color || ANNOTATION_COLORS[0]
                  const editing = editingAnnotationId === annotation.id
                  return (
                    <div
                      key={annotation.id}
                      className="border-b border-paper/10 py-2.5 last:border-b-0"
                    >
                      <div className="flex items-start gap-2">
                        <span
                          aria-hidden="true"
                          className="mt-1 size-2.5 flex-none rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setAnnotationsOpen(false)
                            void renditionRef.current?.display(annotation.cfi)
                          }}
                          className="min-w-0 flex-1 text-left text-[11.5px] leading-5 text-paper/90 transition-colors hover:text-tea-soft focus-visible:outline-paper"
                        >
                          <span className="line-clamp-2">{annotation.excerpt}</span>
                        </button>
                        <button
                          type="button"
                          aria-label="删除标注"
                          title="删除标注"
                          onClick={() => void deleteAnnotation(annotation.id)}
                          className="flex size-6 flex-none items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
                        >
                          <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3" />
                        </button>
                      </div>
                      {editing ? (
                        <div className="mt-2 space-y-2 rounded-[3px] bg-paper/5 p-2.5">
                          <div className="flex items-center gap-1.5">
                            {ANNOTATION_COLORS.map(option => (
                              <button
                                key={option}
                                type="button"
                                aria-label={`标注颜色 ${option}`}
                                aria-pressed={editingColor === option}
                                onClick={() => setEditingColor(option)}
                                className={cn(
                                  'size-4 rounded-full border transition-transform hover:scale-110',
                                  editingColor === option
                                    ? 'border-paper'
                                    : 'border-paper/25'
                                )}
                                style={{ backgroundColor: option }}
                              />
                            ))}
                          </div>
                          <textarea
                            value={editingNote}
                            onChange={event => setEditingNote(event.target.value)}
                            rows={2}
                            placeholder="写一条笔记（可选）"
                            aria-label="编辑标注笔记"
                            className="w-full resize-none rounded-[3px] border border-paper/15 bg-reader/40 px-2 py-1.5 text-[11px] leading-5 text-paper outline-none placeholder:text-paper/30 focus:border-tea-soft"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingAnnotationId(null)}
                              className="h-7 rounded-[3px] px-2.5 text-[10px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveAnnotationEdit(annotation)}
                              className="h-7 rounded-button bg-tea px-3 text-[10px] font-medium text-paper-2 transition-colors hover:bg-tea-hi"
                            >
                              保存修改
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1.5 pl-4.5">
                          {annotation.note && (
                            <p className="text-[10.5px] leading-5 text-[#D8CDBA]">
                              {annotation.note}
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAnnotationId(annotation.id)
                              setEditingNote(annotation.note ?? '')
                              setEditingColor(color)
                            }}
                            className="mt-1 text-[9.5px] text-[#8C8272] underline-offset-2 transition-colors hover:text-tea-soft hover:underline"
                          >
                            编辑笔记
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            <p className="mt-2 text-[9px] text-[#8C8272]">
              点击摘录跳转 · Esc 关闭
            </p>
          </div>
        </div>
      )}

      {selectionDraft && !fixed && (
        <div
          role="dialog"
          aria-label="添加高亮与笔记"
          className="absolute bottom-[86px] left-1/2 z-40 w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-[4px] border border-paper/20 bg-reader/95 p-4 text-paper shadow-menu"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
              添加高亮
            </span>
            <button
              type="button"
              aria-label="取消高亮"
              onClick={() => setSelectionDraft(null)}
              className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper"
            >
              <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
            </button>
          </div>
          <p className="mt-2 max-h-[72px] overflow-y-auto rounded-[3px] bg-paper/5 px-2.5 py-2 text-[11px] leading-5 text-paper/85">
            {selectionDraft.excerpt}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <span className="text-[10px] text-paper/60">颜色</span>
            {ANNOTATION_COLORS.map(color => (
              <button
                key={color}
                type="button"
                aria-label={`高亮颜色 ${color}`}
                aria-pressed={selectionDraft.color === color}
                onClick={() =>
                  setSelectionDraft(current =>
                    current ? { ...current, color } : current
                  )
                }
                className={cn(
                  'size-4 rounded-full border transition-transform hover:scale-110',
                  selectionDraft.color === color
                    ? 'border-paper'
                    : 'border-paper/25'
                )}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <textarea
            value={selectionDraft.note}
            onChange={event =>
              setSelectionDraft(current =>
                current ? { ...current, note: event.target.value } : current
              )
            }
            rows={2}
            placeholder="写一条笔记（可选）"
            aria-label="高亮笔记"
            className="mt-2.5 w-full resize-none rounded-[3px] border border-paper/15 bg-reader/40 px-2.5 py-1.5 text-[11px] leading-5 text-paper outline-none placeholder:text-paper/30 focus:border-tea-soft"
          />
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSelectionDraft(null)}
              className="h-8 rounded-[3px] px-3 text-[10.5px] text-paper/70 transition-colors hover:bg-paper/10 hover:text-paper"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void saveSelectionAnnotation()}
              className="h-8 rounded-button bg-tea px-3.5 text-[10.5px] font-medium text-paper-2 transition-colors hover:bg-tea-hi"
            >
              保存高亮
            </button>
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
