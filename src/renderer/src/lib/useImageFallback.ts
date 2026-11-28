import { useEffect, useState } from 'react'
import { comicUrl } from '../api'

/** 封面优先原图；超高图/解码失败时退回第一张 8192px 切片 */
export function useImageFallback(path: string | null): {
  src: string | null
  failed: boolean
  onError(): void
} {
  const original = path ? comicUrl(path) : null
  const tile = path ? comicUrl(path, 0) : null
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
