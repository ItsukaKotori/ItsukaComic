//! 书库扫描落库、系列身份追踪、路径重映射与监控目录管理，
//! 对应 `src/main/libraryStore.ts`（`applyScan` / `reconcileSeriesIdentities` /
//! `remapSeriesPaths` / `deleteEmptySeriesUnder` / `addWatchedFolder` /
//! `removeWatchedFolder` / `hasPage` / `hasCover`）、`src/main/seriesIdentity.ts`
//! 与 `src/main/hiddenPagesStore.ts` 中扫描阶段所需的事务逻辑。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;

use super::error::LibraryError;
use super::volume_key::{VolumeSortKey, compare_volume_sort};
use crate::clock::now_iso;
use crate::paths::resolve_path;
use crate::scanner::document::{decode_uri_component, encode_uri_component};
use crate::scanner::metadata::{
    MAX_TAGS, is_js_whitespace, normalize_tag_names, parse_folder_year,
};
use crate::scanner::{ScannedComic, has_supported_volume_source};

const DOC_PAGE_PREFIXES: &[&str] = &["pdf:", "epub:"];
const EPUB_COVER_PREFIX: &str = "epubcover:";

/// 添加监控目录（幂等，重复添加不报错、不改顺序）。
pub fn add_watched_folder(conn: &Connection, path: &Path) -> rusqlite::Result<()> {
    let raw = path.to_string_lossy();
    conn.execute(
        "INSERT OR IGNORE INTO watched_folders(path) VALUES (?1)",
        [raw.as_ref()],
    )?;
    Ok(())
}

/// 移除监控目录，并在同一 `BEGIN IMMEDIATE` 事务内删除仅归属该目录、
/// 不再被其他监控根覆盖的卷以及空系列行。返回删除的卷数量。
pub fn remove_watched_folder(conn: &mut Connection, path: &Path) -> Result<usize, LibraryError> {
    let raw = path.to_string_lossy().into_owned();
    let removed_path = resolve_path_str(&raw);

    with_immediate_tx(conn, |conn| {
        conn.execute("DELETE FROM watched_folders WHERE path = ?1", [&raw])?;
        let remaining_roots: Vec<String> = {
            let mut stmt = conn.prepare("SELECT path FROM watched_folders")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.map(|r| Ok(resolve_path_str(&r?)))
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let comics: Vec<String> = {
            let mut stmt = conn.prepare("SELECT folder_path FROM comics")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        let mut delete_comic = conn.prepare("DELETE FROM comics WHERE folder_path = ?1")?;
        let mut removed = 0usize;
        for folder_path in &comics {
            let comic_path = resolve_path_str(folder_path);
            if !is_inside(&comic_path, &removed_path) {
                continue;
            }
            if remaining_roots
                .iter()
                .any(|root| is_inside(&comic_path, root))
            {
                continue;
            }
            removed += delete_comic.execute([folder_path])?;
        }
        delete_empty_series_under(conn, &removed_path, &remaining_roots)?;
        Ok(removed)
    })
}

/// 判断页引用是否存在于当前书库的 `comic_pages` 表中（替代内存集合，作为 `comic://` 访问校验唯一真源）。
pub fn has_page(conn: &Connection, page_ref: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM comic_pages WHERE path = ?1 LIMIT 1",
        [page_ref],
        |_| Ok(()),
    )
    .is_ok()
}

/// 判断封面引用是否存在于当前书库的 `comics.cover_path` 中。
pub fn has_cover(conn: &Connection, cover_ref: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM comics WHERE cover_path = ?1 LIMIT 1",
        [cover_ref],
        |_| Ok(()),
    )
    .is_ok()
}

