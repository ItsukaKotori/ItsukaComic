//! 设置读写命令。

use tauri::State;

use crate::state::AppState;

/// 纯函数:读一个设置。
pub fn read_setting(state: &AppState, key: &str) -> Result<Option<String>, String> {
    state.library.get_setting(key)
}

/// 纯函数:写一个设置;`None` 表示删除。
pub fn write_setting(state: &AppState, key: &str, value: Option<&str>) -> Result<(), String> {
    state.library.set_setting(key, value)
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
