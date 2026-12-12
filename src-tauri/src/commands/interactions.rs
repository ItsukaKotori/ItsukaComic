//! 书库交互命令：元数据、书签、隐藏页、重联、删除、封面与打开卷。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::library::snapshot::get_snapshot;
use crate::library::{
    ComicMetadata, OpenComicResult, PageVisibilityResult, SeriesMetadataDetail,
    SeriesMetadataUpdate, SeriesRelinkResult, get_bookmarks, get_hidden_pages, get_series_metadata,
    hide_pages, open_comic, relink_comic, relink_series, remove_comic, remove_missing_comics,
    reorder_volumes, restore_all_hidden_pages, restore_pages, save_progress, set_comic_cover,
    toggle_bookmark, update_comic, update_series,
};
use crate::scanner::{scan_comic_folder, scan_series_folder, scan_volume_path};
use crate::state::AppState;

fn mutate<T>(
    state: &AppState,
    operation: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    mutate_when(state, operation, |_| true)
}

fn mutate_when<T>(
    state: &AppState,
    operation: impl FnOnce(&mut Connection) -> Result<T, String>,
    should_emit: impl FnOnce(&T) -> bool,
) -> Result<T, String> {
    let mut conn = state.lock();
    let value = operation(&mut conn)?;
    if !should_emit(&value) {
        return Ok(value);
    }
    let snapshot = get_snapshot(&conn).map_err(|error| error.to_string())?;
    drop(conn);
    state.library.emit_change(snapshot);
    Ok(value)
}

fn read<T>(state: &AppState, operation: impl FnOnce(&Connection) -> T) -> T {
    let conn = state.lock();
    operation(&conn)
}

