//! 丢失卷重联、删除与自定义封面。

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::clock::now_iso;
use crate::library::error::LibraryError;
use crate::library::hidden::{load_hidden_pages, load_page_refs};
use crate::library::scan::{
    folder_id_for, recompute_series_auto, relative_volume_path, remap_series_paths,
    with_immediate_tx,
};
use crate::scanner::ScannedComic;

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum RelinkResult {
    Ok(RelinkOk),
    Err(RelinkErr),
}

#[derive(Debug, Clone, Serialize)]
pub struct RelinkOk {
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RelinkErr {
    pub ok: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum SeriesRelinkResult {
    Ok(SeriesRelinkOk),
    Err(RelinkErr),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesRelinkOk {
    pub ok: bool,
    pub moved_volumes: usize,
}

fn ok() -> RelinkResult {
    RelinkResult::Ok(RelinkOk { ok: true })
}

fn err(reason: &str) -> RelinkResult {
    RelinkResult::Err(RelinkErr {
        ok: false,
        reason: reason.to_string(),
    })
}

fn series_ok(moved_volumes: usize) -> SeriesRelinkResult {
    SeriesRelinkResult::Ok(SeriesRelinkOk {
        ok: true,
        moved_volumes,
    })
}

fn series_err(reason: &str) -> SeriesRelinkResult {
    SeriesRelinkResult::Err(RelinkErr {
        ok: false,
        reason: reason.to_string(),
    })
}

struct OldComic {
    last_page_index: i64,
    progress: f64,
    is_finished: i64,
    locator: Option<String>,
    cover_path: Option<String>,
}

fn load_comic(conn: &Connection, path: &str) -> rusqlite::Result<Option<OldComic>> {
    conn.query_row(
        "SELECT last_page_index, progress, is_finished, locator, cover_path
         FROM comics WHERE folder_path = ?1",
        params![path],
        |row| {
            Ok(OldComic {
                last_page_index: row.get(0)?,
                progress: row.get(1)?,
                is_finished: row.get(2)?,
                locator: row.get(3)?,
                cover_path: row.get(4)?,
            })
        },
    )
    .optional()
}

pub fn relink_comic(conn: &mut Connection, old_path: &str, scanned: &ScannedComic) -> RelinkResult {
    let row = match load_comic(conn, old_path) {
        Ok(Some(row)) => row,
        _ => return err("not-found"),
    };
    let is_missing: Option<i64> = conn
        .query_row(
            "SELECT is_missing FROM comics WHERE folder_path = ?1",
            params![old_path],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if is_missing != Some(1) {
        return err("not-missing");
    }
    if scanned.page_count == 0 {
        return err("no-images");
    }
    let duplicate: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM comics WHERE folder_path = ?1 AND folder_path <> ?2",
            params![scanned.folder_path.to_string_lossy(), old_path],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if duplicate.is_some() {
        return err("duplicate");
    }

    let page_count = scanned.page_count as i64;
    let last_page_index = row.last_page_index.clamp(0, (page_count - 1).max(0));
    let reader_volume = scanned.kind == "epub" && scanned.epub_mode.as_deref() != Some("images");
    let progress = if reader_volume {
        row.progress.clamp(0.0, 1.0)
    } else if row.is_finished == 1 {
        1.0
    } else {
        crate::library::scan::page_step_progress(
            last_page_index.max(0) as usize,
            page_count.max(1) as usize,
        )
    };
    let locator = if reader_volume {
        row.locator.clone()
    } else {
        None
    };

    let (old_hidden, hidden_at) = load_hidden_pages(conn, old_path);
    let old_pages = load_page_refs(conn, old_path);
    let new_folder = scanned.folder_path.to_string_lossy().into_owned();
    let old_cover_name = row
        .cover_path
        .as_deref()
        .filter(|_| scanned.kind == "images")
        .and_then(|cover| Path::new(cover).file_name())
        .and_then(|name| name.to_str());
    let new_cover = old_cover_name
        .and_then(|name| {
            scanned
                .image_paths
                .iter()
                .find(|path| {
                    Path::new(path).file_name().and_then(|value| value.to_str()) == Some(name)
                })
                .map(|path| path.to_string_lossy().into_owned())
        })
        .or_else(|| {
            scanned.cover_path.clone().or_else(|| {
                scanned
                    .image_paths
                    .first()
                    .map(|path| path.to_string_lossy().into_owned())
            })
        });

    let result = with_immediate_tx(conn, |conn| {
        conn.execute(
            "DELETE FROM hidden_pages WHERE volume_path = ?1",
            params![old_path],
        )?;
        conn.execute(
            "DELETE FROM comic_pages WHERE folder_path = ?1",
            params![old_path],
        )?;
        conn.execute(
            "UPDATE comics SET folder_path = ?1, title = ?2, cover_path = ?3, page_count = ?4,
                    last_page_index = ?5, progress = ?6, locator = ?7, is_missing = 0,
                    kind = ?8, epub_mode = ?9, issue = ?10
             WHERE folder_path = ?11",
            params![
                new_folder,
                scanned.title,
                new_cover,
                page_count,
                last_page_index,
                progress,
                locator,
                scanned.kind,
                scanned.epub_mode,
                scanned.issue,
                old_path
            ],
        )?;
        for (index, path) in scanned.image_paths.iter().enumerate() {
            let path = path.to_string_lossy();
            conn.execute(
                "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
                params![new_folder, index as i64, path.as_ref()],
            )?;
        }
        for (index, old_ref) in old_pages.iter().enumerate() {
            if !old_hidden.contains(old_ref) {
                continue;
            }
            if let Some(new_ref) = scanned.image_paths.get(index) {
                let new_ref = new_ref.to_string_lossy();
                conn.execute(
                    "INSERT OR IGNORE INTO hidden_pages(volume_path, page_ref, hidden_at)
                     VALUES (?1, ?2, ?3)",
                    params![
                        new_folder,
                        new_ref.as_ref(),
                        hidden_at.get(old_ref).cloned().unwrap_or_else(now_iso)
                    ],
                )?;
            }
        }
        if !old_hidden.is_empty() {
            crate::library::scan::prune_hidden_pages_for_volume(conn, &new_folder)?;
            crate::library::hidden::recompute_visibility(conn, &new_folder, None)?;
        }
        let first_page = scanned
            .image_paths
            .first()
            .map(|path| path.to_string_lossy().into_owned());
        conn.execute(
            "UPDATE comics SET cover_path = ?1 WHERE folder_path = ?2 AND cover_path IS NULL",
            params![first_page, new_folder],
        )?;
        Ok(())
    });

    match result {
        Ok(()) => ok(),
        Err(_) => err("not-found"),
    }
}

pub fn relink_series(
    conn: &mut Connection,
    old_path: &str,
    scanned: &[ScannedComic],
) -> SeriesRelinkResult {
    let old_exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM series WHERE series_path = ?1",
            params![old_path],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if old_exists.is_none() {
        return series_err("not-found");
    }
    let old_comics: Vec<(String, i64)> = {
        let mut statement = conn
            .prepare("SELECT folder_path, is_missing FROM comics WHERE series_path = ?1")
            .expect("prepare old comics");
        statement
            .query_map(params![old_path], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query old comics")
            .filter_map(Result::ok)
            .collect()
    };
    if old_comics.is_empty() {
        return series_err("not-found");
    }
    if old_comics.iter().any(|(_, missing)| *missing != 1) {
        return series_err("missing");
    }
    if scanned.is_empty() {
        return series_err("no-matching-volumes");
    }
    let new_series = scanned[0].series_path.to_string_lossy().into_owned();
    let volumes: Vec<ScannedComic> = scanned
        .iter()
        .filter(|volume| volume.series_path.to_string_lossy() == new_series)
        .cloned()
        .collect();
    if volumes.is_empty() {
        return series_err("no-matching-volumes");
    }
    let target_exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM series WHERE series_path = ?1",
            params![new_series],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if target_exists.is_some() && new_series != old_path {
        return series_err("duplicate");
    }
    let mut matched = 0usize;
    for (old_comic, _) in &old_comics {
        let Some(key) = relative_volume_path(old_path, old_comic) else {
            continue;
        };
        if volumes.iter().any(|volume| {
            relative_volume_path(&new_series, &volume.folder_path.to_string_lossy())
                == Some(key.clone())
        }) {
            matched += 1;
        }
    }
    if matched == 0 {
        return series_err("no-matching-volumes");
    }

    if new_series != old_path {
        let renamed = conn.execute(
            "UPDATE series SET series_path = ?1 WHERE series_path = ?2",
            params![new_series, old_path],
        );
        if renamed.is_err() {
            return series_err("duplicate");
        }
    }
    if remap_series_paths(conn, Path::new(old_path), Path::new(&new_series), &volumes).is_err() {
        return series_err("no-matching-volumes");
    }
    let affected = vec![PathBuf::from(&new_series)];
    if crate::library::scan::apply_scan(conn, &volumes, &affected).is_err() {
        return series_err("no-matching-volumes");
    }
    let _ = conn.execute(
        "UPDATE series SET title = ?1, folder_id = COALESCE(?2, folder_id), last_seen_at = ?3
         WHERE series_path = ?4",
        params![
            Path::new(&new_series)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(&new_series),
            folder_id_for(Path::new(&new_series)),
            now_iso(),
            new_series
        ],
    );
    let _ = recompute_series_auto(conn, &new_series);
    series_ok(matched)
}

pub fn set_comic_cover(conn: &Connection, folder_path: &str, page_path: &str) -> bool {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM comic_pages WHERE folder_path = ?1 AND path = ?2",
            params![folder_path, page_path],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if exists.is_none() {
        return false;
    }
    if load_hidden_pages(conn, folder_path).0.contains(page_path) {
        return false;
    }
    conn.execute(
        "UPDATE comics SET cover_path = ?1 WHERE folder_path = ?2",
        params![page_path, folder_path],
    )
    .map(|changes| changes > 0)
    .unwrap_or(false)
}

fn delete_series_if_empty(conn: &Connection, series_path: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM series WHERE series_path = ?1
         AND NOT EXISTS (SELECT 1 FROM comics WHERE series_path = ?1)",
        params![series_path],
    )?;
    Ok(())
}

pub fn remove_comic(conn: &mut Connection, folder_path: &str) -> bool {
    let mut removed = false;
    let _ = with_immediate_tx(conn, |conn| {
        let series_path: Option<String> = conn
            .query_row(
                "SELECT series_path FROM comics WHERE folder_path = ?1 AND is_missing = 1",
                params![folder_path],
                |row| row.get(0),
            )
            .optional()?;
        let Some(series_path) = series_path else {
            return Ok(());
        };
        let changes = conn.execute(
            "DELETE FROM comics WHERE folder_path = ?1 AND is_missing = 1",
            params![folder_path],
        )?;
        removed = changes > 0;
        if removed {
            delete_series_if_empty(conn, &series_path)?;
            recompute_series_auto(conn, &series_path)?;
        }
        Ok(())
    });
    removed
}

pub fn remove_missing_comics(conn: &mut Connection) -> usize {
    let mut removed = 0usize;
    let _ = with_immediate_tx(conn, |conn| {
        let series_paths: Vec<String> = {
            let mut statement =
                conn.prepare("SELECT DISTINCT series_path FROM comics WHERE is_missing = 1")?;
            let rows = statement.query_map([], |row| row.get(0))?;
            rows.filter_map(Result::ok).collect()
        };
        removed = conn.execute("DELETE FROM comics WHERE is_missing = 1", [])?;
        if removed > 0 {
            for series_path in series_paths {
                delete_series_if_empty(conn, &series_path)?;
                recompute_series_auto(conn, &series_path)?;
            }
        }
        Ok(())
    });
    removed
}

/// 供命令层使用：`LibraryError` 版本的重联入口。
pub fn relink_comic_checked(
    conn: &mut Connection,
    old_path: &str,
    scanned: &ScannedComic,
) -> Result<RelinkResult, LibraryError> {
    Ok(relink_comic(conn, old_path, scanned))
}
