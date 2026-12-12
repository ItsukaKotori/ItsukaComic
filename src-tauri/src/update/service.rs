//! 更新服务：GitHub Release 检查、状态机与事件；下载在 [`UpdateService::download`]。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::state::{CachedUpdate, UpdateRelease, UpdateStateStore};
use super::transport::{CancelToken, UpdateTransport};
use super::version::{
    MAX_RELEASE_NOTES_LENGTH, is_newer_version, is_repo_asset_url, parse_checksum, parse_version,
};
use crate::clock::{iso_8601, parse_iso_millis};
use tokio::sync::watch;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest: Option<UpdateRelease>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download: Option<UpdateDownloadProgress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded: Option<UpdateDownloaded>,
    #[serde(skip_serializing_if = "Option::is_none")]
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
    download_cancel: Option<CancelToken>,
    last_progress_emit: i64,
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

async fn wait_until_idle(sender: &watch::Sender<bool>) {
    let mut receiver = sender.subscribe();
    while *receiver.borrow() {
        if receiver.changed().await.is_err() {
            break;
        }
    }
}

pub struct UpdateService {
    options: UpdateOptions,
    state: UpdateStateStore,
    runtime: Mutex<RuntimeState>,
    listeners: Mutex<Vec<StatusListener>>,
    check_active: watch::Sender<bool>,
    download_active: watch::Sender<bool>,
}

impl UpdateService {
    pub fn new(options: UpdateOptions) -> Self {
        cleanup_stale_parts(&options.downloads_dir);
        let state = UpdateStateStore::new(options.state_path.clone());
        let cached = state.get();
        let (phase, latest) = if cached
            .latest
            .as_ref()
            .is_some_and(|release| is_newer_version(&options.current_version, &release.version))
        {
            (UpdatePhase::Available, cached.latest)
        } else if cached
            .last_check_at
            .as_deref()
            .and_then(parse_iso_millis)
            .is_some()
        {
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
            check_active: watch::channel(false).0,
            download_active: watch::channel(false).0,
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
        if *self.check_active.borrow() {
            wait_until_idle(&self.check_active).await;
            return self.get_status();
        }
        let started = {
            let mut runtime = lock(&self.runtime);
            if runtime.download_inflight {
                return self.status_with(&runtime);
            }
            if runtime.check_inflight {
                false
            } else {
                if auto {
                    let state = self.state.get();
                    if !self.options.packaged || !state.auto_check || self.checked_recently(&state)
                    {
                        return self.status_with(&runtime);
                    }
                }
                runtime.check_inflight = true;
                runtime.phase = UpdatePhase::Checking;
                runtime.error = None;
                true
            }
        };
        if !started {
            wait_until_idle(&self.check_active).await;
            return self.get_status();
        }
        self.check_active.send(true).ok();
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
        self.check_active.send(false).ok();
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
    if !is_repo_asset_url(release_url) {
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
        if asset.get("name")?.as_str()? != name || !is_repo_asset_url(url) {
            return None;
        }
        Some(url.to_string())
    })
}

const PROGRESS_EMIT_MS: i64 = 200;

enum ChecksumError {
    Cancelled,
    Missing,
    Failure(String),
}

enum RefreshError {
    Cancelled,
    Failed,
}

enum HashError {
    Cancelled,
    Failed,
}

impl UpdateService {
    pub async fn download(&self) -> UpdateStatus {
        if *self.check_active.borrow() {
            wait_until_idle(&self.check_active).await;
        }
        if *self.download_active.borrow() {
            wait_until_idle(&self.download_active).await;
            return self.get_status();
        }
        let setup = {
            let mut runtime = lock(&self.runtime);
            if runtime.download_inflight {
                None
            } else if let Some(release) = runtime.latest.clone() {
                if runtime
                    .downloaded
                    .as_ref()
                    .is_some_and(|downloaded| downloaded.tag == release.tag)
                {
                    return self.status_with(&runtime);
                }
                let cancel = CancelToken::new();
                let target = resolve_download_target(&self.options.downloads_dir, &release.tag);
                runtime.download_inflight = true;
                runtime.download_cancel = Some(cancel.clone());
                runtime.phase = UpdatePhase::Downloading;
                runtime.error = None;
                runtime.last_progress_emit = (self.options.now)() as i64;
                runtime.download = Some(UpdateDownloadProgress {
                    file_name: target
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    received: 0,
                    total: None,
                });
                Some((release, cancel, target))
            } else {
                runtime.error = Some("当前没有可下载的更新".to_string());
                runtime.phase = runtime.completed_phase();
                drop(runtime);
                self.emit();
                return self.get_status();
            }
        };
        let Some((release, cancel, target)) = setup else {
            wait_until_idle(&self.download_active).await;
            return self.get_status();
        };
        self.download_active.send(true).ok();
        self.emit();

        self.run_download(release, cancel, target).await;

        {
            let mut runtime = lock(&self.runtime);
            runtime.download_inflight = false;
            runtime.download_cancel = None;
        }
        self.download_active.send(false).ok();
        self.emit();
        self.get_status()
    }

