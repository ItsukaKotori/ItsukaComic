//! 书库维护命令：备份/恢复与页面缓存上限。

use std::collections::BTreeMap;
use std::path::Path;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::asset_cache::{AssetCache, CACHE_LIMIT_SETTING_KEY, CacheClearResult, CacheStatus};
use crate::backup::{
    BackupEntry, BackupInspection, RestoreBackupResult, create_backup_with, delete_backup,
    ensure_managed_path, inspect_backup, list_backups,
};
use crate::state::AppState;

pub fn create_backup_for(
    state: &AppState,
    preferences: BTreeMap<String, String>,
) -> Result<BackupEntry, String> {
    state.recent_archives.flush();
    // 在数据库锁内做 VACUUM INTO，与扫描/写入串行。
    let conn = state.lock();
    create_backup_with(
        &conn,
        &state.data_dir,
        &crate::commands::update::package_version(),
        &preferences,
    )
    .map_err(|error| error.to_string())
}

pub fn restore_backup_for(
    state: &AppState,
    backup_path: String,
    preferences: BTreeMap<String, String>,
) -> Result<RestoreBackupResult, String> {
    // 先落盘防抖中的最近打开记录，安全备份才能包含最新状态。
    state.recent_archives.flush();
    let result = state.library.restore_backup(
        state.data_dir.clone(),
        backup_path,
        preferences,
        crate::commands::update::package_version(),
    )?;
    state.recent_archives.reload();
    state.assets.set_limit_bytes(result.cache_limit_bytes);
    Ok(result)
}

#[tauri::command(async)]
pub fn list_backups_command(state: State<'_, AppState>) -> Result<Vec<BackupEntry>, String> {
    Ok(list_backups(&state.data_dir))
}

#[tauri::command(async)]
pub fn create_backup_command(
    state: State<'_, AppState>,
    preferences: BTreeMap<String, String>,
) -> Result<BackupEntry, String> {
    create_backup_for(state.inner(), preferences)
}

#[tauri::command(async)]
pub fn pick_backup_file(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<BackupInspection>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("选择 ItsukaComic 备份")
        .add_filter("ItsukaComic 备份", &["zip"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|error| error.to_string())?;
    inspect_backup(&state.data_dir, &path)
        .map(Some)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn restore_backup_command(
    state: State<'_, AppState>,
    backup_path: String,
    preferences: BTreeMap<String, String>,
) -> Result<RestoreBackupResult, String> {
    restore_backup_for(state.inner(), backup_path, preferences)
}

#[tauri::command(async)]
pub fn delete_backup_command(state: State<'_, AppState>, path: String) -> Result<(), String> {
    delete_backup(&state.data_dir, Path::new(&path)).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn reveal_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let allowed = ensure_managed_path(&state.data_dir, Path::new(&path))
        .map_err(|error| error.to_string())?;
    app.opener()
        .reveal_item_in_dir(allowed)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn get_cache_status(state: State<'_, AppState>) -> Result<CacheStatus, String> {
    Ok(state.assets.stats())
}

#[tauri::command(async)]
pub fn set_cache_limit(
    state: State<'_, AppState>,
    limit_bytes: u64,
) -> Result<CacheStatus, String> {
    let limit = AssetCache::validate_limit_bytes(limit_bytes)?;
    {
        let conn = state.lock();
        crate::library::settings::set_setting(
            &conn,
            CACHE_LIMIT_SETTING_KEY,
            Some(&limit.to_string()),
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(state.assets.set_limit_bytes(limit))
}

#[tauri::command(async)]
pub fn clear_cache(state: State<'_, AppState>) -> Result<CacheClearResult, String> {
    Ok(state.assets.clear())
}
