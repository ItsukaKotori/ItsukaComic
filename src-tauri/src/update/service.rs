//! 更新服务：GitHub Release 检查、状态机与事件；下载在 [`UpdateService::download`]。

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use serde_json::Value;

use super::state::{CachedUpdate, UpdateRelease, UpdateStateStore};
use super::transport::UpdateTransport;
use super::version::{MAX_RELEASE_NOTES_LENGTH, is_https_url, is_newer_version, parse_version};
use crate::clock::{iso_8601, parse_iso_millis};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const DMG_ASSET_NAME: &str = "ItsukaComic-mac-arm64.dmg";
const SHA256_ASSET_NAME: &str = "ItsukaComic-mac-arm64.dmg.sha256";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum UpdatePhase {
    #[default]
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Downloaded,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub file_name: String,
    pub received: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloaded {
    pub tag: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub phase: UpdatePhase,
    pub current_version: String,
    pub auto_check: bool,
    pub latest: Option<UpdateRelease>,
    pub download: Option<UpdateDownloadProgress>,
    pub downloaded: Option<UpdateDownloaded>,
    pub error: Option<String>,
}

pub struct UpdateOptions {
    pub current_version: String,
    pub state_path: PathBuf,
    pub downloads_dir: PathBuf,
    pub repo: (String, String),
    pub packaged: bool,
    pub now: Arc<dyn Fn() -> u128 + Send + Sync>,
    pub transport: Arc<dyn UpdateTransport>,
}

#[derive(Default)]
struct RuntimeState {
    phase: UpdatePhase,
    latest: Option<CachedUpdate>,
    download: Option<UpdateDownloadProgress>,
    downloaded: Option<UpdateDownloaded>,
    error: Option<String>,
    check_inflight: bool,
    download_inflight: bool,
}

impl RuntimeState {
    fn completed_phase(&self) -> UpdatePhase {
        if self.downloaded.is_some() {
            UpdatePhase::Downloaded
        } else if self.latest.is_some() {
            UpdatePhase::Available
        } else {
            UpdatePhase::Error
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

type StatusListener = Arc<dyn Fn(UpdateStatus) + Send + Sync>;

pub struct UpdateService {
    options: UpdateOptions,
    state: UpdateStateStore,
    runtime: Mutex<RuntimeState>,
    listeners: Mutex<Vec<StatusListener>>,
}

impl UpdateService {
    pub fn new(options: UpdateOptions) -> Self {
        let state = UpdateStateStore::new(options.state_path.clone());
        let cached = state.get();
        let (phase, latest) = if cached
            .latest
            .as_ref()
            .is_some_and(|release| is_newer_version(&options.current_version, &release.version))
        {
            (UpdatePhase::Available, cached.latest)
        } else if cached.last_check_at.is_some() {
            (UpdatePhase::UpToDate, None)
        } else {
            (UpdatePhase::Idle, None)
        };
        Self {
            options,
            state,
            runtime: Mutex::new(RuntimeState {
                phase,
                latest,
                ..RuntimeState::default()
            }),
            listeners: Mutex::new(Vec::new()),
        }
    }

    pub fn get_status(&self) -> UpdateStatus {
        let runtime = lock(&self.runtime);
        self.status_with(&runtime)
    }

    pub fn set_on_change(&self, listener: Arc<dyn Fn(UpdateStatus) + Send + Sync>) {
        lock(&self.listeners).push(listener);
    }

    pub fn set_auto_check(&self, enabled: bool) -> UpdateStatus {
        self.state.set_auto_check(enabled);
        self.emit();
        self.get_status()
    }

    pub async fn check(&self, auto: bool) -> UpdateStatus {
        {
            let mut runtime = lock(&self.runtime);
            if runtime.download_inflight || runtime.check_inflight {
                return self.status_with(&runtime);
            }
            if auto {
                let state = self.state.get();
                if !self.options.packaged || !state.auto_check || self.checked_recently(&state) {
                    return self.status_with(&runtime);
                }
            }
            runtime.check_inflight = true;
            runtime.phase = UpdatePhase::Checking;
            runtime.error = None;
        }
        self.emit();

        let url = self.release_api_url();
        let fetched = self
            .options
            .transport
            .fetch_json(&url)
            .await
            .and_then(|payload| parse_release(&payload));
        let succeeded = fetched.is_ok();
        let now = (self.options.now)();
        let recorded = {
            let mut runtime = lock(&self.runtime);
            runtime.check_inflight = false;
            match fetched {
                Ok(release) => {
                    if is_newer_version(&self.options.current_version, &release.version) {
                        if runtime
                            .downloaded
                            .as_ref()
                            .is_some_and(|downloaded| downloaded.tag != release.tag)
                        {
                            runtime.downloaded = None;
                        }
                        let phase = if runtime
                            .downloaded
                            .as_ref()
                            .is_some_and(|downloaded| downloaded.tag == release.tag)
                        {
                            UpdatePhase::Downloaded
                        } else {
                            UpdatePhase::Available
                        };
                        runtime.phase = phase;
                        runtime.latest = Some(release.clone());
                        runtime.error = None;
                        Some(release)
                    } else {
                        runtime.latest = None;
                        runtime.downloaded = None;
                        runtime.phase = UpdatePhase::UpToDate;
                        runtime.error = None;
                        None
                    }
                }
                Err(message) => {
                    runtime.phase = runtime.completed_phase();
                    runtime.error = Some(message);
                    None
                }
            }
        };
        if succeeded {
            self.state.record_check(recorded, iso_8601(now));
        }
        self.emit();
        self.get_status()
    }

    fn checked_recently(&self, state: &super::state::UpdateStateFile) -> bool {
        let Some(checked) = state.last_check_at.as_deref().and_then(parse_iso_millis) else {
            return false;
        };
        let now = (self.options.now)() as i64;
        let age = now - checked;
        (0..DAY_MS).contains(&age)
    }

    fn release_api_url(&self) -> String {
        format!(
            "https://api.github.com/repos/{}/{}",
            self.options.repo.0, self.options.repo.1
        ) + "/releases/latest"
    }

    fn status_with(&self, runtime: &RuntimeState) -> UpdateStatus {
        UpdateStatus {
            phase: runtime.phase,
            current_version: self.options.current_version.clone(),
            auto_check: self.state.get().auto_check,
            latest: runtime.latest.as_ref().map(CachedUpdate::release),
            download: runtime.download.clone(),
            downloaded: runtime.downloaded.clone(),
            error: runtime.error.clone(),
        }
    }

    fn emit(&self) {
        let status = self.get_status();
        let listeners: Vec<_> = lock(&self.listeners).clone();
        for listener in listeners {
            let _ =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| listener(status.clone())));
        }
    }
}

/// 解析 GitHub `releases/latest` 响应；错误文案与 Electron 一致。
pub fn parse_release(payload: &Value) -> Result<CachedUpdate, String> {
    let Some(object) = payload.as_object() else {
        return Err("GitHub 返回的数据无法解析".to_string());
    };
    if object.get("draft").and_then(Value::as_bool) == Some(true)
        || object.get("prerelease").and_then(Value::as_bool) == Some(true)
    {
        return Err("最新 Release 不是正式版本".to_string());
    }
    let Some(tag) = object.get("tag_name").and_then(Value::as_str) else {
        return Err("Release 版本号无法解析".to_string());
    };
    let Some(parsed) = parse_version(tag) else {
        return Err("Release 版本号无法解析".to_string());
    };
    let Some(release_url) = object.get("html_url").and_then(Value::as_str) else {
        return Err("GitHub 返回的数据不完整".to_string());
    };
    if !is_https_url(release_url) {
        return Err("GitHub 返回的数据不完整".to_string());
    }
    let Some(published_at) = object
        .get("published_at")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
    else {
        return Err("GitHub 返回的数据不完整".to_string());
    };
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(tag);
    let assets = object
        .get("assets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let zip_url = find_asset_url(&assets, DMG_ASSET_NAME)
        .ok_or_else(|| "最新 Release 缺少更新文件".to_string())?;
    let sha256_url = find_asset_url(&assets, SHA256_ASSET_NAME)
        .ok_or_else(|| "最新 Release 缺少更新文件".to_string())?;
    let notes = object
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .take(MAX_RELEASE_NOTES_LENGTH)
        .collect::<String>();

    Ok(CachedUpdate {
        version: format!("{}.{}.{}", parsed[0], parsed[1], parsed[2]),
        tag: tag.to_string(),
        name: name.to_string(),
        release_url: release_url.to_string(),
        published_at: published_at.to_string(),
        asset_name: DMG_ASSET_NAME.to_string(),
        checksum_name: SHA256_ASSET_NAME.to_string(),
        notes,
        zip_url: zip_url.to_string(),
        sha256_url: sha256_url.to_string(),
    })
}

fn find_asset_url(assets: &[Value], name: &str) -> Option<String> {
    assets.iter().find_map(|asset| {
        let url = asset.get("browser_download_url")?.as_str()?;
        if asset.get("name")?.as_str()? != name || !is_https_url(url) {
            return None;
        }
        Some(url.to_string())
    })
}
