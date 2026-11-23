import { useCallback, useEffect, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { FALLBACK_PAGE_ASPECT, isFinishedAt, pageProgress } from '@shared/readerMath'
import type { OpenComicResult } from '@shared/types'
import { api, comicUrl } from '../api'

export function ReaderView(props: { detail: OpenComicResult; onExit(): void }) {
  const { detail, onExit } = props
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const initialIndex = Math.min(
    Math.max(detail.lastPageIndex, 0),
    Math.max(detail.imagePaths.length - 1, 0)
  )
  const [aspects, setAspects] = useState<(number | null)[]>(
    () => detail.imagePaths.map(() => null)
  )
  const [pageIndex, setPageIndex] = useState(initialIndex)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [progress, setProgress] = useState(0)
  const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  const pageIndexRef = useRef(initialIndex)
  const endIndexRef = useRef(initialIndex)
  const progressRef = useRef(0)
  const lastPaintRef = useRef(0)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrolledRef = useRef(false)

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

  // 尺寸探测:恢复页优先,其余每批 8 张
  useEffect(() => {
    if (detail.imagePaths.length === 0) return
    let cancelled = false
    const target = initialIndex

    const probe = (index: number) =>
      new Promise<void>(resolve => {
        const img = new Image()
        img.onload = () => {
          if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
            setAspects(prev => {
              const next = [...prev]
              next[index] = img.naturalWidth / img.naturalHeight
              return next
            })
          }
          resolve()
        }
        img.onerror = () => resolve()
        img.src = comicUrl(detail.imagePaths[index])
      })

    void (async () => {
      await probe(target)
      if (cancelled) return
      const rest = detail.imagePaths.map((_, i) => i).filter(i => i !== target)
      for (let k = 0; k < rest.length; k += 8) {
        if (cancelled) return
        await Promise.all(rest.slice(k, k + 8).map(probe))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [detail, initialIndex])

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
    const index = pageIndexRef.current
    const finished = isFinishedAt(endIndexRef.current, detail.imagePaths.length, progressRef.current)
    void api.saveProgress(detail.folderPath, index, progressRef.current, finished)
  }

  // 键盘:翻滚 / 首尾 / 退出
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const screen = window.innerHeight * 0.9
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight':
        case 'PageDown':
        case ' ':
          e.preventDefault()
          virtuosoRef.current?.scrollBy({ top: screen, behavior: 'smooth' })
          break
        case 'ArrowUp':
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault()
          virtuosoRef.current?.scrollBy({ top: -screen, behavior: 'smooth' })
          break
        case 'Home':
          e.preventDefault()
          virtuosoRef.current?.scrollTo({ top: 0 })
          break
        case 'End':
          e.preventDefault()
          virtuosoRef.current?.scrollToIndex({
            index: detail.imagePaths.length - 1,
            align: 'end'
          })
          break
        case 'Escape':
          flushSave()
          onExit()
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail, onExit])

  // 卸载兜底保存
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      if (!scrolledRef.current) return
      const index = pageIndexRef.current
      const finished = isFinishedAt(endIndexRef.current, detail.imagePaths.length, progressRef.current)
      void api.saveProgress(detail.folderPath, index, progressRef.current, finished)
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
    void onExit()
    return null
  }

  return (
    <div className="reader" onClick={() => setChromeVisible(v => !v)}>
      <Virtuoso
        ref={virtuosoRef}
        data={detail.imagePaths}
        initialTopMostItemIndex={initialIndex}
        scrollerRef={handleScrollerRef}
        style={{ height: '100%' }}
        itemContent={(index, path) => (
          <div
            className="page"
            style={{ aspectRatio: String(aspects[index] ?? FALLBACK_PAGE_ASPECT) }}
          >
            <img
              src={comicUrl(path)}
              loading="lazy"
              alt={`第 ${index + 1} 页`}
              draggable={false}
              onError={e => {
                const el = e.currentTarget
                el.style.display = 'none'
                el.parentElement?.classList.add('page-error')
              }}
            />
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
      {chromeVisible && (
        <>
          <div className="reader-top">
            <span className="reader-title">{detail.title}</span>
            <span className="reader-progress">{Math.round(progress * 100)}%</span>
          </div>
          <div className="reader-bottom">
            第 {pageIndex + 1} / {detail.imagePaths.length} 页
          </div>
        </>
      )}
    </div>
  )
}