    pub fn cancel_download(&self) -> UpdateStatus {
        if let Some(cancel) = lock(&self.runtime).download_cancel.clone() {
            cancel.cancel();
        }
        self.get_status()
    }

    pub fn downloaded_path(&self) -> Option<PathBuf> {
        lock(&self.runtime)
            .downloaded
            .as_ref()
            .map(|downloaded| PathBuf::from(&downloaded.path))
    }

    pub fn latest_release_url(&self) -> Option<String> {
        lock(&self.runtime)
            .latest
            .as_ref()
            .map(|release| release.release_url.clone())
            .or_else(|| {
                Some(format!(
                    "https://github.com/{}/{}/releases",
                    self.options.repo.0, self.options.repo.1
                ))
            })
    }

    async fn run_download(
        &self,
        mut release: CachedUpdate,
        cancel: CancelToken,
        mut target: PathBuf,
    ) {
        if std::fs::create_dir_all(&self.options.downloads_dir).is_err() {
            return self.finish_failure("更新文件下载失败".to_string(), None);
        }
        let mut part = part_path(&target);
        let mut checksum_url = release.sha256_url.clone();
        let mut refreshed_once = false;

        let mut expected = match self.fetch_checksum(&checksum_url, &cancel).await {
            Ok(value) => value,
            Err(ChecksumError::Cancelled) => return self.finish_cancelled(Some(&part)),
            Err(ChecksumError::Missing) => {
                match self
                    .refresh_for_download(&cancel, &mut release, &mut target, &mut part)
                    .await
                {
                    Ok(true) => refreshed_once = true,
                    Ok(false) => {
                        let _ = std::fs::remove_file(&part);
                        lock(&self.runtime).download = None;
                        self.emit();
                        return;
                    }
                    Err(RefreshError::Cancelled) => return self.finish_cancelled(Some(&part)),
                    Err(RefreshError::Failed) => return self.finish_stale(Some(&part)),
                }
                checksum_url = release.sha256_url.clone();
                match self.fetch_checksum(&checksum_url, &cancel).await {
                    Ok(value) => value,
                    Err(ChecksumError::Cancelled) => return self.finish_cancelled(Some(&part)),
                    Err(ChecksumError::Failure(message)) => {
                        return self.finish_failure(message, Some(&part));
                    }
                    Err(ChecksumError::Missing) => return self.finish_stale(Some(&part)),
                }
            }
            Err(ChecksumError::Failure(message)) => {
                return self.finish_failure(message, Some(&part));
            }
        };

        if !is_repo_asset_url(&release.zip_url) {
            return self.finish_failure("更新文件下载失败".to_string(), Some(&part));
        }

        let progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync> = {
            let service = self;
            Arc::new(move |received, total| service.publish_progress(received, total))
        };
        let mut result = self
            .options
            .transport
            .download(&release.zip_url, &part, cancel.clone(), progress.clone())
            .await;

        if let Err(error) = &result
            && error.status == Some(404)
        {
            if refreshed_once {
                return self.finish_stale(Some(&part));
            }
            match self
                .refresh_for_download(&cancel, &mut release, &mut target, &mut part)
                .await
            {
                Ok(true) => {}
                Ok(false) => {
                    let _ = std::fs::remove_file(&part);
                    lock(&self.runtime).download = None;
                    self.emit();
                    return;
                }
                Err(RefreshError::Cancelled) => return self.finish_cancelled(Some(&part)),
                Err(RefreshError::Failed) => return self.finish_stale(Some(&part)),
            }
            if release.sha256_url != checksum_url {
                checksum_url = release.sha256_url.clone();
                match self.fetch_checksum(&checksum_url, &cancel).await {
                    Ok(value) => expected = value,
                    Err(ChecksumError::Cancelled) => return self.finish_cancelled(Some(&part)),
                    Err(_) => return self.finish_stale(Some(&part)),
                }
            }
            if !is_repo_asset_url(&release.zip_url) {
                return self.finish_failure("更新文件下载失败".to_string(), Some(&part));
            }
            result = self
                .options
                .transport
                .download(&release.zip_url, &part, cancel.clone(), progress)
                .await;
            if result
                .as_ref()
                .is_err_and(|error| error.status == Some(404))
            {
                return self.finish_stale(Some(&part));
            }
        }

        match result {
            Ok(()) => {}
            Err(error) if error.cancelled => return self.finish_cancelled(Some(&part)),
            Err(error) => return self.finish_failure(error.message, Some(&part)),
        }

        let (received, total) = lock(&self.runtime)
            .download
            .as_ref()
            .map(|progress| (progress.received, progress.total))
            .unwrap_or((0, None));
        self.publish_progress(received, total);
        self.emit();

        let actual = match hash_file(&part, &cancel) {
            Ok(value) => value,
            Err(HashError::Cancelled) => return self.finish_cancelled(Some(&part)),
            Err(HashError::Failed) => {
                return self.finish_failure("更新文件下载失败".to_string(), Some(&part));
            }
        };
        if cancel.is_cancelled() {
            return self.finish_cancelled(Some(&part));
        }
        if actual != expected {
            return self.finish_failure("更新文件校验失败".to_string(), Some(&part));
        }
        if std::fs::rename(&part, &target).is_err() {
            return self.finish_failure("更新文件下载失败".to_string(), Some(&part));
        }

        {
            let mut runtime = lock(&self.runtime);
            runtime.downloaded = Some(UpdateDownloaded {
                tag: release.tag.clone(),
                path: target.to_string_lossy().into_owned(),
            });
            runtime.latest = Some(release.clone());
            runtime.download = None;
            runtime.phase = UpdatePhase::Downloaded;
            runtime.error = None;
            runtime.download_inflight = false;
            runtime.download_cancel = None;
        }
        self.state
            .record_check(Some(release), iso_8601((self.options.now)()));
    }

