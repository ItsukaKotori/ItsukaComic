import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { randomUUID } from 'crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  ComicKind,
  ComicMetadata,
  Bookmark,
  ComicPageState,
  ComicRecord,
  ComicSummary,
  EpubMode,
  LibrarySnapshot,
  PageVisibilityResult,
  SeriesMeta,
  SeriesMetadataDetail,
  SeriesMetadataUpdate,
  SeriesRelinkResult,
  SeriesStatus,
  SeriesSummary
} from '@shared/types'
import {
  rawIndexForVisible,
  visibleIndexForRaw,
  visiblePageCount,
  visiblePageRefs,
  type HiddenPage
} from '@shared/hiddenPages'
import { isFinishedAt, pageStepProgress } from '@shared/readerMath'
import { naturalCompare } from '@shared/naturalSort'
import { hasSupportedVolumeSource, type ScannedComic } from './scannerService'
import { folderIdFor, relativeVolumePath, rewritePageRef } from './seriesIdentity'
import {
  deleteAllHiddenPages,
  deleteHiddenPages,
  HIDDEN_PAGES_DDL,
  insertHiddenPage,
  mergeHiddenPagesByIndex,
  moveHiddenPages,
  pruneOrphanHiddenPages,
  selectHiddenCounts,
  selectHiddenRefs,
  selectHiddenRows
} from './hiddenPagesStore'
import { MAX_TAGS as MAX_TAGS_PER_VOLUME, parseFolderYear } from './volumeMetadata'

export type RelinkOutcome = 'ok' | 'not-found' | 'not-missing' | 'duplicate' | 'no-images'

const SCHEMA_VERSION = 7

interface LegacyComicRecord {
  folderPath: string
  title: string
  customTitle?: string | null
  author?: string
  coverPath: string | null
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
}

interface LegacyLibraryFile {
  version: 1
  watchedFolders: string[]
  comics: LegacyComicRecord[]
}

interface ComicRow {
  folder_path: string
  series_path: string
  title: string
  custom_title: string | null
  author: string
  kind: ComicKind
  epub_mode: EpubMode | null
  issue: string | null
  cover_path: string | null
  page_count: number
  last_page_index: number
  progress: number
  last_read_at: string | null
  is_finished: number
  is_missing: number
  added_at: string
  sort_order: number
  locator: string | null
}

interface SeriesRow {
  series_path: string
  title: string
  custom_title: string | null
  author: string
  year: number | null
  year_auto: number | null
  status: string | null
  author_auto: string
  tags_manual: number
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

interface SeriesIdentityRow {
  series_path: string
  folder_id: string | null
}

interface OldComicRow {
  folder_path: string
  cover_path: string | null
}

interface BookmarkRow {
  page_index: number
  locator: string | null
  label: string | null
  created_at: string
}

interface OldPageRow {
  page_index: number
  path: string
}

interface AutoComicRow {
  year_auto: number | null
  author: string
  author_auto: string
}

interface SeriesPathRow {
  series_path: string
}

/** 有隐藏页的卷在快照里使用的可见值 */
interface VisibleSummaryValues {
  pageCount: number
  lastPageIndex: number
  coverPath: string | null
}

/** 文档页引用没有可读的文件名,按原始页序命名 */
function hiddenPageLabel(pageRef: string, originalIndex: number): string {
  if (pageRef.startsWith('pdf:') || pageRef.startsWith('epub:')) {
    return `第 ${originalIndex + 1} 页`
  }
  return basename(pageRef)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isComicRecord(value: unknown): value is LegacyComicRecord {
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

function rowToSummary(
  row: ComicRow,
  visible?: VisibleSummaryValues
): ComicSummary {
  return {
    folderPath: row.folder_path,
    seriesPath: row.series_path,
    title: row.title,
    customTitle: row.custom_title,
    author: row.author,
    kind: row.kind,
    epubMode: row.epub_mode,
    issue: row.issue,
    coverPath: visible ? visible.coverPath : row.cover_path,
    pageCount: visible ? visible.pageCount : row.page_count,
    lastPageIndex: visible ? visible.lastPageIndex : row.last_page_index,
    progress: row.progress,
    lastReadAt: row.last_read_at,
    isFinished: row.is_finished === 1,
    isMissing: row.is_missing === 1,
    addedAt: row.added_at
  }
}

function rowToSeriesMeta(row: SeriesRow, tags: string[]): SeriesMeta {
  return {
    seriesPath: row.series_path,
    title: row.title,
    customTitle: row.custom_title,
    author: row.author.trim().length > 0 ? row.author : row.author_auto,
    year: row.year ?? row.year_auto,
    status: normalizeSeriesStatus(row.status),
    tags
  }
}

const MAX_TAG_LENGTH = 32

function normalizeTagName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '')
    .trim()
  return Array.from(cleaned)
    .slice(0, MAX_TAG_LENGTH)
    .join('')
    .replace(/[\p{P}\s]+$/gu, '')
}

function normalizeTagNames(names: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of names) {
    const name = normalizeTagName(raw)
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(name)
  }
  return result
}

function normalizeSeriesStatus(value: string | null): SeriesStatus {
  return value === 'ongoing' || value === 'completed' ? value : null
}

function coverBelongsToScannedVolume(
  cover: string | null,
  volume: ScannedComic
): boolean {
  if (!cover) return false
  return cover === volume.coverPath || volume.imagePaths.includes(cover)
}

/** A custom cover must be a real page of the volume, not the scanner default. */
function coverIsCustomPage(
  cover: string | null,
  pages: string[],
  scannedVolume: ScannedComic | undefined
): boolean {
  if (!cover || !pages.includes(cover)) return false
  const scannedDefault = scannedVolume?.coverPath ?? pages[0] ?? null
  return cover !== scannedDefault
}

export class LibraryStore {
  private db: DatabaseSync
  private knownImages = new Set<string>()
  private knownCovers = new Set<string>()

  constructor(
    readonly filePath: string,
    legacyJsonPath = join(dirname(filePath), 'library.json')
  ) {
    mkdirSync(dirname(filePath), { recursive: true })
    this.db = this.openDatabase(filePath)
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    try {
      this.initSchema(legacyJsonPath)
      this.rebuildKnownImages()
    } catch (error) {
      // 拒绝打开或迁移失败时先关掉连接,不留下打开的句柄
      // 关闭失败不能盖住原始错误
      try {
        this.db.close()
      } catch {
        // 连接已关闭或无法关闭:原始错误照常抛出
      }
      throw error
    }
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

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS watched_folders (
        path TEXT PRIMARY KEY
      );
      CREATE TABLE IF NOT EXISTS series (
        series_path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        custom_title TEXT,
        author TEXT NOT NULL DEFAULT '',
        series_id TEXT,
        folder_id TEXT,
        last_seen_at TEXT,
        year INTEGER,
        year_auto INTEGER,
        status TEXT,
        author_auto TEXT NOT NULL DEFAULT '',
        tags_manual INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS comics (
        folder_path TEXT PRIMARY KEY,
        series_path TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        custom_title TEXT,
        author TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'images',
        epub_mode TEXT,
        locator TEXT,
        issue TEXT,
        cover_path TEXT,
        page_count INTEGER NOT NULL DEFAULT 0,
        last_page_index INTEGER NOT NULL DEFAULT 0,
        progress REAL NOT NULL DEFAULT 0,
        last_read_at TEXT,
        is_finished INTEGER NOT NULL DEFAULT 0,
        is_missing INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        year_auto INTEGER,
        author_auto TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS comic_pages (
        folder_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE,
        page_index INTEGER NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (folder_path, page_index)
      );
      CREATE TABLE IF NOT EXISTS bookmarks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
        page_index INTEGER NOT NULL,
        locator TEXT,
        label TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_page
        ON bookmarks(volume_path, page_index) WHERE locator IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_locator
        ON bookmarks(volume_path, locator) WHERE locator IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_bookmarks_volume ON bookmarks(volume_path);
      CREATE INDEX IF NOT EXISTS idx_comic_pages_path ON comic_pages(path);
      CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(series_path);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_series_identity ON series(series_id);
      CREATE INDEX IF NOT EXISTS idx_series_folder ON series(folder_id);
      CREATE TABLE IF NOT EXISTS tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE
      );
      CREATE TABLE IF NOT EXISTS series_tags (
        series_path TEXT NOT NULL REFERENCES series(series_path)
          ON DELETE CASCADE ON UPDATE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('manual', 'auto')),
        PRIMARY KEY (series_path, tag_id, source)
      );
      CREATE INDEX IF NOT EXISTS idx_series_tags_tag ON series_tags(tag_id);
      CREATE TABLE IF NOT EXISTS comic_tags (
        volume_path TEXT NOT NULL REFERENCES comics(folder_path)
          ON DELETE CASCADE ON UPDATE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (volume_path, tag_id)
      );
      CREATE INDEX IF NOT EXISTS idx_comic_tags_tag ON comic_tags(tag_id);
      ${HIDDEN_PAGES_DDL}
    `)
  }

  private initSchema(legacyJsonPath: string): void {
    const version = this.schemaVersion()
    if (version === SCHEMA_VERSION) return
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `unsupported database version ${version}：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开`
      )
    }

    if (version > 0 && version < 6) this.backupBeforeV6()
    if (version === 6) this.backupBeforeV7()

    this.db.exec('BEGIN IMMEDIATE')
    let legacyImported = false
    try {
      if (version === 0) {
        this.createSchema()
        legacyImported = this.importLegacy(legacyJsonPath)
        this.groupExistingComics()
        this.assignInitialSortOrder()
      } else if (version === 1) {
        this.db.exec(`
          ALTER TABLE comics
          ADD COLUMN series_path TEXT NOT NULL DEFAULT '';
          CREATE TABLE IF NOT EXISTS series (
            series_path TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            custom_title TEXT,
            author TEXT NOT NULL DEFAULT ''
          );
          CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(series_path);
        `)
        this.groupExistingComics()
        this.migrateSortOrder()
        this.migrateBookmarks()
        this.migrateV5()
        this.migrateV6()
        this.migrateV7()
      } else if (version === 2) {
        this.migrateSortOrder()
        this.migrateBookmarks()
        this.migrateV5()
        this.migrateV6()
        this.migrateV7()
      } else if (version === 3) {
        this.migrateBookmarks()
        this.migrateV5()
        this.migrateV6()
        this.migrateV7()
      } else if (version === 4) {
        this.migrateV5()
        this.migrateV6()
        this.migrateV7()
      } else if (version === 5) {
        this.migrateV6()
        this.migrateV7()
      } else if (version === 6) {
        this.migrateV7()
      }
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

  /**
   * v1 → v2: 同一父目录下的多卷合并成一个系列；单卷只有在它自己就是
   * 监控根时才独立成系列，否则仍归到父目录，与扫描器的 seriesPath 一致。
   */
  private groupExistingComics(): void {
    const comics = this.db.prepare('SELECT * FROM comics').all() as unknown as ComicRow[]
    if (comics.length === 0) return
    const watched = new Set(
      (this.db.prepare('SELECT path FROM watched_folders').all() as unknown as PathRow[]).map(
        row => row.path
      )
    )
    const groups = new Map<string, ComicRow[]>()
    for (const comic of comics) {
      const parent = dirname(comic.folder_path)
      const list = groups.get(parent) ?? []
      list.push(comic)
      groups.set(parent, list)
    }

    const updateComic = this.db.prepare(
      'UPDATE comics SET series_path = ? WHERE folder_path = ?'
    )
    const hasIdentityColumns = (
      this.db.prepare('PRAGMA table_info(series)').all() as unknown as { name: string }[]
    ).some(row => row.name === 'series_id')
    const insertSeries = hasIdentityColumns
      ? this.db.prepare(`
          INSERT OR IGNORE INTO series(
            series_path, title, custom_title, author, series_id, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `)
      : this.db.prepare(`
          INSERT OR IGNORE INTO series(series_path, title, custom_title, author)
          VALUES (?, ?, ?, ?)
        `)
    const seenAt = new Date().toISOString()
    const deleteWatched = this.db.prepare('DELETE FROM watched_folders WHERE path = ?')
    const insertWatched = this.db.prepare(
      'INSERT OR IGNORE INTO watched_folders(path) VALUES (?)'
    )

    for (const [parent, group] of groups) {
      const singleVolume = group.length === 1
      const seriesPath =
        singleVolume && watched.has(group[0].folder_path)
          ? group[0].folder_path
          : parent
      const title = basename(seriesPath)
      const customTitle = singleVolume ? group[0].custom_title : null
      const author = singleVolume ? group[0].author : ''
      if (hasIdentityColumns) {
        insertSeries.run(seriesPath, title, customTitle, author, randomUUID(), seenAt)
      } else {
        insertSeries.run(seriesPath, title, customTitle, author)
      }
      for (const comic of group) {
        updateComic.run(seriesPath, comic.folder_path)
      }
      if (group.length > 1) {
        for (const comic of group) deleteWatched.run(comic.folder_path)
        const remaining = (
          this.db.prepare('SELECT path FROM watched_folders').all() as unknown as PathRow[]
        ).map(row => resolve(row.path))
        const parentPath = resolve(parent)
        const covered = remaining.some(root => isInside(parentPath, root))
        if (!covered) insertWatched.run(parent)
      }
    }
  }

  /** v2 → v3: 加卷顺序列，已有数据按文件夹名自然排序初始化 */
  private migrateSortOrder(): void {
    this.db.exec(
      'ALTER TABLE comics ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;'
    )
    this.assignInitialSortOrder()
  }

  /** v3 → v4: 书签表 */
  private migrateBookmarks(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bookmarks (
        volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
        page_index INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (volume_path, page_index)
      );
    `)
  }

