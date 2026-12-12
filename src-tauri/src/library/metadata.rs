//! 系列/卷元数据、标签与自定义卷顺序。
//!
//! 行为与 `src/main/libraryStore.ts` 的 `getSeriesMetadata` / `updateSeries` /
//! `updateComic` / `reorderVolumes` / `recomputeSeriesAuto` 对齐。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};

use crate::library::error::LibraryError;
use crate::library::scan::{replace_series_tags, with_immediate_tx};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicMetadata {
    pub custom_title: Option<String>,
    pub author: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMetadataDetail {
    pub series_path: String,
    pub custom_title: Option<String>,
    pub author: String,
    pub year: Option<i64>,
    pub status: Option<String>,
    pub tags: Vec<String>,
    pub tags_manual: bool,
    pub auto_year: Option<i64>,
    pub auto_author: String,
    pub auto_tags: Vec<String>,
}

/// `Option<Option<T>>`：字段缺失 → `None`，显式 `null` → `Some(None)`，有值 → `Some(Some(v))`。
fn double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMetadataUpdate {
    #[serde(default, deserialize_with = "double_option")]
    pub custom_title: Option<Option<String>>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub year: Option<Option<i64>>,
    #[serde(default, deserialize_with = "double_option")]
    pub status: Option<Option<String>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub tags_mode: Option<String>,
}

struct SeriesRow {
    series_path: String,
    custom_title: Option<String>,
    author: String,
    year: Option<i64>,
    year_auto: Option<i64>,
    status: Option<String>,
    author_auto: String,
    tags_manual: i64,
}

fn normalize_status(value: Option<&str>) -> Option<String> {
    match value {
        Some("ongoing") => Some("ongoing".to_string()),
        Some("completed") => Some("completed".to_string()),
        _ => None,
    }
}

fn load_series_tags(
    conn: &Connection,
    series_path: &str,
    source: &str,
) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT t.name FROM series_tags st
         JOIN tags t ON t.id = st.tag_id
         WHERE st.series_path = ?1 AND st.source = ?2
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = statement.query_map(params![series_path, source], |row| row.get::<_, String>(0))?;
    Ok(rows.filter_map(Result::ok).collect())
}

pub fn get_series_metadata(
    conn: &Connection,
    series_path: &str,
) -> Result<Option<SeriesMetadataDetail>, LibraryError> {
    let row = conn
        .query_row(
            "SELECT series_path, custom_title, author, year, year_auto, status,
                    author_auto, tags_manual
             FROM series WHERE series_path = ?1",
            params![series_path],
            |row| {
                Ok(SeriesRow {
                    series_path: row.get(0)?,
                    custom_title: row.get(1)?,
                    author: row.get(2)?,
                    year: row.get(3)?,
                    year_auto: row.get(4)?,
                    status: row.get(5)?,
                    author_auto: row.get(6)?,
                    tags_manual: row.get(7)?,
                })
            },
        )
        .optional()?;

    let Some(row) = row else { return Ok(None) };
    let tags_manual = row.tags_manual == 1;
    Ok(Some(SeriesMetadataDetail {
        series_path: row.series_path.clone(),
        custom_title: row.custom_title,
        author: row.author,
        year: row.year,
        status: normalize_status(row.status.as_deref()),
        tags: if tags_manual {
            load_series_tags(conn, &row.series_path, "manual")?
        } else {
            Vec::new()
        },
        tags_manual,
        auto_year: row.year_auto,
        auto_author: row.author_auto,
        auto_tags: load_series_tags(conn, &row.series_path, "auto")?,
    }))
}

