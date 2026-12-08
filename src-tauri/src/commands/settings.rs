//! 设置读写命令。

use tauri::State;

use crate::library::settings::{
    get_setting as read_stored_setting, set_setting as write_stored_setting,
};
use crate::state::AppState;

/// 纯函数:读一个设置。
pub fn read_setting(state: &AppState, key: &str) -> Result<Option<String>, String> {
    let conn = state.lock();
    read_stored_setting(&conn, key).map_err(|error| error.to_string())
}

/// 纯函数:写一个设置;`None` 表示删除。
pub fn write_setting(state: &AppState, key: &str, value: Option<&str>) -> Result<(), String> {
    let conn = state.lock();
    write_stored_setting(&conn, key, value).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    read_setting(state.inner(), &key)
}

#[tauri::command]
pub fn set_setting(
    state: State<'_, AppState>,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    write_setting(state.inner(), &key, value.as_deref())
}