  /** v4 → v5: 卷来源/续读 locator/issue，书签支持 CFI 定位 */
  private migrateV5(): void {
    this.db.exec(`
      ALTER TABLE comics ADD COLUMN kind TEXT NOT NULL DEFAULT 'images';
      ALTER TABLE comics ADD COLUMN epub_mode TEXT;
      ALTER TABLE comics ADD COLUMN locator TEXT;
      ALTER TABLE comics ADD COLUMN issue TEXT;
      CREATE TABLE bookmarks_v5 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
        page_index INTEGER NOT NULL,
        locator TEXT,
        label TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO bookmarks_v5(volume_path, page_index, locator, label, created_at)
        SELECT volume_path, page_index, NULL, NULL, created_at FROM bookmarks;
      DROP TABLE bookmarks;
      ALTER TABLE bookmarks_v5 RENAME TO bookmarks;
      CREATE UNIQUE INDEX idx_bookmarks_page
        ON bookmarks(volume_path, page_index) WHERE locator IS NULL;
      CREATE UNIQUE INDEX idx_bookmarks_locator
        ON bookmarks(volume_path, locator) WHERE locator IS NOT NULL;
      CREATE INDEX idx_bookmarks_volume ON bookmarks(volume_path);
    `)
  }

  /**
   * v5 → v6 best-effort backup. Runs before the migration transaction because
   * SQLite cannot checkpoint the WAL while the same connection holds a write
   * transaction. Backup failures are logged and never block migration.
   */
  private backupBeforeV6(): void {
    try {
      const row = this.db.prepare('PRAGMA journal_mode').get() as
        | { journal_mode: string }
        | undefined
      if ((row?.journal_mode ?? '').toLowerCase() === 'wal') {
        this.db.exec('PRAGMA wal_checkpoint(FULL)')
      }
      copyFileSync(this.filePath, `${this.filePath}.v5.bak`)
    } catch (error) {
      console.error('failed to back up library database before v6 migration', error)
    }
  }

  /** v5 → v6: 系列身份/元数据字段与标签表 */
  private migrateV6(): void {
    this.db.exec(`
      ALTER TABLE series ADD COLUMN series_id TEXT;
      ALTER TABLE series ADD COLUMN folder_id TEXT;
      ALTER TABLE series ADD COLUMN last_seen_at TEXT;
      ALTER TABLE series ADD COLUMN year INTEGER;
      ALTER TABLE series ADD COLUMN year_auto INTEGER;
      ALTER TABLE series ADD COLUMN status TEXT;
      ALTER TABLE series ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';
      ALTER TABLE series ADD COLUMN tags_manual INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE comics ADD COLUMN year_auto INTEGER;
      ALTER TABLE comics ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';
      CREATE TABLE tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE
      );
      CREATE TABLE series_tags (
        series_path TEXT NOT NULL REFERENCES series(series_path)
          ON DELETE CASCADE ON UPDATE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('manual', 'auto')),
        PRIMARY KEY (series_path, tag_id, source)
      );
      CREATE TABLE comic_tags (
        volume_path TEXT NOT NULL REFERENCES comics(folder_path)
          ON DELETE CASCADE ON UPDATE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (volume_path, tag_id)
      );
    `)

    const now = new Date().toISOString()
    const series = this.db
      .prepare('SELECT series_path FROM series')
      .all() as unknown as { series_path: string }[]
    const update = this.db.prepare(
      'UPDATE series SET series_id = ?, last_seen_at = ? WHERE series_path = ?'
    )
    for (const row of series) update.run(randomUUID(), now, row.series_path)

    this.db.exec(`
      CREATE UNIQUE INDEX idx_series_identity ON series(series_id);
      CREATE INDEX idx_series_folder ON series(folder_id);
      CREATE INDEX idx_series_tags_tag ON series_tags(tag_id);
      CREATE INDEX idx_comic_tags_tag ON comic_tags(tag_id);
    `)
  }

  /**
   * v6 → v7 best-effort backup. Runs before the migration transaction because
   * SQLite cannot checkpoint the WAL while the same connection holds a write
   * transaction. Backup failures are logged and never block migration.
   */
  private backupBeforeV7(): void {
    try {
      const row = this.db.prepare('PRAGMA journal_mode').get() as
        | { journal_mode: string }
        | undefined
      if ((row?.journal_mode ?? '').toLowerCase() === 'wal') {
        this.db.exec('PRAGMA wal_checkpoint(FULL)')
      }
      copyFileSync(this.filePath, `${this.filePath}.v6.bak`)
    } catch (error) {
      console.error('failed to back up library database before v7 migration', error)
    }
  }

  /** v6 → v7: 隐藏页表 */
  private migrateV7(): void {
    this.db.exec(HIDDEN_PAGES_DDL)
  }

