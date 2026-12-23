//! 更新命令：状态、检查、下载、取消、自动检查开关、Release 与 Finder。

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::state::AppState;
use crate::update::install::{UpdateInstallResult, prepare_install, spawn_installer};
use crate::update::service::{UpdateService, UpdateStatus};

pub fn get_update_status_with(service: &UpdateService) -> UpdateStatus {
    service.get_status()
}

pub async fn check_for_updates_with(service: &UpdateService) -> UpdateStatus {
    service.check(false).await
}

pub async fn download_update_with(service: &UpdateService) -> UpdateStatus {
    service.download().await
}

pub fn cancel_update_download_with(service: &UpdateService) -> UpdateStatus {
    service.cancel_download()
}

pub fn set_auto_check_updates_with(service: &UpdateService, enabled: bool) -> UpdateStatus {
    service.set_auto_check(enabled)
}

pub fn is_release_url_allowed(url: &str) -> bool {
    crate::update::version::is_repo_asset_url(url)
}

pub fn release_url_for(service: &UpdateService) -> String {
    service
        .latest_release_url()
        .unwrap_or_else(|| "https://github.com/ItsukaKotori/ItsukaComic/releases".to_string())
}

pub fn reveal_target_for(service: &UpdateService) -> Option<PathBuf> {
    service.downloaded_path()
}

pub fn should_reveal(before: &UpdateStatus, after: &UpdateStatus) -> bool {
    before.phase != crate::update::service::UpdatePhase::Downloaded
        && after.phase == crate::update::service::UpdatePhase::Downloaded
}

pub fn stale_release_url(service: &UpdateService, status: &UpdateStatus) -> Option<String> {
    if status.error.as_deref() == Some("更新文件已失效，请重新检查更新") {
        let url = release_url_for(service);
        is_release_url_allowed(&url).then_some(url)
    } else {
        None
    }
}

#[tauri::command(async)]
pub fn get_update_status(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    Ok(get_update_status_with(&state.update))
}

#[tauri::command(async)]
pub async fn check_for_updates(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    Ok(check_for_updates_with(&state.update).await)
}

#[tauri::command(async)]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateStatus, String> {
    let before = get_update_status_with(&state.update);
    let status = download_update_with(&state.update).await;
    if should_reveal(&before, &status)
        && let Some(path) = reveal_target_for(&state.update)
    {
        let _ = app.opener().reveal_item_in_dir(path);
    }
    if let Some(url) = stale_release_url(&state.update, &status) {
        let _ = app.opener().open_url(url, None::<&str>);
    }
    Ok(status)
}

#[tauri::command(async)]
pub fn cancel_update_download(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    Ok(cancel_update_download_with(&state.update))
}

#[tauri::command(async)]
pub fn set_auto_check_updates(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<UpdateStatus, String> {
    Ok(set_auto_check_updates_with(&state.update, enabled))
}

#[tauri::command(async)]
pub fn open_update_release(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let url = release_url_for(&state.update);
    if !is_release_url_allowed(&url) {
        return Err("更新页面地址无效".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn show_downloaded_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let Some(path) = reveal_target_for(&state.update) else {
        return Ok(());
    };
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|error| error.to_string())
}

pub(crate) fn package_version() -> String {
    crate::app_context().package_info().version.to_string()
}

pub fn current_version() -> String {
    if cfg!(debug_assertions) {
        std::env::var("ITSUKA_UPDATE_CURRENT_VERSION")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(package_version)
    } else {
        package_version()
    }
}

pub fn default_service() -> Arc<UpdateService> {
    let temp = std::env::temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    Arc::new(UpdateService::new(crate::update::service::UpdateOptions {
        current_version: current_version(),
        state_path: temp.join(format!("itsuka-update-{id}.json")),
        downloads_dir: temp.join(format!("itsuka-downloads-{id}")),
        repo: ("ItsukaKotori".to_string(), "ItsukaComic".to_string()),
        packaged: false,
        now: Arc::new(crate::clock::now_millis),
        transport: Arc::new(
            crate::update::transport::ReqwestTransport::new(&current_version())
                .expect("reqwest client"),
        ),
    }))
}

pub fn service_for_data_dir(data_dir: &std::path::Path) -> Arc<UpdateService> {
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
        .unwrap_or_else(std::env::temp_dir);
    Arc::new(UpdateService::new(crate::update::service::UpdateOptions {
        current_version: current_version(),
        state_path: data_dir.join("update-state.json"),
        downloads_dir: downloads,
        repo: ("ItsukaKotori".to_string(), "ItsukaComic".to_string()),
        packaged: !cfg!(debug_assertions),
        now: Arc::new(crate::clock::now_millis),
        transport: Arc::new(
            crate::update::transport::ReqwestTransport::new(&current_version())
                .expect("reqwest client"),
        ),
    }))
}

/// 在 macOS 上直接安装已校验的更新：挂载 dmg、暂存新版、退出后由脚本替换并重启。
/// 任何失败都回退为在 Finder 中显示安装包，返回结构化结果让前端提示。
#[tauri::command(async)]
pub async fn install_downloaded_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInstallResult, String> {
    let Some(dmg) = reveal_target_for(&state.update) else {
        return Ok(UpdateInstallResult::fallback("尚未下载可安装的更新"));
    };
    let current_exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(_) => {
            let _ = app.opener().reveal_item_in_dir(&dmg);
            return Ok(UpdateInstallResult::fallback(
                "无法定位当前应用，已改为在 Finder 中显示安装包",
            ));
        }
    };
    match prepare_install(&dmg, &current_exe) {
        Ok(plan) => match spawn_installer(&plan, std::process::id()) {
            Ok(()) => {
                let handle = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    handle.exit(0);
                });
                Ok(UpdateInstallResult::started())
            }
            Err(error) => {
                plan.cleanup();
                let _ = app.opener().reveal_item_in_dir(&dmg);
                Ok(UpdateInstallResult::fallback(format!(
                    "{error}，已改为在 Finder 中显示安装包"
                )))
            }
        },
        Err(error) => {
            let _ = app.opener().reveal_item_in_dir(&dmg);
            Ok(UpdateInstallResult::fallback(format!(
                "{error}，已改为在 Finder 中显示安装包"
            )))
        }
    }
}
