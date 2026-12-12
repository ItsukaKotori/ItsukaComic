//! 隐藏页的共享换算:原始页序 ↔ 可见页序。
//! 与 `src/shared/hiddenPages.ts` 对齐。

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{Connection, params};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenPage {
    pub page_ref: String,
    pub label: String,
    pub original_index: usize,
    pub hidden_at: String,
}

pub fn load_page_refs(conn: &Connection, folder_path: &str) -> Vec<String> {
    let mut statement = conn
        .prepare("SELECT path FROM comic_pages WHERE folder_path = ?1 ORDER BY page_index")
        .expect("prepare page refs");
    statement
        .query_map(params![folder_path], |row| row.get::<_, String>(0))
        .expect("query page refs")
        .filter_map(Result::ok)
        .collect()
}

pub fn load_hidden_pages(
    conn: &Connection,
    folder_path: &str,
) -> (HashSet<String>, HashMap<String, String>) {
    let mut statement = conn
        .prepare("SELECT page_ref, hidden_at FROM hidden_pages WHERE volume_path = ?1")
        .expect("prepare hidden pages");
    let rows = statement
        .query_map(params![folder_path], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .expect("query hidden pages");
    let mut refs = HashSet::new();
    let mut at = HashMap::new();
    for row in rows.filter_map(Result::ok) {
        refs.insert(row.0.clone());
        at.insert(row.0, row.1);
    }
    (refs, at)
}

pub fn visible_page_refs(pages: &[String], hidden: &HashSet<String>) -> Vec<String> {
    pages
        .iter()
        .filter(|page| !hidden.contains(*page))
        .cloned()
        .collect()
}

pub fn visible_page_count(pages: &[String], hidden: &HashSet<String>) -> usize {
    pages.iter().filter(|page| !hidden.contains(*page)).count()
}

fn visible_count_before(pages: &[String], hidden: &HashSet<String>, raw: usize) -> i64 {
    let mut count = 0;
    for page in pages.iter().take(raw) {
        if !hidden.contains(page) {
            count += 1;
        }
    }
    count
}

pub fn visible_index_for_raw(pages: &[String], hidden: &HashSet<String>, raw_index: i64) -> i64 {
    let visible_count = visible_page_count(pages, hidden);
    if visible_count == 0 || pages.is_empty() {
        return 0;
    }
    let raw = raw_index.clamp(0, pages.len() as i64 - 1) as usize;
    if !hidden.contains(&pages[raw]) {
        return visible_count_before(pages, hidden, raw);
    }
    for index in raw + 1..pages.len() {
        if !hidden.contains(&pages[index]) {
            return visible_count_before(pages, hidden, index);
        }
    }
    for index in (0..raw).rev() {
        if !hidden.contains(&pages[index]) {
            return visible_count_before(pages, hidden, index);
        }
    }
    0
}

pub fn raw_index_for_visible(
    pages: &[String],
    hidden: &HashSet<String>,
    visible_index: i64,
) -> i64 {
    let visible_count = visible_page_count(pages, hidden);
    if visible_count == 0 {
        return 0;
    }
    let visible = visible_index.clamp(0, visible_count as i64 - 1);
    let mut seen = 0;
    for (index, page) in pages.iter().enumerate() {
        if hidden.contains(page) {
            continue;
        }
        if seen == visible {
            return index as i64;
        }
        seen += 1;
    }
    0
}

fn hidden_page_label(page_ref: &str, original_index: usize) -> String {
    if page_ref.starts_with("pdf:") || page_ref.starts_with("epub:") {
        format!("第 {} 页", original_index + 1)
    } else {
        Path::new(page_ref)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(page_ref)
            .to_string()
    }
}

pub fn hidden_page_list(
    pages: &[String],
    hidden: &HashSet<String>,
    hidden_at: &HashMap<String, String>,
) -> Vec<HiddenPage> {
    if hidden.is_empty() {
        return Vec::new();
    }
    let mut result = Vec::new();
    for (original_index, page_ref) in pages.iter().enumerate() {
        if !hidden.contains(page_ref) {
            continue;
        }
        result.push(HiddenPage {
            page_ref: page_ref.clone(),
            label: hidden_page_label(page_ref, original_index),
            original_index,
            hidden_at: hidden_at.get(page_ref).cloned().unwrap_or_default(),
        });
    }
    result
}

use crate::clock::now_iso;
use crate::library::bookmarks::{ComicPageState, get_page_state};
use crate::library::scan::{is_finished_at, page_step_progress, with_immediate_tx};
use rusqlite::OptionalExtension;

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum PageVisibilityResult {
    Ok(VisibilityOk),
    Err(VisibilityErr),
}

#[derive(Debug, Clone, Serialize)]
pub struct VisibilityOk {
    pub ok: bool,
    pub state: ComicPageState,
}

#[derive(Debug, Clone, Serialize)]
pub struct VisibilityErr {
    pub ok: bool,
    pub reason: String,
}

fn invalid(reason: &str) -> PageVisibilityResult {
    PageVisibilityResult::Err(VisibilityErr {
        ok: false,
        reason: reason.to_string(),
    })
}

fn visibility_ok(folder_path: &str, conn: &Connection) -> PageVisibilityResult {
    match get_page_state(conn, folder_path) {
        Some(state) => PageVisibilityResult::Ok(VisibilityOk { ok: true, state }),
        None => invalid("not-found"),
    }
}

fn validate_visibility_request(
    conn: &Connection,
    folder_path: &str,
    page_refs: Option<&[String]>,
) -> Result<Vec<String>, &'static str> {
    let row = conn
        .query_row(
            "SELECT kind, epub_mode, is_missing FROM comics WHERE folder_path = ?1",
            rusqlite::params![folder_path],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten();
    let Some(row) = row else {
        return Err("not-found");
    };
    if row.2 == 1 {
        return Err("invalid");
    }
    let paged = row.0 != "epub" || row.1.as_deref() == Some("images");
    let pages = load_page_refs(conn, folder_path);
    if !paged || pages.is_empty() {
        return Err("invalid");
    }
    if let Some(refs) = page_refs {
        if refs.is_empty() {
            return Err("invalid");
        }
        let known: HashSet<&String> = pages.iter().collect();
        if refs.iter().any(|page| !known.contains(page)) {
            return Err("invalid");
        }
    }
    Ok(pages)
}

fn visibility_anchor(
    pages: &[String],
    hidden: &HashSet<String>,
    current_visible_index: i64,
) -> i64 {
    raw_index_for_visible(pages, hidden, current_visible_index)
}

pub(crate) fn recompute_visibility(
    conn: &Connection,
    folder_path: &str,
    anchor_raw_index: Option<i64>,
) -> rusqlite::Result<()> {
    let pages = load_page_refs(conn, folder_path);
    let (hidden, _) = load_hidden_pages(conn, folder_path);
    let anchor = anchor_raw_index.unwrap_or_else(|| {
        conn.query_row(
            "SELECT last_page_index FROM comics WHERE folder_path = ?1",
            rusqlite::params![folder_path],
            |row| row.get(0),
        )
        .unwrap_or(0)
    });
    let visible_count = visible_page_count(&pages, &hidden);
    if visible_count == 0 {
        return Ok(());
    }
    let visible_index = visible_index_for_raw(&pages, &hidden, anchor);
    let raw_index = raw_index_for_visible(&pages, &hidden, visible_index);
    let progress = page_step_progress(visible_index.max(0) as usize, visible_count);
    conn.execute(
        "UPDATE comics SET last_page_index = ?1, progress = ?2, is_finished = ?3
         WHERE folder_path = ?4",
        rusqlite::params![
            raw_index,
            progress,
            if is_finished_at(visible_index.max(0) as usize, visible_count, progress) {
                1
            } else {
                0
            },
            folder_path
        ],
    )?;
    Ok(())
}

pub fn get_hidden_pages(conn: &Connection, folder_path: &str) -> Vec<HiddenPage> {
    let pages = load_page_refs(conn, folder_path);
    let (hidden, at) = load_hidden_pages(conn, folder_path);
    hidden_page_list(&pages, &hidden, &at)
}

pub fn hide_pages(
    conn: &mut Connection,
    folder_path: &str,
    page_refs: &[String],
    current_visible_index: i64,
) -> PageVisibilityResult {
    let pages = match validate_visibility_request(conn, folder_path, Some(page_refs)) {
        Ok(pages) => pages,
        Err(reason) => return invalid(reason),
    };
    let (hidden, _) = load_hidden_pages(conn, folder_path);
    let anchor = visibility_anchor(&pages, &hidden, current_visible_index);
    let pending: Vec<String> = page_refs
        .iter()
        .filter(|page| !hidden.contains(*page))
        .cloned()
        .collect();
    let mut next_hidden = hidden.clone();
    next_hidden.extend(pending.iter().cloned());
    if visible_page_count(&pages, &next_hidden) == 0 {
        return invalid("last-page");
    }

    let result = with_immediate_tx(conn, |conn| {
        let hidden_at = now_iso();
        for page in &pending {
            conn.execute(
                "INSERT OR IGNORE INTO hidden_pages(volume_path, page_ref, hidden_at)
                 VALUES (?1, ?2, ?3)",
                rusqlite::params![folder_path, page, hidden_at],
            )?;
        }
        recompute_visibility(conn, folder_path, Some(anchor))?;
        Ok(())
    });
    match result {
        Ok(()) => visibility_ok(folder_path, conn),
        Err(_) => invalid("invalid"),
    }
}

pub fn restore_pages(
    conn: &mut Connection,
    folder_path: &str,
    page_refs: &[String],
    current_visible_index: i64,
) -> PageVisibilityResult {
    let pages = match validate_visibility_request(conn, folder_path, Some(page_refs)) {
        Ok(pages) => pages,
        Err(reason) => return invalid(reason),
    };
    let (hidden, _) = load_hidden_pages(conn, folder_path);
    let anchor = visibility_anchor(&pages, &hidden, current_visible_index);
    let stale: Vec<String> = page_refs
        .iter()
        .filter(|page| hidden.contains(*page))
        .cloned()
        .collect();

    let result = with_immediate_tx(conn, |conn| {
        for page in &stale {
            conn.execute(
                "DELETE FROM hidden_pages WHERE volume_path = ?1 AND page_ref = ?2",
                rusqlite::params![folder_path, page],
            )?;
        }
        recompute_visibility(conn, folder_path, Some(anchor))?;
        Ok(())
    });
    match result {
        Ok(()) => visibility_ok(folder_path, conn),
        Err(_) => invalid("invalid"),
    }
}

pub fn restore_all_hidden_pages(
    conn: &mut Connection,
    folder_path: &str,
    current_visible_index: i64,
) -> PageVisibilityResult {
    let pages = match validate_visibility_request(conn, folder_path, None) {
        Ok(pages) => pages,
        Err(reason) => return invalid(reason),
    };
    let (hidden, _) = load_hidden_pages(conn, folder_path);
    let anchor = visibility_anchor(&pages, &hidden, current_visible_index);

    let result = with_immediate_tx(conn, |conn| {
        conn.execute(
            "DELETE FROM hidden_pages WHERE volume_path = ?1",
            rusqlite::params![folder_path],
        )?;
        recompute_visibility(conn, folder_path, Some(anchor))?;
        Ok(())
    });
    match result {
        Ok(()) => visibility_ok(folder_path, conn),
        Err(_) => invalid("invalid"),
    }
}