#[tauri::command]
pub fn open_comic_command(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Option<OpenComicResult>, String> {
    Ok(read(state.inner(), |conn| open_comic(conn, &folder_path)))
}

#[tauri::command]
pub fn update_comic_command(
    state: State<'_, AppState>,
    folder_path: String,
    metadata: ComicMetadata,
) -> Result<(), String> {
    mutate(state.inner(), |conn| {
        update_comic(conn, &folder_path, &metadata).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn get_series_metadata_command(
    state: State<'_, AppState>,
    series_path: String,
) -> Result<Option<SeriesMetadataDetail>, String> {
    read(state.inner(), |conn| {
        get_series_metadata(conn, &series_path).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn update_series_command(
    state: State<'_, AppState>,
    series_path: String,
    metadata: SeriesMetadataUpdate,
) -> Result<(), String> {
    mutate(state.inner(), |conn| {
        update_series(conn, &series_path, &metadata).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn reorder_volumes_command(
    state: State<'_, AppState>,
    series_path: String,
    volume_paths: Vec<String>,
) -> Result<bool, String> {
    mutate_when(
        state.inner(),
        |conn| {
            reorder_volumes(conn, &series_path, &volume_paths).map_err(|error| error.to_string())
        },
        |ok| *ok,
    )
}

#[tauri::command]
pub fn get_bookmarks_command(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Vec<crate::library::Bookmark>, String> {
    Ok(read(state.inner(), |conn| {
        get_bookmarks(conn, &folder_path)
    }))
}

#[tauri::command]
pub fn toggle_bookmark_command(
    state: State<'_, AppState>,
    folder_path: String,
    page_index: i64,
    locator: Option<String>,
    label: Option<String>,
) -> Result<Vec<crate::library::Bookmark>, String> {
    Ok(read(state.inner(), |conn| {
        toggle_bookmark(
            conn,
            &folder_path,
            page_index,
            locator.as_deref(),
            label.as_deref(),
        )
    }))
}

#[tauri::command]
pub fn get_hidden_pages_command(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Vec<crate::library::HiddenPage>, String> {
    Ok(read(state.inner(), |conn| {
        get_hidden_pages(conn, &folder_path)
    }))
}

#[tauri::command]
pub fn hide_pages_command(
    state: State<'_, AppState>,
    folder_path: String,
    page_refs: Vec<String>,
    current_visible_index: i64,
) -> Result<PageVisibilityResult, String> {
    mutate_when(
        state.inner(),
        |conn| {
            Ok(hide_pages(
                conn,
                &folder_path,
                &page_refs,
                current_visible_index,
            ))
        },
        |result| matches!(result, PageVisibilityResult::Ok(_)),
    )
}

#[tauri::command]
pub fn restore_pages_command(
    state: State<'_, AppState>,
    folder_path: String,
    page_refs: Vec<String>,
    current_visible_index: i64,
) -> Result<PageVisibilityResult, String> {
    mutate_when(
        state.inner(),
        |conn| {
            Ok(restore_pages(
                conn,
                &folder_path,
                &page_refs,
                current_visible_index,
            ))
        },
        |result| matches!(result, PageVisibilityResult::Ok(_)),
    )
}

#[tauri::command]
pub fn restore_all_hidden_pages_command(
    state: State<'_, AppState>,
    folder_path: String,
    current_visible_index: i64,
) -> Result<PageVisibilityResult, String> {
    mutate_when(
        state.inner(),
        |conn| {
            Ok(restore_all_hidden_pages(
                conn,
                &folder_path,
                current_visible_index,
            ))
        },
        |result| matches!(result, PageVisibilityResult::Ok(_)),
    )
}

#[tauri::command]
pub fn set_comic_cover_command(
    state: State<'_, AppState>,
    folder_path: String,
    page_path: String,
) -> Result<bool, String> {
    mutate_when(
        state.inner(),
        |conn| {
            let changed = set_comic_cover(conn, &folder_path, &page_path);
            Ok(changed)
        },
        |changed| *changed,
    )
}

#[tauri::command]
pub fn remove_comic_command(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<bool, String> {
    mutate_when(
        state.inner(),
        |conn| Ok(remove_comic(conn, &folder_path)),
        |removed| *removed,
    )
}

#[tauri::command]
pub fn remove_missing_comics_command(state: State<'_, AppState>) -> Result<usize, String> {
    mutate_when(
        state.inner(),
        |conn| Ok(remove_missing_comics(conn)),
        |removed| *removed > 0,
    )
}

#[tauri::command]
pub fn save_progress_command(
    state: State<'_, AppState>,
    folder_path: String,
    page_index: i64,
    progress: f64,
    is_finished: bool,
    locator: Option<String>,
) -> Result<(), String> {
    mutate(state.inner(), |conn| {
        save_progress(
            conn,
            &folder_path,
            page_index,
            progress,
            is_finished,
            locator.as_deref(),
        )
        .map_err(|error| error.to_string())
    })
}

#[tauri::command(async)]
pub fn relink_comic_command(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<crate::library::RelinkResult, String> {
    let info = read(state.inner(), |conn| {
        conn.query_row(
            "SELECT kind, is_missing FROM comics WHERE folder_path = ?1",
            rusqlite::params![folder_path],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    });
    let Some((kind, is_missing)) = info else {
        return Ok(crate::library::RelinkResult::Err(
            crate::library::relink::RelinkErr {
                ok: false,
                reason: "not-found".into(),
            },
        ));
    };
    if is_missing != 1 {
        return Ok(crate::library::RelinkResult::Err(
            crate::library::relink::RelinkErr {
                ok: false,
                reason: "not-missing".into(),
            },
        ));
    }
    let is_document = kind == "pdf" || kind == "epub";
    let mut dialog = app.dialog().file().set_title(if is_document {
        "选择这一卷的新文件"
    } else {
        "选择这一卷的新文件夹"
    });
    if kind == "pdf" {
        dialog = dialog.add_filter("PDF", &["pdf"]);
    } else if kind == "epub" {
        dialog = dialog.add_filter("EPUB", &["epub"]);
    }
    if let Some(parent) = Path::new(&folder_path).parent()
        && parent.is_dir()
    {
        dialog = dialog.set_directory(parent);
    }
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let picked = if is_document {
        dialog.blocking_pick_file()
    } else {
        dialog.blocking_pick_folder()
    };
    let Some(picked) = picked else {
        return Ok(crate::library::RelinkResult::Err(
            crate::library::relink::RelinkErr {
                ok: false,
                reason: "canceled".into(),
            },
        ));
    };
    let path = picked
        .simplified()
        .into_path()
        .map_err(|error| format!("无法解析所选路径：{error}"))?;
    let Some(scanned) = scan_volume_path(&path) else {
        return Ok(crate::library::RelinkResult::Err(
            crate::library::relink::RelinkErr {
                ok: false,
                reason: "no-images".into(),
            },
        ));
    };
    mutate_when(
        state.inner(),
        |conn| Ok(relink_comic(conn, &folder_path, &scanned)),
        |result| matches!(result, crate::library::RelinkResult::Ok(_)),
    )
}

#[tauri::command(async)]
pub fn relink_series_command(
    app: AppHandle,
    state: State<'_, AppState>,
    old_path: String,
) -> Result<SeriesRelinkResult, String> {
    let mut dialog = app.dialog().file().set_title("选择系列的新文件夹");
    if let Some(parent) = Path::new(&old_path).parent()
        && parent.is_dir()
    {
        dialog = dialog.set_directory(parent);
    }
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(SeriesRelinkResult::Err(crate::library::relink::RelinkErr {
            ok: false,
            reason: "canceled".into(),
        }));
    };
    let path = picked
        .simplified()
        .into_path()
        .map_err(|error| format!("无法解析所选文件夹：{error}"))?;
    if !Path::new(&path).is_dir() {
        return Ok(SeriesRelinkResult::Err(crate::library::relink::RelinkErr {
            ok: false,
            reason: "missing".into(),
        }));
    }
    let mut scanned = scan_series_folder(&path);
    if scanned.is_empty()
        && let Some(single) = scan_comic_folder(&path)
    {
        scanned.push(single);
    }
    mutate_when(
        state.inner(),
        |conn| Ok(relink_series(conn, &old_path, &scanned)),
        |result| matches!(result, SeriesRelinkResult::Ok(_)),
    )
}
