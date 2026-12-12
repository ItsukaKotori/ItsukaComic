//! 更新状态持久化（`<data_dir>/update-state.json`）。

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::version::{MAX_RELEASE_NOTES_LENGTH, is_repo_asset_url};
use crate::clock::now_millis;

const URL_FIELDS: [&str; 3] = ["releaseUrl", "zipUrl", "sha256Url"];
const REQUIRED_FIELDS: [&str; 9] = [
    "version",
    "tag",
    "name",
    "releaseUrl",
    "publishedAt",
    "assetName",
    "checksumName",
    "zipUrl",
    "sha256Url",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRelease {
    pub version: String,
    pub tag: String,
    pub name: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: String,
    pub checksum_name: String,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedUpdate {
    pub version: String,
    pub tag: String,
    pub name: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: String,
    pub checksum_name: String,
    pub notes: String,
    pub zip_url: String,
    pub sha256_url: String,
}

impl CachedUpdate {
    pub fn release(&self) -> UpdateRelease {
        UpdateRelease {
            version: self.version.clone(),
            tag: self.tag.clone(),
            name: self.name.clone(),
            release_url: self.release_url.clone(),
            published_at: self.published_at.clone(),
            asset_name: self.asset_name.clone(),
            checksum_name: self.checksum_name.clone(),
            notes: self.notes.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStateFile {
    pub version: u32,
    pub auto_check: bool,
    pub last_check_at: Option<String>,
    pub latest: Option<CachedUpdate>,
}

impl Default for UpdateStateFile {
    fn default() -> Self {
        Self {
            version: 1,
            auto_check: true,
            last_check_at: None,
            latest: None,
        }
    }
}

pub struct UpdateStateStore {
    file_path: PathBuf,
    state: Mutex<UpdateStateFile>,
    flush_lock: Mutex<()>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

impl UpdateStateStore {
    pub fn new(file_path: PathBuf) -> Self {
        let store = Self {
            file_path,
            state: Mutex::new(UpdateStateFile::default()),
            flush_lock: Mutex::new(()),
        };
        store.load();
        store
    }

    pub fn get(&self) -> UpdateStateFile {
        lock(&self.state).clone()
    }

    pub fn set_auto_check(&self, enabled: bool) {
        lock(&self.state).auto_check = enabled;
        self.flush();
    }

    pub fn record_check(&self, latest: Option<CachedUpdate>, at: String) {
        {
            let mut state = lock(&self.state);
            state.latest = latest.and_then(sanitize_update);
            state.last_check_at = Some(at);
        }
        self.flush();
    }

    pub fn flush(&self) {
        let _flush = lock(&self.flush_lock);
        let payload = {
            let state = lock(&self.state);
            match serde_json::to_vec(&*state) {
                Ok(payload) => payload,
                Err(_) => return,
            }
        };
        let Some(parent) = self.file_path.parent() else {
            return;
        };
        if fs::create_dir_all(parent).is_err() {
            return;
        }
        let temp_path = PathBuf::from(format!("{}.tmp", self.file_path.display()));
        if fs::write(&temp_path, payload).is_err() {
            let _ = fs::remove_file(&temp_path);
            return;
        }
        if fs::rename(&temp_path, &self.file_path).is_err() {
            let _ = fs::remove_file(&temp_path);
        }
    }

    fn load(&self) {
        let Ok(bytes) = fs::read(&self.file_path) else {
            return;
        };
        let parsed: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => {
                self.rename_corrupt();
                return;
            }
        };
        let Some(object) = parsed.as_object() else {
            self.rename_corrupt();
            return;
        };
        if object.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
            self.rename_corrupt();
            return;
        }
        let auto_check = object
            .get("autoCheck")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true);
        let last_check_at = object
            .get("lastCheckAt")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string);
        let latest = object.get("latest").and_then(sanitize_value);
        let mut state = lock(&self.state);
        state.auto_check = auto_check;
        state.last_check_at = last_check_at;
        state.latest = latest;
    }

    fn rename_corrupt(&self) {
        let target = PathBuf::from(format!(
            "{}.corrupt-{}",
            self.file_path.display(),
            now_millis()
        ));
        let _ = fs::rename(&self.file_path, target);
    }
}

fn sanitize_update(update: CachedUpdate) -> Option<CachedUpdate> {
    let value = serde_json::to_value(&update).ok()?;
    sanitize_value(&value)
}

fn sanitize_value(value: &serde_json::Value) -> Option<CachedUpdate> {
    let object = value.as_object()?;
    let field = |name: &str| -> Option<String> {
        object
            .get(name)
            .and_then(serde_json::Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    for name in REQUIRED_FIELDS {
        field(name)?;
    }
    for name in URL_FIELDS {
        if !is_repo_asset_url(&field(name)?) {
            return None;
        }
    }
    let notes = object
        .get("notes")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .chars()
        .take(MAX_RELEASE_NOTES_LENGTH)
        .collect::<String>();
    Some(CachedUpdate {
        version: field("version")?,
        tag: field("tag")?,
        name: field("name")?,
        release_url: field("releaseUrl")?,
        published_at: field("publishedAt")?,
        asset_name: field("assetName")?,
        checksum_name: field("checksumName")?,
        notes,
        zip_url: field("zipUrl")?,
        sha256_url: field("sha256Url")?,
    })
}