pub fn update_series(
    conn: &mut Connection,
    series_path: &str,
    update: &SeriesMetadataUpdate,
) -> Result<(), LibraryError> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM series WHERE series_path = ?1",
            params![series_path],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(());
    }

    with_immediate_tx(conn, |conn| {
        if let Some(custom_title) = &update.custom_title {
            let cleaned = custom_title
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            conn.execute(
                "UPDATE series SET custom_title = ?1 WHERE series_path = ?2",
                params![cleaned, series_path],
            )?;
        }
        if let Some(author) = &update.author {
            conn.execute(
                "UPDATE series SET author = ?1 WHERE series_path = ?2",
                params![author.trim(), series_path],
            )?;
        }
        if let Some(year) = update.year {
            match year {
                None => {
                    conn.execute(
                        "UPDATE series SET year = NULL WHERE series_path = ?1",
                        params![series_path],
                    )?;
                }
                Some(value) if (1900..=2100).contains(&value) => {
                    conn.execute(
                        "UPDATE series SET year = ?1 WHERE series_path = ?2",
                        params![value, series_path],
                    )?;
                }
                Some(_) => {}
            }
        }
        if let Some(status) = &update.status {
            match status.as_deref() {
                None => {
                    conn.execute(
                        "UPDATE series SET status = NULL WHERE series_path = ?1",
                        params![series_path],
                    )?;
                }
                Some("ongoing") | Some("completed") => {
                    conn.execute(
                        "UPDATE series SET status = ?1 WHERE series_path = ?2",
                        params![status.as_deref(), series_path],
                    )?;
                }
                Some(_) => {}
            }
        }
        match update.tags_mode.as_deref() {
            Some("auto") => {
                conn.execute(
                    "UPDATE series SET tags_manual = 0 WHERE series_path = ?1",
                    params![series_path],
                )?;
                conn.execute(
                    "DELETE FROM series_tags WHERE series_path = ?1 AND source = 'manual'",
                    params![series_path],
                )?;
            }
            Some("manual") => {
                conn.execute(
                    "UPDATE series SET tags_manual = 1 WHERE series_path = ?1",
                    params![series_path],
                )?;
                replace_series_tags(
                    conn,
                    series_path,
                    "manual",
                    update.tags.as_deref().unwrap_or(&[]),
                )?;
            }
            _ => {
                if let Some(tags) = &update.tags {
                    replace_series_tags(conn, series_path, "manual", tags)?;
                }
            }
        }
        Ok(())
    })
}

pub fn update_comic(
    conn: &Connection,
    folder_path: &str,
    metadata: &ComicMetadata,
) -> rusqlite::Result<()> {
    let custom_title = metadata
        .custom_title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    conn.execute(
        "UPDATE comics SET custom_title = ?1, author = ?2 WHERE folder_path = ?3",
        params![custom_title, metadata.author.trim(), folder_path],
    )?;
    Ok(())
}

pub fn reorder_volumes(
    conn: &mut Connection,
    series_path: &str,
    volume_paths: &[String],
) -> Result<bool, LibraryError> {
    if volume_paths.is_empty() {
        return Ok(false);
    }
    let mut current_statement =
        conn.prepare("SELECT folder_path FROM comics WHERE series_path = ?1")?;
    let current: Vec<String> = current_statement
        .query_map(params![series_path], |row| row.get(0))?
        .filter_map(Result::ok)
        .collect();
    drop(current_statement);
    if current.len() != volume_paths.len() {
        return Ok(false);
    }
    let unique: std::collections::HashSet<&String> = volume_paths.iter().collect();
    if unique.len() != volume_paths.len() {
        return Ok(false);
    }
    let current_set: std::collections::HashSet<&String> = current.iter().collect();
    if volume_paths.iter().any(|path| !current_set.contains(path)) {
        return Ok(false);
    }

    with_immediate_tx(conn, |conn| {
        let mut update = conn.prepare(
            "UPDATE comics SET sort_order = ?1 WHERE folder_path = ?2 AND series_path = ?3",
        )?;
        for (index, path) in volume_paths.iter().enumerate() {
            update.execute(params![index as i64, path, series_path])?;
        }
        Ok(true)
    })
}
