import { useEffect, useState } from 'react'
import { comicUrl } from '../api'

/** 封面优先原图；文档封面走缩略图，超高/解码失败时退回第一张切片 */
export function useImageFallback(
  path: string | null,
  opts: { width?: number } = {}
): {
  src: string | null
  failed: boolean
  onError(): void
} {
  const width = opts.width
  const original = path ? comicUrl(path, width === undefined ? undefined : { width }) : null
  const tile = path
    ? comicUrl(path, width === undefined ? { tile: 0 } : { tile: 0, width })
    : null
  const [src, setSrc] = useState<string | null>(original)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setSrc(original)
    setFailed(false)
  }, [original, tile])

  function onError(): void {
    if (tile && src !== tile) {
      setSrc(tile)
      return
    }
    setFailed(true)
  }

  return { src, failed, onError }
}
