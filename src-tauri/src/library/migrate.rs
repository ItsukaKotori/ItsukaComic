//! schema 初始化与逐版本迁移,对应 `libraryStore.ts` 的 `initSchema`。

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, params};
use uuid::Uuid;

use super::error::LibraryError;
use super::natural_sort::natural_compare;
use super::schema::{SCHEMA_VERSION, SETTINGS_DDL, create_schema};

/// 读 `PRAGMA user_version`。
pub fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// 把书库升到 `SCHEMA_VERSION`:
///
/// 1. 已经是当前版本:什么都不做;
/// 2. 比当前版本新:拒绝打开,不动任何数据;
/// 3. 否则 `BEGIN IMMEDIATE`,跑完迁移链,写 `PRAGMA user_version`,再 `COMMIT`;
///    中途出错就回滚。
pub fn init_schema(conn: &mut Connection, _legacy_json: &Path) -> Result<(), LibraryError> {
    let version = user_version(conn)?;
    if version == SCHEMA_VERSION {
        return Ok(());
    }
    if version > SCHEMA_VERSION {
        return Err(LibraryError::UnsupportedVersion(version));
    }

    conn.execute_batch("BEGIN IMMEDIATE")?;
    match migrate(conn, version) {
        Ok(()) => Ok(()),
        Err(error) => {
            // 回滚失败不能盖住原始错误
            if !conn.is_autocommit() {
                let _ = conn.execute_batch("ROLLBACK");
            }
            Err(error)
        }
    }
}

/// 调用方已经 `BEGIN IMMEDIATE`;成功返回时已经 `COMMIT`。
fn migrate(conn: &mut Connection, version: i64) -> Result<(), LibraryError> {
    match version {
        0 => create_schema(conn)?,
        7 => migrate_v7_to_v8(conn)?,
        // v1–v4 的迁移函数已经移植(migrate_v1_to_v2 等),但链路到 v5 就会断,
        // 所以先不接进来;等 Task 7 补齐 v5–v7 再接完整的链路。见
        // docs/superpowers/plans/2026-12-06-tauri-refactor-foundation.md 的 Task 6–7。
        1..=6 => {
            return Err(LibraryError::Migration(
                "migration v1-v6 not implemented yet".to_owned(),
            ));
        }
        // 任何版本都没写出过负的 user_version;真遇到了也不给它盖 v8 的章。
        _ => {
            return Err(LibraryError::Migration(format!(
                "unknown database version {version}"
            )));
        }
    }
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    conn.execute_batch("COMMIT")?;
    Ok(())
}

/// v7 → v8:只新增 `settings` 表。在调用方的事务里执行,可重复执行。
pub fn migrate_v7_to_v8(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SETTINGS_DDL)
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

/// `folder_path.localeCompare(...)` 的兜底比较。ICU collation 由 Task 8 的
/// `collation::compare_paths` 提供,在那之前先按字节序;两者只在同一系列里两卷的
/// 标题自然序打平时才有差别。
fn compare_paths(a: &str, b: &str) -> Ordering {
    a.cmp(b)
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

/// 当前 UTC 时间的 ISO 8601 文本,与 `new Date().toISOString()` 同格式。
fn now_iso() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since_epoch| since_epoch.as_millis())
        .unwrap_or(0);
    iso_8601(millis)
}

/// epoch 毫秒 → `YYYY-MM-DDTHH:mm:ss.sssZ`。
fn iso_8601(millis: u128) -> String {
    let seconds = (millis / 1000) as i64;
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    let time = seconds.rem_euclid(86_400);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        time / 3600,
        time / 60 % 60,
        time % 60,
        millis % 1000
    )
}

/// 自 1970-01-01 起的天数 → 公历日期(Hinnant 的 `civil_from_days`)。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::{basename, dirname, is_inside, iso_8601};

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

    /// 期望值取自 Node 的 `new Date(ms).toISOString()`。
    #[test]
    fn iso_8601_matches_to_iso_string() {
        for (millis, expected) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (86_399_999, "1970-01-01T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_709_164_800_000, "2024-02-29T00:00:00.000Z"),
            (1_735_689_600_000, "2025-01-01T00:00:00.000Z"),
            (2_000_000_000_000, "2033-05-18T03:33:20.000Z"),
            (4_102_444_800_000, "2100-01-01T00:00:00.000Z"),
            (1_794_266_703_456, "2026-11-09T23:25:03.456Z"),
        ] {
            assert_eq!(iso_8601(millis), expected, "iso_8601({millis})");
        }
    }
}