/// 将扫描结果在单个 `BEGIN IMMEDIATE` 事务中合并进书库：
/// - 通过 `folder_id`（`dev:ino`）识别同盘重命名/移动的系列并迁移其所有关联数据；
/// - 保留手填系列/卷元数据、手填标签、阅读进度、书签、隐藏页、有效自定义封面与卷顺序；
/// - 刷新自动元数据与页列表，清理失效隐藏页并按需重算可见进度；
/// - 将 `affected_directories` 下失去可读来源的卷标记为 `is_missing = 1` 而不删除。
pub fn apply_scan(
    conn: &mut Connection,
    partial: &[ScannedComic],
    affected_directories: &[PathBuf],
) -> Result<(), LibraryError> {
    let scanned_paths: HashSet<String> = partial
        .iter()
        .map(|item| item.folder_path.to_string_lossy().into_owned())
        .collect();
    let affected: Vec<String> = affected_directories
        .iter()
        .map(|dir| resolve_path_str(&dir.to_string_lossy()))
        .collect();

    // 按首次出现顺序按系列分组，与 JS Map 迭代顺序一致
    let mut series_index: HashMap<String, usize> = HashMap::new();
    let mut incoming_by_series: Vec<(String, Vec<&ScannedComic>)> = Vec::new();
    for scanned in partial {
        let series_path = effective_series_path(scanned);
        let idx = match series_index.get(&series_path) {
            Some(&idx) => idx,
            None => {
                let idx = incoming_by_series.len();
                series_index.insert(series_path.clone(), idx);
                incoming_by_series.push((series_path, Vec::new()));
                idx
            }
        };
        incoming_by_series[idx].1.push(scanned);
    }

    with_immediate_tx(conn, |conn| {
        reconcile_series_identities(conn, &incoming_by_series, &now_iso())?;

        // 在身份迁移后再读取现有卷顺序，确保改名迁入的卷保持原 sort_order
        let order_rows: Vec<(String, String, i64)> = {
            let mut stmt =
                conn.prepare("SELECT folder_path, series_path, sort_order FROM comics")?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut existing_paths: HashSet<String> = HashSet::with_capacity(order_rows.len());
        let mut max_order: HashMap<String, i64> = HashMap::new();
        for (folder_path, series_path, sort_order) in order_rows {
            existing_paths.insert(folder_path);
            let entry = max_order.entry(series_path).or_insert(-1);
            if sort_order > *entry {
                *entry = sort_order;
            }
        }

        let mut new_by_series: HashMap<String, Vec<&ScannedComic>> = HashMap::new();
        for scanned in partial {
            let folder_path = scanned.folder_path.to_string_lossy();
            if existing_paths.contains(folder_path.as_ref()) {
                continue;
            }
            let series_path = effective_series_path(scanned);
            new_by_series.entry(series_path).or_default().push(scanned);
        }
        let mut new_order: HashMap<String, i64> = HashMap::new();
        for (series_path, mut list) in new_by_series {
            list.sort_by(|a, b| {
                let a_path = a.folder_path.to_string_lossy();
                let b_path = b.folder_path.to_string_lossy();
                compare_volume_sort(
                    &VolumeSortKey {
                        title: &a.title,
                        folder_path: &a_path,
                        number: a.comic_number.as_deref(),
                        volume: a.comic_volume.as_deref(),
                    },
                    &VolumeSortKey {
                        title: &b.title,
                        folder_path: &b_path,
                        number: b.comic_number.as_deref(),
                        volume: b.comic_volume.as_deref(),
                    },
                )
            });
            let start = max_order.get(&series_path).copied().unwrap_or(-1) + 1;
            for (next, item) in (start..).zip(list) {
                new_order.insert(item.folder_path.to_string_lossy().into_owned(), next);
            }
        }

        // 隐藏页数量按卷取一次：reconcile_series_identities 可能搬动隐藏行，所以放在它之后
        let hidden_counts = select_hidden_counts(conn)?;

        let mut find_existing =
            conn.prepare("SELECT cover_path, page_count FROM comics WHERE folder_path = ?1")?;
        let mut upsert_series = conn.prepare(
            "INSERT INTO series(series_path, title) VALUES (?1, ?2)
             ON CONFLICT(series_path) DO UPDATE SET title = excluded.title",
        )?;
        let mut update_comic = conn.prepare(
            "UPDATE comics
             SET title = ?1, cover_path = ?2, page_count = ?3, is_missing = 0,
                 kind = ?4, epub_mode = ?5, issue = ?6, year_auto = ?7, author_auto = ?8,
                 comic_title = ?9, comic_series = ?10, comic_number = ?11,
                 comic_count = ?12, comic_volume = ?13
             WHERE folder_path = ?14",
        )?;
        let mut update_unopenable_comic = conn.prepare(
            "UPDATE comics
             SET title = ?1, is_missing = 0, issue = ?2,
                 year_auto = COALESCE(?3, year_auto),
                 author_auto = CASE WHEN ?4 <> '' THEN ?4 ELSE author_auto END
             WHERE folder_path = ?5",
        )?;
        let mut insert_comic = conn.prepare(
            "INSERT INTO comics (
               folder_path, series_path, title, custom_title, author, kind, epub_mode, issue,
               cover_path, page_count, last_page_index, progress, last_read_at,
               is_finished, is_missing, added_at, sort_order, year_auto, author_auto,
               comic_title, comic_series, comic_number, comic_count, comic_volume
             ) VALUES (?1, ?2, ?3, NULL, '', ?4, ?5, ?6, ?7, ?8, 0, 0, NULL, 0, 0, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        )?;
        let mut delete_pages = conn.prepare("DELETE FROM comic_pages WHERE folder_path = ?1")?;
        let mut insert_page = conn.prepare(
            "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
        )?;

        for scanned in partial {
            let folder_path = scanned.folder_path.to_string_lossy();
            let series_path = effective_series_path(scanned);
            upsert_series.execute(params![&series_path, posix_basename(&series_path)])?;

            let existing: Option<(Option<String>, i64)> = find_existing
                .query_row([folder_path.as_ref()], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()?;
            let existing_hidden_count = hidden_counts
                .get(folder_path.as_ref())
                .copied()
                .unwrap_or(0);
            let preserve_unopenable = scanned.issue.is_some()
                && matches!(
                    existing,
                    Some((_, page_count)) if page_count > 0 || existing_hidden_count > 0
                );
            if preserve_unopenable {
                // 曾可读文档临时解析失败时只更新 issue 与不依赖页数据的安全自动字段，
                // 绝不清空已入库的页列表、封面、隐藏页、进度或书签。
                update_unopenable_comic.execute(params![
                    &scanned.title,
                    scanned.issue.as_deref(),
                    scanned.metadata.year,
                    &scanned.metadata.author,
                    folder_path.as_ref(),
                ])?;
                if !scanned.metadata.tags.is_empty() {
                    replace_comic_tags(conn, folder_path.as_ref(), &scanned.metadata.tags)?;
                }
                continue;
            }

            let image_paths: Vec<String> = scanned
                .image_paths
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            let existing_cover = existing.as_ref().and_then(|(cover, _)| cover.as_deref());
            let cover = match existing_cover {
                Some(c) if !c.is_empty() && image_paths.iter().any(|p| p == c) => {
                    Some(c.to_string())
                }
                _ => scanned
                    .cover_path
                    .clone()
                    .or_else(|| image_paths.first().cloned()),
            };

            if existing.is_some() {
                update_comic.execute(params![
                    &scanned.title,
                    cover.as_deref(),
                    scanned.page_count as i64,
                    &scanned.kind,
                    scanned.epub_mode.as_deref(),
                    scanned.issue.as_deref(),
                    scanned.metadata.year,
                    &scanned.metadata.author,
                    scanned.comic_title.as_deref(),
                    scanned.comic_series.as_deref(),
                    scanned.comic_number.as_deref(),
                    scanned.comic_count.as_deref(),
                    scanned.comic_volume.as_deref(),
                    folder_path.as_ref(),
                ])?;
            } else {
                let order = new_order.get(folder_path.as_ref()).copied().unwrap_or(0);
                insert_comic.execute(params![
                    folder_path.as_ref(),
                    &series_path,
                    &scanned.title,
                    &scanned.kind,
                    scanned.epub_mode.as_deref(),
                    scanned.issue.as_deref(),
                    cover.as_deref(),
                    scanned.page_count as i64,
                    now_iso(),
                    order,
                    scanned.metadata.year,
                    &scanned.metadata.author,
                    scanned.comic_title.as_deref(),
                    scanned.comic_series.as_deref(),
                    scanned.comic_number.as_deref(),
                    scanned.comic_count.as_deref(),
                    scanned.comic_volume.as_deref(),
                ])?;
            }

            delete_pages.execute([folder_path.as_ref()])?;
            for (index, page_path) in image_paths.iter().enumerate() {
                insert_page.execute(params![folder_path.as_ref(), index as i64, page_path])?;
            }
            if existing_hidden_count > 0 {
                prune_hidden_pages_for_volume(conn, folder_path.as_ref())?;
            }
            replace_comic_tags(conn, folder_path.as_ref(), &scanned.metadata.tags)?;
        }

        for (series_path, _) in &incoming_by_series {
            recompute_series_auto(conn, series_path)?;
        }

        let comics: Vec<String> = {
            let mut stmt = conn.prepare("SELECT folder_path FROM comics")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut mark_missing =
            conn.prepare("UPDATE comics SET is_missing = 1 WHERE folder_path = ?1")?;
        for folder_path in &comics {
            if scanned_paths.contains(folder_path) {
                continue;
            }
            let comic_path = resolve_path_str(folder_path);
            if affected.iter().any(|dir| is_inside(&comic_path, dir))
                && !has_supported_volume_source(Path::new(folder_path))
            {
                mark_missing.execute([folder_path])?;
            }
        }

        Ok(())
    })
}

/// 独立事务版路径重映射：把 `old_series_path` 下的系列及其所有卷、页引用、
/// 封面、书签、标签与隐藏页改写到 `new_series_path`，并更新 `folder_id` 与 `last_seen_at`。
pub fn remap_series_paths(
    conn: &mut Connection,
    old_series_path: &Path,
    new_series_path: &Path,
    volumes: &[ScannedComic],
) -> Result<(), LibraryError> {
    let old_str = old_series_path.to_string_lossy().into_owned();
    let new_str = new_series_path.to_string_lossy().into_owned();
    let volume_refs: Vec<&ScannedComic> = volumes.iter().collect();

    with_immediate_tx(conn, |conn| {
        remap_series_paths_within_transaction(conn, &old_str, &new_str, &volume_refs)?;
        let folder_id = folder_id_for(new_series_path);
        conn.execute(
            "UPDATE series
             SET folder_id = COALESCE(?1, folder_id), last_seen_at = ?2
             WHERE series_path = ?3",
            params![folder_id.as_deref(), now_iso(), &new_str],
        )?;
        Ok(())
    })
}

/// 从当前系列下的卷重建自动元数据（`year_auto` / `author_auto` / `series_tags(auto)`）。
/// 绝不修改手填列与手填标签行；缺失卷保留行，因而继续参与聚合。
pub fn recompute_series_auto(conn: &Connection, series_path: &str) -> rusqlite::Result<()> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM series WHERE series_path = ?1",
            [series_path],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(());
    }

    let volumes: Vec<(Option<i64>, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT year_auto, author, author_auto
             FROM comics
             WHERE series_path = ?1
             ORDER BY sort_order, title COLLATE NOCASE, folder_path",
        )?;
        let rows = stmt.query_map([series_path], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut year: Option<i64> = None;
    for (year_auto, _, _) in &volumes {
        if let Some(y) = *year_auto
            && year.is_none_or(|current| y < current)
        {
            year = Some(y);
        }
    }
    if year.is_none() && !volumes.is_empty() {
        year = parse_folder_year(posix_basename(series_path));
    }

    let mut author = String::new();
    for (_, manual_author, auto_author) in &volumes {
        let manual = manual_author.trim_matches(is_js_whitespace);
        let effective = if !manual.is_empty() {
            manual
        } else {
            auto_author.trim_matches(is_js_whitespace)
        };
        if !effective.is_empty() {
            author = effective.to_string();
            break;
        }
    }

    let raw_tags: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT t.name
             FROM comic_tags ct
             JOIN tags t ON t.id = ct.tag_id
             JOIN comics c ON c.folder_path = ct.volume_path
             WHERE c.series_path = ?1
             ORDER BY c.sort_order, c.title COLLATE NOCASE, t.name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([series_path], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let tags = normalize_tag_names(&raw_tags);

    conn.execute(
        "UPDATE series SET year_auto = ?1, author_auto = ?2 WHERE series_path = ?3",
        params![year, &author, series_path],
    )?;
    replace_series_tags(conn, series_path, "auto", &tags)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 事务、身份对齐与路径重映射
// ---------------------------------------------------------------------------

struct ImmediateTxGuard<'a> {
    conn: &'a Connection,
    committed: bool,
}

impl Drop for ImmediateTxGuard<'_> {
    fn drop(&mut self) {
        if !self.committed && !self.conn.is_autocommit() {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
    }
}

/// `BEGIN IMMEDIATE` 事务包装器；执行体或 `COMMIT`（含延迟外键检查）任一出错或 panic 展开都回滚。
pub(crate) fn with_immediate_tx<T>(
    conn: &mut Connection,
    body: impl FnOnce(&Connection) -> Result<T, LibraryError>,
) -> Result<T, LibraryError> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let mut guard = ImmediateTxGuard {
        conn,
        committed: false,
    };
    let value = body(guard.conn)?;
    guard.conn.execute_batch("COMMIT")?;
    guard.committed = true;
    Ok(value)
}

fn reconcile_series_identities(
    conn: &Connection,
    incoming: &[(String, Vec<&ScannedComic>)],
    seen_at: &str,
) -> rusqlite::Result<()> {
    let mut find_exact =
        conn.prepare("SELECT series_path, folder_id FROM series WHERE series_path = ?1")?;
    let mut find_by_folder = conn.prepare(
        "SELECT series_path FROM series WHERE folder_id = ?1 AND series_path <> ?2 LIMIT 1",
    )?;
    let mut update_identity = conn.prepare(
        "UPDATE series
         SET folder_id = COALESCE(?1, folder_id), last_seen_at = ?2
         WHERE series_path = ?3",
    )?;
    let mut insert_series = conn.prepare(
        "INSERT INTO series(series_path, title, series_id, folder_id, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;

    for (series_path, volumes) in incoming {
        let folder_id = folder_id_for(Path::new(series_path));
        let exact: Option<(String, Option<String>)> = find_exact
            .query_row([series_path.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if exact.is_some() {
            update_identity.execute(params![folder_id.as_deref(), seen_at, series_path])?;
            continue;
        }
        if let Some(fid) = folder_id.as_deref() {
            let moved: Option<String> = find_by_folder
                .query_row(params![fid, series_path], |row| row.get(0))
                .optional()?;
            if let Some(old_series_path) = moved {
                remap_series_paths_within_transaction(
                    conn,
                    &old_series_path,
                    series_path,
                    volumes,
                )?;
                update_identity.execute(params![Some(fid), seen_at, series_path])?;
                continue;
            }
        }
        insert_series.execute(params![
            series_path,
            posix_basename(series_path),
            Uuid::new_v4().to_string(),
            folder_id.as_deref(),
            seen_at,
        ])?;
    }
    Ok(())
}

fn remap_series_paths_within_transaction(
    conn: &Connection,
    old_series_path: &str,
    new_series_path: &str,
    volumes: &[&ScannedComic],
) -> rusqlite::Result<()> {
    let new_resolved = resolve_path_str(new_series_path);
    if resolve_path_str(old_series_path) == new_resolved {
        return Ok(());
    }

    let mut new_volume_by_relative: HashMap<String, String> = HashMap::new();
    for volume in volumes {
        let volume_series = effective_series_path(volume);
        if resolve_path_str(&volume_series) != new_resolved {
            continue;
        }
        let vol_folder = volume.folder_path.to_string_lossy();
        if let Some(key) = relative_volume_path(new_series_path, &vol_folder) {
            new_volume_by_relative.insert(key, vol_folder.into_owned());
        }
    }

    let old_comics: Vec<(String, Option<String>)> = {
        let mut stmt =
            conn.prepare("SELECT folder_path, cover_path FROM comics WHERE series_path = ?1")?;
        let rows = stmt.query_map([old_series_path], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    // `comic_pages` 没有 ON UPDATE CASCADE，且隐藏页在卷行前改写，延到 COMMIT 时校验外键
    conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;

    conn.execute(
        "UPDATE series SET series_path = ?1 WHERE series_path = ?2",
        params![new_series_path, old_series_path],
    )?;
    // 同时显式更新以兼容未启用外键的旧库连接
    conn.execute(
        "UPDATE series_tags SET series_path = ?1 WHERE series_path = ?2",
        params![new_series_path, old_series_path],
    )?;

    let mut update_comic = conn.prepare(
        "UPDATE comics SET folder_path = ?1, series_path = ?2, cover_path = ?3 WHERE folder_path = ?4",
    )?;
    let mut move_series =
        conn.prepare("UPDATE comics SET series_path = ?1 WHERE folder_path = ?2")?;
    let mut move_missing_comic = conn.prepare(
        "UPDATE comics
         SET folder_path = ?1, series_path = ?2, cover_path = ?3, is_missing = 1
         WHERE folder_path = ?4",
    )?;
    let mut read_pages =
        conn.prepare("SELECT page_index, path FROM comic_pages WHERE folder_path = ?1")?;
    let mut move_page = conn.prepare(
        "UPDATE comic_pages SET folder_path = ?1, path = ?2
         WHERE folder_path = ?3 AND page_index = ?4",
    )?;
    let mut move_bookmarks =
        conn.prepare("UPDATE bookmarks SET volume_path = ?1 WHERE volume_path = ?2")?;
    let mut move_comic_tags =
        conn.prepare("UPDATE comic_tags SET volume_path = ?1 WHERE volume_path = ?2")?;

    for (old_folder, old_cover) in &old_comics {
        let key = relative_volume_path(old_series_path, old_folder);
        let matched_new = key
            .as_deref()
            .and_then(|k| new_volume_by_relative.get(k))
            .map(String::as_str);

        let Some(target_folder) = (match (key.as_deref(), matched_new) {
            (None, _) => {
                // 卷位于系列目录外（曾手动重链到别处），只更新归属系列
                move_series.execute(params![new_series_path, old_folder])?;
                None
            }
            (Some(rel), None) => {
                // 局部扫描未包含该卷：迁到预期新路径并置缺失，等下次扫描自动接管进度与书签
                let expected_path = join_relative_path(new_series_path, rel);
                Some((expected_path, true))
            }
            (Some(_), Some(new_folder)) => Some((new_folder.to_string(), false)),
        }) else {
            continue;
        };

        let (dest_folder, mark_missing) = target_folder;
        // 隐藏页行在卷行移动前重写：ON UPDATE CASCADE 只搬 volume_path，page_ref 需同步改写
        move_hidden_pages(conn, old_folder, &dest_folder, |page_ref| {
            rewrite_page_ref(page_ref, old_folder, &dest_folder)
        })?;
        let cover = old_cover
            .as_deref()
            .map(|c| rewrite_page_ref(c, old_folder, &dest_folder));

        if mark_missing {
            move_missing_comic.execute(params![
                &dest_folder,
                new_series_path,
                cover.as_deref(),
                old_folder
            ])?;
        } else {
            update_comic.execute(params![
                &dest_folder,
                new_series_path,
                cover.as_deref(),
                old_folder
            ])?;
        }

        let pages: Vec<(i64, String)> = read_pages
            .query_map([old_folder.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (page_index, page_path) in pages {
            let rewritten = rewrite_page_ref(&page_path, old_folder, &dest_folder);
            move_page.execute(params![&dest_folder, &rewritten, old_folder, page_index])?;
        }
        move_bookmarks.execute(params![&dest_folder, old_folder])?;
        move_comic_tags.execute(params![&dest_folder, old_folder])?;
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 空系列清理与标签表维护
// ---------------------------------------------------------------------------

fn delete_series_if_no_volumes(conn: &Connection, series_path: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM series
         WHERE series_path = ?1
           AND NOT EXISTS (
             SELECT 1 FROM comics WHERE comics.series_path = series.series_path
           )",
        [series_path],
    )?;
    Ok(())
}

fn delete_empty_series_under(
    conn: &Connection,
    directory: &str,
    remaining_roots: &[String],
) -> rusqlite::Result<()> {
    let root = resolve_path_str(directory);
    let series_paths: Vec<String> = {
        let mut stmt = conn.prepare("SELECT series_path FROM series")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for series_path in &series_paths {
        let resolved = resolve_path_str(series_path);
        if !is_inside(&resolved, &root) {
            continue;
        }
        if remaining_roots
            .iter()
            .any(|root_path| is_inside(&resolved, root_path))
        {
            continue;
        }
        delete_series_if_no_volumes(conn, series_path)?;
    }
    Ok(())
}

pub(crate) fn resolve_tag_ids(conn: &Connection, names: &[String]) -> rusqlite::Result<Vec<i64>> {
    let mut insert =
        conn.prepare("INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING")?;
    let mut find = conn.prepare("SELECT id FROM tags WHERE name = ?1")?;
    let mut ids = Vec::with_capacity(names.len());
    for name in names {
        insert.execute([name.as_str()])?;
        let id: i64 = find.query_row([name.as_str()], |row| row.get(0))?;
        ids.push(id);
    }
    Ok(ids)
}

pub(crate) fn replace_series_tags(
    conn: &Connection,
    series_path: &str,
    source: &str,
    names: &[String],
) -> rusqlite::Result<()> {
    let normalized = normalize_tag_names(names);
    conn.execute(
        "DELETE FROM series_tags WHERE series_path = ?1 AND source = ?2",
        params![series_path, source],
    )?;
    let mut insert = conn.prepare(
        "INSERT OR IGNORE INTO series_tags(series_path, tag_id, source) VALUES (?1, ?2, ?3)",
    )?;
    for id in resolve_tag_ids(conn, &normalized)? {
        insert.execute(params![series_path, id, source])?;
    }
    Ok(())
}

fn replace_comic_tags(
    conn: &Connection,
    volume_path: &str,
    names: &[String],
) -> rusqlite::Result<()> {
    let mut normalized = normalize_tag_names(names);
    normalized.truncate(MAX_TAGS);
    conn.execute(
        "DELETE FROM comic_tags WHERE volume_path = ?1",
        [volume_path],
    )?;
    let mut insert =
        conn.prepare("INSERT OR IGNORE INTO comic_tags(volume_path, tag_id) VALUES (?1, ?2)")?;
    for id in resolve_tag_ids(conn, &normalized)? {
        insert.execute(params![volume_path, id])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 隐藏页维护与可见进度重算（对应 hiddenPagesStore.ts + hiddenPages.ts）
// ---------------------------------------------------------------------------

struct HiddenPageRow {
    volume_path: String,
    page_ref: String,
}

fn select_hidden_counts(conn: &Connection) -> rusqlite::Result<HashMap<String, i64>> {
    let mut stmt = conn
        .prepare("SELECT volume_path, COUNT(*) AS count FROM hidden_pages GROUP BY volume_path")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    rows.collect()
}

fn select_hidden_refs(conn: &Connection, volume_path: &str) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT page_ref FROM hidden_pages WHERE volume_path = ?1")?;
    let rows = stmt.query_map([volume_path], |row| row.get::<_, String>(0))?;
    rows.collect()
}

fn select_hidden_rows(
    conn: &Connection,
    volume_path: &str,
) -> rusqlite::Result<Vec<HiddenPageRow>> {
    let mut stmt = conn.prepare(
        "SELECT volume_path, page_ref
         FROM hidden_pages
         WHERE volume_path = ?1
         ORDER BY page_ref",
    )?;
    let rows = stmt.query_map([volume_path], |row| {
        Ok(HiddenPageRow {
            volume_path: row.get(0)?,
            page_ref: row.get(1)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn move_hidden_pages(
    conn: &Connection,
    from_path: &str,
    to_path: &str,
    rewrite: impl Fn(&str) -> String,
) -> rusqlite::Result<()> {
    let rows = select_hidden_rows(conn, from_path)?;
    if rows.is_empty() {
        return Ok(());
    }
    let mut target_refs = select_hidden_refs(conn, to_path)?;
    if from_path == to_path {
        for row in &rows {
            target_refs.remove(&row.page_ref);
        }
    }
    let mut used: HashSet<String> = HashSet::new();
    let mut move_stmt = conn.prepare(
        "UPDATE hidden_pages SET volume_path = ?1, page_ref = ?2
         WHERE volume_path = ?3 AND page_ref = ?4",
    )?;
    let mut drop_stmt =
        conn.prepare("DELETE FROM hidden_pages WHERE volume_path = ?1 AND page_ref = ?2")?;

    for row in &rows {
        let next_ref = rewrite(&row.page_ref);
        if target_refs.contains(&next_ref) || used.contains(&next_ref) {
            drop_stmt.execute(params![&row.volume_path, &row.page_ref])?;
            continue;
        }
        used.insert(next_ref.clone());
        target_refs.insert(next_ref.clone());
        move_stmt.execute(params![to_path, &next_ref, &row.volume_path, &row.page_ref])?;
    }
    Ok(())
}

pub(crate) fn prune_hidden_pages_for_volume(
    conn: &Connection,
    folder_path: &str,
) -> rusqlite::Result<()> {
    let removed = conn.execute(
        "DELETE FROM hidden_pages
         WHERE volume_path = ?1
           AND NOT EXISTS (
             SELECT 1 FROM comic_pages
             WHERE comic_pages.folder_path = hidden_pages.volume_path
               AND comic_pages.path = hidden_pages.page_ref
           )",
        [folder_path],
    )?;
    if removed > 0 {
        recompute_visibility(conn, folder_path)?;
    }
    Ok(())
}

fn recompute_visibility(conn: &Connection, folder_path: &str) -> rusqlite::Result<()> {
    let pages: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT path FROM comic_pages WHERE folder_path = ?1 ORDER BY page_index")?;
        let rows = stmt.query_map([folder_path], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let hidden_refs = select_hidden_refs(conn, folder_path)?;
    let anchor: i64 = conn
        .query_row(
            "SELECT last_page_index FROM comics WHERE folder_path = ?1",
            [folder_path],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);

    let visible_count = visible_page_count(&pages, &hidden_refs);
    if visible_count == 0 {
        return Ok(());
    }
    let visible_index = visible_index_for_raw(&pages, &hidden_refs, anchor);
    let raw_index = raw_index_for_visible(&pages, &hidden_refs, visible_index);
    let progress = page_step_progress(visible_index, visible_count);
    let is_finished = i64::from(is_finished_at(visible_index, visible_count, progress));

    conn.execute(
        "UPDATE comics
         SET last_page_index = ?1, progress = ?2, is_finished = ?3
         WHERE folder_path = ?4",
        params![raw_index as i64, progress, is_finished, folder_path],
    )?;
    Ok(())
}

fn visible_page_count(pages: &[String], hidden_refs: &HashSet<String>) -> usize {
    pages
        .iter()
        .filter(|page| !hidden_refs.contains(page.as_str()))
        .count()
}

fn visible_count_before(pages: &[String], hidden_refs: &HashSet<String>, raw: usize) -> usize {
    pages[..raw]
        .iter()
        .filter(|page| !hidden_refs.contains(page.as_str()))
        .count()
}

fn visible_index_for_raw(pages: &[String], hidden_refs: &HashSet<String>, raw_index: i64) -> usize {
    let visible_count = visible_page_count(pages, hidden_refs);
    if visible_count == 0 || pages.is_empty() {
        return 0;
    }
    let raw = raw_index.clamp(0, (pages.len() - 1) as i64) as usize;
    if !hidden_refs.contains(pages[raw].as_str()) {
        return visible_count_before(pages, hidden_refs, raw);
    }
    for i in (raw + 1)..pages.len() {
        if !hidden_refs.contains(pages[i].as_str()) {
            return visible_count_before(pages, hidden_refs, i);
        }
    }
    for i in (0..raw).rev() {
        if !hidden_refs.contains(pages[i].as_str()) {
            return visible_count_before(pages, hidden_refs, i);
        }
    }
    0
}

fn raw_index_for_visible(
    pages: &[String],
    hidden_refs: &HashSet<String>,
    visible_index: usize,
) -> usize {
    let visible_count = visible_page_count(pages, hidden_refs);
    if visible_count == 0 {
        return 0;
    }
    let target = visible_index.min(visible_count - 1);
    let mut seen = 0usize;
    for (i, page) in pages.iter().enumerate() {
        if hidden_refs.contains(page.as_str()) {
            continue;
        }
        if seen == target {
            return i;
        }
        seen += 1;
    }
    0
}

pub(crate) fn page_step_progress(index: usize, total: usize) -> f64 {
    if total == 0 {
        return 0.0;
    }
    if total == 1 {
        return 1.0;
    }
    index.min(total - 1) as f64 / (total - 1) as f64
}

pub(crate) fn is_finished_at(end_index: usize, page_count: usize, progress: f64) -> bool {
    page_count > 0 && end_index >= page_count - 1 && progress >= 0.99
}

// ---------------------------------------------------------------------------
// 目录身份与路径引用改写（对应 seriesIdentity.ts）
// ---------------------------------------------------------------------------

/// 目录的 `dev:ino` 标识，用于同盘重命名追踪。
#[cfg(unix)]
pub(crate) fn folder_id_for(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(path).ok()?;
    Some(format!("{}:{}", meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
pub(crate) fn folder_id_for(_path: &Path) -> Option<String> {
    None
}

/// 卷在系列目录内的 POSIX 相对路径；卷位于系列目录外时返回 `None`。
pub(crate) fn relative_volume_path(series_path: &str, volume_path: &str) -> Option<String> {
    let series = resolve_path(series_path);
    let volume = resolve_path(volume_path);
    let rel = volume.strip_prefix(&series).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect();
    Some(parts.join("/"))
}

/// 将页引用或封面引用从 `old_series_path` 改写到 `new_series_path`。
/// 支持纯图片路径、`pdf:` / `epub:` 页引用与 `epubcover:` 封面引用。
pub(crate) fn rewrite_page_ref(
    page_ref: &str,
    old_series_path: &str,
    new_series_path: &str,
) -> String {
    if let Some(plain) = replace_path_prefix(page_ref, old_series_path, new_series_path) {
        return plain;
    }

    for prefix in DOC_PAGE_PREFIXES {
        if let Some(body) = page_ref.strip_prefix(prefix) {
            let Some(hash) = body.rfind('#') else {
                return page_ref.to_string();
            };
            return rewrite_encoded_path(
                &body[..hash],
                prefix,
                &body[hash..],
                old_series_path,
                new_series_path,
            )
            .unwrap_or_else(|| page_ref.to_string());
        }
    }

    if let Some(encoded) = page_ref.strip_prefix(EPUB_COVER_PREFIX) {
        return rewrite_encoded_path(
            encoded,
            EPUB_COVER_PREFIX,
            "",
            old_series_path,
            new_series_path,
        )
        .unwrap_or_else(|| page_ref.to_string());
    }

    page_ref.to_string()
}

fn rewrite_encoded_path(
    encoded: &str,
    prefix: &str,
    suffix: &str,
    old_series_path: &str,
    new_series_path: &str,
) -> Option<String> {
    let decoded = decode_uri_component(encoded)?;
    let replaced = replace_path_prefix(&decoded, old_series_path, new_series_path)?;
    Some(format!(
        "{prefix}{}{suffix}",
        encode_uri_component(&replaced)
    ))
}

fn replace_path_prefix(path: &str, old_series_path: &str, new_series_path: &str) -> Option<String> {
    let old_root = root_without_trailing_slash(old_series_path);
    let new_root = root_without_trailing_slash(new_series_path);
    if !is_inside(path, old_root) {
        return None;
    }
    Some(format!("{new_root}{}", &path[old_root.len()..]))
}

fn root_without_trailing_slash(path: &str) -> &str {
    let mut root = path;
    while root.len() > 1 && root.ends_with('/') {
        root = &root[..root.len() - 1];
    }
    root
}

fn join_relative_path(base: &str, rel: &str) -> String {
    let base_trimmed = root_without_trailing_slash(base);
    if rel.is_empty() {
        return base_trimmed.to_string();
    }
    if base_trimmed == "/" {
        format!("/{rel}")
    } else {
        format!("{base_trimmed}/{rel}")
    }
}

fn effective_series_path(scanned: &ScannedComic) -> String {
    let sp = scanned.series_path.to_string_lossy();
    if sp.is_empty() {
        posix_dirname(&scanned.folder_path.to_string_lossy()).to_string()
    } else {
        sp.into_owned()
    }
}

fn resolve_path_str(path: &str) -> String {
    resolve_path(path).to_string_lossy().into_owned()
}

fn posix_dirname(path: &str) -> &str {
    if path.is_empty() {
        return ".";
    }
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(0) => "/",
        Some(1) if path.starts_with("//") => "//",
        Some(end) => &trimmed[..end],
        None if path.starts_with('/') => "/",
        None => ".",
    }
}

fn posix_basename(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(slash) => &trimmed[slash + 1..],
        None => trimmed,
    }
}

fn is_inside(path: &str, directory: &str) -> bool {
    if path == directory {
        return true;
    }
    if directory.ends_with('/') {
        path.starts_with(directory)
    } else {
        path.starts_with(directory) && path.as_bytes().get(directory.len()) == Some(&b'/')
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::schema::create_schema;
    use crate::library::snapshot::get_snapshot;
    use crate::scanner::document::{epub_cover_ref, epub_page_ref, pdf_page_ref};
    use crate::scanner::metadata::VolumeMetadata;
    use std::fs;
    use tempfile::TempDir;

    fn open_memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        create_schema(&conn).unwrap();
        conn
    }

    fn make_scanned_images(
        folder: &Path,
        series: &Path,
        pages: &[&str],
        metadata: VolumeMetadata,
    ) -> ScannedComic {
        let image_paths: Vec<PathBuf> = pages.iter().map(|name| folder.join(name)).collect();
        let cover_path = image_paths
            .first()
            .map(|p| p.to_string_lossy().into_owned());
        ScannedComic {
            folder_path: folder.to_path_buf(),
            series_path: series.to_path_buf(),
            title: folder.file_name().unwrap().to_string_lossy().into_owned(),
            page_count: image_paths.len(),
            image_paths,
            kind: "images".to_string(),
            epub_mode: None,
            cover_path,
            issue: None,
            metadata,
            comic_title: None,
            comic_series: None,
            comic_number: None,
            comic_count: None,
            comic_volume: None,
        }
    }

    #[test]
    fn series_identity_helpers_match_electron() {
        let dir = TempDir::new().unwrap();
        let fid = folder_id_for(dir.path()).expect("existing folder has dev:ino");
        assert!(fid.contains(':'));
        assert!(folder_id_for(Path::new("/definitely/not/a/real/path")).is_none());

        assert_eq!(
            relative_volume_path("/r/Series", "/r/Series/Vol 1").as_deref(),
            Some("Vol 1")
        );
        assert_eq!(
            relative_volume_path("/r/Series/", "/r/Series/Vol 1/").as_deref(),
            Some("Vol 1")
        );
        assert_eq!(
            relative_volume_path("/r/Series", "/r/Series").as_deref(),
            Some("")
        );
        assert_eq!(relative_volume_path("/r/Series", "/r/Series2/Vol 1"), None);
        assert_eq!(relative_volume_path("/r/Series", "/r"), None);

        assert_eq!(
            rewrite_page_ref("/old/A/1.webp", "/old/A", "/new/A"),
            "/new/A/1.webp"
        );
        assert_eq!(rewrite_page_ref("/old/A", "/old/A", "/new/A"), "/new/A");
        assert_eq!(
            rewrite_page_ref("/old/AB/1.webp", "/old/A", "/new/A"),
            "/old/AB/1.webp"
        );

        let old_pdf = pdf_page_ref("/old/A/a.pdf", 2);
        assert_eq!(
            rewrite_page_ref(&old_pdf, "/old/A", "/new/A"),
            pdf_page_ref("/new/A/a.pdf", 2)
        );
        let old_epub = epub_page_ref("/old/A/第一卷 #1/a.epub", 7);
        assert_eq!(
            rewrite_page_ref(&old_epub, "/old/A", "/new/A"),
            epub_page_ref("/new/A/第一卷 #1/a.epub", 7)
        );
        let old_cover = epub_cover_ref("/old/A/a.epub");
        assert_eq!(
            rewrite_page_ref(&old_cover, "/old/A", "/new/A"),
            epub_cover_ref("/new/A/a.epub")
        );
        assert_eq!(
            rewrite_page_ref("pdf:%E0%A4%A#1", "/old/A", "/new/A"),
            "pdf:%E0%A4%A#1"
        );
    }

    #[test]
    fn partial_remap_moves_omitted_volumes_and_hidden_pages_then_adopts_on_rescan() {
        let root = TempDir::new().unwrap();
        let old_series = root.path().join("old/Series");
        let old_vol1 = old_series.join("Vol 1");
        let old_vol2 = old_series.join("Vol 2");
        fs::create_dir_all(&old_vol1).unwrap();
        fs::create_dir_all(&old_vol2).unwrap();
        fs::write(old_vol1.join("1.webp"), b"x").unwrap();
        fs::write(old_vol2.join("1.webp"), b"x").unwrap();
        fs::write(old_vol2.join("2.webp"), b"x").unwrap();

        let mut conn = open_memory_db();
        apply_scan(
            &mut conn,
            &[
                make_scanned_images(&old_vol1, &old_series, &["1.webp"], Default::default()),
                make_scanned_images(
                    &old_vol2,
                    &old_series,
                    &["1.webp", "2.webp"],
                    Default::default(),
                ),
            ],
            &[root.path().to_path_buf()],
        )
        .unwrap();

        let old_vol2_str = old_vol2.to_string_lossy().into_owned();
        let old_hidden_ref = old_vol2.join("2.webp").to_string_lossy().into_owned();
        conn.execute(
            "UPDATE comics SET last_page_index = 1, progress = 0.7 WHERE folder_path = ?1",
            [&old_vol2_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks(volume_path, page_index, created_at)
             VALUES (?1, 1, '2026-12-01T00:00:00.000Z')",
            [&old_vol2_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
             VALUES (?1, ?2, '2026-12-01T01:00:00.000Z')",
            params![&old_vol2_str, &old_hidden_ref],
        )
        .unwrap();

        let new_parent = root.path().join("new");
        fs::create_dir_all(&new_parent).unwrap();
        let new_series = new_parent.join("Series");
        fs::rename(&old_series, &new_series).unwrap();
        let new_vol1 = new_series.join("Vol 1");
        let new_vol2 = new_series.join("Vol 2");

        // 只传入 Vol 1：未出现的 Vol 2 必须迁至新预期路径并标记缺失
        remap_series_paths(
            &mut conn,
            &old_series,
            &new_series,
            &[make_scanned_images(
                &new_vol1,
                &new_series,
                &["1.webp"],
                Default::default(),
            )],
        )
        .unwrap();

        let new_vol2_str = new_vol2.to_string_lossy().into_owned();
        let snap = get_snapshot(&conn).unwrap();
        let moved_vol2 = snap
            .comics
            .iter()
            .find(|c| c.folder_path == new_vol2_str)
            .expect("omitted volume moved to expected path");
        assert!(moved_vol2.is_missing);
        // Plan 3 snapshot 折算隐藏页可见值：隐藏页被过滤后 last_page_index 从 1 变为 0。
        assert_eq!(moved_vol2.last_page_index, 0);
        assert!((moved_vol2.progress - 0.7).abs() < f64::EPSILON);

        let moved_hidden: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT page_ref FROM hidden_pages WHERE volume_path = ?1")
                .unwrap();
            stmt.query_map([&new_vol2_str], |row| row.get(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(
            moved_hidden,
            vec![new_vol2.join("2.webp").to_string_lossy().into_owned()]
        );

        // 下一次扫描发现 Vol 2 后自动接管并清除缺失状态
        apply_scan(
            &mut conn,
            &[make_scanned_images(
                &new_vol2,
                &new_series,
                &["1.webp", "2.webp"],
                Default::default(),
            )],
            &[root.path().to_path_buf()],
        )
        .unwrap();
        let adopted = get_snapshot(&conn)
            .unwrap()
            .comics
            .into_iter()
            .find(|c| c.folder_path == new_vol2_str)
            .unwrap();
        assert!(!adopted.is_missing);
        // 隐藏页仍在；快照折算可见值后 last_page_index 为 0。
        assert_eq!(adopted.last_page_index, 0);
        assert!((adopted.progress - 0.7).abs() < f64::EPSILON);
    }

    #[test]
    fn apply_scan_prunes_orphan_hidden_pages_and_recomputes_visibility() {
        let root = TempDir::new().unwrap();
        let series = root.path().join("Series");
        let vol = series.join("Vol 1");
        fs::create_dir_all(&vol).unwrap();

        let mut conn = open_memory_db();
        apply_scan(
            &mut conn,
            &[make_scanned_images(
                &vol,
                &series,
                &["1.webp", "2.webp", "3.webp"],
                Default::default(),
            )],
            &[root.path().to_path_buf()],
        )
        .unwrap();

        let vol_str = vol.to_string_lossy().into_owned();
        let hidden_ref = vol.join("2.webp").to_string_lossy().into_owned();
        conn.execute(
            "UPDATE comics SET last_page_index = 2, progress = 1.0, is_finished = 1 WHERE folder_path = ?1",
            [&vol_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
             VALUES (?1, ?2, '2026-12-01T00:00:00.000Z')",
            params![&vol_str, &hidden_ref],
        )
        .unwrap();

        // 删除被隐藏的 2.webp 后重扫：失效隐藏行被清理且可见进度按剩余两页重算
        apply_scan(
            &mut conn,
            &[make_scanned_images(
                &vol,
                &series,
                &["1.webp", "3.webp"],
                Default::default(),
            )],
            &[root.path().to_path_buf()],
        )
        .unwrap();

        let remaining_hidden: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = ?1",
                [&vol_str],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_hidden, 0);

        let (last_page_index, progress, is_finished): (i64, f64, i64) = conn
            .query_row(
                "SELECT last_page_index, progress, is_finished FROM comics WHERE folder_path = ?1",
                [&vol_str],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(last_page_index, 1);
        assert!((progress - 1.0).abs() < f64::EPSILON);
        assert_eq!(is_finished, 1);
    }

    #[test]
    fn apply_scan_appends_new_volumes_without_resorting_custom_order_and_aggregates_over_30_tags() {
        let root = TempDir::new().unwrap();
        let series = root.path().join("Series 2016");
        let vol1 = series.join("Vol 1");
        let vol2 = series.join("Vol 2");
        let vol3 = series.join("Vol 3");
        let vol10 = series.join("Vol 10");

        let tags_a: Vec<String> = (0..16).map(|i| format!("Tag A{i}")).collect();
        let tags_b: Vec<String> = (0..16).map(|i| format!("Tag B{i}")).collect();

        let mut conn = open_memory_db();
        apply_scan(
            &mut conn,
            &[
                make_scanned_images(
                    &vol1,
                    &series,
                    &["1.webp", "2.webp"],
                    VolumeMetadata {
                        year: None,
                        author: String::new(),
                        tags: tags_a,
                    },
                ),
                make_scanned_images(
                    &vol2,
                    &series,
                    &["1.webp"],
                    VolumeMetadata {
                        year: None,
                        author: String::new(),
                        tags: tags_b,
                    },
                ),
            ],
            &[root.path().to_path_buf()],
        )
        .unwrap();

        // 系列名兜底年份 2016，且系列自动标签汇总不受单卷 30 上限限制
        let snap1 = get_snapshot(&conn).unwrap();
        assert_eq!(snap1.series[0].meta.year, Some(2016));
        assert_eq!(snap1.series[0].meta.tags.len(), 32);

        // 自定义顺序：Vol 2 在 Vol 1 前，并给 Vol 1 设置自定义封面 2.webp
        conn.execute(
            "UPDATE comics SET sort_order = 0 WHERE folder_path = ?1",
            [vol2.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute(
            "UPDATE comics SET sort_order = 1, cover_path = ?1 WHERE folder_path = ?2",
            params![
                vol1.join("2.webp").to_string_lossy().as_ref(),
                vol1.to_string_lossy().as_ref()
            ],
        )
        .unwrap();

        // 追加 Vol 10 与 Vol 3，同时删除 Vol 1 的 2.webp（自定义封面应回退 1.webp）
        apply_scan(
            &mut conn,
            &[
                make_scanned_images(&vol1, &series, &["1.webp"], Default::default()),
                make_scanned_images(&vol10, &series, &["1.webp"], Default::default()),
                make_scanned_images(&vol3, &series, &["1.webp"], Default::default()),
            ],
            &[root.path().to_path_buf()],
        )
        .unwrap();

        let snap2 = get_snapshot(&conn).unwrap();
        let titles: Vec<&str> = snap2.series[0]
            .volumes
            .iter()
            .map(|v| v.title.as_str())
            .collect();
        assert_eq!(titles, vec!["Vol 2", "Vol 1", "Vol 3", "Vol 10"]);
        let v1 = snap2.series[0]
            .volumes
            .iter()
            .find(|v| v.title == "Vol 1")
            .unwrap();
        assert_eq!(
            v1.cover_path.as_deref(),
            Some(vol1.join("1.webp").to_string_lossy().as_ref())
        );
    }

    #[test]
    fn apply_scan_only_marks_missing_under_affected_directories() {
        let root = TempDir::new().unwrap();
        let root_a = root.path().join("A");
        let root_b = root.path().join("B");
        let vol_a = root_a.join("SeriesA/Vol 1");
        let vol_b = root_b.join("SeriesB/Vol 1");

        let mut conn = open_memory_db();
        apply_scan(
            &mut conn,
            &[
                make_scanned_images(
                    &vol_a,
                    &root_a.join("SeriesA"),
                    &["1.webp"],
                    Default::default(),
                ),
                make_scanned_images(
                    &vol_b,
                    &root_b.join("SeriesB"),
                    &["1.webp"],
                    Default::default(),
                ),
            ],
            &[root_a.clone(), root_b.clone()],
        )
        .unwrap();

        // 两个目录盘上都不存在，但仅传 root_a 作为 affected_directories：
        // 只有 root_a 下的卷被标缺失，root_b 下的卷保持原状
        apply_scan(&mut conn, &[], std::slice::from_ref(&root_a)).unwrap();

        let snap = get_snapshot(&conn).unwrap();
        let comic_a = snap
            .comics
            .iter()
            .find(|c| c.folder_path == vol_a.to_string_lossy())
            .unwrap();
        let comic_b = snap
            .comics
            .iter()
            .find(|c| c.folder_path == vol_b.to_string_lossy())
            .unwrap();
        assert!(comic_a.is_missing);
        assert!(!comic_b.is_missing);
    }

    #[test]
    fn apply_scan_rolls_back_atomically_on_sql_error() {
        let root = TempDir::new().unwrap();
        let series = root.path().join("Series");
        let vol = series.join("Vol 1");

        let mut conn = open_memory_db();
        // 插入一个在写入 comic_pages 时强制中止的触发器，验证整个事务原子回滚
        conn.execute_batch(
            "CREATE TRIGGER fail_comic_pages
             BEFORE INSERT ON comic_pages
             BEGIN
               SELECT RAISE(ABORT, 'injected failure');
             END;",
        )
        .unwrap();

        let err = apply_scan(
            &mut conn,
            &[make_scanned_images(
                &vol,
                &series,
                &["1.webp"],
                Default::default(),
            )],
            &[root.path().to_path_buf()],
        )
        .expect_err("injected trigger failure must abort transaction");
        assert!(err.to_string().contains("injected failure"));
        assert!(conn.is_autocommit(), "connection must not stay in open tx");

        let series_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM series", [], |row| row.get(0))
            .unwrap();
        let comic_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM comics", [], |row| row.get(0))
            .unwrap();
        assert_eq!(series_count, 0);
        assert_eq!(comic_count, 0);
    }

    #[test]
    fn with_immediate_tx_rolls_back_on_unwind() {
        let mut conn = open_memory_db();
        assert!(conn.is_autocommit());

        let unwind = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = with_immediate_tx::<()>(&mut conn, |tx| {
                tx.execute(
                    "INSERT INTO watched_folders(path) VALUES (?1)",
                    ["/rolled-back"],
                )?;
                assert!(!tx.is_autocommit());
                panic!("boom inside immediate transaction");
            });
        }));

        assert!(unwind.is_err(), "panic in body should unwind");
        assert!(
            conn.is_autocommit(),
            "connection must return to autocommit after unwind rollback"
        );
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM watched_folders", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0, "uncommitted writes must be rolled back on unwind");
        // 回滚后连接仍可正常开启新事务
        with_immediate_tx(&mut conn, |tx| {
            tx.execute("INSERT INTO watched_folders(path) VALUES (?1)", ["/ok"])?;
            Ok(())
        })
        .unwrap();
        let after_ok: i64 = conn
            .query_row("SELECT COUNT(*) FROM watched_folders", [], |row| row.get(0))
            .unwrap();
        assert_eq!(after_ok, 1);
    }
}
