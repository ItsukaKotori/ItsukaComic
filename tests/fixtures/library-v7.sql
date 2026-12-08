-- Electron 0.6 (schema v7) 写出的书库,用作 Tauri 快照与 `LibraryStore` 的黄金对照夹具。
--
-- DDL 与 `src/main/libraryStore.ts` 的 `createSchema`(第 348-432 行)加上
-- `src/main/hiddenPagesStore.ts` 的 `HIDDEN_PAGES_DDL` 逐字一致,只改了缩进。
-- 数据刻意覆盖:多卷系列、单卷 PDF、manual/auto 标签、书签、rowid 顺序。
-- 本文件不包含隐藏页:Plan 2 才把可见值折算进快照。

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

PRAGMA user_version = 7;

INSERT INTO watched_folders (path) VALUES
  ('/fixtures/系列A'),
  ('/fixtures/单卷系列');

INSERT INTO series (
  series_path, title, custom_title, author, series_id, folder_id, last_seen_at,
  year, year_auto, status, author_auto, tags_manual
) VALUES
  ('/fixtures/系列A', '系列A', NULL, '作者A', 'series-系列A', NULL,
   '2026-12-06T00:00:00.000Z', 2020, 2021, 'ongoing', '自动作者A', 1),
  ('/fixtures/单卷系列', '单卷系列', NULL, '', 'series-单卷系列', NULL,
   '2026-12-06T00:00:00.000Z', NULL, 2021, NULL, '作者B', 0);

INSERT INTO comics (
  folder_path, series_path, title, custom_title, author, kind, epub_mode, locator,
  issue, cover_path, page_count, last_page_index, progress, last_read_at,
  is_finished, is_missing, added_at, sort_order, year_auto, author_auto
) VALUES
  ('/fixtures/系列A/第1卷', '/fixtures/系列A', '第1卷', NULL, '', 'images', NULL,
   NULL, '1', '/fixtures/系列A/第1卷/001.webp', 2, 0, 0.5,
   '2026-12-06T12:00:00.000Z', 0, 0, '2026-12-06T00:00:00.000Z', 1, 2020, '作者A'),
  ('/fixtures/系列A/第2卷', '/fixtures/系列A', '第2卷', '第二卷', '作者A', 'images',
   NULL, NULL, '2', '/fixtures/系列A/第2卷/001.webp', 2, 1, 0.25, NULL, 0, 0,
   '2026-12-06T00:01:00.000Z', 2, 2020, '作者A'),
  ('/fixtures/系列A/第10卷', '/fixtures/系列A', '第10卷', NULL, '作者A', 'images',
   NULL, NULL, '10', NULL, 2, 0, 0.0, NULL, 1, 0,
   '2026-12-06T00:02:00.000Z', 3, 2020, '作者A'),
  ('/fixtures/单卷系列', '/fixtures/单卷系列', '单卷系列', NULL, '', 'pdf', NULL,
   NULL, NULL, NULL, 12, 11, 1.0, '2026-12-07T08:00:00.000Z', 1, 0,
   '2026-12-06T00:03:00.000Z', 0, 2021, '作者B');

INSERT INTO comic_pages (folder_path, page_index, path) VALUES
  ('/fixtures/系列A/第1卷', 0, '/fixtures/系列A/第1卷/001.webp'),
  ('/fixtures/系列A/第1卷', 1, '/fixtures/系列A/第1卷/002.webp'),
  ('/fixtures/系列A/第2卷', 0, '/fixtures/系列A/第2卷/001.webp'),
  ('/fixtures/系列A/第2卷', 1, '/fixtures/系列A/第2卷/002.webp'),
  ('/fixtures/系列A/第10卷', 0, '/fixtures/系列A/第10卷/001.webp'),
  ('/fixtures/系列A/第10卷', 1, '/fixtures/系列A/第10卷/002.webp');

INSERT INTO tags (id, name) VALUES
  (1, '奇幻'),
  (2, '冒险');

INSERT INTO series_tags (series_path, tag_id, source) VALUES
  ('/fixtures/系列A', 1, 'manual'),
  ('/fixtures/系列A', 2, 'auto'),
  ('/fixtures/单卷系列', 2, 'auto');

INSERT INTO bookmarks (volume_path, page_index, locator, label, created_at) VALUES
  ('/fixtures/系列A/第1卷', 0, NULL, '书签', '2026-12-06T00:00:00.000Z');
