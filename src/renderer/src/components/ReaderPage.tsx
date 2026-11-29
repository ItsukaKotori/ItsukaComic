import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArchivePageFailure, PageSize } from '@shared/types'
import { isDocRef } from '@shared/pageRef'
import { MAX_TILE_HEIGHT, tileCountForHeight } from '@shared/tiles'
import { api, comicUrl } from '../api'
import { cn } from '../lib/cn'

const ARCHIVE_FAILURE_MESSAGES: Record<ArchivePageFailure, string> = {
  'session-full': '临时页缓存已满，退出后重新打开可继续',
  'page-too-large': '这一页过大，无法显示',
  unavailable: '这一页无法加载'
}

/** 普通页直接显示；超高图按 8192px 纵向切片，由主进程流式裁切 */
export function ReaderPage({
  path,
  size,
  alt,
  className,
  imageClassName,
  loading,
  onSize,
  onError
}: {
  path: string
  size: PageSize | null
  alt: string
  className?: string
  imageClassName?: string
  loading?: 'lazy' | 'eager'
  onSize?(size: PageSize): void
  onError?(): void
}) {
  const [failed, setFailed] = useState(false)
  const [localSize, setLocalSize] = useState<PageSize | null>(null)
  const [sizeFailed, setSizeFailed] = useState(false)
  const [failureMessage, setFailureMessage] = useState<string | null>(null)
  const pathRef = useRef(path)
  const effectiveSize = size ?? localSize
  const docRef = isDocRef(path)

  useEffect(() => {
    pathRef.current = path
    setFailed(false)
    setLocalSize(null)
    setSizeFailed(false)
    setFailureMessage(null)
  }, [path])

  const reportFailure = useCallback((): void => {
    if (!docRef) return
    void api
      .getPageFailure(path)
      .catch(() => null)
      .then(reason => {
        if (pathRef.current !== path) return
        setFailureMessage(reason ? ARCHIVE_FAILURE_MESSAGES[reason] : null)
      })
  }, [docRef, path])

  useEffect(() => {
    if (typeof size?.width === 'number' && typeof size?.height === 'number') {
      setLocalSize(size)
      setSizeFailed(false)
    }
  }, [size?.width, size?.height])

  useEffect(() => {
    if (size || !docRef) return
    let cancelled = false
    setSizeFailed(false)
    void api
      .getPageSize(path)
      .then(next => {
        if (cancelled) return
        if (!next) {
          setSizeFailed(true)
          reportFailure()
          return
        }
        setLocalSize(next)
        onSize?.(next)
      })
      .catch(() => {
        if (!cancelled) {
          setSizeFailed(true)
          reportFailure()
        }
      })
    return () => {
      cancelled = true
    }
    // onSize is intentionally read from the closure; including it would refetch
    // on every parent render while the page is still waiting for its size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, docRef, size?.width, size?.height, reportFailure])

  function fail(): void {
    setFailed(true)
    reportFailure()
    onError?.()
  }

  function acceptSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    const next = { width, height }
    setLocalSize(next)
    onSize?.(next)
  }

  const tall = effectiveSize !== null && effectiveSize.height > MAX_TILE_HEIGHT
  const waitingForSize = docRef && effectiveSize === null && !sizeFailed

  return (
    <div className={cn('h-full w-full', className)}>
      {failed || sizeFailed ? (
        <div className="flex h-full w-full items-center justify-center border border-paper/10 bg-paper text-[12px] tracking-[.06em] text-muted">
          {failureMessage ?? '这一页无法加载'}
        </div>
      ) : waitingForSize ? (
        <div className="flex h-full w-full items-center justify-center bg-paper text-[11px] tracking-[.06em] text-muted">
          正在读取…
        </div>
      ) : tall ? (
        <div className="flex h-full w-full flex-col">
          {Array.from({ length: tileCountForHeight(effectiveSize.height) }, (_, tile) => {
            const height = Math.min(
              MAX_TILE_HEIGHT,
              effectiveSize.height - tile * MAX_TILE_HEIGHT
            )
            return (
              <div
                key={tile}
                className="w-full overflow-hidden"
                style={{ height: `${(height / effectiveSize.height) * 100}%` }}
              >
                <img
                  src={comicUrl(path, { tile })}
                  alt={`${alt}（${tile + 1}/${tileCountForHeight(effectiveSize.height)}）`}
                  loading={loading ?? 'lazy'}
                  draggable={false}
                  onError={fail}
                  className="block h-full w-full object-fill"
                />
              </div>
            )
          })}
        </div>
      ) : (
        <img
          src={comicUrl(path)}
          alt={alt}
          loading={loading}
          draggable={false}
          onLoad={event => {
            const image = event.currentTarget
            acceptSize(image.naturalWidth, image.naturalHeight)
          }}
          onError={fail}
          className={cn('h-full w-full object-contain', imageClassName)}
        />
      )}
    </div>
  )
}
