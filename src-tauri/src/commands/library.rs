//! 书架快照与监控扫描命令。

use std::path::Path;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::library::LibrarySnapshot;
use crate::state::AppState;

/// 纯函数：读取书架快照。命令与测试共用，不需要 Tauri 运行时。
pub fn library_snapshot(state: &AppState) -> Result<LibrarySnapshot, String> {
    state.library.snapshot()
}

/// 纯函数：移除监控根目录并重绑监听。
pub fn remove_watched_folder_path(state: &AppState, path: &Path) -> Result<(), String> {
    state.library.remove_watched_folder(path.to_path_buf())
}

/// 纯函数：串行刷新所有监控根目录。
pub fn refresh_library(state: &AppState) -> Result<(), String> {
    state.library.refresh_all()
}

#[tauri::command]
pub fn get_library(state: State<'_, AppState>) -> Result<LibrarySnapshot, String> {
    library_snapshot(state.inner())
}

/// 打开原生目录选择框（支持新建目录），将所选目录加入监控、扫描落库并推送 `library:changed`。
/// 使用 `#[tauri::command(async)]` 在工作线程上执行，避免阻塞 macOS 主线程导致系统对话框死锁。
#[tauri::command(async)]
pub fn add_watched_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("选择漫画根文件夹")
        .set_can_create_directories(true);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }

    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .simplified()
        .into_path()
        .map_err(|error| format!("无法解析所选文件夹路径：{error}"))?;
    let path_string = path.to_string_lossy().into_owned();
    state.library.add_watched_folder(path)?;
    Ok(Some(path_string))
}

#[tauri::command(async)]
pub fn remove_watched_folder(state: State<'_, AppState>, path: String) -> Result<(), String> {
    remove_watched_folder_path(state.inner(), Path::new(&path))
}

#[tauri::command(async)]
pub fn refresh_all(state: State<'_, AppState>) -> Result<(), String> {
    refresh_library(state.inner())
}
