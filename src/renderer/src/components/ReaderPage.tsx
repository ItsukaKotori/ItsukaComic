import { useEffect, useState } from 'react'
import type { PageSize } from '@shared/types'
import { MAX_TILE_HEIGHT, tileCountForHeight } from '@shared/tiles'
import { comicUrl } from '../api'
import { cn } from '../lib/cn'

/** 普通页直接显示；超高图按 8192px 纵向切片，由主进程流式裁切 */
export function ReaderPage({
  path,
  size,
  alt,
  className,
  imageClassName,
  loading,
  onError
}: {
  path: string
  size: PageSize | null
  alt: string
  className?: string
  imageClassName?: string
  loading?: 'lazy' | 'eager'
  onError?(): void
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [path, size?.width, size?.height])

  const tall = size !== null && size.height > MAX_TILE_HEIGHT

  function fail(): void {
    setFailed(true)
    onError?.()
  }

  return (
    <div className={cn('h-full w-full', className)}>
      {failed ? (
        <div className="flex h-full w-full items-center justify-center border border-paper/10 bg-paper text-[12px] tracking-[.06em] text-muted">
          这一页无法加载
        </div>
      ) : tall ? (
        <div className="flex h-full w-full flex-col">
          {Array.from({ length: tileCountForHeight(size.height) }, (_, tile) => {
            const height = Math.min(
              MAX_TILE_HEIGHT,
              size.height - tile * MAX_TILE_HEIGHT
            )
            return (
              <div
                key={tile}
                className="w-full overflow-hidden"
                style={{ height: `${(height / size.height) * 100}%` }}
              >
                <img
                  src={comicUrl(path, tile)}
                  alt={`${alt}（${tile + 1}/${tileCountForHeight(size.height)}）`}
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
          onError={fail}
          className={cn('h-full w-full object-contain', imageClassName)}
        />
      )}
    </div>
  )
}