  private assignInitialSortOrder(): void {
    const rows = this.db
      .prepare('SELECT folder_path, series_path, title FROM comics')
      .all() as unknown as { folder_path: string; series_path: string; title: string }[]
    if (rows.length === 0) return
    const groups = new Map<string, { folder_path: string; title: string }[]>()
    for (const row of rows) {
      const list = groups.get(row.series_path) ?? []
      list.push({ folder_path: row.folder_path, title: row.title })
      groups.set(row.series_path, list)
    }
    const update = this.db.prepare(
      'UPDATE comics SET sort_order = ? WHERE folder_path = ?'
    )
    for (const list of groups.values()) {
      list.sort(
        (a, b) =>
          naturalCompare(a.title, b.title) || a.folder_path.localeCompare(b.folder_path)
      )
      list.forEach((item, index) => update.run(index, item.folder_path))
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
    const covers = this.db
      .prepare('SELECT cover_path AS path FROM comics WHERE cover_path IS NOT NULL')
      .all() as unknown as PageRow[]
    this.knownCovers = new Set(covers.map(row => row.path))
  }

  /** 某一卷的页引用序列(按 page_index 排序) */
  private loadPageRefs(folderPath: string): string[] {
    const rows = this.db
      .prepare('SELECT path FROM comic_pages WHERE folder_path = ? ORDER BY page_index')
      .all(folderPath) as unknown as PageRow[]
    return rows.map(row => row.path)
  }

  /** 某一卷的隐藏页引用与各自的隐藏时间 */
  private loadHiddenPages(
    folderPath: string
  ): { hiddenRefs: Set<string>; hiddenAt: Map<string, string> } {
    const hiddenRefs = new Set<string>()
    const hiddenAt = new Map<string, string>()
    for (const row of selectHiddenRows(this.db, folderPath)) {
      hiddenRefs.add(row.page_ref)
      hiddenAt.set(row.page_ref, row.hidden_at)
    }
    return { hiddenRefs, hiddenAt }
  }

  /** 把隐藏页行转换成 HiddenPage;按卷内页序输出 */
  private hiddenPageList(
    pages: readonly string[],
    hiddenRefs: ReadonlySet<string>,
    hiddenAt: ReadonlyMap<string, string>
  ): HiddenPage[] {
    const result: HiddenPage[] = []
    pages.forEach((pageRef, originalIndex) => {
      if (!hiddenRefs.has(pageRef)) return
      result.push({
        pageRef,
        label: hiddenPageLabel(pageRef, originalIndex),
        originalIndex,
        hiddenAt: hiddenAt.get(pageRef) ?? ''
      })
    })
    return result
  }

  /**
   * 有隐藏页的卷的可见摘要值:页数减去隐藏数、续读索引映射到可见序、
   * 被隐藏的封面回退第一张可见页。没有页行的卷(如纯文本 EPUB)
   * 没有可隐藏的页,保持原始值。
   */
  private visibleSummaryValues(row: ComicRow): VisibleSummaryValues {
    const pages = this.loadPageRefs(row.folder_path)
    if (pages.length === 0) {
      return {
        pageCount: row.page_count,
        lastPageIndex: row.last_page_index,
        coverPath: row.cover_path
      }
    }
    const { hiddenRefs } = this.loadHiddenPages(row.folder_path)
    const visible = visiblePageRefs(pages, hiddenRefs)
    return {
      pageCount: visible.length,
      lastPageIndex: visibleIndexForRaw(pages, hiddenRefs, row.last_page_index),
      coverPath:
        row.cover_path !== null && hiddenRefs.has(row.cover_path)
          ? (visible[0] ?? null)
          : row.cover_path
    }
  }

  /**
   * Scan-driven zero-volume series rows are retained so manual metadata can
   * return if the folder reappears. Explicit cleanup paths call the helpers
   * below instead of this retention behavior.
   */
  private deleteSeriesIfNoVolumes(seriesPath: string): void {
    this.db
      .prepare(
        `DELETE FROM series
         WHERE series_path = ?
           AND NOT EXISTS (
             SELECT 1 FROM comics WHERE comics.series_path = series.series_path
           )`
      )
      .run(seriesPath)
  }

  private deleteEmptySeriesAmong(seriesPaths: Iterable<string>): void {
    for (const seriesPath of new Set(seriesPaths)) {
      this.deleteSeriesIfNoVolumes(seriesPath)
    }
  }

  private deleteEmptySeriesUnder(directory: string, remainingRoots: string[]): void {
    const root = resolve(directory)
    const rows = this.db
      .prepare('SELECT series_path FROM series')
      .all() as unknown as SeriesPathRow[]
    for (const row of rows) {
      const seriesPath = resolve(row.series_path)
      if (!isInside(seriesPath, root)) continue
      if (remainingRoots.some(rootPath => isInside(seriesPath, rootPath))) continue
      this.deleteSeriesIfNoVolumes(row.series_path)
    }
  }

  hasPage(ref: string): boolean {
    return this.knownImages.has(ref)
  }

  /** 兼容旧调用；图片路径也是页面引用 */
  hasImage(ref: string): boolean {
    return this.hasPage(ref)
  }

  hasCover(ref: string): boolean {
    return this.knownCovers.has(ref)
  }

  hasEpub(path: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM comics WHERE folder_path = ? AND kind = 'epub'")
      .get(path) as unknown as { present: number } | undefined
    return row !== undefined
  }

  getSnapshot(): LibrarySnapshot {
    const folders = this.db
      .prepare('SELECT path FROM watched_folders ORDER BY rowid')
      .all() as unknown as PathRow[]
    const comics = this.db
      .prepare('SELECT * FROM comics ORDER BY rowid')
      .all() as unknown as ComicRow[]
    const seriesRows = this.db
      .prepare('SELECT * FROM series ORDER BY rowid')
      .all() as unknown as SeriesRow[]
    const tagsBySeries = this.loadEffectiveTagsBySeries()

    // 只有带隐藏页的卷才换算可见值;零隐藏页保持原始值,不做页查询
    const hiddenCounts = selectHiddenCounts(this.db)
    const visibleByVolume = new Map<string, VisibleSummaryValues>()
    for (const comic of comics) {
      if ((hiddenCounts.get(comic.folder_path) ?? 0) > 0) {
        visibleByVolume.set(comic.folder_path, this.visibleSummaryValues(comic))
      }
    }
    const summaryFor = (row: ComicRow): ComicSummary =>
      rowToSummary(row, visibleByVolume.get(row.folder_path))

    const bySeries = new Map<string, ComicRow[]>()
    for (const comic of comics) {
      const list = bySeries.get(comic.series_path) ?? []
      list.push(comic)
      bySeries.set(comic.series_path, list)
    }
    for (const list of bySeries.values()) {
      list.sort(
        (a, b) =>
          a.sort_order - b.sort_order ||
          naturalCompare(a.title, b.title) ||
          a.folder_path.localeCompare(b.folder_path)
      )
    }

    const series: SeriesSummary[] = seriesRows
      .map(row => ({
        ...rowToSeriesMeta(row, tagsBySeries.get(row.series_path) ?? []),
        volumes: (bySeries.get(row.series_path) ?? []).map(summaryFor)
      }))
      .filter(item => item.volumes.length > 0)

    return {
      watchedFolders: folders.map(row => row.path),
      comics: comics.map(summaryFor),
      series
    }
  }

  getSeries(seriesPath: string): SeriesMeta | null {
    const row = this.db
      .prepare('SELECT * FROM series WHERE series_path = ?')
      .get(seriesPath) as unknown as SeriesRow | undefined
    if (!row) return null
    const tags = this.loadSeriesTags(
      seriesPath,
      row.tags_manual === 1 ? 'manual' : 'auto'
    )
    return rowToSeriesMeta(row, tags)
  }

  private loadSeriesTags(seriesPath: string, source: 'manual' | 'auto'): string[] {
    const rows = this.db
      .prepare(
        `SELECT t.name AS name
         FROM series_tags st
         JOIN tags t ON t.id = st.tag_id
         WHERE st.series_path = ? AND st.source = ?
         ORDER BY t.name COLLATE NOCASE`
      )
      .all(seriesPath, source) as unknown as { name: string }[]
    return rows.map(row => row.name)
  }

  private loadEffectiveTagsBySeries(): Map<string, string[]> {
    const rows = this.db
      .prepare(
        `SELECT st.series_path AS series_path, t.name AS name
         FROM series_tags st
         JOIN tags t ON t.id = st.tag_id
         JOIN series s ON s.series_path = st.series_path
         WHERE st.source = CASE WHEN s.tags_manual = 1 THEN 'manual' ELSE 'auto' END
         ORDER BY t.name COLLATE NOCASE`
      )
      .all() as unknown as { series_path: string; name: string }[]
    const bySeries = new Map<string, string[]>()
    for (const row of rows) {
      const list = bySeries.get(row.series_path) ?? []
      list.push(row.name)
      bySeries.set(row.series_path, list)
    }
    return bySeries
  }

  private resolveTagIds(names: string[]): number[] {
    const insert = this.db.prepare(
      'INSERT INTO tags(name) VALUES (?) ON CONFLICT(name) DO NOTHING'
    )
    const find = this.db.prepare('SELECT id FROM tags WHERE name = ?')
    const ids: number[] = []
    for (const name of names) {
      insert.run(name)
      const row = find.get(name) as unknown as { id: number }
      ids.push(row.id)
    }
    return ids
  }

  private replaceSeriesTags(
    seriesPath: string,
    source: 'manual' | 'auto',
    names: string[]
  ): void {
    const normalized = normalizeTagNames(names)
    this.db
      .prepare('DELETE FROM series_tags WHERE series_path = ? AND source = ?')
      .run(seriesPath, source)
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO series_tags(series_path, tag_id, source) VALUES (?, ?, ?)'
    )
    for (const id of this.resolveTagIds(normalized)) {
      insert.run(seriesPath, id, source)
    }
  }

