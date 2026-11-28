import { existsSync, mkdirSync, readFileSync, renameSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ComicMetadata,
  ComicRecord,
  ComicSummary,
  LibrarySnapshot
} from '@shared/types'
import { pageStepProgress } from '@shared/readerMath'
import { hasSupportedImages, type ScannedComic } from './scannerService'

export type RelinkOutcome = 'ok' | 'not-found' | 'not-missing' | 'duplicate' | 'no-images'

const SCHEMA_VERSION = 1

interface LegacyLibraryFile {
  version: 1
  watchedFolders: string[]
  comics: ComicRecord[]
}

interface ComicRow {
  folder_path: string
  title: string
  custom_title: string | null
  author: string
  cover_path: string | null
  page_count: number
  last_page_index: number
  progress: number
  last_read_at: string | null
  is_finished: number
  is_missing: number
  added_at: string
}

interface PageRow {
  path: string
}

interface PathRow {
  path: string
}

interface FolderRow {
  folder_path: string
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

function isValidLegacy(value: unknown): value is LegacyLibraryFile {
  if (!value || typeof value !== 'object') return false
  const lib = value as Record<string, unknown>
  return (
    lib.version === 1 &&
    isStringArray(lib.watchedFolders) &&
    Array.isArray(lib.comics) &&
    lib.comics.every(isComicRecord)
  )
}

export function isInside(path: string, directory: string): boolean {
  if (path === directory) return true
  const d = directory.endsWith('/') ? directory : directory + '/'
  return path.startsWith(d)
}

function rowToSummary(row: ComicRow): ComicSummary {
  return {
    folderPath: row.folder_path,
    title: row.title,
    customTitle: row.custom_title,
    author: row.author,
    coverPath: row.cover_path,
    pageCount: row.page_count,
    lastPageIndex: row.last_page_index,
    progress: row.progress,
    lastReadAt: row.last_read_at,
    isFinished: row.is_finished === 1,
    isMissing: row.is_missing === 1,
    addedAt: row.added_at
  }
}

export class LibraryStore {
  private db: DatabaseSync
  private knownImages = new Set<string>()

  constructor(
    readonly filePath: string,
    legacyJsonPath = join(dirname(filePath), 'library.json')
  ) {
    mkdirSync(dirname(filePath), { recursive: true })
    this.db = this.openDatabase(filePath)
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.initSchema(legacyJsonPath)
    this.rebuildKnownImages()
  }

