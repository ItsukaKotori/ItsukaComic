//! 书库 schema 的 DDL。v8 = Electron 的 v7 + `settings`;v9 = v8 + `reading_sessions`;v10 = v9 + ComicInfo 卷级列。
//!
//! 语句照抄 `src/main/libraryStore.ts` 的 `createSchema` 和
//! `src/main/hiddenPagesStore.ts` 的 `HIDDEN_PAGES_DDL`,只把缩进改成了这里的风格;
//! 列名、默认值、外键、局部唯一索引和 `COLLATE NOCASE` 都不能动。

use rusqlite::Connection;

/// 书库的 schema 版本,写在 `PRAGMA user_version` 里。
pub const SCHEMA_VERSION: i64 = 11;

/// v7 里 `hidden_pages` 之前的全部表与索引。
const V7_SCHEMA_DDL: &str = r#"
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
  author_auto TEXT NOT NULL DEFAULT '',
  comic_title TEXT,
  comic_series TEXT,
  comic_number TEXT,
  comic_count TEXT,
  comic_volume TEXT,
  hidden_at TEXT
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
"#;

/// `hidden_pages` 表与索引的 DDL;建库与 v6→v7 迁移共用这一份。
///
/// 幂等,可安全重复执行。调用方负责 comics 已存在,并在需要时开启 foreign_keys。
pub const HIDDEN_PAGES_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS hidden_pages (
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  page_ref TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (volume_path, page_ref)
);
CREATE INDEX IF NOT EXISTS idx_hidden_pages_page ON hidden_pages(page_ref);
"#;

/// v8 新增的 `settings` 表。
pub const SETTINGS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

/// v9 新增的 `reading_sessions` 表:阅读器上报的活跃阅读时长,按会话逐条保存。
/// 不设外键——卷被移除后,历史时长仍要计入统计。
pub const READING_SESSIONS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS reading_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  volume_path TEXT NOT NULL,
  series_path TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  seconds INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_started ON reading_sessions(started_at);
"#;

/// v10 新增的 ComicInfo 卷级列；v9→v10 用 ALTER TABLE 追加，全新库已在 V7_SCHEMA_DDL 里带列。
pub const COMIC_INFO_COLUMNS_DDL: &str = r#"
ALTER TABLE comics ADD COLUMN comic_title TEXT;
ALTER TABLE comics ADD COLUMN comic_series TEXT;
ALTER TABLE comics ADD COLUMN comic_number TEXT;
ALTER TABLE comics ADD COLUMN comic_count TEXT;
ALTER TABLE comics ADD COLUMN comic_volume TEXT;
"#;

/// v11 新增的 EPUB 批注/高亮与标签颜色表。幂等，可重复执行。
pub const V11_TABLES_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS epub_annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  cfi TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  note TEXT,
  color TEXT NOT NULL DEFAULT '#E9C46A',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (volume_path, cfi)
);
CREATE INDEX IF NOT EXISTS idx_epub_annotations_volume ON epub_annotations(volume_path);
CREATE TABLE IF NOT EXISTS tag_meta (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  color TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#;

/// v10 → v11 给卷增加隐藏时间列（整卷批量隐藏/恢复）。
pub const V11_COMICS_COLUMN_DDL: &str =
    "ALTER TABLE comics ADD COLUMN hidden_at TEXT;";

/// 建出完整的 v11 schema。全部语句都是 `IF NOT EXISTS`,重复执行是安全的。
pub fn create_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "{V7_SCHEMA_DDL}{HIDDEN_PAGES_DDL}{SETTINGS_DDL}{READING_SESSIONS_DDL}{V11_TABLES_DDL}"
    ))
}
