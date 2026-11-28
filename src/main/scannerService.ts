import { readdirSync, lstatSync, existsSync, type Stats } from 'fs'
import {
  join,
  basename,
  dirname,
  resolve,
  relative,
  isAbsolute,
  sep,
  extname
} from 'path'
import { open as openZip, type Entry } from 'yauzl'
import { naturalCompare } from '@shared/naturalSort'
import {
  isArchivePath,
  makeArchivePagePath,
  MAX_ARCHIVE_ENTRY_BYTES
} from '@shared/archive'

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
  archives: string[]
  subdirs: string[]
}

function listDir(dir: string): DirListing {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return { images: [], archives: [], subdirs: [] }
  }
  const images: string[] = []
  const archives: string[] = []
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
    else if (st.isFile() && isArchivePath(name)) archives.push(full)
  }
  return { images, archives, subdirs }
}

function comicForDir(dir: string, images: string[]): ScannedComic {
  const sorted = [...images].sort(
    (a, b) => naturalCompare(basename(a), basename(b)) || (a < b ? -1 : 1)
  )
  return { folderPath: dir, title: basename(dir), imagePaths: sorted }
}

function isHiddenArchiveEntry(name: string): boolean {
  if (name.startsWith('__MACOSX/')) return true
  return name.split('/').some(part => part.startsWith('.'))
}

function archiveComic(archivePath: string, entryNames: string[]): ScannedComic | null {
  const images = entryNames
    .filter(name => !name.endsWith('/'))
    .filter(name => !isHiddenArchiveEntry(name))
    .filter(name => isSupportedImageFile(name))
    .sort((a, b) => naturalCompare(a, b) || (a < b ? -1 : 1))
  if (images.length === 0) return null
  return {
    folderPath: archivePath,
    title: basename(archivePath, extname(archivePath)),
    imagePaths: images.map(name => makeArchivePagePath(archivePath, name))
  }
}

function listArchiveEntries(archivePath: string): Promise<Entry[]> {
  return new Promise((resolveEntries, reject) => {
    openZip(archivePath, { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error('cannot open archive'))
        return
      }
      const entries: Entry[] = []
      zip.on('entry', entry => {
        entries.push(entry)
        zip.readEntry()
      })
      zip.on('end', () => resolveEntries(entries))
      zip.on('error', reject)
      zip.readEntry()
    })
  })
}

export async function scanArchive(archivePath: string): Promise<ScannedComic | null> {
  if (!isArchivePath(archivePath)) return null
  try {
    const entries = await listArchiveEntries(archivePath)
    const names = entries
      .filter(entry => !entry.isEncrypted())
      .filter(entry => entry.uncompressedSize <= MAX_ARCHIVE_ENTRY_BYTES)
      .map(entry => entry.fileName)
    return archiveComic(archivePath, names)
  } catch {
    return null
  }
}

export async function scanWatchedRoot(root: string): Promise<ScannedComic[]> {
  const out: ScannedComic[] = []
  const archives: string[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const { images, archives: foundArchives, subdirs } = listDir(dir)
    if (images.length > 0) out.push(comicForDir(dir, images))
    archives.push(...foundArchives)
    stack.push(...subdirs)
  }
  for (const archivePath of archives) {
    const comic = await scanArchive(archivePath)
    if (comic) out.push(comic)
  }
  return out
}

/** 只扫描一个目录的直接图片;用于“重新定位”选择的新文件夹 */
export function scanComicFolder(dir: string): ScannedComic | null {
  const { images } = listDir(dir)
  if (images.length === 0) return null
  return comicForDir(dir, images)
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
    const { images, archives } = listDir(dir)
    if (images.length > 0) {
      const comic = comicForDir(dir, images)
      if (!seen.has(comic.folderPath)) {
        seen.add(comic.folderPath)
        out.push(comic)
      }
    }
    for (const archivePath of archives) {
      const comic = await scanArchive(archivePath)
      if (comic && !seen.has(comic.folderPath)) {
        seen.add(comic.folderPath)
        out.push(comic)
      }
    }
  }
  return out
}
