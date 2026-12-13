//! 最近临时打开的压缩包历史（`<data_dir>/recent-archives.json`）。
//!
//! 文件格式与 Electron 完全一致：`{ version: 1, entries: [...] }`，最多 20 条，
//! 最新的在前。读取时逐条校验并丢弃坏条目；整份文件坏掉时改名保留、重新开始。
//! 进度更新防抖 2 秒落盘，其余操作立即写入。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::clock::{now_iso, now_millis};

const DEFAULT_MAX_ENTRIES: usize = 20;
const PROGRESS_FLUSH: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentArchive {
    pub path: String,
    pub display_name: String,
    pub page_count: usize,
    pub last_page_index: usize,
    pub last_opened_at: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub missing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentArchiveOpenInput {
    pub path: String,
    pub display_name: String,
    pub page_count: usize,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentArchiveEntry {
    path: String,
    display_name: String,
    page_count: usize,
    last_page_index: usize,
    last_opened_at: String,
    size: u64,
    mtime_ms: u64,
}

#[derive(Serialize)]
struct RecentArchivesFile<'a> {
    version: u32,
    entries: &'a [RecentArchiveEntry],
}

struct StoreState {
    entries: Vec<RecentArchiveEntry>,
    flush_pending: bool,
    generation: u64,
    temp_seq: u64,
}

pub struct RecentArchivesStore {
    file_path: Option<PathBuf>,
    max_entries: usize,
    state: Arc<Mutex<StoreState>>,
    io_lock: Arc<Mutex<()>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

impl RecentArchivesStore {
    pub fn new(file_path: PathBuf) -> Self {
        Self::with_max_entries(file_path, DEFAULT_MAX_ENTRIES)
    }

    /// 不落盘的存储，供不含真实数据目录的构造使用（测试）。
    pub fn in_memory() -> Self {
        Self {
            file_path: None,
            max_entries: DEFAULT_MAX_ENTRIES,
            state: Arc::new(Mutex::new(StoreState {
                entries: Vec::new(),
                flush_pending: false,
                generation: 0,
                temp_seq: 0,
            })),
            io_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn with_max_entries(file_path: PathBuf, max_entries: usize) -> Self {
        let store = Self {
            file_path: Some(file_path),
            max_entries: max_entries.max(1),
            state: Arc::new(Mutex::new(StoreState {
                entries: Vec::new(),
                flush_pending: false,
                generation: 0,
                temp_seq: 0,
            })),
            io_lock: Arc::new(Mutex::new(())),
        };
        store.load();
        store
    }

    pub fn list(&self) -> Vec<RecentArchive> {
        let state = lock(&self.state);
        state
            .entries
            .iter()
            .map(|entry| RecentArchive {
                path: entry.path.clone(),
                display_name: entry.display_name.clone(),
                page_count: entry.page_count,
                last_page_index: entry.last_page_index,
                last_opened_at: entry.last_opened_at.clone(),
                size: entry.size,
                mtime_ms: entry.mtime_ms,
                missing: !Path::new(&entry.path).exists(),
            })
            .collect()
    }

    pub fn record_open(&self, input: RecentArchiveOpenInput) -> RecentArchive {
        let page_count = input.page_count;
        let size = input.size;
        let mtime_ms = input.mtime_ms;
        let mut entry = RecentArchiveEntry {
            path: input.path,
            display_name: input.display_name,
            page_count,
            last_page_index: 0,
            last_opened_at: now_iso(),
            size,
            mtime_ms,
        };
        {
            let mut state = lock(&self.state);
            if let Some(index) = state
                .entries
                .iter()
                .position(|existing| existing.path == entry.path)
            {
                let existing = state.entries.remove(index);
                if existing.size == size && existing.mtime_ms == mtime_ms {
                    entry.last_page_index = clamp_page(existing.last_page_index, page_count);
                }
            }
            state.entries.insert(0, entry);
            state.entries.truncate(self.max_entries);
        }
        self.flush();
        self.list()
            .into_iter()
            .next()
            .expect("record_open always inserts an entry")
    }

    pub fn update_progress(&self, path: &str, page: usize) {
        let scheduled_gen = {
            let mut state = lock(&self.state);
            let Some(entry) = state.entries.iter_mut().find(|entry| entry.path == path) else {
                return;
            };
            entry.last_page_index = clamp_page(page, entry.page_count);
            if state.flush_pending {
                None
            } else {
                state.flush_pending = true;
                Some(state.generation)
            }
        };
        if let Some(expected_gen) = scheduled_gen
            && let Some(file_path) = self.file_path.clone()
        {
            let state = Arc::clone(&self.state);
            let io_lock = Arc::clone(&self.io_lock);
            std::thread::spawn(move || {
                std::thread::sleep(PROGRESS_FLUSH);
                flush_state_if_pending(&file_path, &state, &io_lock, expected_gen);
            });
        }
    }

    pub fn remove(&self, path: &str) {
        {
            let mut state = lock(&self.state);
            state.entries.retain(|entry| entry.path != path);
        }
        self.flush();
    }

    pub fn clear(&self) {
        {
            let mut state = lock(&self.state);
            state.entries.clear();
        }
        self.flush();
    }

    /// 从磁盘重新加载（恢复备份后调用）；递增代际号以取消尚未醒来的防抖刷盘。
    pub fn reload(&self) {
        let _io = lock(&self.io_lock);
        {
            let mut state = lock(&self.state);
            state.generation = state.generation.wrapping_add(1);
            state.flush_pending = false;
            state.entries.clear();
        }
        self.load();
    }

    /// 立即把当前内存状态写盘（测试与退出时使用）。
    pub fn flush(&self) {
        if let Some(file_path) = &self.file_path {
            flush_state(file_path, &self.state, &self.io_lock);
        }
    }

    fn load(&self) {
        let Some(file_path) = &self.file_path else {
            return;
        };
        if !file_path.is_file() {
            return;
        }
        let bytes = match std::fs::read(file_path) {
            Ok(bytes) => bytes,
            Err(_) => {
                self.rename_corrupt();
                return;
            }
        };
        let parsed: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => {
                self.rename_corrupt();
                return;
            }
        };
        if parsed.get("version").and_then(|value| value.as_u64()) != Some(1)
            || !parsed
                .get("entries")
                .map(serde_json::Value::is_array)
                .unwrap_or(false)
        {
            self.rename_corrupt();
            return;
        }
        let raw_entries = parsed
            .get("entries")
            .and_then(serde_json::Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut entries = Vec::new();
        let mut seen = HashSet::new();
        for raw in raw_entries {
            let Some(entry) = sanitize_entry(&raw) else {
                continue;
            };
            if !seen.insert(entry.path.clone()) {
                continue;
            }
            entries.push(entry);
        }
        entries.sort_by(|left, right| right.last_opened_at.cmp(&left.last_opened_at));
        entries.truncate(self.max_entries);
        lock(&self.state).entries = entries;
    }

    fn rename_corrupt(&self) {
        let Some(file_path) = &self.file_path else {
            return;
        };
        let target = PathBuf::from(format!("{}.corrupt-{}", file_path.display(), now_millis()));
        let _ = std::fs::rename(file_path, target);
    }
}

impl Drop for RecentArchivesStore {
    fn drop(&mut self) {
        self.flush();
    }
}

fn flush_state(file_path: &Path, state: &Arc<Mutex<StoreState>>, io_lock: &Arc<Mutex<()>>) {
    let _io = lock(io_lock);
    let (payload, temp_path) = {
        let mut state = lock(state);
        state.flush_pending = false;
        let payload = match serde_json::to_vec(&RecentArchivesFile {
            version: 1,
            entries: &state.entries,
        }) {
            Ok(payload) => payload,
            Err(_) => return,
        };
        let sequence = state.temp_seq;
        state.temp_seq += 1;
        (
            payload,
            PathBuf::from(format!(
                "{}.{}.{}.tmp",
                file_path.display(),
                std::process::id(),
                sequence
            )),
        )
    };
    write_recent_file(file_path, &temp_path, &payload);
}

fn flush_state_if_pending(
    file_path: &Path,
    state: &Arc<Mutex<StoreState>>,
    io_lock: &Arc<Mutex<()>>,
    expected_gen: u64,
) {
    let _io = lock(io_lock);
    let (payload, temp_path) = {
        let mut state = lock(state);
        if !state.flush_pending || state.generation != expected_gen {
            return;
        }
        state.flush_pending = false;
        let payload = match serde_json::to_vec(&RecentArchivesFile {
            version: 1,
            entries: &state.entries,
        }) {
            Ok(payload) => payload,
            Err(_) => return,
        };
        let sequence = state.temp_seq;
        state.temp_seq += 1;
        (
            payload,
            PathBuf::from(format!(
                "{}.{}.{}.tmp",
                file_path.display(),
                std::process::id(),
                sequence
            )),
        )
    };
    write_recent_file(file_path, &temp_path, &payload);
}

fn write_recent_file(file_path: &Path, temp_path: &Path, payload: &[u8]) {
    if let Some(parent) = file_path.parent()
        && std::fs::create_dir_all(parent).is_err()
    {
        return;
    }
    if std::fs::write(temp_path, payload).is_err() {
        let _ = std::fs::remove_file(temp_path);
        return;
    }
    if std::fs::rename(temp_path, file_path).is_err() {
        let _ = std::fs::remove_file(temp_path);
    }
}

fn sanitize_entry(value: &serde_json::Value) -> Option<RecentArchiveEntry> {
    let object = value.as_object()?;
    let path = object.get("path")?.as_str()?;
    let display_name = object.get("displayName")?.as_str()?;
    let last_opened_at = object.get("lastOpenedAt")?.as_str()?;
    let page_count = object.get("pageCount")?.as_i64()?;
    let last_page_index = object.get("lastPageIndex")?.as_i64()?;
    let size = object.get("size")?.as_f64()?;
    let mtime_ms = object.get("mtimeMs")?.as_f64()?;
    if path.is_empty() || display_name.is_empty() || last_opened_at.is_empty() {
        return None;
    }
    if !size.is_finite() || !mtime_ms.is_finite() {
        return None;
    }
    let page_count = page_count.max(0) as usize;
    Some(RecentArchiveEntry {
        path: path.to_string(),
        display_name: display_name.to_string(),
        page_count,
        last_page_index: clamp_page(last_page_index.max(0) as usize, page_count),
        last_opened_at: last_opened_at.to_string(),
        size: size.max(0.0) as u64,
        mtime_ms: mtime_ms.max(0.0) as u64,
    })
}

fn clamp_page(page: usize, page_count: usize) -> usize {
    page.min(page_count.saturating_sub(1))
}

#[cfg(test)]
mod generation_tests {
    use super::*;
    use std::fs;

    const ENTRY: &str = r#"{"version":1,"entries":[{"path":"/a.zip","displayName":"a.zip","pageCount":3,"lastPageIndex":0,"lastOpenedAt":"2026-01-01T00:00:00.000Z","size":10,"mtimeMs":1}]}"#;

    #[test]
    fn reload_cancels_pending_debounced_flush() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recent-archives.json");
        fs::write(&file, ENTRY).unwrap();
        let store = RecentArchivesStore::new(file.clone());
        assert_eq!(store.list().len(), 1);

        // 排入一次 2 秒后的防抖刷盘。
        store.update_progress("/a.zip", 1);

        // 模拟恢复：文件被外部替换，然后 reload。
        fs::write(&file, r#"{"version":1,"entries":[]}"#).unwrap();
        store.reload();
        assert!(store.list().is_empty());

        std::thread::sleep(PROGRESS_FLUSH + Duration::from_millis(600));
        let bytes = fs::read(&file).unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            parsed["entries"].as_array().unwrap().len(),
            0,
            "stale debounced flush must not overwrite the reloaded file"
        );
    }
}