  private replaceComicTags(volumePath: string, names: string[]): void {
    const normalized = normalizeTagNames(names).slice(0, MAX_TAGS_PER_VOLUME)
    this.db.prepare('DELETE FROM comic_tags WHERE volume_path = ?').run(volumePath)
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO comic_tags(volume_path, tag_id) VALUES (?, ?)'
    )
    for (const id of this.resolveTagIds(normalized)) {
      insert.run(volumePath, id)
    }
  }

  /**
   * Rebuild series auto values from the volumes currently stored for the
   * series. Missing volumes keep their rows and therefore keep contributing.
   * Manual series columns and manual tag rows are never touched; a series with
   * no volumes gets empty auto values and keeps its manual metadata.
   */
  recomputeSeriesAuto(seriesPath: string): void {
    const exists = this.db
      .prepare('SELECT 1 AS present FROM series WHERE series_path = ?')
      .get(seriesPath)
    if (!exists) return

    const volumes = this.db
      .prepare(
        `SELECT year_auto, author, author_auto
         FROM comics
         WHERE series_path = ?
         ORDER BY sort_order, title COLLATE NOCASE, folder_path`
      )
      .all(seriesPath) as unknown as AutoComicRow[]

    let year: number | null = null
    for (const volume of volumes) {
      if (volume.year_auto === null) continue
      if (year === null || volume.year_auto < year) year = volume.year_auto
    }
    if (year === null && volumes.length > 0) {
      year = parseFolderYear(basename(seriesPath))
    }

    let author = ''
    for (const volume of volumes) {
      const manual = volume.author.trim()
      const effective = manual.length > 0 ? manual : volume.author_auto.trim()
      if (effective.length > 0) {
        author = effective
        break
      }
    }

    const tagRows = this.db
      .prepare(
        `SELECT t.name AS name
         FROM comic_tags ct
         JOIN tags t ON t.id = ct.tag_id
         JOIN comics c ON c.folder_path = ct.volume_path
         WHERE c.series_path = ?
         ORDER BY c.sort_order, c.title COLLATE NOCASE, t.name COLLATE NOCASE`
      )
      .all(seriesPath) as unknown as { name: string }[]
    const tags = normalizeTagNames(tagRows.map(row => row.name))

    this.db
      .prepare(
        'UPDATE series SET year_auto = ?, author_auto = ? WHERE series_path = ?'
      )
      .run(year, author, seriesPath)
    this.replaceSeriesTags(seriesPath, 'auto', tags)
  }

  getSeriesMetadata(seriesPath: string): SeriesMetadataDetail | null {
    const row = this.db
      .prepare('SELECT * FROM series WHERE series_path = ?')
      .get(seriesPath) as unknown as SeriesRow | undefined
    if (!row) return null
    const tagsManual = row.tags_manual === 1
    return {
      seriesPath: row.series_path,
      customTitle: row.custom_title,
      author: row.author,
      year: row.year,
      status: normalizeSeriesStatus(row.status),
      tags: tagsManual ? this.loadSeriesTags(seriesPath, 'manual') : [],
      tagsManual,
      autoYear: row.year_auto,
      autoAuthor: row.author_auto,
      autoTags: this.loadSeriesTags(seriesPath, 'auto')
    }
  }

  /** 打开漫画时再取该卷的页路径，书架快照不带 imagePaths */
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
      imagePaths: pages.map(page => page.path),
      locator: row.locator
    }
  }

  /** 打开卷时的可见页状态:隐藏页过滤后的页序列、续读索引与书签 */
  getPageState(folderPath: string): ComicPageState | null {
    const row = this.db
      .prepare('SELECT * FROM comics WHERE folder_path = ?')
      .get(folderPath) as unknown as ComicRow | undefined
    if (!row) return null
    const pages = this.loadPageRefs(folderPath)
    const { hiddenRefs, hiddenAt } = this.loadHiddenPages(folderPath)
    const visible = visiblePageRefs(pages, hiddenRefs)
    // 没有页行的卷(如纯文本 EPUB)没有可隐藏的页,保持原始值
    const emptyPages = pages.length === 0
    return {
      imagePaths: visible,
      pageCount: emptyPages ? row.page_count : visible.length,
      lastPageIndex: emptyPages
        ? row.last_page_index
        : visibleIndexForRaw(pages, hiddenRefs, row.last_page_index),
      progress: row.progress,
      isFinished: row.is_finished === 1,
      bookmarks: this.visibleBookmarks(
        pages,
        hiddenRefs,
        this.loadBookmarkRows(folderPath)
      ),
      hiddenPages: this.hiddenPageList(pages, hiddenRefs, hiddenAt)
    }
  }

  /** 某一卷全部隐藏页,按卷内页序;没有页行可对应的陈旧引用不返回 */
  getHiddenPages(folderPath: string): HiddenPage[] {
    const { hiddenRefs, hiddenAt } = this.loadHiddenPages(folderPath)
    if (hiddenRefs.size === 0) return []
    const pages = this.loadPageRefs(folderPath)
    return this.hiddenPageList(pages, hiddenRefs, hiddenAt)
  }

  /**
   * 隐藏页:校验后把新引用写入 hidden_pages(已隐藏的引用保持原隐藏时间),
   * 隐藏后可见页数不能为 0,然后按锚点重算可见状态并返回新的页状态。
   */
  hidePages(
    folderPath: string,
    pageRefs: string[],
    currentVisibleIndex: number
  ): PageVisibilityResult {
    const validated = this.validateVisibilityRequest(folderPath, pageRefs)
    if (!validated.ok) return validated
    const { pages } = validated
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    const anchor = this.visibilityAnchor(pages, hiddenRefs, currentVisibleIndex)
    const pending = new Set<string>()
    for (const ref of pageRefs) {
      if (!hiddenRefs.has(ref)) pending.add(ref)
    }
    const nextHidden = new Set(hiddenRefs)
    for (const ref of pending) nextHidden.add(ref)
    if (visiblePageCount(pages, nextHidden) === 0) {
      return { ok: false, reason: 'last-page' }
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const hiddenAt = new Date().toISOString()
      for (const ref of pending) insertHiddenPage(this.db, folderPath, ref, hiddenAt)
      this.recomputeVisibility(folderPath, anchor)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.visibilityResult(folderPath)
  }

  /**
   * 恢复指定隐藏页:引用必须是原始页序列里的页,未隐藏的引用是幂等空操作,
   * 然后按锚点重算可见状态并返回新的页状态。
   */
  restorePages(
    folderPath: string,
    pageRefs: string[],
    currentVisibleIndex: number
  ): PageVisibilityResult {
    const validated = this.validateVisibilityRequest(folderPath, pageRefs)
    if (!validated.ok) return validated
    const { pages } = validated
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    const anchor = this.visibilityAnchor(pages, hiddenRefs, currentVisibleIndex)
    const stale = pageRefs.filter(ref => hiddenRefs.has(ref))

    this.db.exec('BEGIN IMMEDIATE')
    try {
      deleteHiddenPages(this.db, folderPath, stale)
      this.recomputeVisibility(folderPath, anchor)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.visibilityResult(folderPath)
  }

  /** 恢复某卷全部隐藏页;没有隐藏行时同样重算,保持幂等 */
  restoreAllHiddenPages(
    folderPath: string,
    currentVisibleIndex: number
  ): PageVisibilityResult {
    const validated = this.validateVisibilityRequest(folderPath, null)
    if (!validated.ok) return validated
    const { pages } = validated
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    const anchor = this.visibilityAnchor(pages, hiddenRefs, currentVisibleIndex)

    this.db.exec('BEGIN IMMEDIATE')
    try {
      deleteAllHiddenPages(this.db, folderPath)
      this.recomputeVisibility(folderPath, anchor)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.visibilityResult(folderPath)
  }

  /**
   * 隐藏/恢复公共校验:
   * - 卷不存在 → not-found;
   * - 已标记缺失的卷没有可读来源 → invalid;
   * - 文本 EPUB 或没有 comic_pages 行的卷没有可分页的页 → invalid;
   * - pageRefs 不是非空字符串数组或含未知页引用 → invalid
   *   (null 表示该方法不需要页引用)。
   */
  private validateVisibilityRequest(
    folderPath: string,
    pageRefs: string[] | null
  ): { ok: true; pages: string[] } | { ok: false; reason: 'invalid' | 'not-found' } {
    const row = this.db
      .prepare('SELECT * FROM comics WHERE folder_path = ?')
      .get(folderPath) as unknown as ComicRow | undefined
    if (!row) return { ok: false, reason: 'not-found' }
    if (row.is_missing === 1) return { ok: false, reason: 'invalid' }
    const pages = this.loadPageRefs(folderPath)
    const paged = row.kind !== 'epub' || row.epub_mode === 'images'
    if (!paged || pages.length === 0) return { ok: false, reason: 'invalid' }
    if (pageRefs !== null) {
      if (!isStringArray(pageRefs) || pageRefs.length === 0) {
        return { ok: false, reason: 'invalid' }
      }
      const known = new Set(pages)
      if (pageRefs.some(ref => !known.has(ref))) {
        return { ok: false, reason: 'invalid' }
      }
    }
    return { ok: true, pages }
  }

  /** 可见序锚点:整数可见索引映射到原始索引;否则返回 null(回退存储位置) */
  private visibilityAnchor(
    pages: readonly string[],
    hiddenRefs: ReadonlySet<string>,
    currentVisibleIndex: number
  ): number | null {
    if (!Number.isInteger(currentVisibleIndex)) return null
    return rawIndexForVisible(pages, hiddenRefs, currentVisibleIndex)
  }

  /**
   * 变更隐藏集合后重算可见状态:anchor 是变更前解析出的原始页索引(null 时
   * 回退到存储的 last_page_index),用新隐藏集合把它换算成可见序,再映射回
   * 原始索引写库。只写 last_page_index/progress/is_finished,
   * 不碰 cover_path 与 last_read_at。
   * 所有页都被隐藏(或卷没有页行)时没有可见位置可写,保持存储值不动;
   * 隐藏接口不可能产生这种状态,但扫描/重链合并可能。
   */
  private recomputeVisibility(
    folderPath: string,
    anchorRawIndex: number | null
  ): void {
    const pages = this.loadPageRefs(folderPath)
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    let anchor = anchorRawIndex
    if (anchor === null || !Number.isInteger(anchor)) {
      const row = this.db
        .prepare('SELECT last_page_index FROM comics WHERE folder_path = ?')
        .get(folderPath) as unknown as { last_page_index: number } | undefined
      anchor = row?.last_page_index ?? 0
    }
    const visibleCount = visiblePageCount(pages, hiddenRefs)
    if (visibleCount === 0) return
    const visibleIndex = visibleIndexForRaw(pages, hiddenRefs, anchor)
    const rawIndex = rawIndexForVisible(pages, hiddenRefs, visibleIndex)
    const progress = pageStepProgress(visibleIndex, visibleCount)
    this.db
      .prepare(
        `UPDATE comics
         SET last_page_index = ?, progress = ?, is_finished = ?
         WHERE folder_path = ?`
      )
      .run(
        rawIndex,
        progress,
        isFinishedAt(visibleIndex, visibleCount, progress) ? 1 : 0,
        folderPath
      )
  }

  /** 删除本卷已不在 comic_pages 里的隐藏页;有删除时重算可见状态 */
  private pruneHiddenPagesForVolume(folderPath: string): void {
    const removed = pruneOrphanHiddenPages(this.db, folderPath)
    if (removed > 0) this.recomputeVisibility(folderPath, null)
  }

  /** 变更后的可见页状态;卷在校验时已确认存在 */
  private visibilityResult(folderPath: string): PageVisibilityResult {
    const state = this.getPageState(folderPath)
    if (!state) return { ok: false, reason: 'not-found' }
    return { ok: true, state }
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
      this.deleteEmptySeriesUnder(removedPath, remainingRoots)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (removed > 0) this.rebuildKnownImages()
    return removed
  }

  private reconcileSeriesIdentities(
    incoming: Map<string, ScannedComic[]>,
    seenAt: string
  ): void {
    const findExact = this.db.prepare(
      'SELECT series_path, folder_id FROM series WHERE series_path = ?'
    )
    const findByFolder = this.db.prepare(
      'SELECT series_path FROM series WHERE folder_id = ? AND series_path <> ? LIMIT 1'
    )
    const updateIdentity = this.db.prepare(`
      UPDATE series
      SET folder_id = COALESCE(?, folder_id), last_seen_at = ?
      WHERE series_path = ?
    `)
    const insertSeries = this.db.prepare(`
      INSERT INTO series(series_path, title, series_id, folder_id, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
    `)

    for (const [seriesPath, volumes] of incoming) {
      const folderId = folderIdFor(seriesPath)
      const exact = findExact.get(seriesPath) as unknown as
        | SeriesIdentityRow
        | undefined
      if (exact) {
        updateIdentity.run(folderId, seenAt, seriesPath)
        continue
      }
      if (folderId) {
        const moved = findByFolder.get(folderId, seriesPath) as unknown as
          | { series_path: string }
          | undefined
        if (moved) {
          this.remapSeriesPathsWithinTransaction(
            moved.series_path,
            seriesPath,
            volumes
          )
          updateIdentity.run(folderId, seenAt, seriesPath)
          continue
        }
      }
      insertSeries.run(
        seriesPath,
        basename(seriesPath),
        randomUUID(),
        folderId,
        seenAt
      )
    }
  }

  /**
   * Rewrites every stored reference from `oldSeriesPath` to `newSeriesPath`.
   * Volumes are matched by their series-relative path so renamed volume folders
   * keep progress, bookmarks, covers, tags and manual metadata.
   */
  remapSeriesPaths(
    oldSeriesPath: string,
    newSeriesPath: string,
    volumes: ScannedComic[]
  ): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.remapSeriesPathsWithinTransaction(oldSeriesPath, newSeriesPath, volumes)
      this.db
        .prepare(
          'UPDATE series SET folder_id = COALESCE(?, folder_id), last_seen_at = ? WHERE series_path = ?'
        )
        .run(folderIdFor(newSeriesPath), new Date().toISOString(), newSeriesPath)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
  }

  private remapSeriesPathsWithinTransaction(
    oldSeriesPath: string,
    newSeriesPath: string,
    volumes: ScannedComic[]
  ): void {
    if (resolve(oldSeriesPath) === resolve(newSeriesPath)) return

    const newVolumeByRelative = new Map<string, string>()
    for (const volume of volumes) {
      const volumeSeries = volume.seriesPath || dirname(volume.folderPath)
      if (resolve(volumeSeries) !== resolve(newSeriesPath)) continue
      const key = relativeVolumePath(newSeriesPath, volume.folderPath)
      if (key !== null) newVolumeByRelative.set(key, volume.folderPath)
    }

    const oldComics = this.db
      .prepare('SELECT folder_path, cover_path FROM comics WHERE series_path = ?')
      .all(oldSeriesPath) as unknown as OldComicRow[]

    // comic_pages has no ON UPDATE CASCADE and a parent key changes before its
    // children, so resolve foreign keys at COMMIT instead of per statement.
    this.db.exec('PRAGMA defer_foreign_keys = ON')

    this.db
      .prepare('UPDATE series SET series_path = ? WHERE series_path = ?')
      .run(newSeriesPath, oldSeriesPath)
    // Explicit as well as cascading: foreign_keys may be off for old databases.
    this.db
      .prepare('UPDATE series_tags SET series_path = ? WHERE series_path = ?')
      .run(newSeriesPath, oldSeriesPath)

    const updateComic = this.db.prepare(
      'UPDATE comics SET folder_path = ?, series_path = ?, cover_path = ? WHERE folder_path = ?'
    )
    const moveSeries = this.db.prepare(
      'UPDATE comics SET series_path = ? WHERE folder_path = ?'
    )
    const moveMissingComic = this.db.prepare(
      `UPDATE comics
       SET folder_path = ?, series_path = ?, cover_path = ?, is_missing = 1
       WHERE folder_path = ?`
    )
    const readPages = this.db.prepare(
      'SELECT page_index, path FROM comic_pages WHERE folder_path = ?'
    )
    const movePage = this.db.prepare(
      `UPDATE comic_pages SET folder_path = ?, path = ?
       WHERE folder_path = ? AND page_index = ?`
    )
    const moveBookmarks = this.db.prepare(
      'UPDATE bookmarks SET volume_path = ? WHERE volume_path = ?'
    )
    const moveComicTags = this.db.prepare(
      'UPDATE comic_tags SET volume_path = ? WHERE volume_path = ?'
    )

    for (const comic of oldComics) {
      const key = relativeVolumePath(oldSeriesPath, comic.folder_path)
      const newFolder = key === null ? undefined : newVolumeByRelative.get(key)
      if (newFolder === undefined) {
        if (key === null) {
          // The volume is outside the series directory; keep it attached as missing.
          moveSeries.run(newSeriesPath, comic.folder_path)
          continue
        }
        // The partial scan did not include this volume. Move its record to the
        // path the next scan will report so it can adopt progress and bookmarks.
        const expectedPath = join(newSeriesPath, key)
        // 隐藏页行在卷行移动前重写:ON UPDATE CASCADE 只搬 volume_path,
        // page_ref 需要这里改写(FK 违例由 defer_foreign_keys 延到 COMMIT)。
        moveHiddenPages(this.db, comic.folder_path, expectedPath, ref =>
          rewritePageRef(ref, comic.folder_path, expectedPath)
        )
        const cover = comic.cover_path
          ? rewritePageRef(comic.cover_path, comic.folder_path, expectedPath)
          : null
        moveMissingComic.run(
          expectedPath,
          newSeriesPath,
          cover,
          comic.folder_path
        )
        const pages = readPages.all(comic.folder_path) as unknown as OldPageRow[]
        for (const page of pages) {
          movePage.run(
            expectedPath,
            rewritePageRef(page.path, comic.folder_path, expectedPath),
            comic.folder_path,
            page.page_index
          )
        }
        moveBookmarks.run(expectedPath, comic.folder_path)
        moveComicTags.run(expectedPath, comic.folder_path)
        continue
      }

      // 隐藏页行在卷行移动前重写,原因同上。
      moveHiddenPages(this.db, comic.folder_path, newFolder, ref =>
        rewritePageRef(ref, comic.folder_path, newFolder)
      )
      const cover = comic.cover_path
        ? rewritePageRef(comic.cover_path, comic.folder_path, newFolder)
        : null
      updateComic.run(newFolder, newSeriesPath, cover, comic.folder_path)

      const pages = readPages.all(comic.folder_path) as unknown as OldPageRow[]
      for (const page of pages) {
        movePage.run(
          newFolder,
          rewritePageRef(page.path, comic.folder_path, newFolder),
          comic.folder_path,
          page.page_index
        )
      }
      moveBookmarks.run(newFolder, comic.folder_path)
      moveComicTags.run(newFolder, comic.folder_path)
    }
  }

  applyScan(partial: ScannedComic[], affectedDirectories: string[]): void {
    const scannedPaths = new Set(partial.map(item => item.folderPath))
    const affected = affectedDirectories.map(dir => resolve(dir))
    const incomingBySeries = new Map<string, ScannedComic[]>()
    for (const scanned of partial) {
      const seriesPath = scanned.seriesPath || dirname(scanned.folderPath)
      const list = incomingBySeries.get(seriesPath) ?? []
      list.push(scanned)
      incomingBySeries.set(seriesPath, list)
    }
    const find = this.db.prepare(
      'SELECT cover_path FROM comics WHERE folder_path = ?'
    )
    const upsertSeries = this.db.prepare(`
      INSERT INTO series(series_path, title) VALUES (?, ?)
      ON CONFLICT(series_path) DO UPDATE SET title = excluded.title
    `)
    const update = this.db.prepare(`
      UPDATE comics
      SET title = ?, cover_path = ?, page_count = ?, is_missing = 0,
          kind = ?, epub_mode = ?, issue = ?, year_auto = ?, author_auto = ?
      WHERE folder_path = ?
    `)
    const insert = this.db.prepare(`
      INSERT INTO comics (
        folder_path, series_path, title, custom_title, author, kind, epub_mode, issue,
        cover_path, page_count, last_page_index, progress, last_read_at,
        is_finished, is_missing, added_at, sort_order, year_auto, author_auto
      ) VALUES (?, ?, ?, NULL, '', ?, ?, ?, ?, ?, 0, 0, NULL, 0, 0, ?, ?, ?, ?)
    `)
    const deletePages = this.db.prepare('DELETE FROM comic_pages WHERE folder_path = ?')
    const insertPage = this.db.prepare(
      'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
    )

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.reconcileSeriesIdentities(incomingBySeries, new Date().toISOString())

      const orderRows = this.db
        .prepare('SELECT folder_path, series_path, sort_order FROM comics')
        .all() as unknown as {
        folder_path: string
        series_path: string
        sort_order: number
      }[]
      const existingPaths = new Set(orderRows.map(row => row.folder_path))
      const maxOrder = new Map<string, number>()
      for (const row of orderRows) {
        maxOrder.set(
          row.series_path,
          Math.max(maxOrder.get(row.series_path) ?? -1, row.sort_order)
        )
      }
      const newBySeries = new Map<string, ScannedComic[]>()
      for (const scanned of partial) {
        if (existingPaths.has(scanned.folderPath)) continue
        const seriesPath = scanned.seriesPath || dirname(scanned.folderPath)
        const list = newBySeries.get(seriesPath) ?? []
        list.push(scanned)
        newBySeries.set(seriesPath, list)
      }
      const newOrder = new Map<string, number>()
      for (const [seriesPath, list] of newBySeries) {
        list.sort(
          (a, b) =>
            naturalCompare(a.title, b.title) ||
            a.folderPath.localeCompare(b.folderPath)
        )
        let next = (maxOrder.get(seriesPath) ?? -1) + 1
        for (const item of list) newOrder.set(item.folderPath, next++)
      }

      // 隐藏页数量按卷取一次:reconcileSeriesIdentities 可能搬动隐藏行,
      // 所以统计放在它之后;清理只删本卷的行,不影响其他卷的计数。
      const hiddenCounts = selectHiddenCounts(this.db)

      for (const scanned of partial) {
        const seriesPath = scanned.seriesPath || dirname(scanned.folderPath)
        upsertSeries.run(seriesPath, basename(seriesPath))
        const existing = find.get(scanned.folderPath) as
          | { cover_path: string | null }
          | undefined
        const cover =
          existing?.cover_path && scanned.imagePaths.includes(existing.cover_path)
            ? existing.cover_path
            : (scanned.coverPath ?? scanned.imagePaths[0] ?? null)
        if (existing) {
          update.run(
            scanned.title,
            cover,
            scanned.pageCount,
            scanned.kind,
            scanned.epubMode,
            scanned.issue,
            scanned.metadata.year,
            scanned.metadata.author,
            scanned.folderPath
          )
        } else {
          insert.run(
            scanned.folderPath,
            seriesPath,
            scanned.title,
            scanned.kind,
            scanned.epubMode,
            scanned.issue,
            cover,
            scanned.pageCount,
            new Date().toISOString(),
            newOrder.get(scanned.folderPath) ?? 0,
            scanned.metadata.year,
            scanned.metadata.author
          )
        }
        // 页列表替换后清理失效引用:只有本来就有隐藏行的卷需要
        deletePages.run(scanned.folderPath)
        scanned.imagePaths.forEach((pagePath, index) =>
          insertPage.run(scanned.folderPath, index, pagePath)
        )
        if ((hiddenCounts.get(scanned.folderPath) ?? 0) > 0) {
          this.pruneHiddenPagesForVolume(scanned.folderPath)
        }
        this.replaceComicTags(scanned.folderPath, scanned.metadata.tags)
      }

      for (const seriesPath of incomingBySeries.keys()) {
        this.recomputeSeriesAuto(seriesPath)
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
          !hasSupportedVolumeSource(comic.folder_path)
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
    isFinished: boolean,
    locator: string | null = null
  ): void {
    // 页模式(locator 为空)的 pageIndex 是可见序,先映射回原始索引;
    // 文本 EPUB 带 locator 时保持原样
    const key = typeof locator === 'string' && locator.length > 0 ? locator : null
    let rawIndex = pageIndex
    if (key === null) {
      const { hiddenRefs } = this.loadHiddenPages(folderPath)
      if (hiddenRefs.size > 0) {
        const pages = this.loadPageRefs(folderPath)
        // 没有可见页就没有可写的位置:保持存储值不动
        if (visiblePageCount(pages, hiddenRefs) === 0) return
        rawIndex = rawIndexForVisible(pages, hiddenRefs, pageIndex)
      }
    }
    this.db
      .prepare(
        `UPDATE comics
         SET last_page_index = ?, progress = ?, is_finished = ?, last_read_at = ?, locator = ?
         WHERE folder_path = ?`
      )
      .run(
        rawIndex,
        Math.min(Math.max(progress, 0), 1),
        isFinished ? 1 : 0,
        new Date().toISOString(),
        locator,
        folderPath
      )
  }

  /** 某一卷的书签行,按页序(locator 书签在前) */
  private loadBookmarkRows(folderPath: string): Bookmark[] {
    const rows = this.db
      .prepare(
        `SELECT id, page_index, locator, label, created_at
         FROM bookmarks WHERE volume_path = ?
         ORDER BY CASE WHEN locator IS NULL THEN page_index ELSE 0 END, created_at`
      )
      .all(folderPath) as unknown as {
      id: number
      page_index: number
      locator: string | null
      label: string | null
      created_at: string
    }[]
    return rows.map(row => ({
      id: row.id,
      pageIndex: row.page_index,
      locator: row.locator,
      label: row.label,
      createdAt: row.created_at
    }))
  }

  /**
   * 把书签行换算成可见序:
   * - 没有隐藏页时原样返回,不做页查询;
   * - locator 书签(文本 EPUB)原样通过;
   * - 页书签映射到可见序;落在隐藏页上的丢弃,
   *   页索引越界的损坏书签也丢弃,不被夹到别的页上。
   */
  private visibleBookmarks(
    pages: readonly string[],
    hiddenRefs: ReadonlySet<string>,
    rows: Bookmark[]
  ): Bookmark[] {
    if (hiddenRefs.size === 0) return rows
    const result: Bookmark[] = []
    for (const bookmark of rows) {
      if (bookmark.locator !== null) {
        result.push(bookmark)
        continue
      }
      const ref = pages[bookmark.pageIndex]
      if (ref === undefined) continue
      if (hiddenRefs.has(ref)) continue
      result.push({
        ...bookmark,
        pageIndex: visibleIndexForRaw(pages, hiddenRefs, bookmark.pageIndex)
      })
    }
    return result
  }

  getBookmarks(folderPath: string): Bookmark[] {
    const rows = this.loadBookmarkRows(folderPath)
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    if (hiddenRefs.size === 0) return rows
    return this.visibleBookmarks(this.loadPageRefs(folderPath), hiddenRefs, rows)
  }

  /**
   * 页书签的 pageIndex 是可见序;验证范围并映射回原始页索引,
   * 越界返回 null(调用方不写入)。零隐藏页时直接按原始页数验证。
   */
  private visibleBookmarkIndex(
    folderPath: string,
    visibleIndex: number,
    rawPageCount: number
  ): number | null {
    const index = Math.trunc(visibleIndex)
    if (!Number.isInteger(index) || index < 0) return null
    const { hiddenRefs } = this.loadHiddenPages(folderPath)
    if (hiddenRefs.size === 0) {
      return index < rawPageCount ? index : null
    }
    const pages = this.loadPageRefs(folderPath)
    if (index >= visiblePageCount(pages, hiddenRefs)) return null
    return rawIndexForVisible(pages, hiddenRefs, index)
  }

  toggleBookmark(
    folderPath: string,
    pageIndex: number,
    locator: string | null = null,
    label: string | null = null
  ): Bookmark[] {
    const volume = this.db
      .prepare('SELECT page_count FROM comics WHERE folder_path = ?')
      .get(folderPath) as unknown as { page_count: number } | undefined
    if (!volume) return []

    // locator 书签(文本 EPUB)沿用原始页索引;页书签是可见序,先映射
    const key = typeof locator === 'string' && locator.length > 0 ? locator : null
    const index = Math.trunc(pageIndex)
    let rawIndex: number
    if (key !== null) {
      if (!Number.isInteger(index) || index < 0 || index >= volume.page_count) {
        return this.getBookmarks(folderPath)
      }
      rawIndex = index
    } else {
      const mapped = this.visibleBookmarkIndex(folderPath, index, volume.page_count)
      if (mapped === null) return this.getBookmarks(folderPath)
      rawIndex = mapped
    }

    const bookmarkLabel =
      key && typeof label === 'string' && label.trim().length > 0
        ? label.trim()
        : null
    const present = key
      ? this.db
          .prepare('SELECT 1 AS present FROM bookmarks WHERE volume_path = ? AND locator = ?')
          .get(folderPath, key)
      : this.db
          .prepare(
            'SELECT 1 AS present FROM bookmarks WHERE volume_path = ? AND page_index = ? AND locator IS NULL'
          )
          .get(folderPath, rawIndex)

    if (present) {
      if (key) {
        this.db
          .prepare('DELETE FROM bookmarks WHERE volume_path = ? AND locator = ?')
          .run(folderPath, key)
      } else {
        this.db
          .prepare(
            'DELETE FROM bookmarks WHERE volume_path = ? AND page_index = ? AND locator IS NULL'
          )
          .run(folderPath, rawIndex)
      }
    } else {
      this.db
        .prepare(
          `INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(folderPath, rawIndex, key, bookmarkLabel, new Date().toISOString())
    }
    return this.getBookmarks(folderPath)
  }

  /** 自定义系列内卷顺序；必须恰好是当前系列的全部卷 */
  reorderVolumes(seriesPath: string, volumePaths: string[]): boolean {
    if (
      typeof seriesPath !== 'string' ||
      !Array.isArray(volumePaths) ||
      volumePaths.length === 0 ||
      volumePaths.some(path => typeof path !== 'string')
    ) {
      return false
    }
    const current = (
      this.db
        .prepare('SELECT folder_path FROM comics WHERE series_path = ?')
        .all(seriesPath) as unknown as FolderRow[]
    ).map(row => row.folder_path)
    if (current.length !== volumePaths.length) return false
    const unique = new Set(volumePaths)
    if (unique.size !== volumePaths.length) return false
    const currentSet = new Set(current)
    if (volumePaths.some(path => !currentSet.has(path))) return false

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const update = this.db.prepare(
        'UPDATE comics SET sort_order = ? WHERE folder_path = ? AND series_path = ?'
      )
      volumePaths.forEach((path, index) => update.run(index, path, seriesPath))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return true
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

  updateSeries(seriesPath: string, update: SeriesMetadataUpdate): void {
    const exists = this.db
      .prepare('SELECT 1 AS present FROM series WHERE series_path = ?')
      .get(seriesPath)
    if (!exists) return

    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (update.customTitle !== undefined) {
        const customTitle = update.customTitle?.trim() ?? ''
        this.db
          .prepare('UPDATE series SET custom_title = ? WHERE series_path = ?')
          .run(customTitle.length > 0 ? customTitle : null, seriesPath)
      }
      if (update.author !== undefined) {
        this.db
          .prepare('UPDATE series SET author = ? WHERE series_path = ?')
          .run(update.author.trim(), seriesPath)
      }
      if (update.year !== undefined) {
        if (update.year === null) {
          this.db
            .prepare('UPDATE series SET year = NULL WHERE series_path = ?')
            .run(seriesPath)
        } else if (
          Number.isInteger(update.year) &&
          update.year >= 1900 &&
          update.year <= 2100
        ) {
          this.db
            .prepare('UPDATE series SET year = ? WHERE series_path = ?')
            .run(update.year, seriesPath)
        }
      }
      if (update.status !== undefined) {
        if (update.status === null) {
          this.db
            .prepare('UPDATE series SET status = NULL WHERE series_path = ?')
            .run(seriesPath)
        } else if (update.status === 'ongoing' || update.status === 'completed') {
          this.db
            .prepare('UPDATE series SET status = ? WHERE series_path = ?')
            .run(update.status, seriesPath)
        }
      }
      if (update.tagsMode === 'auto') {
        this.db
          .prepare('UPDATE series SET tags_manual = 0 WHERE series_path = ?')
          .run(seriesPath)
        this.db
          .prepare(
            "DELETE FROM series_tags WHERE series_path = ? AND source = 'manual'"
          )
          .run(seriesPath)
      } else if (update.tagsMode === 'manual') {
        this.db
          .prepare('UPDATE series SET tags_manual = 1 WHERE series_path = ?')
          .run(seriesPath)
        this.replaceSeriesTags(seriesPath, 'manual', update.tags ?? [])
      } else if (update.tags !== undefined) {
        this.replaceSeriesTags(seriesPath, 'manual', update.tags)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 只允许把本卷已有的页设为封面;被隐藏的页不能当封面 */
  setComicCover(folderPath: string, pagePath: string): boolean {
    const valid = this.db
      .prepare(
        'SELECT 1 AS present FROM comic_pages WHERE folder_path = ? AND path = ?'
      )
      .get(folderPath, pagePath)
    if (!valid) return false
    if (selectHiddenRefs(this.db, folderPath).has(pagePath)) return false
    const result = this.db
      .prepare('UPDATE comics SET cover_path = ? WHERE folder_path = ?')
      .run(pagePath, folderPath)
    if (Number(result.changes) > 0) this.rebuildKnownImages()
    return Number(result.changes) > 0
  }

  /** 把丢失的卷指向新文件夹，保留进度/元数据/读完状态和系列归属 */
  relinkComic(oldPath: string, scanned: ScannedComic): RelinkOutcome {
    const row = this.db
      .prepare('SELECT * FROM comics WHERE folder_path = ?')
      .get(oldPath) as unknown as ComicRow | undefined
    if (!row) return 'not-found'
    if (row.is_missing !== 1) return 'not-missing'
    if (scanned.pageCount === 0) return 'no-images'

    const duplicate = this.db
      .prepare('SELECT 1 AS present FROM comics WHERE folder_path = ? AND folder_path <> ?')
      .get(scanned.folderPath, oldPath)
    if (duplicate) return 'duplicate'

    const pageCount = scanned.pageCount
    const lastPageIndex = Math.min(
      Math.max(row.last_page_index, 0),
      Math.max(pageCount - 1, 0)
    )
    const readerVolume = scanned.kind === 'epub' && scanned.epubMode !== 'images'
    const progress = readerVolume
      ? Math.min(Math.max(row.progress, 0), 1)
      : row.is_finished === 1
        ? 1
        : pageStepProgress(lastPageIndex, pageCount)
    const locator = readerVolume ? row.locator : null

    this.db.exec('BEGIN IMMEDIATE')
    try {
      // 旧页行马上被替换,先读出隐藏行与旧页索引:隐藏引用按同序号映射到新列表
      const hiddenRows = selectHiddenRows(this.db, oldPath)
      const oldPageRows = this.db
        .prepare('SELECT page_index, path FROM comic_pages WHERE folder_path = ?')
        .all(oldPath) as unknown as OldPageRow[]
      const newRefByOldRef = new Map<string, string>()
      for (const page of oldPageRows) {
        const newRef = scanned.imagePaths[Number(page.page_index)]
        if (newRef !== undefined) newRefByOldRef.set(page.path, newRef)
      }
      if (hiddenRows.length > 0) {
        // 没有映射(引用已失效或序号超出新列表)的隐藏行直接删除;
        // 有映射的保留原 hidden_at。先清空再写回,避免新旧引用撞主键。
        deleteAllHiddenPages(this.db, oldPath)
        const seen = new Set<string>()
        for (const hidden of hiddenRows) {
          const newRef = newRefByOldRef.get(hidden.page_ref)
          if (newRef === undefined || seen.has(newRef)) continue
          seen.add(newRef)
          insertHiddenPage(this.db, oldPath, newRef, hidden.hidden_at)
        }
      }
      this.db.prepare('DELETE FROM comic_pages WHERE folder_path = ?').run(oldPath)
      const oldCoverName =
        row.cover_path && scanned.kind === 'images' ? basename(row.cover_path) : null
      const matchedCover = oldCoverName
        ? scanned.imagePaths.find(path => basename(path) === oldCoverName) ?? null
        : null
      const cover = matchedCover ?? scanned.coverPath ?? scanned.imagePaths[0] ?? null
      this.db
        .prepare(
          `UPDATE comics
           SET folder_path = ?, title = ?, cover_path = ?, page_count = ?,
               last_page_index = ?, progress = ?, locator = ?, is_missing = 0,
               kind = ?, epub_mode = ?, issue = ?
           WHERE folder_path = ?`
        )
        .run(
          scanned.folderPath,
          scanned.title,
          cover,
          pageCount,
          lastPageIndex,
          progress,
          locator,
          scanned.kind,
          scanned.epubMode,
          scanned.issue,
          oldPath
        )
      const insertPage = this.db.prepare(
        'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
      )
      scanned.imagePaths.forEach((path, index) =>
        insertPage.run(scanned.folderPath, index, path)
      )
      if (hiddenRows.length > 0) {
        // 隐藏行随卷行级联到新路径,再清理失效引用并按存储位置重算
        this.pruneHiddenPagesForVolume(scanned.folderPath)
        this.recomputeVisibility(scanned.folderPath, null)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
    return 'ok'
  }

  /**
   * Cross-disk relink: adopt a fully missing series into the target folder.
   * Without an existing target series the old series row is moved (the
   * original relink behavior). When the watcher already scanned the target,
   * the target series is the base and old volumes merge into its rows.
   */
  relinkSeries(oldPath: string, scanned: ScannedComic[]): SeriesRelinkResult {
    const oldSeries = this.db
      .prepare('SELECT * FROM series WHERE series_path = ?')
      .get(oldPath) as unknown as SeriesRow | undefined
    if (!oldSeries) return { ok: false, reason: 'not-found' }

    const oldComics = this.db
      .prepare('SELECT * FROM comics WHERE series_path = ?')
      .all(oldPath) as unknown as ComicRow[]
    if (oldComics.length === 0) return { ok: false, reason: 'not-found' }
    // Relinking is only meaningful once the old folder is gone. The shared
    // failure union has no `not-missing`, so a live series is refused here.
    if (oldComics.some(comic => comic.is_missing !== 1)) {
      return { ok: false, reason: 'missing' }
    }

    if (!Array.isArray(scanned) || scanned.length === 0) {
      return { ok: false, reason: 'no-matching-volumes' }
    }
    const newSeriesPath = scanned[0].seriesPath || dirname(scanned[0].folderPath)
    const newVolumes = scanned.filter(
      volume =>
        resolve(volume.seriesPath || dirname(volume.folderPath)) ===
        resolve(newSeriesPath)
    )
    if (newVolumes.length === 0) {
      return { ok: false, reason: 'no-matching-volumes' }
    }

    if (resolve(newSeriesPath) !== resolve(oldPath)) {
      const targetSeries = this.db
        .prepare('SELECT * FROM series WHERE series_path = ?')
        .get(newSeriesPath) as unknown as SeriesRow | undefined
      if (targetSeries) {
        return this.relinkSeriesOntoExisting(
          oldPath,
          oldSeries,
          oldComics,
          newSeriesPath,
          newVolumes,
          targetSeries
        )
      }
    }

    if (this.hasSeriesRelinkConflict(oldPath, newSeriesPath, newVolumes)) {
      return { ok: false, reason: 'duplicate' }
    }

    const newVolumeByRelative = new Map<string, ScannedComic>()
    for (const volume of newVolumes) {
      const key = relativeVolumePath(newSeriesPath, volume.folderPath)
      if (key !== null) newVolumeByRelative.set(key, volume)
    }
    const matched: { oldComic: ComicRow; volume: ScannedComic }[] = []
    for (const comic of oldComics) {
      const key = relativeVolumePath(oldPath, comic.folder_path)
      if (key === null) continue
      const volume = newVolumeByRelative.get(key)
      if (volume) matched.push({ oldComic: comic, volume })
    }
    if (matched.length === 0) {
      return { ok: false, reason: 'no-matching-volumes' }
    }

    const matchedOldPaths = new Set(matched.map(item => item.oldComic.folder_path))
    const matchedNewPaths = new Set(matched.map(item => item.volume.folderPath))
    const newUntrackedVolumes = newVolumes
      .filter(volume => !matchedNewPaths.has(volume.folderPath))
      .sort(
        (a, b) =>
          naturalCompare(a.title, b.title) || a.folderPath.localeCompare(b.folderPath)
      )
    const now = new Date().toISOString()

    this.db.exec('BEGIN IMMEDIATE')
    try {
      // remapSeriesPaths opens its own transaction, so use the internal variant
      // here to keep the whole relink atomic.
      this.remapSeriesPathsWithinTransaction(oldPath, newSeriesPath, newVolumes)

      this.db
        .prepare(
          `UPDATE series
           SET title = ?, folder_id = COALESCE(?, folder_id), last_seen_at = ?
           WHERE series_path = ?`
        )
        .run(
          basename(newSeriesPath),
          folderIdFor(newSeriesPath),
          now,
          newSeriesPath
        )

      const updateComic = this.db.prepare(`
        UPDATE comics
        SET title = ?, cover_path = ?, page_count = ?, last_page_index = ?,
            is_missing = 0, kind = ?, epub_mode = ?, issue = ?,
            year_auto = ?, author_auto = ?
        WHERE folder_path = ?
      `)
      const deletePages = this.db.prepare(
        'DELETE FROM comic_pages WHERE folder_path = ?'
      )
      const insertPage = this.db.prepare(
        'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
      )
      const markMissing = this.db.prepare(
        'UPDATE comics SET is_missing = 1 WHERE folder_path = ? AND series_path = ?'
      )

      for (const { oldComic, volume } of matched) {
        const rewrittenCover = oldComic.cover_path
          ? rewritePageRef(oldComic.cover_path, oldPath, newSeriesPath)
          : null
        const cover =
          rewrittenCover && coverBelongsToScannedVolume(rewrittenCover, volume)
            ? rewrittenCover
            : (volume.coverPath ?? volume.imagePaths[0] ?? null)
        const lastPageIndex = Math.min(
          Math.max(oldComic.last_page_index, 0),
          Math.max(volume.pageCount - 1, 0)
        )
        updateComic.run(
          volume.title,
          cover,
          volume.pageCount,
          lastPageIndex,
          volume.kind,
          volume.epubMode,
          volume.issue,
          volume.metadata.year,
          volume.metadata.author,
          volume.folderPath
        )
        deletePages.run(volume.folderPath)
        volume.imagePaths.forEach((path, index) =>
          insertPage.run(volume.folderPath, index, path)
        )
        this.replaceComicTags(volume.folderPath, volume.metadata.tags)
      }

      for (const comic of oldComics) {
        if (matchedOldPaths.has(comic.folder_path)) continue
        markMissing.run(comic.folder_path, newSeriesPath)
      }

      if (newUntrackedVolumes.length > 0) {
        const maxOrder = this.db
          .prepare(
            'SELECT MAX(sort_order) AS max_order FROM comics WHERE series_path = ?'
          )
          .get(newSeriesPath) as unknown as { max_order: number | null }
        let nextOrder = (maxOrder.max_order ?? -1) + 1
        const insertComic = this.db.prepare(`
          INSERT INTO comics (
            folder_path, series_path, title, custom_title, author, kind, epub_mode,
            issue, cover_path, page_count, last_page_index, progress, last_read_at,
            is_finished, is_missing, added_at, sort_order, year_auto, author_auto
          ) VALUES (?, ?, ?, NULL, '', ?, ?, ?, ?, ?, 0, 0, NULL, 0, 0, ?, ?, ?, ?)
        `)
        for (const volume of newUntrackedVolumes) {
          insertComic.run(
            volume.folderPath,
            newSeriesPath,
            volume.title,
            volume.kind,
            volume.epubMode,
            volume.issue,
            volume.coverPath ?? volume.imagePaths[0] ?? null,
            volume.pageCount,
            now,
            nextOrder++,
            volume.metadata.year,
            volume.metadata.author
          )
          deletePages.run(volume.folderPath)
          volume.imagePaths.forEach((path, index) =>
            insertPage.run(volume.folderPath, index, path)
          )
          this.replaceComicTags(volume.folderPath, volume.metadata.tags)
        }
      }

      this.recomputeSeriesAuto(newSeriesPath)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
    return { ok: true, movedVolumes: matched.length }
  }

  /**
   * Target-as-base merge for a destination the watcher already scanned. The
   * target series identity and manual values win; old values only fill empty
   * fields. Every old volume is either merged into a matching target volume or
   * moved to its expected target path and kept missing.
   */
  private relinkSeriesOntoExisting(
    oldPath: string,
    oldSeries: SeriesRow,
    oldComics: ComicRow[],
    newSeriesPath: string,
    newVolumes: ScannedComic[],
    targetSeries: SeriesRow
  ): SeriesRelinkResult {
    const targetComics = this.db
      .prepare('SELECT * FROM comics WHERE series_path = ?')
      .all(newSeriesPath) as unknown as ComicRow[]
    const targetByRelative = new Map<string, ComicRow>()
    for (const comic of targetComics) {
      const key = relativeVolumePath(newSeriesPath, comic.folder_path)
      if (key !== null) targetByRelative.set(key, comic)
    }
    const scannedByRelative = new Map<string, ScannedComic>()
    for (const volume of newVolumes) {
      const key = relativeVolumePath(newSeriesPath, volume.folderPath)
      if (key !== null) scannedByRelative.set(key, volume)
    }

    const matched: {
      oldComic: ComicRow
      targetComic: ComicRow
      key: string
    }[] = []
    const unmatched: { comic: ComicRow; key: string | null }[] = []
    for (const comic of oldComics) {
      const key = relativeVolumePath(oldPath, comic.folder_path)
      const targetComic = key === null ? undefined : targetByRelative.get(key)
      if (key !== null && targetComic) {
        matched.push({ oldComic: comic, targetComic, key })
      } else {
        unmatched.push({ comic, key })
      }
    }
    if (matched.length === 0) {
      return { ok: false, reason: 'no-matching-volumes' }
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec('PRAGMA defer_foreign_keys = ON')

      const updateTarget = this.db.prepare(`
        UPDATE comics
        SET custom_title = ?, author = ?, cover_path = ?,
            last_page_index = ?, progress = ?, locator = ?, is_finished = ?,
            last_read_at = ?
        WHERE folder_path = ?
      `)
      const readPages = this.db.prepare(
        'SELECT path FROM comic_pages WHERE folder_path = ? ORDER BY page_index'
      )
      const deleteOld = this.db.prepare(
        'DELETE FROM comics WHERE folder_path = ?'
      )
      const moveMissing = this.db.prepare(`
        UPDATE comics
        SET folder_path = ?, series_path = ?, cover_path = ?, is_missing = 1
        WHERE folder_path = ?
      `)
      const moveMissingSeries = this.db.prepare(
        'UPDATE comics SET series_path = ?, is_missing = 1 WHERE folder_path = ?'
      )
      const readOldPages = this.db.prepare(
        'SELECT page_index, path FROM comic_pages WHERE folder_path = ?'
      )
      const movePage = this.db.prepare(
        `UPDATE comic_pages SET folder_path = ?, path = ?
         WHERE folder_path = ? AND page_index = ?`
      )
      const moveBookmarks = this.db.prepare(
        'UPDATE bookmarks SET volume_path = ? WHERE volume_path = ?'
      )
      const moveComicTags = this.db.prepare(
        'UPDATE comic_tags SET volume_path = ? WHERE volume_path = ?'
      )

      const recomputeTargets = new Set<string>()

      for (const { oldComic, targetComic, key } of matched) {
        this.mergeVolumeBookmarks(oldComic.folder_path, targetComic.folder_path)
        // 隐藏页按页序号并入目标卷,必须在删旧卷行之前:
        // ON DELETE CASCADE 会立刻连带删掉旧卷自己的隐藏行。
        const hiddenBefore = selectHiddenRefs(this.db, targetComic.folder_path).size
        mergeHiddenPagesByIndex(
          this.db,
          oldComic.folder_path,
          targetComic.folder_path
        )
        // 只有隐藏集合真的变化时才重算;纯进度合并不改写目标卷的存储进度
        if (selectHiddenRefs(this.db, targetComic.folder_path).size > hiddenBefore) {
          recomputeTargets.add(targetComic.folder_path)
        }

        const copyOldProgress =
          targetComic.last_read_at === null ||
          (oldComic.last_read_at !== null &&
            oldComic.last_read_at > targetComic.last_read_at)
        const customTitle =
          targetComic.custom_title !== null &&
          targetComic.custom_title.trim().length > 0
            ? targetComic.custom_title
            : oldComic.custom_title
        const author =
          targetComic.author.trim().length > 0
            ? targetComic.author
            : oldComic.author

        const targetPages = (
          readPages.all(targetComic.folder_path) as unknown as PageRow[]
        ).map(row => row.path)
        const scannedVolume = scannedByRelative.get(key)
        const targetHasCustomCover = coverIsCustomPage(
          targetComic.cover_path,
          targetPages,
          scannedVolume
        )
        const oldCover = oldComic.cover_path
          ? rewritePageRef(oldComic.cover_path, oldPath, newSeriesPath)
          : null
        const oldCoverBelongs =
          oldCover !== null &&
          (targetPages.includes(oldCover) ||
            targetComic.cover_path === oldCover ||
            (scannedVolume !== undefined &&
              coverBelongsToScannedVolume(oldCover, scannedVolume)))
        const scannedCover =
          scannedVolume?.coverPath ?? scannedVolume?.imagePaths[0] ?? null
        const cover = targetHasCustomCover
          ? targetComic.cover_path
          : oldCoverBelongs
            ? oldCover
            : (scannedCover ?? targetComic.cover_path ?? targetPages[0] ?? null)

        updateTarget.run(
          customTitle,
          author,
          cover,
          copyOldProgress ? oldComic.last_page_index : targetComic.last_page_index,
          copyOldProgress ? oldComic.progress : targetComic.progress,
          copyOldProgress ? oldComic.locator : targetComic.locator,
          copyOldProgress ? oldComic.is_finished : targetComic.is_finished,
          copyOldProgress ? oldComic.last_read_at : targetComic.last_read_at,
          targetComic.folder_path
        )
        deleteOld.run(oldComic.folder_path)
      }

      for (const { comic, key } of unmatched) {
        if (key === null) {
          moveMissingSeries.run(newSeriesPath, comic.folder_path)
          continue
        }
        const expectedPath = join(newSeriesPath, key)
        // 隐藏页行在卷行移动前重写引用(级联只搬 volume_path)。
        const hiddenBefore = selectHiddenRefs(this.db, expectedPath).size
        moveHiddenPages(this.db, comic.folder_path, expectedPath, ref =>
          rewritePageRef(ref, comic.folder_path, expectedPath)
        )
        if (selectHiddenRefs(this.db, expectedPath).size > hiddenBefore) {
          recomputeTargets.add(expectedPath)
        }
        const cover = comic.cover_path
          ? rewritePageRef(comic.cover_path, comic.folder_path, expectedPath)
          : null
        moveMissing.run(
          expectedPath,
          newSeriesPath,
          cover,
          comic.folder_path
        )
        const pages = readOldPages.all(comic.folder_path) as unknown as OldPageRow[]
        for (const page of pages) {
          movePage.run(
            expectedPath,
            rewritePageRef(page.path, comic.folder_path, expectedPath),
            comic.folder_path,
            page.page_index
          )
        }
        moveBookmarks.run(expectedPath, comic.folder_path)
        moveComicTags.run(expectedPath, comic.folder_path)
      }

      // 合并/移动改变了隐藏集合的卷:重算可见状态。零可见页的重算会在
      // recomputeVisibility 里保持存储值不动。
      for (const path of recomputeTargets) {
        this.recomputeVisibility(path, null)
      }

      if (oldSeries.tags_manual === 1) {
        const oldManualTags = this.loadSeriesTags(oldPath, 'manual')
        if (targetSeries.tags_manual === 1) {
          const targetManualTags = this.loadSeriesTags(newSeriesPath, 'manual')
          this.replaceSeriesTags(newSeriesPath, 'manual', [
            ...targetManualTags,
            ...oldManualTags
          ])
        } else {
          this.replaceSeriesTags(newSeriesPath, 'manual', oldManualTags)
          this.db
            .prepare('UPDATE series SET tags_manual = 1 WHERE series_path = ?')
            .run(newSeriesPath)
        }
      }

      const customTitle =
        targetSeries.custom_title !== null &&
        targetSeries.custom_title.trim().length > 0
          ? targetSeries.custom_title
          : oldSeries.custom_title
      const author =
        targetSeries.author.trim().length > 0
          ? targetSeries.author
          : oldSeries.author
      const year = targetSeries.year ?? oldSeries.year
      const status = targetSeries.status ?? oldSeries.status
      this.db
        .prepare(
          `UPDATE series
           SET custom_title = ?, author = ?, year = ?, status = ?
           WHERE series_path = ?`
        )
        .run(customTitle, author, year, status, newSeriesPath)

      this.db.prepare('DELETE FROM series WHERE series_path = ?').run(oldPath)
      this.recomputeSeriesAuto(newSeriesPath)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.rebuildKnownImages()
    return { ok: true, movedVolumes: oldComics.length }
  }

  private mergeVolumeBookmarks(fromPath: string, toPath: string): void {
    const oldBookmarks = this.db
      .prepare(
        `SELECT page_index, locator, label, created_at
         FROM bookmarks WHERE volume_path = ?`
      )
      .all(fromPath) as unknown as BookmarkRow[]
    if (oldBookmarks.length === 0) return
    const targetBookmarks = this.db
      .prepare('SELECT page_index, locator FROM bookmarks WHERE volume_path = ?')
      .all(toPath) as unknown as { page_index: number; locator: string | null }[]
    const pageKeys = new Set<number>()
    const locatorKeys = new Set<string>()
    for (const bookmark of targetBookmarks) {
      if (bookmark.locator === null) pageKeys.add(bookmark.page_index)
      else locatorKeys.add(bookmark.locator)
    }
    const insert = this.db.prepare(
      `INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    for (const bookmark of oldBookmarks) {
      // The schema only allows one bookmark per page (no locator) and one per
      // locator; dedupe by (page_index, locator) while preserving both sides.
      if (bookmark.locator === null) {
        if (pageKeys.has(bookmark.page_index)) continue
        pageKeys.add(bookmark.page_index)
      } else {
        if (locatorKeys.has(bookmark.locator)) continue
        locatorKeys.add(bookmark.locator)
      }
      insert.run(
        toPath,
        bookmark.page_index,
        bookmark.locator,
        bookmark.label,
        bookmark.created_at
      )
    }
  }

  private hasSeriesRelinkConflict(
    oldPath: string,
    newSeriesPath: string,
    volumes: ScannedComic[]
  ): boolean {
    if (resolve(newSeriesPath) !== resolve(oldPath)) {
      const existingSeries = this.db
        .prepare('SELECT 1 AS present FROM series WHERE series_path = ?')
        .get(newSeriesPath)
      if (existingSeries) return true
    }
    const findComic = this.db.prepare(
      'SELECT series_path FROM comics WHERE folder_path = ?'
    )
    const paths = [newSeriesPath, ...volumes.map(volume => volume.folderPath)]
    for (const path of paths) {
      const existing = findComic.get(path) as unknown as
        | { series_path: string }
        | undefined
      if (
        existing &&
        resolve(existing.series_path) !== resolve(oldPath)
      ) {
        return true
      }
    }
    return false
  }

  /** 只删除已丢失的记录,正常卷需先移出监控文件夹 */
  removeComic(folderPath: string): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    let removed = false
    let seriesPath: string | null = null
    try {
      const row = this.db
        .prepare(
          'SELECT series_path FROM comics WHERE folder_path = ? AND is_missing = 1'
        )
        .get(folderPath) as unknown as SeriesPathRow | undefined
      seriesPath = row?.series_path ?? null
      const result = this.db
        .prepare('DELETE FROM comics WHERE folder_path = ? AND is_missing = 1')
        .run(folderPath)
      removed = Number(result.changes) > 0
      if (removed && seriesPath) {
        this.deleteSeriesIfNoVolumes(seriesPath)
        this.recomputeSeriesAuto(seriesPath)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (removed) this.rebuildKnownImages()
    return removed
  }

  removeMissingComics(): number {
    this.db.exec('BEGIN IMMEDIATE')
    let removed = 0
    try {
      const seriesPaths = (
        this.db
          .prepare('SELECT DISTINCT series_path FROM comics WHERE is_missing = 1')
          .all() as unknown as SeriesPathRow[]
      ).map(row => row.series_path)
      const result = this.db.prepare('DELETE FROM comics WHERE is_missing = 1').run()
      removed = Number(result.changes)
      if (removed > 0) {
        this.deleteEmptySeriesAmong(seriesPaths)
        for (const seriesPath of seriesPaths) {
          this.recomputeSeriesAuto(seriesPath)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (removed > 0) this.rebuildKnownImages()
    return removed
  }

  close(): void {
    this.db.close()
  }
}