    async fn refresh_for_download(
        &self,
        cancel: &CancelToken,
        release: &mut CachedUpdate,
        target: &mut PathBuf,
        part: &mut PathBuf,
    ) -> Result<bool, RefreshError> {
        let refreshed = self.refresh_latest(cancel).await?;
        let Some(refreshed) = refreshed else {
            return Ok(false);
        };
        let changed_tag = refreshed.tag != release.tag;
        *release = refreshed;
        if changed_tag {
            *target = resolve_download_target(&self.options.downloads_dir, &release.tag);
            *part = part_path(target);
            let mut runtime = lock(&self.runtime);
            if let Some(progress) = runtime.download.as_mut() {
                progress.file_name = target
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                progress.received = 0;
                progress.total = None;
            }
            drop(runtime);
            self.emit();
        }
        Ok(true)
    }

    async fn refresh_latest(
        &self,
        cancel: &CancelToken,
    ) -> Result<Option<CachedUpdate>, RefreshError> {
        let url = self.release_api_url();
        let fetched = tokio::select! {
            _ = cancel.cancelled() => return Err(RefreshError::Cancelled),
            fetched = self.options.transport.fetch_json(&url) => {
                fetched.and_then(|payload| parse_release(&payload))
            }
        };
        if cancel.is_cancelled() {
            return Err(RefreshError::Cancelled);
        }
        let release = fetched.map_err(|_| RefreshError::Failed)?;
        let newer = is_newer_version(&self.options.current_version, &release.version);
        {
            let mut runtime = lock(&self.runtime);
            runtime.error = None;
            if newer {
                runtime.latest = Some(release.clone());
            } else {
                runtime.latest = None;
                runtime.downloaded = None;
                runtime.phase = UpdatePhase::UpToDate;
            }
        }
        self.state.record_check(
            newer.then_some(release.clone()),
            iso_8601((self.options.now)()),
        );
        self.emit();
        Ok(newer.then_some(release))
    }

