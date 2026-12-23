//! 平铺多选的批量操作：标记已读/未读、批量加/减标签、隐藏/恢复整卷。

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::error::LibraryError;
use super::scan::{replace_series_tags, with_immediate_tx};
use crate::clock::now_iso;
use crate::scanner::normalize_volume_metadata;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchTagReport {
    pub matched_volumes: usize,
    pub affected_series: usize,
}

fn normalize_tag(raw: &str) -> Option<String> {
    normalize_volume_metadata(None, None, std::slice::from_ref(&raw.to_string()))
        .tags
        .into_iter()
        .next()
}

fn load_effective_series_tags(
    conn: &Connection,
    series_path: &str,
) -> rusqlite::Result<Vec<String>> {
    let tags_manual: Option<i64> = conn
        .query_row(
            "SELECT tags_manual FROM series WHERE series_path = ?1",
            params![series_path],
            |row| row.get(0),
        )
        .optional()?;
    let source = if tags_manual == Some(1) {
        "manual"
    } else {
        "auto"
    };
    let mut statement = conn.prepare(
        "SELECT t.name FROM series_tags st
         JOIN tags t ON t.id = st.tag_id
         WHERE st.series_path = ?1 AND st.source = ?2
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = statement.query_map(params![series_path, source], |row| row.get::<_, String>(0))?;
    rows.collect()
}

fn selected_series(
    conn: &Connection,
    volume_paths: &[String],
) -> rusqlite::Result<(usize, Vec<String>)> {
    let mut statement = conn.prepare("SELECT 1 FROM comics WHERE folder_path = ?1")?;
    let mut series_seen = HashSet::new();
    let mut series = Vec::new();
    let mut matched = 0usize;
    for path in volume_paths {
        if statement
            .query_row(params![path], |_| Ok(()))
            .optional()?
            .is_some()
        {
            matched += 1;
            let series_path: Option<String> = conn
                .query_row(
                    "SELECT series_path FROM comics WHERE folder_path = ?1",
                    params![path],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(series_path) = series_path
                && series_seen.insert(series_path.clone())
            {
                series.push(series_path);
            }
        }
    }
    Ok((matched, series))
}

/// 给选中卷所属系列增加标签：保留该系列当前有效标签后切换为手动标签。
pub fn batch_add_tags(
    conn: &mut Connection,
    volume_paths: &[String],
    add_tags: &[String],
) -> Result<BatchTagReport, LibraryError> {
    let additions: Vec<String> = add_tags
        .iter()
        .filter_map(|tag| normalize_tag(tag))
        .collect();
    if volume_paths.is_empty() || additions.is_empty() {
        return Ok(BatchTagReport {
            matched_volumes: 0,
            affected_series: 0,
        });
    }
    with_immediate_tx(conn, |conn| {
        let (matched_volumes, series_list) = selected_series(conn, volume_paths)?;
        let addition_keys: HashSet<String> =
            additions.iter().map(|tag| tag.to_lowercase()).collect();
        let mut affected_series = 0usize;
        for series_path in series_list {
            let existing = load_effective_series_tags(conn, &series_path)?;
            let existing_keys: HashSet<String> =
                existing.iter().map(|tag| tag.to_lowercase()).collect();
            let has_new = addition_keys.iter().any(|key| !existing_keys.contains(key));
            let tags_manual: Option<i64> = conn
                .query_row(
                    "SELECT tags_manual FROM series WHERE series_path = ?1",
                    params![series_path],
                    |row| row.get(0),
                )
                .optional()?;
            if !has_new && tags_manual == Some(1) {
                continue;
            }
            let mut next = existing;
            let mut seen: HashSet<String> = next.iter().map(|tag| tag.to_lowercase()).collect();
            for tag in &additions {
                if seen.insert(tag.to_lowercase()) {
                    next.push(tag.clone());
                }
            }
            conn.execute(
                "UPDATE series SET tags_manual = 1 WHERE series_path = ?1",
                params![series_path],
            )?;
            replace_series_tags(conn, &series_path, "manual", &next)?;
            affected_series += 1;
        }
        Ok(BatchTagReport {
            matched_volumes,
            affected_series,
        })
    })
}

/// 从选中卷所属系列的有效标签中移除标签；若系列原先是自动标签，则固定为剩余的手动列表。
pub fn batch_remove_tags(
    conn: &mut Connection,
    volume_paths: &[String],
    remove_tags: &[String],
) -> Result<BatchTagReport, LibraryError> {
    let removals: HashSet<String> = remove_tags
        .iter()
        .filter_map(|tag| normalize_tag(tag))
        .map(|tag| tag.to_lowercase())
        .collect();
    if volume_paths.is_empty() || removals.is_empty() {
        return Ok(BatchTagReport {
            matched_volumes: 0,
            affected_series: 0,
        });
    }
    with_immediate_tx(conn, |conn| {
        let (matched_volumes, series_list) = selected_series(conn, volume_paths)?;
        let mut affected_series = 0usize;
        for series_path in series_list {
            let existing = load_effective_series_tags(conn, &series_path)?;
            let next: Vec<String> = existing
                .iter()
                .filter(|tag| !removals.contains(&tag.to_lowercase()))
                .cloned()
                .collect();
            if next.len() == existing.len() {
                continue;
            }
            conn.execute(
                "UPDATE series SET tags_manual = 1 WHERE series_path = ?1",
                params![series_path],
            )?;
            replace_series_tags(conn, &series_path, "manual", &next)?;
            affected_series += 1;
        }
        Ok(BatchTagReport {
            matched_volumes,
            affected_series,
        })
    })
}

/// 批量标记已读或未读。已读保留当前 locator，未读清除 locator。
pub fn batch_set_read(
    conn: &mut Connection,
    volume_paths: &[String],
    read: bool,
) -> Result<usize, LibraryError> {
    with_immediate_tx(conn, |conn| {
        let mut updated = 0usize;
        let now = now_iso();
        for path in volume_paths {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM comics WHERE folder_path = ?1",
                    params![path],
                    |row| row.get(0),
                )
                .optional()?;
            if existing.is_none() {
                continue;
            }
            if read {
                conn.execute(
                    "UPDATE comics
                     SET progress = 1, is_finished = 1,
                         last_page_index = CASE WHEN page_count > 0 THEN page_count - 1 ELSE 0 END,
                         last_read_at = ?1
                     WHERE folder_path = ?2",
                    params![now, path],
                )?;
            } else {
                conn.execute(
                    "UPDATE comics
                     SET progress = 0, is_finished = 0, last_page_index = 0,
                         last_read_at = NULL, locator = NULL
                     WHERE folder_path = ?1",
                    params![path],
                )?;
            }
            updated += 1;
        }
        Ok(updated)
    })
}

/// 批量隐藏或恢复整卷。
pub fn batch_set_hidden(
    conn: &mut Connection,
    volume_paths: &[String],
    hidden: bool,
) -> Result<usize, LibraryError> {
    with_immediate_tx(conn, |conn| {
        let mut updated = 0usize;
        let now = now_iso();
        for path in volume_paths {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM comics WHERE folder_path = ?1",
                    params![path],
                    |row| row.get(0),
                )
                .optional()?;
            if existing.is_none() {
                continue;
            }
            if hidden {
                conn.execute(
                    "UPDATE comics SET hidden_at = ?1 WHERE folder_path = ?2",
                    params![now, path],
                )?;
            } else {
                conn.execute(
                    "UPDATE comics SET hidden_at = NULL WHERE folder_path = ?1",
                    params![path],
                )?;
            }
            updated += 1;
        }
        Ok(updated)
    })
}
