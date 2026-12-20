import { naturalCompare } from './naturalSort'
import { effectiveVolumeNumber } from './comicMeta'

export interface VolumeSortFields {
  title: string
  folderPath: string
  number?: string | null
  volume?: string | null
}

interface ParsedKey {
  raw: string
  numeric: number | null
}

function parseKey(volume: VolumeSortFields): ParsedKey | null {
  const raw = effectiveVolumeNumber(volume)
  if (!raw) return null
  return { raw, numeric: /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null }
}

function category(key: ParsedKey | null): 0 | 1 | 2 {
  if (!key) return 2
  return key.numeric === null ? 1 : 0
}

export function compareVolumeSort(a: VolumeSortFields, b: VolumeSortFields): number {
  const ka = parseKey(a)
  const kb = parseKey(b)
  const ca = category(ka)
  const cb = category(kb)
  let result = 0
  if (ca !== cb) {
    result = ca < cb ? -1 : 1
  } else if (ka && kb && ca === 0) {
    result = ka.numeric! - kb.numeric!
    if (result === 0) result = naturalCompare(ka.raw, kb.raw)
  } else if (ka && kb && ca === 1) {
    result = naturalCompare(ka.raw, kb.raw)
  }
  if (result !== 0) return result
  result = naturalCompare(a.title, b.title)
  if (result !== 0) return result
  return a.folderPath < b.folderPath ? -1 : a.folderPath > b.folderPath ? 1 : 0
}
