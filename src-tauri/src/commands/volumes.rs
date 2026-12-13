//! 卷目录重命名命令：预览与执行。

use tauri::State;

use crate::library::{VolumeInfo, VolumeRenamePreview, VolumeRenameReport};
use crate::state::AppState;

pub fn preview_volume_renames_for(
    state: &AppState,
    series_path: &str,
) -> Result<Vec<VolumeRenamePreview>, String> {
    let conn = state.lock();
    crate::library::preview_volume_renames(&conn, series_path).map_err(|error| error.to_string())
}

pub fn apply_volume_renames_for(
    state: &AppState,
    series_path: &str,
) -> Result<VolumeRenameReport, String> {
    state.library.rename_volumes(series_path.to_string())
}

pub fn get_volume_info_for(
    state: &AppState,
    folder_path: &str,
) -> Result<Option<VolumeInfo>, String> {
    let conn = state.lock();
    crate::library::get_volume_info(&conn, folder_path).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn get_volume_info(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Option<VolumeInfo>, String> {
    get_volume_info_for(state.inner(), &folder_path)
}

#[tauri::command(async)]
pub fn preview_volume_renames_command(
    state: State<'_, AppState>,
    series_path: String,
) -> Result<Vec<VolumeRenamePreview>, String> {
    preview_volume_renames_for(state.inner(), &series_path)
}

#[tauri::command(async)]
pub fn apply_volume_renames_command(
    state: State<'_, AppState>,
    series_path: String,
) -> Result<VolumeRenameReport, String> {
    apply_volume_renames_for(state.inner(), &series_path)
}
