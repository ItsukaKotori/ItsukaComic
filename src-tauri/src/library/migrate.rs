//! schema 初始化与逐版本迁移,对应 `libraryStore.ts` 的 `initSchema`。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

use rusqlite::{Connection, params};
use uuid::Uuid;

use super::collation::compare_paths;
use super::error::LibraryError;
use super::legacy::import_legacy_json;
use super::natural_sort::natural_compare;
use super::schema::{
    COMIC_INFO_COLUMNS_DDL, HIDDEN_PAGES_DDL, READING_SESSIONS_DDL, SCHEMA_VERSION, SETTINGS_DDL,
    V11_COMICS_COLUMN_DDL, V11_TABLES_DDL, create_schema,
};
use crate::clock::{now_iso, now_millis};
use crate::paths::append;

/// 读 `PRAGMA user_version`。
pub fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// 把书库升到 `SCHEMA_VERSION`:
///
/// 1. 已经是当前版本:什么都不做;
/// 2. 比当前版本新:拒绝打开,不动任何数据;
/// 3. 否则在事务外先做一次 best-effort 备份(`<path>.v5.bak` / `.v6.bak` / `.v7.bak` / `.v8.bak` / `.v9.bak`),再
///    `BEGIN IMMEDIATE`,跑完迁移链,写 `PRAGMA user_version`,再 `COMMIT`;
///    中途出错就回滚;
/// 4. 提交之后,如果导入了旧 JSON,把 `legacy_json` 改名为 `<legacy_json>.migrated-<millis>`。
pub fn init_schema(conn: &mut Connection, legacy_json: &Path) -> Result<(), LibraryError> {
    let version = user_version(conn)?;
    if version == SCHEMA_VERSION {
        return Ok(());
    }
    if version > SCHEMA_VERSION {
        return Err(LibraryError::UnsupportedVersion(version));
    }

    // 全新的库(v0)还没有东西可备份
    if version > 0 {
        backup_before_migration(conn, version);
    }

    conn.execute_batch("BEGIN IMMEDIATE")?;
    let legacy_imported = match migrate(conn, version, legacy_json) {
        Ok(legacy_imported) => legacy_imported,
        Err(error) => {
            // 回滚失败不能盖住原始错误
            if !conn.is_autocommit() {
                let _ = conn.execute_batch("ROLLBACK");
            }
            return Err(error);
        }
    };
    // 备份改名失败不影响已提交的数据库
    if legacy_imported {
        let _ = fs::rename(
            legacy_json,
            append(legacy_json, &format!(".migrated-{}", now_millis())),
        );
    }
    Ok(())
}

/// 迁移链:`STEPS[i]` 把版本 `i + 1` 升到 `i + 2`,也就是 `initSchema` 里各个版本依次
/// 调用的那几步。数组长度跟着 `SCHEMA_VERSION` 走:升版本号就必须在这里补上一步。
/// v0 不在其中:直接 `create_schema` 建出完整 schema。
const STEPS: [fn(&Connection) -> rusqlite::Result<()>; SCHEMA_VERSION as usize - 1] = [
    migrate_v1_to_v2,
    migrate_v2_to_v3,
    migrate_v3_to_v4,
    migrate_v4_to_v5,
    migrate_v5_to_v6,
    migrate_v6_to_v7,
    migrate_v7_to_v8,
    migrate_v8_to_v9,
    migrate_v9_to_v10,
    migrate_v10_to_v11,
];

/// 调用方已经 `BEGIN IMMEDIATE`;成功返回时已经 `COMMIT`。返回是否导入了旧 JSON。
fn migrate(conn: &mut Connection, version: i64, legacy_json: &Path) -> Result<bool, LibraryError> {
    let legacy_imported = match version {
        0 => {
            create_schema(conn)?;
            let legacy_imported = import_legacy_json(conn, legacy_json)?;
            group_existing_comics(conn)?;
            assign_initial_sort_order(conn)?;
            legacy_imported
        }
        1..SCHEMA_VERSION => {
            for step in &STEPS[version as usize - 1..] {
                step(conn)?;
            }
            false
        }
        // 任何版本都没写出过负的 user_version;真遇到了也不给它盖 v8 的章。
        _ => {
            return Err(LibraryError::Migration(format!(
                "unknown database version {version}"
            )));
        }
    };
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    conn.execute_batch("COMMIT")?;
    Ok(legacy_imported)
}

