import { readdirSync, lstatSync, existsSync, type Stats } from 'fs'
import { join, basename, dirname } from 'path'
import { naturalCompare } from '@shared/naturalSort'

export const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.webp',
  '.jpg',
  '.jpeg',
  '.png',
  '.gif'
])

export interface ScannedComic {
  folderPath: string
  title: string
  imagePaths: string[]
}

export function isSupportedImageFile(path: string): boolean {
  const lower = basename(path).toLowerCase()
  for (const ext of SUPPORTED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

/** 目录是否直接含有至少一张支持图片 */
export function hasSupportedImages(dir: string): boolean {
  return listDir(dir).images.length > 0
}

interface DirListing {
  images: string[]
  subdirs: string[]
}

function listDir(dir: string): DirListing {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return { images: [], subdirs: [] }
  }
  const images: string[] = []
  const subdirs: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    let st: Stats
    try {
      st = lstatSync(full)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) subdirs.push(full)
    else if (st.isFile() && isSupportedImageFile(name)) images.push(full)
  }
  return { images, subdirs }
}

function comicForDir(dir: string, images: string[]): ScannedComic {
  const sorted = [...images].sort(
    (a, b) => naturalCompare(basename(a), basename(b)) || (a < b ? -1 : 1)
  )
  return { folderPath: dir, title: basename(dir), imagePaths: sorted }
}

export function scanWatchedRoot(root: string): ScannedComic[] {
  const out: ScannedComic[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const { images, subdirs } = listDir(dir)
    if (images.length > 0) out.push(comicForDir(dir, images))
    stack.push(...subdirs)
  }
  return out
}

export function rescanDirs(dirs: string[]): ScannedComic[] {
  const toVisit = new Set<string>()
  for (const dir of dirs) {
    let cur = dir
    // 逐级向上收集祖先链
    while (true) {
      toVisit.add(cur)
      const parent = dirname(cur)
      if (parent === cur || parent.length < 2) break
      cur = parent
    }
  }
  const out: ScannedComic[] = []
  const seen = new Set<string>()
  for (const dir of [...toVisit].sort()) {
    if (!existsSync(dir)) continue
    const { images } = listDir(dir)
    if (images.length === 0) continue
    const comic = comicForDir(dir, images)
    if (!seen.has(comic.folderPath)) {
      seen.add(comic.folderPath)
      out.push(comic)
    }
  }
  return out
}
