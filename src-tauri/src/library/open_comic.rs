//! 打开卷：组合页状态、阅读器类型与相邻卷信息。

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::library::bookmarks::{Bookmark, ComicPageState, get_page_state};
use crate::library::snapshot::{ComicSummary, get_snapshot};
use crate::library::volume_key::{VolumeTitle, volume_display_title};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjacentVolume {
    pub folder_path: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComicResult {
    pub folder_path: String,
    pub series_path: String,
    pub title: String,
    pub series_title: String,
    pub volume_title: String,
    pub author: String,
    pub kind: String,
    pub epub_mode: Option<String>,
    pub reader: String,
    pub image_paths: Vec<String>,
    pub page_count: usize,
    pub last_page_index: i64,
    pub progress: f64,
    pub is_finished: bool,
    pub locator: Option<String>,
    pub bookmarks: Vec<Bookmark>,
    pub next_volume: Option<AdjacentVolume>,
    pub previous_volume: Option<AdjacentVolume>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temporary: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive_path: Option<String>,
}

struct ComicRow {
    folder_path: String,
    series_path: String,
    title: String,
    custom_title: Option<String>,
    kind: String,
    epub_mode: Option<String>,
    issue: Option<String>,
    locator: Option<String>,
    is_missing: i64,
}

fn display_title(title: &str, custom: Option<&str>) -> String {
    custom
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(title)
        .to_string()
}

fn adjacent(
    volumes: &[ComicSummary],
    index: usize,
    direction: i32,
    series_title: Option<&str>,
) -> Option<AdjacentVolume> {
    let candidates: Vec<usize> = if direction > 0 {
        (index + 1..volumes.len()).collect()
    } else {
        (0..index).rev().collect()
    };
    for candidate in candidates {
        let volume = &volumes[candidate];
        if !volume.is_missing && volume.issue.is_none() {
            return Some(AdjacentVolume {
                folder_path: volume.folder_path.clone(),
                title: volume_display_title(&VolumeTitle::from(volume), candidate, series_title),
            });
        }
    }
    None
}

pub fn open_comic(conn: &Connection, folder_path: &str) -> Option<OpenComicResult> {
    let row = conn
        .query_row(
            "SELECT folder_path, series_path, title, custom_title, kind, epub_mode,
                    issue, locator, is_missing
             FROM comics WHERE folder_path = ?1",
            params![folder_path],
            |row| {
                Ok(ComicRow {
                    folder_path: row.get(0)?,
                    series_path: row.get(1)?,
                    title: row.get(2)?,
                    custom_title: row.get(3)?,
                    kind: row.get(4)?,
                    epub_mode: row.get(5)?,
                    issue: row.get(6)?,
                    locator: row.get(7)?,
                    is_missing: row.get(8)?,
                })
            },
        )
        .optional()
        .ok()??;
    if row.is_missing == 1 || row.issue.is_some() {
        return None;
    }

    let state: ComicPageState = get_page_state(conn, folder_path)?;
    if state.page_count == 0 && state.hidden_pages.is_empty() {
        return None;
    }

    let snapshot = get_snapshot(conn).ok()?;
    let series = snapshot
        .series
        .iter()
        .find(|series| series.meta.series_path == row.series_path);
    let index = series
        .and_then(|series| {
            series
                .volumes
                .iter()
                .position(|volume| volume.folder_path == row.folder_path)
        })
        .unwrap_or(0);
    let volumes = series
        .map(|series| series.volumes.as_slice())
        .unwrap_or(&[]);

    let reader = if row.kind == "epub"
        && matches!(row.epub_mode.as_deref(), Some("fixed") | Some("reflowable"))
    {
        "epub"
    } else {
        "pages"
    };
    let title = display_title(&row.title, row.custom_title.as_deref());
    let series_display =
        series.map(|series| display_title(&series.meta.title, series.meta.custom_title.as_deref()));
    let series_title = series_display
        .clone()
        .unwrap_or_else(|| row.series_path.clone());
    let volume_display = if series.is_some() {
        volume_display_title(
            &VolumeTitle::from(&volumes[index]),
            index,
            series_display.as_deref(),
        )
    } else {
        display_title(&row.title, row.custom_title.as_deref())
    };
    let next_volume = adjacent(volumes, index, 1, series_display.as_deref());
    let previous_volume = adjacent(volumes, index, -1, series_display.as_deref());
    let author = series
        .map(|series| series.meta.author.trim().to_string())
        .unwrap_or_default();

    Some(OpenComicResult {
        folder_path: row.folder_path,
        series_path: row.series_path,
        title,
        series_title,
        volume_title: volume_display,
        author,
        kind: row.kind,
        epub_mode: row.epub_mode,
        reader: reader.to_string(),
        image_paths: if reader == "epub" {
            Vec::new()
        } else {
            state.image_paths.clone()
        },
        page_count: state.page_count,
        last_page_index: state.last_page_index,
        progress: state.progress,
        is_finished: state.is_finished,
        locator: row.locator,
        bookmarks: state.bookmarks,
        next_volume,
        previous_volume,
        temporary: None,
        session_id: None,
        archive_path: None,
    })
}
