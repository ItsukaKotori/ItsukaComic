//! 临时 CBZ/ZIP 与 CBR/RAR/7z/TAR 归档命令：打开、进度、关闭与最近历史。

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::archive::package::{ArchiveFailureReason, is_supported_archive_path};
use crate::archive::recent::{RecentArchive, RecentArchiveOpenInput, RecentArchivesStore};
use crate::archive::session::{ArchivePageFailure, ArchiveSessionInfo, ArchiveSessionManager};
use crate::library::OpenComicResult;
use crate::state::AppState;

const ARCHIVE_FILTERS: [&str; 8] = ["cbz", "zip", "cbr", "rar", "cb7", "7z", "cbt", "tar"];

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum OpenArchiveResponse {
    Success {
        ok: bool,
        detail: Box<OpenComicResult>,
    },
    Failure {
        ok: bool,
        reason: ArchiveFailureReason,
    },
}

fn success(detail: OpenComicResult) -> OpenArchiveResponse {
    OpenArchiveResponse::Success {
        ok: true,
        detail: Box::new(detail),
    }
}

fn failure(reason: ArchiveFailureReason) -> OpenArchiveResponse {
    OpenArchiveResponse::Failure { ok: false, reason }
}

/// 与 Electron `toArchiveReaderDetail` 一致：页引用是 `archive:<session>#<page>`，
/// 由 `comic://d` 解析；`imagePaths` 不是文件系统路径。
pub fn archive_reader_detail(info: &ArchiveSessionInfo, resume_page: usize) -> OpenComicResult {
    let last_page_index = resume_page.min(info.page_count.saturating_sub(1));
    let title = Path::new(&info.display_name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(&info.display_name)
        .to_string();
    let image_paths = (0..info.page_count)
        .map(|page| format!("archive:{}#{page}", info.id))
        .collect();
    OpenComicResult {
        folder_path: info.archive_path.to_string_lossy().into_owned(),
        series_path: String::new(),
        title,
        series_title: "临时查看".to_string(),
        volume_title: info.display_name.clone(),
        author: String::new(),
        kind: "archive".to_string(),
        epub_mode: None,
        reader: "pages".to_string(),
        image_paths,
        page_count: info.page_count,
        last_page_index: last_page_index as i64,
        progress: if info.page_count > 0 {
            last_page_index as f64 / info.page_count as f64
        } else {
            0.0
        },
        is_finished: false,
        locator: None,
        bookmarks: Vec::new(),
        next_volume: None,
        previous_volume: None,
        temporary: Some(true),
        session_id: Some(info.id.clone()),
        archive_path: Some(info.archive_path.to_string_lossy().into_owned()),
    }
}

pub fn open_archive_path_with(
    archives: &ArchiveSessionManager,
    recent: &RecentArchivesStore,
    path: &str,
) -> OpenArchiveResponse {
    if !is_supported_archive_path(Path::new(path)) {
        return failure(ArchiveFailureReason::Unsupported);
    }
    if !Path::new(path).is_absolute() {
        return failure(ArchiveFailureReason::Missing);
    }
    if !std::fs::metadata(path)
        .map(|stat| stat.is_file())
        .unwrap_or(false)
    {
        return failure(ArchiveFailureReason::Missing);
    }
    let info = match archives.open(Path::new(path)) {
        Ok(info) => info,
        Err(reason) => return failure(reason),
    };
    let recorded = recent.record_open(RecentArchiveOpenInput {
        path: info.archive_path.to_string_lossy().into_owned(),
        display_name: info.display_name.clone(),
        page_count: info.page_count,
        size: info.size,
        mtime_ms: info.mtime_ms,
    });
    archives.save_progress(&info.id, recorded.last_page_index);
    success(archive_reader_detail(&info, recorded.last_page_index))
}

pub fn save_archive_progress_with(
    archives: &ArchiveSessionManager,
    recent: &RecentArchivesStore,
    session_id: &str,
    page_index: i64,
) {
    if page_index < 0 {
        return;
    }
    let Some(info) = archives.info(session_id) else {
        return;
    };
    let page = page_index as usize;
    archives.save_progress(session_id, page);
    recent.update_progress(&info.archive_path.to_string_lossy(), page);
}

#[tauri::command(async)]
pub fn open_archive_dialog(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<OpenArchiveResponse, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("打开压缩包")
        .add_filter("漫画压缩包", &ARCHIVE_FILTERS);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(picked) = dialog.blocking_pick_file() else {
        return Ok(failure(ArchiveFailureReason::Canceled));
    };
    let Ok(path) = picked.simplified().into_path() else {
        return Ok(failure(ArchiveFailureReason::Missing));
    };
    Ok(open_archive_path_with(
        &state.archive,
        &state.recent_archives,
        &path.to_string_lossy(),
    ))
}

#[tauri::command(async)]
pub fn open_archive_path(
    state: State<'_, AppState>,
    path: String,
) -> Result<OpenArchiveResponse, String> {
    Ok(open_archive_path_with(
        &state.archive,
        &state.recent_archives,
        &path,
    ))
}

#[tauri::command(async)]
pub fn save_archive_progress(
    state: State<'_, AppState>,
    session_id: String,
    page_index: i64,
) -> Result<(), String> {
    save_archive_progress_with(
        &state.archive,
        &state.recent_archives,
        &session_id,
        page_index,
    );
    Ok(())
}

#[tauri::command(async)]
pub fn close_archive(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.archive.close(&session_id);
    state.recent_archives.flush();
    Ok(())
}

#[tauri::command(async)]
pub fn get_page_failure(
    state: State<'_, AppState>,
    page_ref: String,
) -> Result<Option<ArchivePageFailure>, String> {
    Ok(state.archive.page_failure(&page_ref))
}

#[tauri::command(async)]
pub fn get_recent_archives(state: State<'_, AppState>) -> Result<Vec<RecentArchive>, String> {
    Ok(state.recent_archives.list())
}

#[tauri::command(async)]
pub fn remove_recent_archive(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state.recent_archives.remove(&path);
    Ok(())
}

#[tauri::command(async)]
pub fn clear_recent_archives(state: State<'_, AppState>) -> Result<(), String> {
    state.archive.close_all();
    state.recent_archives.clear();
    Ok(())
}
