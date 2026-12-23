//! EPUB 批注、标签管理、平铺批量操作对应的 Tauri 命令。

use rusqlite::Connection;
use tauri::State;

use crate::library::{
    BatchTagReport, EpubAnnotation, EpubAnnotationInput, TagMutationResult, batch_add_tags,
    batch_remove_tags, batch_set_hidden, batch_set_read, delete_annotation, delete_tag,
    get_annotations, get_snapshot, get_tag_overview, merge_tags, rename_tag, save_annotation,
    set_tag_color,
};
use crate::state::AppState;

fn mutate<T>(
    state: &AppState,
    operation: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut conn = state.lock();
    let value = operation(&mut conn)?;
    let snapshot = get_snapshot(&conn).map_err(|error| error.to_string())?;
    drop(conn);
    state.library.emit_change(snapshot);
    Ok(value)
}

fn read<T>(
    state: &AppState,
    operation: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let conn = state.lock();
    operation(&conn)
}

#[tauri::command]
pub fn get_epub_annotations(
    state: State<'_, AppState>,
    volume_path: String,
) -> Result<Vec<EpubAnnotation>, String> {
    read(state.inner(), |conn| {
        get_annotations(conn, &volume_path).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn save_epub_annotation(
    state: State<'_, AppState>,
    volume_path: String,
    annotation: EpubAnnotationInput,
) -> Result<EpubAnnotation, String> {
    read(state.inner(), |conn| {
        save_annotation(conn, &volume_path, &annotation).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn delete_epub_annotation(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    read(state.inner(), |conn| {
        delete_annotation(conn, id).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn get_tag_overview_command(
    state: State<'_, AppState>,
) -> Result<Vec<crate::library::TagOverview>, String> {
    read(state.inner(), |conn| {
        get_tag_overview(conn).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn set_tag_color_command(
    state: State<'_, AppState>,
    name: String,
    color: Option<String>,
) -> Result<TagMutationResult, String> {
    mutate(state.inner(), |conn| {
        set_tag_color(conn, &name, color.as_deref()).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn rename_tag_command(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<TagMutationResult, String> {
    mutate(state.inner(), |conn| {
        rename_tag(conn, &old_name, &new_name).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn merge_tags_command(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<TagMutationResult, String> {
    mutate(state.inner(), |conn| {
        merge_tags(conn, &from, &to).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn delete_tag_command(
    state: State<'_, AppState>,
    name: String,
) -> Result<TagMutationResult, String> {
    mutate(state.inner(), |conn| {
        delete_tag(conn, &name).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn batch_set_read_command(
    state: State<'_, AppState>,
    volume_paths: Vec<String>,
    read: bool,
) -> Result<usize, String> {
    mutate(state.inner(), |conn| {
        batch_set_read(conn, &volume_paths, read).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn batch_add_tags_command(
    state: State<'_, AppState>,
    volume_paths: Vec<String>,
    tags: Vec<String>,
) -> Result<BatchTagReport, String> {
    mutate(state.inner(), |conn| {
        batch_add_tags(conn, &volume_paths, &tags).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn batch_remove_tags_command(
    state: State<'_, AppState>,
    volume_paths: Vec<String>,
    tags: Vec<String>,
) -> Result<BatchTagReport, String> {
    mutate(state.inner(), |conn| {
        batch_remove_tags(conn, &volume_paths, &tags).map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub fn batch_set_hidden_command(
    state: State<'_, AppState>,
    volume_paths: Vec<String>,
    hidden: bool,
) -> Result<usize, String> {
    mutate(state.inner(), |conn| {
        batch_set_hidden(conn, &volume_paths, hidden).map_err(|error| error.to_string())
    })
}
