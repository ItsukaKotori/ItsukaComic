import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import type { ComicMetadata, ComicRecord, LibrarySnapshot } from '@shared/types'
import { hasSupportedImages, type ScannedComic } from './scannerService'

export interface LibraryFile {
  version: 1
  watchedFolders: string[]
  comics: ComicRecord[]
}

export function isInside(path: string, directory: string): boolean {
  if (path === directory) return true
  const d = directory.endsWith('/') ? directory : directory + '/'
  return path.startsWith(d)
}

function freshLibrary(): LibraryFile {
  return { version: 1, watchedFolders: [], comics: [] }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isComicRecord(value: unknown): value is ComicRecord {
  if (!value || typeof value !== 'object') return false
  const c = value as Record<string, unknown>
  return (
    typeof c.folderPath === 'string' &&
    typeof c.title === 'string' &&
    (c.customTitle === undefined || c.customTitle === null || typeof c.customTitle === 'string') &&
    (c.author === undefined || typeof c.author === 'string') &&
    (c.coverPath === null || typeof c.coverPath === 'string') &&
    isStringArray(c.imagePaths) &&
    Number.isInteger(c.pageCount) &&
    (c.pageCount as number) >= 0 &&
    Number.isInteger(c.lastPageIndex) &&
    (c.lastPageIndex as number) >= 0 &&
    typeof c.progress === 'number' &&
    Number.isFinite(c.progress) &&
    (c.lastReadAt === null || typeof c.lastReadAt === 'string') &&
    typeof c.isFinished === 'boolean' &&
    typeof c.isMissing === 'boolean' &&
    typeof c.addedAt === 'string'
  )
}

function isValidLibrary(value: unknown): value is LibraryFile {
  if (!value || typeof value !== 'object') return false
  const lib = value as Record<string, unknown>
  return (
    lib.version === 1 &&
    isStringArray(lib.watchedFolders) &&
    Array.isArray(lib.comics) &&
    lib.comics.every(isComicRecord)
  )
}

export class LibraryStore {
  private data: LibraryFile
  private knownImages = new Set<string>()

  constructor(readonly filePath: string) {
    this.data = this.load()
    this.rebuildKnownImages()
  }

  private rebuildKnownImages(): void {
    this.knownImages = new Set()
    for (const comic of this.data.comics) {
      for (const image of comic.imagePaths) this.knownImages.add(image)
    }
  }

  hasImage(path: string): boolean {
    return this.knownImages.has(path)
  }

  private load(): LibraryFile {
    let parsed: LibraryFile | null = null
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const obj: unknown = JSON.parse(raw)
      if (isValidLibrary(obj)) {
        parsed = obj
      }
    } catch {
      parsed = null
    }
    if (parsed) {
      parsed.comics = parsed.comics.map(comic => ({
        ...comic,
        customTitle: comic.customTitle ?? null,
        author: comic.author ?? ''
      }))
      return parsed
    }
    try {
      if (existsSync(this.filePath)) {
        renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
      }
    } catch {
      // 重命名失败也继续,空库兜底
    }
    return freshLibrary()
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    renameSync(tmp, this.filePath)
  }

  getSnapshot(): LibrarySnapshot {
    return {
      watchedFolders: [...this.data.watchedFolders],
      comics: this.data.comics.map(c => ({ ...c, imagePaths: [...c.imagePaths] }))
    }
  }

  addWatchedFolder(path: string): void {
    if (!this.data.watchedFolders.includes(path)) this.data.watchedFolders.push(path)
    this.save()
  }

  removeWatchedFolder(path: string): void {
    this.data.watchedFolders = this.data.watchedFolders.filter(p => p !== path)
    this.save()
  }

  applyScan(partial: ScannedComic[], affectedDirectories: string[]): void {
    const scannedPaths = new Set(partial.map(s => s.folderPath))
    const affected = affectedDirectories.map(d => resolve(d))
    for (const scanned of partial) {
      const existing = this.data.comics.find(c => c.folderPath === scanned.folderPath)
      if (existing) {
        existing.title = scanned.title
        existing.coverPath = scanned.imagePaths[0] ?? null
        existing.imagePaths = [...scanned.imagePaths]
        existing.pageCount = scanned.imagePaths.length
        existing.isMissing = false
      } else {
        const record: ComicRecord = {
          folderPath: scanned.folderPath,
          title: scanned.title,
          customTitle: null,
          author: '',
          coverPath: scanned.imagePaths[0] ?? null,
          imagePaths: [...scanned.imagePaths],
          pageCount: scanned.imagePaths.length,
          lastPageIndex: 0,
          progress: 0,
          lastReadAt: null,
          isFinished: false,
          isMissing: false,
          addedAt: new Date().toISOString()
        }
        this.data.comics.push(record)
      }
    }
    for (const comic of this.data.comics) {
      if (scannedPaths.has(comic.folderPath)) continue
      const resolved = resolve(comic.folderPath)
      if (
        affected.some(dir => isInside(resolved, dir)) &&
        !hasSupportedImages(comic.folderPath)
      ) {
        comic.isMissing = true
      }
    }
    this.rebuildKnownImages()
    this.save()
  }

  saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): void {
    const comic = this.data.comics.find(c => c.folderPath === folderPath)
    if (!comic) return
    comic.lastPageIndex = pageIndex
    comic.progress = Math.min(Math.max(progress, 0), 1)
    comic.isFinished = isFinished
    comic.lastReadAt = new Date().toISOString()
    this.save()
  }

  updateComic(folderPath: string, metadata: ComicMetadata): void {
    const comic = this.data.comics.find(c => c.folderPath === folderPath)
    if (!comic) return
    const customTitle = metadata.customTitle?.trim() ?? ''
    comic.customTitle = customTitle.length > 0 ? customTitle : null
    comic.author = metadata.author.trim()
    this.save()
  }
}
