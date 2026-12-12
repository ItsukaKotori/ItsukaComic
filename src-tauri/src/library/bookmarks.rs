//! 书签、阅读进度与阅读器页状态。

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::clock::now_iso;
use crate::library::hidden::{
    HiddenPage, hidden_page_list, load_hidden_pages, load_page_refs, raw_index_for_visible,
    visible_index_for_raw, visible_page_count, visible_page_refs,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: i64,
    pub page_index: i64,
    pub locator: Option<String>,
    pub label: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicPageState {
    pub image_paths: Vec<String>,
    pub page_count: usize,
    pub last_page_index: i64,
    pub progress: f64,
    pub is_finished: bool,
    pub bookmarks: Vec<Bookmark>,
    pub hidden_pages: Vec<HiddenPage>,
}

struct ComicRow {
    page_count: i64,
    last_page_index: i64,
    progress: f64,
    is_finished: i64,
}

fn load_comic(conn: &Connection, folder_path: &str) -> rusqlite::Result<Option<ComicRow>> {
    conn.query_row(
        "SELECT page_count, last_page_index, progress, is_finished
         FROM comics WHERE folder_path = ?1",
        params![folder_path],
        |row| {
            Ok(ComicRow {
                page_count: row.get(0)?,
                last_page_index: row.get(1)?,
                progress: row.get(2)?,
                is_finished: row.get(3)?,
            })
        },
    )
    .optional()
}

fn load_bookmark_rows(conn: &Connection, folder_path: &str) -> Vec<Bookmark> {
    let mut statement = conn
        .prepare(
            "SELECT id, page_index, locator, label, created_at
             FROM bookmarks WHERE volume_path = ?1
             ORDER BY CASE WHEN locator IS NULL THEN page_index ELSE 0 END, created_at",
        )
        .expect("prepare bookmarks");
    statement
        .query_map(params![folder_path], |row| {
            Ok(Bookmark {
                id: row.get(0)?,
                page_index: row.get(1)?,
                locator: row.get(2)?,
                label: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .expect("query bookmarks")
        .filter_map(Result::ok)
        .collect()
}

fn visible_bookmarks(
    pages: &[String],
    hidden: &std::collections::HashSet<String>,
    rows: Vec<Bookmark>,
) -> Vec<Bookmark> {
    if hidden.is_empty() {
        return rows;
    }
    let mut result = Vec::new();
    for bookmark in rows {
        if bookmark.locator.is_some() {
            result.push(bookmark);
            continue;
        }
        let Some(page_ref) = pages.get(bookmark.page_index as usize) else {
            continue;
        };
        if hidden.contains(page_ref) {
            continue;
        }
        result.push(Bookmark {
            page_index: visible_index_for_raw(pages, hidden, bookmark.page_index),
            ..bookmark
        });
    }
    result
}

pub fn get_page_state(conn: &Connection, folder_path: &str) -> Option<ComicPageState> {
    let row = load_comic(conn, folder_path).ok()??;
    let pages = load_page_refs(conn, folder_path);
    let (hidden_refs, hidden_at) = load_hidden_pages(conn, folder_path);
    let visible = visible_page_refs(&pages, &hidden_refs);
    let empty_pages = pages.is_empty();
    Some(ComicPageState {
        image_paths: visible,
        page_count: if empty_pages {
            row.page_count.max(0) as usize
        } else {
            visible_page_count(&pages, &hidden_refs)
        },
        last_page_index: if empty_pages {
            row.last_page_index
        } else {
            visible_index_for_raw(&pages, &hidden_refs, row.last_page_index)
        },
        progress: row.progress,
        is_finished: row.is_finished == 1,
        bookmarks: visible_bookmarks(&pages, &hidden_refs, load_bookmark_rows(conn, folder_path)),
        hidden_pages: hidden_page_list(&pages, &hidden_refs, &hidden_at),
    })
}

pub fn get_bookmarks(conn: &Connection, folder_path: &str) -> Vec<Bookmark> {
    let rows = load_bookmark_rows(conn, folder_path);
    let (hidden_refs, _) = load_hidden_pages(conn, folder_path);
    if hidden_refs.is_empty() {
        return rows;
    }
    visible_bookmarks(&load_page_refs(conn, folder_path), &hidden_refs, rows)
}

fn visible_bookmark_index(conn: &Connection, folder_path: &str, visible_index: i64) -> Option<i64> {
    if visible_index < 0 {
        return None;
    }
    let row = load_comic(conn, folder_path).ok()??;
    let (hidden_refs, _) = load_hidden_pages(conn, folder_path);
    if hidden_refs.is_empty() {
        return (visible_index < row.page_count).then_some(visible_index);
    }
    let pages = load_page_refs(conn, folder_path);
    if visible_index >= visible_page_count(&pages, &hidden_refs) as i64 {
        return None;
    }
    Some(raw_index_for_visible(&pages, &hidden_refs, visible_index))
}

pub fn toggle_bookmark(
    conn: &Connection,
    folder_path: &str,
    page_index: i64,
    locator: Option<&str>,
    label: Option<&str>,
) -> Vec<Bookmark> {
    let Some(row) = load_comic(conn, folder_path).ok().flatten() else {
        return Vec::new();
    };
    let key = locator.filter(|value| !value.is_empty());
    let raw_index = if key.is_some() {
        if page_index < 0 || page_index >= row.page_count {
            return get_bookmarks(conn, folder_path);
        }
        page_index
    } else {
        let Some(mapped) = visible_bookmark_index(conn, folder_path, page_index) else {
            return get_bookmarks(conn, folder_path);
        };
        mapped
    };

    let bookmark_label = key
        .and(label)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let present: Option<i64> = if let Some(locator) = key {
        conn.query_row(
            "SELECT 1 FROM bookmarks WHERE volume_path = ?1 AND locator = ?2",
            params![folder_path, locator],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    } else {
        conn.query_row(
            "SELECT 1 FROM bookmarks WHERE volume_path = ?1 AND page_index = ?2 AND locator IS NULL",
            params![folder_path, raw_index],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    };

    if present.is_some() {
        if let Some(locator) = key {
            let _ = conn.execute(
                "DELETE FROM bookmarks WHERE volume_path = ?1 AND locator = ?2",
                params![folder_path, locator],
            );
        } else {
            let _ = conn.execute(
                "DELETE FROM bookmarks WHERE volume_path = ?1 AND page_index = ?2 AND locator IS NULL",
                params![folder_path, raw_index],
            );
        }
    } else if let Err(error) = conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![folder_path, raw_index, key, bookmark_label, now_iso()],
    ) {
        eprintln!("failed to insert bookmark: {error}");
    }
    get_bookmarks(conn, folder_path)
}

pub fn save_progress(
    conn: &Connection,
    folder_path: &str,
    page_index: i64,
    progress: f64,
    is_finished: bool,
    locator: Option<&str>,
) -> rusqlite::Result<()> {
    let key = locator.filter(|value| !value.is_empty());
    let raw_index = if key.is_some() {
        page_index
    } else {
        let (hidden_refs, _) = load_hidden_pages(conn, folder_path);
        if hidden_refs.is_empty() {
            page_index
        } else {
            let pages = load_page_refs(conn, folder_path);
            if visible_page_count(&pages, &hidden_refs) == 0 {
                return Ok(());
            }
            raw_index_for_visible(&pages, &hidden_refs, page_index)
        }
    };
    conn.execute(
        "UPDATE comics
         SET last_page_index = ?1, progress = ?2, is_finished = ?3, last_read_at = ?4, locator = ?5
         WHERE folder_path = ?6",
        params![
            raw_index,
            progress.clamp(0.0, 1.0),
            if is_finished { 1 } else { 0 },
            now_iso(),
            locator,
            folder_path
        ],
    )?;
    Ok(())
}
