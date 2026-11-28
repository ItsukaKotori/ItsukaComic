import { useEffect, useState } from 'react'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

declare global {
  interface Window {
    comic: ComicApi
  }
}

export const api: ComicApi = window.comic

export function comicUrl(path: string, tile?: number): string {
  const base = `comic://f/${encodeURIComponent(path)}`
  return tile === undefined ? base : `${base}?tile=${tile}`
}

export function useLibrary(): { snapshot: LibrarySnapshot | null } {
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null)
  useEffect(() => {
    let mounted = true
    void api.getLibrary().then(s => {
      if (mounted) setSnapshot(s)
    })
    const off = api.onLibraryChanged(s => setSnapshot(s))
    return () => {
      mounted = false
      off()
    }
  }, [])
  return { snapshot }
}