/// 迁移前的 best-effort 备份,对应 `backupBeforeV6` / `backupBeforeV7`:WAL 模式先把 WAL
/// checkpoint 进主文件,再把主文件复制成 `<path>.v<n>.bak`。
///
/// 文件名沿用 Electron 的叫法:名字里的版本是被保护的那一步之前的 schema 版本,不是文件
/// 实际的版本——v1–v5 的库都要经过 v5 → v6,备份一律叫 `.v5.bak`;v6、v7 各用自己的
/// 版本号(v7 → v8 是 Tauri 独有的一步,Electron 没有)。
///
/// 必须在 `BEGIN` 之前调用:同一个连接持有写事务时 checkpoint 不了 WAL。
/// 任何失败只记录日志,不阻断迁移。
fn backup_before_migration(conn: &Connection, version: i64) {
    let before = version.max(5);
    // `Connection::path` 是打开时传入的路径;内存库、临时库没有文件可备份
    let result = match conn.path().filter(|path| !path.is_empty()) {
        Some(path) => back_up(conn, Path::new(path), before),
        None => Ok(()),
    };
    if let Err(error) = result {
        // 与 `console.error` 一样:写 stderr,绝不阻断迁移
        eprintln!(
            "failed to back up library database before v{} migration: {error}",
            before + 1
        );
    }
}

fn back_up(conn: &Connection, path: &Path, before: i64) -> Result<(), Box<dyn std::error::Error>> {
    let journal_mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
    if journal_mode.to_lowercase() == "wal" {
        conn.execute_batch("PRAGMA wal_checkpoint(FULL)")?;
    }
    fs::copy(path, append(path, &format!(".v{before}.bak")))?;
    Ok(())
}

/// v7 → v8:只新增 `settings` 表。在调用方的事务里执行,可重复执行。
pub fn migrate_v7_to_v8(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SETTINGS_DDL)
}

/// v8 → v9:只新增 `reading_sessions` 表与索引。在调用方的事务里执行,可重复执行。
pub fn migrate_v8_to_v9(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(READING_SESSIONS_DDL)
}

/// v9 → v10：给 comics 增加 ComicInfo 卷级列 Title/Series/Number/Count/Volume。
/// 在调用方的事务里执行；ALTER TABLE 不能重复执行。
pub fn migrate_v9_to_v10(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(COMIC_INFO_COLUMNS_DDL)
}

/// v10 → v11：给 comics 增加 `hidden_at` 列并新增 EPUB 批注与标签颜色表。
/// 在调用方的事务里执行；ALTER TABLE 不能重复执行。
pub fn migrate_v10_to_v11(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(V11_COMICS_COLUMN_DDL)?;
    conn.execute_batch(V11_TABLES_DDL)
}

