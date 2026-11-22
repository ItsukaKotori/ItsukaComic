import { useEffect, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { FALLBACK_PAGE_ASPECT } from '@shared/readerMath'
import type { OpenComicResult } from '@shared/types'
import { comicUrl } from '../api'

export function ReaderView(props: { detail: OpenComicResult; onExit(): void }) {
  const { detail, onExit } = props
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [aspects, setAspects] = useState<(number | null)[]>(
    () => detail.imagePaths.map(() => null)
  )
  const [pageIndex, setPageIndex] = useState(0)

  // 尺寸探测:恢复页优先,其余每批 8 张
  useEffect(() => {
    if (detail.imagePaths.length === 0) return
    let cancelled = false
    const target = Math.min(Math.max(detail.lastPageIndex, 0), detail.imagePaths.length - 1)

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
  }, [detail])

  if (detail.imagePaths.length === 0) {
    void onExit()
    return null
  }

  const initialIndex = Math.min(Math.max(detail.lastPageIndex, 0), detail.imagePaths.length - 1)

  return (
    <div className="reader">
      <Virtuoso
        ref={virtuosoRef}
        data={detail.imagePaths}
        initialTopMostItemIndex={initialIndex}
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
        rangeChanged={range => setPageIndex(range.startIndex)}
      />
      <div className="reader-hint">阅读器(交互待下一任务)</div>
    </div>
  )
}
