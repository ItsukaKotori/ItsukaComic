//! 集成测试共用的夹具:按 Electron 各版本真实写出的 DDL 建旧库。
//!
//! 每个测试二进制各自编译一份这个模块,夹具不必在每个二进制里都用上。
#![allow(dead_code)]

use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// 书库文件位置,与 `join(app.getPath('userData'), 'library.sqlite')` 一致。
pub fn library_path(root: &Path) -> PathBuf {
    root.join("library.sqlite")
}

/// 旧版 JSON 书库的默认位置:`LibraryStore` 构造函数的
/// `join(dirname(filePath), 'library.json')`。
pub fn legacy_json_path(root: &Path) -> PathBuf {
    root.join("library.json")
}

/// Electron v1 的建库语句:`3e3315f` 版 `src/main/libraryStore.ts` 的 `initSchema`
/// 模板全文,逐字照抄(只改缩进)。平铺的卷,还没有系列。
pub const V1_SCHEMA_DDL: &str = r#"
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
"#;

/// Electron v2 的建库语句:`703e9ab` 版 `createSchema` 全文,逐字照抄(只改缩进)。
/// 新建 v2 库时 `series_path` 排在第二列;由 v1 升上来的库则是 `ALTER TABLE`
/// 追加在末尾,两种列序都真实存在。
pub const V2_SCHEMA_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS watched_folders (
  path TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS series (
  series_path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title TEXT,
  author TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS comics (
  folder_path TEXT PRIMARY KEY,
  series_path TEXT NOT NULL DEFAULT '',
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
CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(series_path);
"#;

/// Electron v3 的建库语句:`f7294e0` 版 `createSchema` 全文,逐字照抄(只改缩进)。
/// 比 v2 多一列 `sort_order`;还没有书签表。
pub const V3_SCHEMA_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS watched_folders (
  path TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS series (
  series_path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title TEXT,
  author TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS comics (
  folder_path TEXT PRIMARY KEY,
  series_path TEXT NOT NULL DEFAULT '',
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
  added_at TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS comic_pages (
  folder_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE,
  page_index INTEGER NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (folder_path, page_index)
);
CREATE INDEX IF NOT EXISTS idx_comic_pages_path ON comic_pages(path);
CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(series_path);
"#;

/// Electron v7 的建库语句:`src/main/libraryStore.ts` 的 `createSchema` 内联
/// `src/main/hiddenPagesStore.ts` 的 `HIDDEN_PAGES_DDL` 之后的全文,逐字照抄。
pub const V7_SCHEMA_DDL: &str = r#"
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
CREATE TABLE IF NOT EXISTS hidden_pages (
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  page_ref TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (volume_path, page_ref)
);
CREATE INDEX IF NOT EXISTS idx_hidden_pages_page ON hidden_pages(page_ref);
"#;

/// 建一个全新的 v1 库,即 `3e3315f` 版 Electron 写出的样子:
/// WAL 模式、v1 的全部表和索引、`PRAGMA user_version = 1`。
pub fn build_v1_database(path: &Path) -> Connection {
    build_database(path, V1_SCHEMA_DDL, 1)
}

/// 建一个全新的 v2 库,即 `703e9ab` 版 Electron 写出的样子。
pub fn build_v2_database(path: &Path) -> Connection {
    build_database(path, V2_SCHEMA_DDL, 2)
}

/// 建一个全新的 v3 库,即 `f7294e0` 版 Electron 写出的样子。
pub fn build_v3_database(path: &Path) -> Connection {
    build_database(path, V3_SCHEMA_DDL, 3)
}

/// 建一个全新的 v7 库,即 Electron 0.6 写出的样子:WAL 模式、v7 的全部表和索引、
/// `PRAGMA user_version = 7`。
///
/// 返回的连接保持打开,调用方插完数据后 drop 掉,再交给 `open_library`。
pub fn build_v7_database(path: &Path) -> Connection {
    build_database(path, V7_SCHEMA_DDL, 7)
}

/// 各版本共用的建库步骤:建父目录、开库、WAL、执行该版本的 DDL、写 `user_version`。
/// 返回的连接保持打开。
fn build_database(path: &Path, ddl: &str, version: i64) -> Connection {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("create the parent directory");
    }
    let conn = Connection::open(path).expect("open the legacy database");
    conn.execute_batch("PRAGMA journal_mode = WAL")
        .expect("enable WAL");
    conn.execute_batch(ddl).expect("create the legacy schema");
    conn.pragma_update(None, "user_version", version)
        .expect("stamp the schema version");
    conn
}
