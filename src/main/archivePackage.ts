import { statSync } from 'fs'
import { basename, extname } from 'path'
import { open as openZip, type Entry, type ZipFile } from 'yauzl'
import { naturalCompare } from '@shared/naturalSort'

export interface ArchiveLimits {
  maxEntries: number
  maxImages: number
  maxPageBytes: number
  maxSessionBytes: number
  maxConcurrentReads: number
}

export const ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 20_000,
  maxImages: 10_000,
  maxPageBytes: 64 * 1024 * 1024,
  maxSessionBytes: 2 * 1024 * 1024 * 1024,
  maxConcurrentReads: 2
}

export type ArchiveListReason =
  | 'not-zip'
  | 'corrupt'
  | 'encrypted'
  | 'no-images'
  | 'too-many-entries'
  | 'epub'

export class ArchiveListError extends Error {
  readonly reason: ArchiveListReason

  constructor(reason: ArchiveListReason) {
    super(`cannot read archive: ${reason}`)
    this.name = 'ArchiveListError'
    this.reason = reason
  }
}

export interface ArchiveImageEntry {
  entry: Entry
  name: string
  ext: string
  index: number
}

export interface ArchiveListing {
  zip: ZipFile
  archivePath: string
  displayName: string
  entries: ArchiveImageEntry[]
  pageCount: number
  size: number
  mtimeMs: number
}

const IMAGE_EXTENSIONS = new Set(['.webp', '.jpg', '.jpeg', '.png', '.gif'])

/** 仅接受 .cbz / .zip，扩展名大小写不敏感 */
export function isSupportedArchivePath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase()
  return ext === '.cbz' || ext === '.zip'
}

/** zip 条目名统一为正斜杠路径，并去掉开头的 ./ */
export function normalizeArchiveEntryName(name: string): string {
  let normalized = name.replace(/\\/g, '/')
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  return normalized
}

/** 过滤隐藏文件、macOS 元数据与非图片条目，并拒绝绝对路径和目录穿越 */
export function isArchiveImagePath(name: string): boolean {
  const normalized = normalizeArchiveEntryName(name)
  if (normalized.includes('\0')) return false

  const segments = normalized.split('/')
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.startsWith('.') ||
      segment.toLowerCase() === '__macosx'
    ) {
      return false
    }
  }

  const fileName = segments[segments.length - 1].toLowerCase()
  if (fileName === 'thumbs.db' || fileName === 'desktop.ini') return false
  return IMAGE_EXTENSIONS.has(extname(fileName))
}

export function archiveDisplayName(filePath: string): string {
  return basename(filePath)
}

export async function openArchiveListing(
  filePath: string,
  limits: Partial<ArchiveLimits> = {}
): Promise<ArchiveListing> {
  const effective = { ...ARCHIVE_LIMITS, ...limits }
  const stat = statSync(filePath)

  let zip: ZipFile
  try {
    zip = await openZipFile(filePath)
  } catch {
    throw new ArchiveListError('not-zip')
  }

  try {
    const entries: ArchiveImageEntry[] = []
    let entryCount = 0
    let mimetypeEntry: Entry | null = null

    for await (const entry of zip.eachEntry()) {
      entryCount++
      if (entryCount > effective.maxEntries) {
        throw new ArchiveListError('too-many-entries')
      }

      if (entry.fileName === 'mimetype') mimetypeEntry = entry

      const name = normalizeArchiveEntryName(entry.fileName)
      if (!isArchiveImagePath(name)) continue
      if (entry.isEncrypted()) throw new ArchiveListError('encrypted')

      entries.push({ entry, name, ext: extname(name), index: 0 })
    }

    if (mimetypeEntry) {
      const mimetype = await readEntryPrefix(zip, mimetypeEntry, 64)
      if (mimetype.toString('utf8').trim() === 'application/epub+zip') {
        throw new ArchiveListError('epub')
      }
    }

    if (entries.length === 0) throw new ArchiveListError('no-images')
    if (entries.length > effective.maxImages) {
      throw new ArchiveListError('too-many-entries')
    }

    entries.sort((a, b) => naturalCompare(a.name, b.name))
    for (let index = 0; index < entries.length; index++) {
      entries[index].index = index
    }

    return {
      zip,
      archivePath: filePath,
      displayName: archiveDisplayName(filePath),
      entries,
      pageCount: entries.length,
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
  } catch (error) {
    closeZip(zip)
    if (error instanceof ArchiveListError) throw error
    throw new ArchiveListError('corrupt')
  }
}

function openZipFile(filePath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    openZip(filePath, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error('cannot open zip'))
        return
      }
      resolve(zip)
    })
  })
}

async function readEntryPrefix(
  zip: ZipFile,
  entry: Entry,
  maxBytes: number
): Promise<Buffer> {
  const stream = await zip.openReadStreamPromise(entry)
  const chunks: Buffer[] = []
  let total = 0

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      stream.destroy()
      resolve(Buffer.concat(chunks))
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }

    stream.on('data', (chunk: Buffer) => {
      if (settled) return
      const remaining = maxBytes - total
      if (remaining <= 0) {
        finish()
        return
      }
      chunks.push(chunk.subarray(0, remaining))
      total += Math.min(chunk.length, remaining)
      if (total >= maxBytes) finish()
    })
    stream.on('error', fail)
    stream.on('end', finish)
  })
}

function closeZip(zip: ZipFile): void {
  try {
    zip.close()
  } catch {
    // 已经关闭时忽略
  }
}