/// v1 → v2 的 DDL:`initSchema` 里 `version === 1` 的那一段。给平铺的卷加
/// `series_path` 列,建 `series` 表与索引。
const V1_TO_V2_DDL: &str = r#"
ALTER TABLE comics
  ADD COLUMN series_path TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS series (
  series_path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title TEXT,
  author TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(series_path);
"#;

/// v4 的书签表。v3 → v4 建表;v4 → v5 会整表重建。
const V4_BOOKMARKS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS bookmarks (
  volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
  page_index INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (volume_path, page_index)
);
"#;

/// v1 → v2:加 `series_path` 列、建 `series` 表,再把已有的卷归成系列。
/// 在调用方的事务里执行;`ALTER TABLE` 不能重复执行。
pub fn migrate_v1_to_v2(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(V1_TO_V2_DDL)?;
    group_existing_comics(conn)
}

/// v2 → v3:加卷顺序列,已有数据按标题自然排序初始化(`migrateSortOrder`)。
/// 在调用方的事务里执行;`ALTER TABLE` 不能重复执行。
pub fn migrate_v2_to_v3(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("ALTER TABLE comics ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;")?;
    assign_initial_sort_order(conn)
}

/// v3 → v4:书签表(`migrateBookmarks`)。在调用方的事务里执行,可重复执行。
pub fn migrate_v3_to_v4(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(V4_BOOKMARKS_DDL)
}

/// v4 → v5 的 DDL:`migrateV5` 的那一批。书签表整表重建(旧表的主键里没有 `id`,
/// 改不出来),旧行搬进新表时 `locator`/`label` 置空,页书签的身份不变。
const V4_TO_V5_DDL: &str = r#"
ALTER TABLE comics
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'images';
ALTER TABLE comics
  ADD COLUMN epub_mode TEXT;
ALTER TABLE comics
  ADD COLUMN locator TEXT;
ALTER TABLE comics
  ADD COLUMN issue TEXT;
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
"#;

/// v4 → v5:卷来源/续读 locator/issue,书签支持 CFI 定位(`migrateV5`)。
/// 在调用方的事务里执行;`ALTER TABLE` 不能重复执行。
pub fn migrate_v4_to_v5(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(V4_TO_V5_DDL)
}

/// v5 → v6 的 DDL 前半:`migrateV6` 的那一批 `ALTER TABLE` 与三张标签表。
const V5_TO_V6_DDL: &str = r#"
ALTER TABLE series
  ADD COLUMN series_id TEXT;
ALTER TABLE series
  ADD COLUMN folder_id TEXT;
ALTER TABLE series
  ADD COLUMN last_seen_at TEXT;
ALTER TABLE series
  ADD COLUMN year INTEGER;
ALTER TABLE series
  ADD COLUMN year_auto INTEGER;
ALTER TABLE series
  ADD COLUMN status TEXT;
ALTER TABLE series
  ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';
ALTER TABLE series
  ADD COLUMN tags_manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comics
  ADD COLUMN year_auto INTEGER;
ALTER TABLE comics
  ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';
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
"#;

/// v5 → v6 的 DDL 后半:给每个系列分配完身份之后再建索引。
const V5_TO_V6_INDEX_DDL: &str = r#"
CREATE UNIQUE INDEX idx_series_identity ON series(series_id);
CREATE INDEX idx_series_folder ON series(folder_id);
CREATE INDEX idx_series_tags_tag ON series_tags(tag_id);
CREATE INDEX idx_comic_tags_tag ON comic_tags(tag_id);
"#;

/// v5 → v6:系列身份/元数据字段与标签表,给已有的每个系列分配 `series_id` 和
/// `last_seen_at`(`migrateV6`)。在调用方的事务里执行;`ALTER TABLE` 不能重复执行。
pub fn migrate_v5_to_v6(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(V5_TO_V6_DDL)?;

    let seen_at = now_iso();
    let series_paths = {
        let mut select = conn.prepare("SELECT series_path FROM series")?;
        let rows = select.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let mut update =
        conn.prepare("UPDATE series SET series_id = ?1, last_seen_at = ?2 WHERE series_path = ?3")?;
    for series_path in &series_paths {
        update.execute(params![Uuid::new_v4().to_string(), seen_at, series_path])?;
    }

    conn.execute_batch(V5_TO_V6_INDEX_DDL)
}

/// v6 → v7:隐藏页表(`migrateV7`)。在调用方的事务里执行,可重复执行。
pub fn migrate_v6_to_v7(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(HIDDEN_PAGES_DDL)
}

/// `groupExistingComics` 用到的卷字段。
struct Comic {
    folder_path: String,
    custom_title: Option<String>,
    author: String,
}

/// v1 → v2,以及 v0 导入旧 JSON 之后:同一父目录下的多卷合并成一个系列;单卷只有在
/// 它自己就是监控根时才独立成系列,否则仍归到父目录,与扫描器的 seriesPath 一致。
///
/// 在调用方的事务里执行。
pub fn group_existing_comics(conn: &Connection) -> rusqlite::Result<()> {
    let comics = {
        let mut select = conn.prepare("SELECT folder_path, custom_title, author FROM comics")?;
        let rows = select.query_map([], |row| {
            Ok(Comic {
                folder_path: row.get(0)?,
                custom_title: row.get(1)?,
                author: row.get(2)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    if comics.is_empty() {
        return Ok(());
    }
    let watched: HashSet<String> = {
        let mut select = conn.prepare("SELECT path FROM watched_folders")?;
        let rows = select.query_map([], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    // 按父目录分组,保持卷首次出现的顺序。JS 的 Map 按插入顺序迭代;多卷组会改
    // watched_folders,父目录互相嵌套时后处理的组能看到前面的改动,顺序必须一致。
    let mut index: HashMap<&str, usize> = HashMap::new();
    let mut groups: Vec<Vec<&Comic>> = Vec::new();
    for comic in &comics {
        let parent = dirname(&comic.folder_path);
        let group = *index.entry(parent).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[group].push(comic);
    }

    // v0 的库由 createSchema 建出完整的 series 表(有身份列);v1 → v2 只建了四列。
    let has_identity_columns = {
        let mut pragma = conn.prepare("PRAGMA table_info(series)")?;
        let names = pragma.query_map([], |row| row.get::<_, String>(1))?;
        let mut has = false;
        for name in names {
            has |= name? == "series_id";
        }
        has
    };
    let insert_series_sql = if has_identity_columns {
        "INSERT OR IGNORE INTO series (
           series_path, title, custom_title, author, series_id, last_seen_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)"
    } else {
        "INSERT OR IGNORE INTO series(series_path, title, custom_title, author)
         VALUES (?1, ?2, ?3, ?4)"
    };
    let seen_at = now_iso();
    let mut insert_series = conn.prepare(insert_series_sql)?;
    let mut update_comic =
        conn.prepare("UPDATE comics SET series_path = ?1 WHERE folder_path = ?2")?;
    let mut delete_watched = conn.prepare("DELETE FROM watched_folders WHERE path = ?1")?;
    let mut insert_watched =
        conn.prepare("INSERT OR IGNORE INTO watched_folders(path) VALUES (?1)")?;

    for group in &groups {
        let first = &group[0];
        let single_volume = group.len() == 1;
        let parent = dirname(&first.folder_path);
        let series_path = if single_volume && watched.contains(&first.folder_path) {
            &first.folder_path
        } else {
            parent
        };
        let title = basename(series_path);
        let custom_title = if single_volume {
            first.custom_title.as_deref()
        } else {
            None
        };
        let author = if single_volume {
            first.author.as_str()
        } else {
            ""
        };
        // 两条 INSERT 的参数个数不同,与上面按 has_identity_columns 选中的语句一一对应
        if has_identity_columns {
            insert_series.execute(params![
                series_path,
                title,
                custom_title,
                author,
                Uuid::new_v4().to_string(),
                seen_at
            ])?;
        } else {
            insert_series.execute(params![series_path, title, custom_title, author])?;
        }
        for comic in group {
            update_comic.execute(params![series_path, comic.folder_path])?;
        }
        if group.len() > 1 {
            for comic in group {
                delete_watched.execute([&comic.folder_path])?;
            }
            // 删完之后再看还有没有监控根盖住这个系列目录;没有才把系列目录加进去
            let remaining = resolved_watched_paths(conn)?;
            let parent_path = resolve(parent);
            let covered = remaining.iter().any(|root| is_inside(&parent_path, root));
            if !covered {
                insert_watched.execute([parent])?;
            }
        }
    }
    Ok(())
}

/// 当前的监控目录,每个都按 Node 的 `path.resolve` 规范化。
fn resolved_watched_paths(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut select = conn.prepare("SELECT path FROM watched_folders")?;
    let rows = select.query_map([], |row| row.get::<_, String>(0))?;
    rows.map(|path| Ok(resolve(&path?))).collect()
}

/// 每个系列的卷按标题自然排序,从 0 开始写 `sort_order`;标题打平时按文件夹路径兜底。
/// v0 建库与 v2 → v3 共用,在调用方的事务里执行。
pub fn assign_initial_sort_order(conn: &Connection) -> rusqlite::Result<()> {
    let rows = {
        let mut select = conn.prepare("SELECT folder_path, series_path, title FROM comics")?;
        let rows = select.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    if rows.is_empty() {
        return Ok(());
    }
    // 按 series_path 分组。各组只更新自己的卷,组与组之间互不影响,所以组的先后无关。
    let mut groups: BTreeMap<&str, Vec<&(String, String, String)>> = BTreeMap::new();
    for row in &rows {
        groups.entry(&row.1).or_default().push(row);
    }
    let mut update = conn.prepare("UPDATE comics SET sort_order = ?1 WHERE folder_path = ?2")?;
    for list in groups.values_mut() {
        list.sort_by(|a, b| natural_compare(&a.2, &b.2).then_with(|| compare_paths(&a.0, &b.0)));
        for (index, (folder_path, _, _)) in list.iter().enumerate() {
            update.execute(params![index as i64, folder_path])?;
        }
    }
    Ok(())
}

/// Node 的 `path.resolve`;`paths.rs` 里已有同一语义的实现。
fn resolve(path: &str) -> String {
    crate::paths::resolve_path(path)
        .to_string_lossy()
        .into_owned()
}

/// Node `path.dirname`(POSIX):截到最后一个分隔符,不做任何规范化。
fn dirname(path: &str) -> &str {
    if path.is_empty() {
        return ".";
    }
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        // 分隔符就是开头那个:"/lib" → "/","//lib" → "//"
        Some(0) => "/",
        Some(1) if path.starts_with("//") => "//",
        Some(end) => &trimmed[..end],
        // 全是分隔符,或者没有分隔符
        None if path.starts_with('/') => "/",
        None => ".",
    }
}

/// Node `path.basename`(POSIX):最后一个分隔符之后,不含结尾的分隔符。
fn basename(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(slash) => &trimmed[slash + 1..],
        None => trimmed,
    }
}

/// `libraryStore.ts` 的 `isInside`:相等,或者隔着分隔符在目录之下。
fn is_inside(path: &str, directory: &str) -> bool {
    if path == directory {
        return true;
    }
    let d = if directory.ends_with('/') {
        directory
    } else {
        &format!("{directory}/")
    };
    path.starts_with(d)
}

#[cfg(test)]
mod tests {
    use super::{assign_initial_sort_order, basename, dirname, is_inside};
    use crate::library::schema::create_schema;
    use rusqlite::Connection;

    /// 标题自然序打平(只差大小写)时,`sort_order` 的兜底必须走 ICU collator,
    /// 不能按字节序。ICU 默认让全小写的卷在前,字节序恰好相反(`V` < `v`)。
    #[test]
    fn sort_order_ties_follow_collation_not_byte_order() {
        let conn = Connection::open_in_memory().unwrap();
        create_schema(&conn).unwrap();
        // 先插 `Vol`,再插 `vol`:字节序兜底会给 `Vol` 0、`vol` 1
        for (folder_path, title) in [("/lib/系列A/Vol 1", "Vol 1"), ("/lib/系列A/vol 1", "vol 1")]
        {
            conn.execute(
                "INSERT INTO comics (folder_path, series_path, title, added_at)
                 VALUES (?1, '/lib/系列A', ?2, '2026-12-06T00:00:00.000Z')",
                rusqlite::params![folder_path, title],
            )
            .unwrap();
        }

        assign_initial_sort_order(&conn).unwrap();

        let volumes = {
            let mut select = conn
                .prepare("SELECT folder_path FROM comics ORDER BY sort_order")
                .unwrap();
            let rows = select.query_map([], |row| row.get::<_, String>(0)).unwrap();
            rows.collect::<Result<Vec<_>, _>>().unwrap()
        };
        assert_eq!(volumes, ["/lib/系列A/vol 1", "/lib/系列A/Vol 1"]);
    }

    /// 期望值取自 Node 22 的 `path.posix.dirname`:不规范化,只截到最后一个分隔符。
    #[test]
    fn dirname_matches_node() {
        for (path, expected) in [
            ("/lib/系列A/第1卷", "/lib/系列A"),
            ("/vol", "/"),
            ("/lib/", "/"),
            ("//lib", "//"),
            ("///lib", "//"),
            ("//lib/x", "//lib"),
            ("///lib/x", "///lib"),
            ("/lib//vol", "/lib/"),
            ("//a//b", "//a/"),
            ("/a//b//", "/a/"),
            ("/lib/../x", "/lib/.."),
            ("a//b", "a/"),
            ("/", "/"),
            ("//", "/"),
            ("///", "/"),
            ("", "."),
            ("vol", "."),
            ("vol/", "."),
            ("x//", "."),
        ] {
            assert_eq!(dirname(path), expected, "dirname({path:?})");
        }
    }

    /// 期望值取自 Node 22 的 `path.posix.basename`。
    #[test]
    fn basename_matches_node() {
        for (path, expected) in [
            ("/lib/系列A/第1卷", "第1卷"),
            ("/lib/系列A", "系列A"),
            ("/vol", "vol"),
            ("/lib/A/vol/", "vol"),
            ("/lib//vol", "vol"),
            ("/lib/A/.", "."),
            ("/lib/A/..", ".."),
            ("//server/share/vol", "vol"),
            ("//lib", "lib"),
            ("/", ""),
            ("//", ""),
            ("///", ""),
            ("", ""),
            ("vol", "vol"),
            ("vol/", "vol"),
            ("a//", "a"),
        ] {
            assert_eq!(basename(path), expected, "basename({path:?})");
        }
    }

    /// `libraryStore.ts` 的 `isInside`:相等,或者隔着分隔符在目录之下。
    #[test]
    fn is_inside_needs_a_separator_boundary() {
        assert!(is_inside("/lib/系列A", "/lib"));
        assert!(is_inside("/lib/系列A", "/lib/"));
        assert!(is_inside("/lib", "/lib"));
        assert!(is_inside("/lib/", "/lib"));
        // 只是字符串前缀不算
        assert!(!is_inside("/lib/系列A", "/lib/系"));
        assert!(!is_inside("/library", "/lib"));
        assert!(!is_inside("", "/lib"));
    }
}
