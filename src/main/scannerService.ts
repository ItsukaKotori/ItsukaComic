import { readdirSync, lstatSync, existsSync, statSync, type Stats } from 'fs'
import {
  join,
  basename,
  dirname,
  extname,
  resolve,
  relative,
  isAbsolute,
  sep
} from 'path'
import type { ComicKind, EpubMode } from '@shared/types'
import { naturalCompare } from '@shared/naturalSort'
import { inspectDocument } from './documentScanner'
import {
  applyFolderYear,
  emptyVolumeMetadata,
  readComicInfoMetadata,
  type VolumeMetadata
} from './volumeMetadata'

export const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.webp',
  '.jpg',
  '.jpeg',
  '.png',
  '.gif'
])

export const SUPPORTED_DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.pdf',
  '.epub'
])

export interface ScannedComic {
  folderPath: string
  seriesPath: string
  title: string
  imagePaths: string[]
  pageCount: number
  kind: ComicKind
  epubMode: EpubMode | null
  coverPath: string | null
  issue: string | null
  metadata: VolumeMetadata
}

/** 扫描结果携带独立元数据对象，避免修改 PDF/EPUB 扫描缓存 */
function copyVolumeMetadata(metadata: VolumeMetadata): VolumeMetadata {
  return {
    year: metadata.year,
    author: metadata.author,
    tags: [...metadata.tags]
  }
}

export function isSupportedImageFile(path: string): boolean {
  const lower = basename(path).toLowerCase()
  for (const ext of SUPPORTED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

export function isSupportedDocumentFile(path: string): boolean {
  const lower = basename(path).toLowerCase()
  for (const ext of SUPPORTED_DOCUMENT_EXTENSIONS) {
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
  documents: string[]
  subdirs: string[]
}

function listDir(dir: string): DirListing {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return { images: [], documents: [], subdirs: [] }
  }
  const images: string[] = []
  const documents: string[] = []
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
    else if (st.isFile()) {
      if (isSupportedImageFile(name)) images.push(full)
      else if (isSupportedDocumentFile(name)) documents.push(full)
    }
  }
  return { images, documents, subdirs }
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
  const metadata = applyFolderYear(
    readComicInfoMetadata(dir) ?? emptyVolumeMetadata(),
    basename(dir)
  )
  return {
    folderPath: dir,
    seriesPath: seriesPathForDir(dir, watchedRoots),
    title: basename(dir),
    imagePaths: sorted,
    pageCount: sorted.length,
    kind: 'images',
    epubMode: null,
    coverPath: sorted[0] ?? null,
    issue: null,
    metadata
  }
}

async function docComicForFile(filePath: string): Promise<ScannedComic> {
  const scan = await inspectDocument(filePath)
  return {
    folderPath: filePath,
    seriesPath: dirname(filePath),
    title: basename(filePath, extname(filePath)),
    imagePaths: scan.pageRefs,
    pageCount: scan.pageCount,
    kind: scan.kind,
    epubMode: scan.epubMode,
    coverPath: scan.coverPath,
    issue: scan.issue,
    metadata: copyVolumeMetadata(scan.metadata)
  }
}

export async function scanWatchedRoot(root: string): Promise<ScannedComic[]> {
  const out: ScannedComic[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const { images, documents, subdirs } = listDir(dir)
    if (images.length > 0) out.push(comicForDir(dir, images, [root]))
    for (const document of documents) {
      out.push(await docComicForFile(document))
    }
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

/**
 * 扫描一个系列目录的直接子卷：图片文件夹和 PDF/EPUB 文件。
 * 不递归进入卷内部，也不把系列目录自身的散图当成卷。
 */
export async function scanSeriesFolder(dir: string): Promise<ScannedComic[]> {
  const { documents, subdirs } = listDir(dir)
  const out: ScannedComic[] = []
  for (const subdir of subdirs) {
    const { images } = listDir(subdir)
    if (images.length > 0) out.push(comicForDir(subdir, images, [dir]))
  }
  for (const document of documents) {
    out.push(await docComicForFile(document))
  }
  return out
}

/** 扫描一个卷路径：文档文件或图片目录 */
export async function scanVolumePath(
  path: string
): Promise<ScannedComic | null> {
  if (isSupportedDocumentFile(path)) {
    if (!existsSync(path)) return null
    return docComicForFile(path)
  }
  return scanComicFolder(path)
}

/** 缺失判定：文档文件存在，或目录仍直接含图片 */
export function hasSupportedVolumeSource(path: string): boolean {
  try {
    const stat = statSync(path)
    if (stat.isFile()) return isSupportedDocumentFile(path)
    if (stat.isDirectory()) return hasSupportedImages(path)
  } catch {
    return false
  }
  return false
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
    const { images, documents } = listDir(dir)
    if (images.length > 0) {
      const comic = comicForDir(dir, images, watchedRoots)
      if (!seen.has(comic.folderPath)) {
        seen.add(comic.folderPath)
        out.push(comic)
      }
    }
    for (const document of documents) {
      if (seen.has(document)) continue
      seen.add(document)
      out.push(await docComicForFile(document))
    }
  }
  return out
}