    async fn fetch_checksum(
        &self,
        url: &str,
        cancel: &CancelToken,
    ) -> Result<String, ChecksumError> {
        if !is_repo_asset_url(url) {
            return Err(ChecksumError::Failure("更新文件校验信息无效".to_string()));
        }
        let result = tokio::select! {
            _ = cancel.cancelled() => return Err(ChecksumError::Cancelled),
            result = self.options.transport.fetch_text(url) => result,
        };
        if cancel.is_cancelled() {
            return Err(ChecksumError::Cancelled);
        }
        match result {
            Ok(Some(text)) => parse_checksum(&text)
                .ok_or_else(|| ChecksumError::Failure("更新文件校验信息无效".to_string())),
            Ok(None) => Err(ChecksumError::Missing),
            Err(_) => Err(ChecksumError::Failure("更新文件下载失败".to_string())),
        }
    }

    fn publish_progress(&self, received: u64, total: Option<u64>) {
        let should_emit = {
            let mut runtime = lock(&self.runtime);
            let Some(progress) = runtime.download.as_mut() else {
                return;
            };
            progress.received = received;
            progress.total = total;
            let now = (self.options.now)() as i64;
            if now - runtime.last_progress_emit >= PROGRESS_EMIT_MS {
                runtime.last_progress_emit = now;
                true
            } else {
                false
            }
        };
        if should_emit {
            self.emit();
        }
    }

    fn finish_failure(&self, message: String, part: Option<&Path>) {
        if let Some(part) = part {
            let _ = std::fs::remove_file(part);
        }
        {
            let mut runtime = lock(&self.runtime);
            runtime.download = None;
            runtime.error = Some(message);
            runtime.phase = runtime.completed_phase();
            runtime.download_inflight = false;
            runtime.download_cancel = None;
        }
    }

    fn finish_cancelled(&self, part: Option<&Path>) {
        if let Some(part) = part {
            let _ = std::fs::remove_file(part);
        }
        {
            let mut runtime = lock(&self.runtime);
            runtime.download = None;
            runtime.error = None;
            runtime.phase = runtime.completed_phase();
            runtime.download_inflight = false;
            runtime.download_cancel = None;
        }
    }

    fn finish_stale(&self, part: Option<&Path>) {
        if let Some(part) = part {
            let _ = std::fs::remove_file(part);
        }
        {
            let mut runtime = lock(&self.runtime);
            runtime.download = None;
            runtime.error = Some("更新文件已失效，请重新检查更新".to_string());
            runtime.phase = runtime.completed_phase();
            runtime.download_inflight = false;
            runtime.download_cancel = None;
        }
    }
}

fn resolve_download_target(dir: &Path, tag: &str) -> PathBuf {
    let safe_tag: String = tag
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '-'
            }
        })
        .collect();
    let base = dir.join(format!("ItsukaComic-{safe_tag}-mac-arm64.dmg"));
    if !base.exists() {
        return base;
    }
    for suffix in 2.. {
        let candidate = dir.join(format!("ItsukaComic-{safe_tag}-mac-arm64-{suffix}.dmg"));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn part_path(target: &Path) -> PathBuf {
    PathBuf::from(format!("{}.part", target.display()))
}

fn cleanup_stale_parts(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with("ItsukaComic-")
            && (name.ends_with(".zip.part") || name.ends_with(".dmg.part"))
            && let Err(_) = std::fs::remove_file(entry.path())
        {
            // 启动清理尽力而为。
        }
    }
}

fn hash_file(path: &Path, cancel: &CancelToken) -> Result<String, HashError> {
    let mut file = std::fs::File::open(path).map_err(|_| HashError::Failed)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        if cancel.is_cancelled() {
            return Err(HashError::Cancelled);
        }
        let read = file.read(&mut buffer).map_err(|_| HashError::Failed)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}
