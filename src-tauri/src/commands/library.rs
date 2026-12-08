//! 书架快照命令。

use tauri::State;

use crate::library::{LibrarySnapshot, get_snapshot};
use crate::state::AppState;

/// 纯函数:锁住连接取快照。命令与测试共用,不需要 Tauri 运行时。
pub fn library_snapshot(state: &AppState) -> Result<LibrarySnapshot, String> {
    let conn = state.lock();
    get_snapshot(&conn).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_library(state: State<'_, AppState>) -> Result<LibrarySnapshot, String> {
    library_snapshot(state.inner())
}