  private openDatabase(path: string): DatabaseSync {
    try {
      return new DatabaseSync(path)
    } catch {
      const stamp = Date.now()
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          renameSync(`${path}${suffix}`, `${path}${suffix}.corrupt-${stamp}`)
        } catch {
          // 文件不存在或无法改名时继续建新库
        }
      }
      return new DatabaseSync(path)
    }
  }

  private schemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as
      | { user_version: number }
      | undefined
    return Number(row?.user_version ?? 0)
  }

  private initSchema(legacyJsonPath: string): void {
    const version = this.schemaVersion()
    if (version === SCHEMA_VERSION) return
    if (version > SCHEMA_VERSION) {
      throw new Error(`unsupported database version ${version}`)
    }

    this.db.exec('BEGIN IMMEDIATE')
    let legacyImported = false
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS watched_folders (
          path TEXT PRIMARY KEY
        );
        CREATE TABLE IF NOT EXISTS comics (
          folder_path TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          custom_title TEXT,
          author TEXT NOT NULL DEFAULT '',
          cover_path TEXT,
          page_count INTEGER NOT NULL DEFAULT 0,
          last_page_index INTEGER NOT NULL DEFAULT 0,
          progress REAL NOT NULL DEFAULT 0,
          last_read_at TEXT,
          is_finished INTEGER NOT NULL DEFAULT 0,
          is_missing INTEGER NOT NULL DEFAULT 0,
          added_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS comic_pages (
          folder_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE,
          page_index INTEGER NOT NULL,
          path TEXT NOT NULL,
          PRIMARY KEY (folder_path, page_index)
        );
        CREATE INDEX IF NOT EXISTS idx_comic_pages_path ON comic_pages(path);
      `)
      legacyImported = this.importLegacy(legacyJsonPath)
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    if (legacyImported) {
      try {
        renameSync(legacyJsonPath, `${legacyJsonPath}.migrated-${Date.now()}`)
      } catch {
        // 备份改名失败不影响已提交的数据库
      }
    }
  }

  private importLegacy(legacyJsonPath: string): boolean {
    if (!existsSync(legacyJsonPath)) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(legacyJsonPath, 'utf8'))
    } catch {
      this.renameCorrupt(legacyJsonPath)
      return false
    }
    if (!isValidLegacy(parsed)) {
      this.renameCorrupt(legacyJsonPath)
      return false
    }

    const insertFolder = this.db.prepare(
      'INSERT OR IGNORE INTO watched_folders(path) VALUES (?)'
    )
    const insertComic = this.db.prepare(`
      INSERT OR REPLACE INTO comics (
        folder_path, title, custom_title, author, cover_path, page_count,
        last_page_index, progress, last_read_at, is_finished, is_missing, added_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const insertPage = this.db.prepare(
      'INSERT OR REPLACE INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
    )

    for (const folder of parsed.watchedFolders) insertFolder.run(folder)
    for (const comic of parsed.comics) {
      const pages = comic.imagePaths
      insertComic.run(
        comic.folderPath,
        comic.title,
        comic.customTitle ?? null,
        comic.author ?? '',
        comic.coverPath,
        pages.length,
        comic.lastPageIndex,
        comic.progress,
        comic.lastReadAt,
        comic.isFinished ? 1 : 0,
        comic.isMissing ? 1 : 0,
        comic.addedAt
      )
      pages.forEach((path, index) => insertPage.run(comic.folderPath, index, path))
    }
    return true
  }

  private renameCorrupt(path: string): void {
    try {
      renameSync(path, `${path}.corrupt-${Date.now()}`)
    } catch {
      // 无法改名时保留原文件
    }
  }

  private rebuildKnownImages(): void {
    const rows = this.db
      .prepare('SELECT path FROM comic_pages')
      .all() as unknown as PageRow[]
    this.knownImages = new Set(rows.map(row => row.path))
  }

  hasImage(path: string): boolean {
    return this.knownImages.has(path)
  }

  getSnapshot(): LibrarySnapshot {
    const folders = this.db
      .prepare('SELECT path FROM watched_folders ORDER BY rowid')
      .all() as unknown as PathRow[]
    const comics = this.db
      .prepare('SELECT * FROM comics ORDER BY rowid')
      .all() as unknown as ComicRow[]
    return {
      watchedFolders: folders.map(row => row.path),
      comics: comics.map(rowToSummary)
    }
  }

  /** 打开漫画时再取该本的页路径，书架快照不带 imagePaths */
  getComic(folderPath: string): ComicRecord | null {
    const row = this.db
      .prepare('SELECT * FROM comics WHERE folder_path = ?')
      .get(folderPath) as unknown as ComicRow | undefined
    if (!row) return null
    const pages = this.db
      .prepare('SELECT path FROM comic_pages WHERE folder_path = ? ORDER BY page_index')
      .all(folderPath) as unknown as PageRow[]
    return {
      ...rowToSummary(row),
      imagePaths: pages.map(page => page.path)
    }
  }

  addWatchedFolder(path: string): void {
    this.db.prepare('INSERT OR IGNORE INTO watched_folders(path) VALUES (?)').run(path)
  }

  removeWatchedFolder(path: string): number {
    const removedPath = resolve(path)
    this.db.exec('BEGIN IMMEDIATE')
    let removed = 0
    try {
      this.db.prepare('DELETE FROM watched_folders WHERE path = ?').run(path)
      const remainingRoots = (
        this.db.prepare('SELECT path FROM watched_folders').all() as unknown as PathRow[]
      ).map(row => resolve(row.path))
      const comics = this.db
        .prepare('SELECT folder_path FROM comics')
        .all() as unknown as FolderRow[]
      const deleteComic = this.db.prepare('DELETE FROM comics WHERE folder_path = ?')

      for (const comic of comics) {
        const comicPath = resolve(comic.folder_path)
        if (!isInside(comicPath, removedPath)) continue
        if (remainingRoots.some(root => isInside(comicPath, root))) continue
        removed += Number(deleteComic.run(comic.folder_path).changes)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (removed > 0) this.rebuildKnownImages()
    return removed
  }

  applyScan(partial: ScannedComic[], affectedDirectories: string[]): void {
    const scannedPaths = new Set(partial.map(item => item.folderPath))
    const affected = affectedDirectories.map(dir => resolve(dir))
    const find = this.db.prepare('SELECT cover_path FROM comics WHERE folder_path = ?')
    const update = this.db.prepare(`
      UPDATE comics
      SET title = ?, cover_path = ?, page_count = ?, is_missing = 0
      WHERE folder_path = ?
    `)
    const insert = this.db.prepare(`
      INSERT INTO comics (
        folder_path, title, custom_title, author, cover_path, page_count,
        last_page_index, progress, last_read_at, is_finished, is_missing, added_at
      ) VALUES (?, ?, NULL, '', ?, ?, 0, 0, NULL, 0, 0, ?)
    `)
    const deletePages = this.db.prepare('DELETE FROM comic_pages WHERE folder_path = ?')
    const insertPage = this.db.prepare(
      'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
    )

    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const scanned of partial) {
        const existing = find.get(scanned.folderPath) as
          | { cover_path: string | null }
          | undefined
        const cover =
          existing?.cover_path && scanned.imagePaths.includes(existing.cover_path)
            ? existing.cover_path
            : (scanned.imagePaths[0] ?? null)
        if (existing) {
          update.run(
            scanned.title,
            cover,
            scanned.imagePaths.length,
            scanned.folderPath
          )
        } else {
          insert.run(
            scanned.folderPath,
            scanned.title,
            cover,
            scanned.imagePaths.length,
            new Date().toISOString()
          )
        }
        deletePages.run(scanned.folderPath)
        scanned.imagePaths.forEach((pagePath, index) =>
          insertPage.run(scanned.folderPath, index, pagePath)
        )
      }

      const comics = this.db
        .prepare('SELECT folder_path FROM comics')
        .all() as unknown as FolderRow[]
      const markMissing = this.db.prepare(
        'UPDATE comics SET is_missing = 1 WHERE folder_path = ?'
      )
      for (const comic of comics) {
        if (scannedPaths.has(comic.folder_path)) continue
        const comicPath = resolve(comic.folder_path)
        if (
          affected.some(dir => isInside(comicPath, dir)) &&
          !hasSupportedImages(comic.folder_path)
        ) {
          markMissing.run(comic.folder_path)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
  }

  saveProgress(
    folderPath: string,
    pageIndex: number,
    progress: number,
    isFinished: boolean
  ): void {
    this.db
      .prepare(
        `UPDATE comics
         SET last_page_index = ?, progress = ?, is_finished = ?, last_read_at = ?
         WHERE folder_path = ?`
      )
      .run(
        pageIndex,
        Math.min(Math.max(progress, 0), 1),
        isFinished ? 1 : 0,
        new Date().toISOString(),
        folderPath
      )
  }

  updateComic(folderPath: string, metadata: ComicMetadata): void {
    const customTitle = metadata.customTitle?.trim() ?? ''
    this.db
      .prepare('UPDATE comics SET custom_title = ?, author = ? WHERE folder_path = ?')
      .run(
        customTitle.length > 0 ? customTitle : null,
        metadata.author.trim(),
        folderPath
      )
  }

  /** 只允许把本漫画已有的页设为封面 */
  setComicCover(folderPath: string, pagePath: string): boolean {
    const valid = this.db
      .prepare(
        'SELECT 1 AS present FROM comic_pages WHERE folder_path = ? AND path = ?'
      )
      .get(folderPath, pagePath)
    if (!valid) return false
    const result = this.db
      .prepare('UPDATE comics SET cover_path = ? WHERE folder_path = ?')
      .run(pagePath, folderPath)
    return Number(result.changes) > 0
  }

  /** 把丢失的漫画指向新文件夹,保留进度/元数据/读完状态 */
  relinkComic(oldPath: string, scanned: ScannedComic): RelinkOutcome {
    const row = this.db
      .prepare('SELECT * FROM comics WHERE folder_path = ?')
      .get(oldPath) as unknown as ComicRow | undefined
    if (!row) return 'not-found'
    if (row.is_missing !== 1) return 'not-missing'
    if (scanned.imagePaths.length === 0) return 'no-images'

    const duplicate = this.db
      .prepare('SELECT 1 AS present FROM comics WHERE folder_path = ? AND folder_path <> ?')
      .get(scanned.folderPath, oldPath)
    if (duplicate) return 'duplicate'

    const pageCount = scanned.imagePaths.length
    const lastPageIndex = Math.min(
      Math.max(row.last_page_index, 0),
      Math.max(pageCount - 1, 0)
    )
    const progress =
      row.is_finished === 1 ? 1 : pageStepProgress(lastPageIndex, pageCount)

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM comic_pages WHERE folder_path = ?').run(oldPath)
      this.db
        .prepare(
          `UPDATE comics
           SET folder_path = ?, title = ?, cover_path = ?, page_count = ?,
               last_page_index = ?, progress = ?, is_missing = 0
           WHERE folder_path = ?`
        )
        .run(
          scanned.folderPath,
          scanned.title,
          scanned.imagePaths[0] ?? null,
          pageCount,
          lastPageIndex,
          progress,
          oldPath
        )
      const insertPage = this.db.prepare(
        'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
      )
      scanned.imagePaths.forEach((path, index) =>
        insertPage.run(scanned.folderPath, index, path)
      )
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
    return 'ok'
  }

  /** 只删除已丢失的记录,正常漫画需先移出监控文件夹 */
  removeComic(folderPath: string): boolean {
    const result = this.db
      .prepare('DELETE FROM comics WHERE folder_path = ? AND is_missing = 1')
      .run(folderPath)
    if (Number(result.changes) === 0) return false
    this.rebuildKnownImages()
    return true
  }

  removeMissingComics(): number {
    const result = this.db.prepare('DELETE FROM comics WHERE is_missing = 1').run()
    const removed = Number(result.changes)
    if (removed > 0) this.rebuildKnownImages()
    return removed
  }

  close(): void {
    this.db.close()
  }
}
