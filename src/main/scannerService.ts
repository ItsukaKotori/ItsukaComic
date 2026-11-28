import { readdirSync, lstatSync, existsSync, type Stats } from 'fs'
import {
  join,
  basename,
  dirname,
  resolve,
  relative,
  isAbsolute,
  sep
} from 'path'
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
  seriesPath: string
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

function seriesPathForDir(dir: string, watchedRoots: string[]): string {
  const target = resolve(dir)
  return watchedRoots.some(root => resolve(root) === target) ? dir : dirname(dir)
}

function comicForDir(
  dir: string,
  images: string[],
  watchedRoots: string[]
): ScannedComic {
  const sorted = [...images].sort(
    (a, b) => naturalCompare(basename(a), basename(b)) || (a < b ? -1 : 1)
  )
  return {
    folderPath: dir,
    seriesPath: seriesPathForDir(dir, watchedRoots),
    title: basename(dir),
    imagePaths: sorted
  }
}

export async function scanWatchedRoot(root: string): Promise<ScannedComic[]> {
  const out: ScannedComic[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const { images, subdirs } = listDir(dir)
    if (images.length > 0) out.push(comicForDir(dir, images, [root]))
    stack.push(...subdirs)
  }
  return out
}

/** 只扫描一个目录的直接图片;用于“重新定位”选择的新文件夹 */
export function scanComicFolder(dir: string): ScannedComic | null {
  const { images } = listDir(dir)
  if (images.length === 0) return null
  return comicForDir(dir, images, [dir])
}

function isInsideOrEqual(path: string, root: string): boolean {
  if (path === root) return true
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function rescanDirs(
  dirs: string[],
  watchedRoots: string[]
): Promise<ScannedComic[]> {
  const roots = watchedRoots.map(r => resolve(r))
  if (roots.length === 0) return []
  const toVisit = new Set<string>()
  for (const dir of dirs) {
    let cur = resolve(dir)
    // 向上收集祖先,但只在监控根范围内
    while (roots.some(root => isInsideOrEqual(cur, root))) {
      toVisit.add(cur)
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  const out: ScannedComic[] = []
  const seen = new Set<string>()
  for (const dir of [...toVisit].sort()) {
    if (!existsSync(dir)) continue
    const { images } = listDir(dir)
    if (images.length === 0) continue
    const comic = comicForDir(dir, images, watchedRoots)
    if (!seen.has(comic.folderPath)) {
      seen.add(comic.folderPath)
      out.push(comic)
    }
  }
  return out
}
