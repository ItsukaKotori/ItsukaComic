//! 页面资源缓存：sha256 key、原子写入、同 key 并发共享一次生成、容量上限与 LRU 淘汰。

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::OnceCell;

/// SQLite `settings` 表里保存缓存上限的键名。
pub const CACHE_LIMIT_SETTING_KEY: &str = "cache.max-bytes";
/// 默认缓存上限：512 MiB。
pub const DEFAULT_CACHE_LIMIT_BYTES: u64 = 512 * 1024 * 1024;
/// 允许设置的非零下限：64 MiB（`0` 表示不限制）。
pub const MIN_CACHE_LIMIT_BYTES: u64 = 64 * 1024 * 1024;
/// 允许设置的上限：16 GiB。
pub const MAX_CACHE_LIMIT_BYTES: u64 = 16 * 1024 * 1024 * 1024;

const TOUCH_THROTTLE: Duration = Duration::from_secs(60);
const STALE_TMP_AGE: Duration = Duration::from_secs(10 * 60);
const MIN_PRUNE_THRESHOLD_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStatus {
    pub bytes: u64,
    pub file_count: usize,
    pub limit_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheClearResult {
    pub freed_bytes: u64,
    pub removed_files: usize,
    pub status: CacheStatus,
}

pub struct AssetCache {
    dir: PathBuf,
    in_flight: Arc<Mutex<HashMap<String, Arc<OnceCell<PathBuf>>>>>,
    decode_gate: tokio::sync::Semaphore,
    max_bytes: Arc<AtomicU64>,
    bytes_written_since_prune: Arc<AtomicU64>,
    prune_running: Arc<AtomicBool>,
    prune_lock: Arc<Mutex<()>>,
}

struct ResetBool(Arc<AtomicBool>);

impl Drop for ResetBool {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl AssetCache {
    pub fn new(dir: PathBuf) -> Self {
        Self::with_limit(dir, DEFAULT_CACHE_LIMIT_BYTES)
    }

    pub fn with_limit(dir: PathBuf, limit_bytes: u64) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self {
            dir,
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            decode_gate: tokio::sync::Semaphore::new(4),
            max_bytes: Arc::new(AtomicU64::new(limit_bytes)),
            bytes_written_since_prune: Arc::new(AtomicU64::new(0)),
            prune_running: Arc::new(AtomicBool::new(false)),
            prune_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn validate_limit_bytes(limit_bytes: u64) -> Result<u64, String> {
        if limit_bytes == 0
            || (MIN_CACHE_LIMIT_BYTES..=MAX_CACHE_LIMIT_BYTES).contains(&limit_bytes)
        {
            return Ok(limit_bytes);
        }
        Err(format!(
            "缓存上限需为 0 或 {}–{} 字节",
            MIN_CACHE_LIMIT_BYTES, MAX_CACHE_LIMIT_BYTES
        ))
    }

    pub fn parse_stored_limit(raw: Option<&str>) -> u64 {
        raw.and_then(|value| value.trim().parse::<u64>().ok())
            .filter(|value| {
                *value == 0 || (MIN_CACHE_LIMIT_BYTES..=MAX_CACHE_LIMIT_BYTES).contains(value)
            })
            .unwrap_or(DEFAULT_CACHE_LIMIT_BYTES)
    }

    pub fn limit_bytes(&self) -> u64 {
        self.max_bytes.load(Ordering::Acquire)
    }

    pub fn set_limit_bytes(&self, limit_bytes: u64) -> CacheStatus {
        self.max_bytes.store(limit_bytes, Ordering::Release);
        self.prune_to_limit()
    }

    pub fn stats(&self) -> CacheStatus {
        let (bytes, file_count) = stats_dir(&self.dir);
        CacheStatus {
            bytes,
            file_count,
            limit_bytes: self.limit_bytes(),
        }
    }

    pub fn prune_to_limit(&self) -> CacheStatus {
        let _guard = self
            .prune_lock
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        prune_dir(&self.dir, &self.max_bytes, &self.in_flight);
        self.bytes_written_since_prune.store(0, Ordering::Release);
        self.stats()
    }

    /// 异步执行一次淘汰，不阻塞调用线程；可在无 Tokio 运行时的同步线程安全调用。
    pub fn prune_in_background(&self) {
        if self
            .prune_running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let dir = self.dir.clone();
        let max_bytes = Arc::clone(&self.max_bytes);
        let in_flight = Arc::clone(&self.in_flight);
        let running = Arc::clone(&self.prune_running);
        let written = Arc::clone(&self.bytes_written_since_prune);
        let prune_lock = Arc::clone(&self.prune_lock);
        if std::thread::Builder::new()
            .name("itsuka-cache-prune".to_string())
            .spawn(move || {
                let _reset = ResetBool(running);
                let _guard = prune_lock
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner());
                prune_dir(&dir, &max_bytes, &in_flight);
                written.store(0, Ordering::Release);
            })
            .is_err()
        {
            self.prune_running.store(false, Ordering::Release);
        }
    }

    pub fn clear(&self) -> CacheClearResult {
        let _guard = self
            .prune_lock
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let in_flight: HashSet<String> = self
            .in_flight
            .lock()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        let now = SystemTime::now();
        let mut freed_bytes = 0u64;
        let mut removed_files = 0usize;
        for entry in scan_entries(&self.dir) {
            if in_flight.contains(&entry.key) {
                continue;
            }
            match entry.kind {
                EntryKind::Webp => {
                    if std::fs::remove_file(&entry.path).is_ok() {
                        freed_bytes += entry.size;
                        removed_files += 1;
                    }
                }
                EntryKind::Tmp => {
                    let age = now.duration_since(entry.modified).unwrap_or_default();
                    if age >= STALE_TMP_AGE {
                        let _ = std::fs::remove_file(&entry.path);
                    }
                }
            }
        }
        self.bytes_written_since_prune.store(0, Ordering::Release);
        CacheClearResult {
            freed_bytes,
            removed_files,
            status: self.stats(),
        }
    }

    pub async fn decode_permit(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.decode_gate
            .acquire()
            .await
            .expect("asset cache semaphore closed")
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn key(key_parts: &[String]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(key_parts.join("\0").as_bytes());
        format!("{:x}", hasher.finalize())
    }

    pub async fn cached_webp<F, Fut>(
        &self,
        key_parts: &[String],
        produce: F,
    ) -> Result<PathBuf, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let key = Self::key(key_parts);
        let target = self.dir.join(format!("{key}.webp"));
        if target.is_file() {
            if crate::images::image_size(&target).is_some() {
                touch_if_stale(&target);
                return Ok(target);
            }
            let _ = std::fs::remove_file(&target);
        }

        let cell = {
            let mut in_flight = self
                .in_flight
                .lock()
                .map_err(|_| "asset cache poisoned".to_string())?;
            in_flight
                .entry(key.clone())
                .or_insert_with(|| Arc::new(OnceCell::new()))
                .clone()
        };

        let dir = self.dir.clone();
        let key_for_remove = key.clone();
        let produced_bytes = Arc::new(AtomicU64::new(0));
        let counter = Arc::clone(&produced_bytes);
        let result = cell
            .get_or_try_init(|| async move {
                if target.is_file() {
                    return Ok(target);
                }
                let data = produce().await?;
                counter.fetch_add(data.len() as u64, Ordering::AcqRel);
                tokio::fs::create_dir_all(&dir)
                    .await
                    .map_err(|error| error.to_string())?;
                let temp = dir.join(format!("{key}.{}.tmp", std::process::id()));
                tokio::fs::write(&temp, &data)
                    .await
                    .map_err(|error| error.to_string())?;
                tokio::fs::rename(&temp, &target)
                    .await
                    .map_err(|error| error.to_string())?;
                Ok(target)
            })
            .await
            .cloned();

        if let Ok(mut in_flight) = self.in_flight.lock()
            && in_flight
                .get(&key_for_remove)
                .is_some_and(|current| Arc::ptr_eq(current, &cell))
        {
            in_flight.remove(&key_for_remove);
        }
        let written = produced_bytes.load(Ordering::Acquire);
        if result.is_ok() && written > 0 {
            self.after_write(written);
        }
        result
    }

    /// 写入新缓存后累计字节数，超过阈值时后台淘汰一次。
    fn after_write(&self, bytes: u64) {
        let limit = self.limit_bytes();
        if limit == 0 {
            return;
        }
        let total = self
            .bytes_written_since_prune
            .fetch_add(bytes, Ordering::AcqRel)
            + bytes;
        let threshold = MIN_PRUNE_THRESHOLD_BYTES.max(limit / 16);
        if total >= threshold {
            self.prune_in_background();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EntryKind {
    Webp,
    Tmp,
}

struct CacheEntry {
    path: PathBuf,
    key: String,
    size: u64,
    modified: SystemTime,
    kind: EntryKind,
}

fn scan_entries(dir: &Path) -> Vec<CacheEntry> {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for entry in read_dir.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let (key, kind) = if let Some(key) = name.strip_suffix(".webp") {
            (key.to_string(), EntryKind::Webp)
        } else if name.ends_with(".tmp") {
            // `{key}.{pid}.tmp`：取第一段作为 key，与 `in_flight` 对齐。
            let key = name.split('.').next().unwrap_or(&name).to_string();
            (key, EntryKind::Tmp)
        } else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        entries.push(CacheEntry {
            path: entry.path(),
            key,
            size: metadata.len(),
            modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            kind,
        });
    }
    entries
}

fn stats_dir(dir: &Path) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut files = 0usize;
    for entry in scan_entries(dir) {
        if entry.kind == EntryKind::Webp {
            bytes += entry.size;
            files += 1;
        }
    }
    (bytes, files)
}

fn prune_dir(
    dir: &Path,
    max_bytes: &AtomicU64,
    in_flight: &Mutex<HashMap<String, Arc<OnceCell<PathBuf>>>>,
) {
    let mut entries = scan_entries(dir);
    let now = SystemTime::now();
    let active: HashSet<String> = in_flight
        .lock()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();

    // 清理非活跃且超过 10 分钟的陈旧临时文件（进程崩溃残留）。
    entries.retain(|entry| {
        if entry.kind != EntryKind::Tmp {
            return true;
        }
        if active.contains(&entry.key) {
            return true;
        }
        let age = now.duration_since(entry.modified).unwrap_or_default();
        if age >= STALE_TMP_AGE {
            let _ = std::fs::remove_file(&entry.path);
            false
        } else {
            true
        }
    });

    if max_bytes.load(Ordering::Acquire) == 0 {
        return;
    }

    let mut webp: Vec<CacheEntry> = entries
        .into_iter()
        .filter(|entry| entry.kind == EntryKind::Webp)
        .collect();
    let mut total: u64 = webp.iter().map(|entry| entry.size).sum();
    if total <= max_bytes.load(Ordering::Acquire) {
        return;
    }
    webp.sort_by(|left, right| {
        left.modified
            .cmp(&right.modified)
            .then_with(|| left.path.cmp(&right.path))
    });
    for entry in webp {
        let current_limit = max_bytes.load(Ordering::Acquire);
        if current_limit == 0 || total <= current_limit {
            break;
        }
        if active.contains(&entry.key) {
            continue;
        }
        match std::fs::remove_file(&entry.path) {
            Ok(()) => total = total.saturating_sub(entry.size),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                total = total.saturating_sub(entry.size);
            }
            Err(_) => {}
        }
    }
}

/// 命中缓存时按节流刷新 mtime，让 LRU 看到“最近使用”。
fn touch_if_stale(path: &Path) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return;
    };
    let Ok(modified) = metadata.modified() else {
        return;
    };
    if SystemTime::now()
        .duration_since(modified)
        .unwrap_or_default()
        < TOUCH_THROTTLE
    {
        return;
    }
    if let Ok(file) = std::fs::File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};

    fn write_entry(dir: &Path, name: &str, size: usize, age_secs: u64) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, vec![0xAB; size]).unwrap();
        let mtime = SystemTime::now() - Duration::from_secs(age_secs);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        path
    }

    #[test]
    fn validates_and_parses_cache_limit() {
        assert_eq!(AssetCache::validate_limit_bytes(0), Ok(0));
        assert_eq!(
            AssetCache::validate_limit_bytes(DEFAULT_CACHE_LIMIT_BYTES),
            Ok(DEFAULT_CACHE_LIMIT_BYTES)
        );
        assert!(AssetCache::validate_limit_bytes(1024).is_err());
        assert!(AssetCache::validate_limit_bytes(MAX_CACHE_LIMIT_BYTES + 1).is_err());

        assert_eq!(
            AssetCache::parse_stored_limit(None),
            DEFAULT_CACHE_LIMIT_BYTES
        );
        assert_eq!(AssetCache::parse_stored_limit(Some("0")), 0);
        assert_eq!(
            AssetCache::parse_stored_limit(Some(&MIN_CACHE_LIMIT_BYTES.to_string())),
            MIN_CACHE_LIMIT_BYTES
        );
        assert_eq!(
            AssetCache::parse_stored_limit(Some("not-a-number")),
            DEFAULT_CACHE_LIMIT_BYTES
        );
        assert_eq!(
            AssetCache::parse_stored_limit(Some("100")),
            DEFAULT_CACHE_LIMIT_BYTES
        );
    }

    #[test]
    fn stats_counts_only_regular_webp_files() {
        let dir = tempfile::tempdir().unwrap();
        write_entry(dir.path(), "a.webp", 100, 10);
        write_entry(dir.path(), "b.webp", 250, 5);
        write_entry(dir.path(), "ignored.tmp", 500, 5);
        fs::create_dir(dir.path().join("subdir.webp")).unwrap();

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 1024);
        assert_eq!(
            cache.stats(),
            CacheStatus {
                bytes: 350,
                file_count: 2,
                limit_bytes: 1024
            }
        );
    }

    #[test]
    fn prunes_oldest_webp_entries_until_under_limit_and_cleans_stale_tmps() {
        let dir = tempfile::tempdir().unwrap();
        let oldest = write_entry(dir.path(), "oldest.webp", 100, 300);
        let middle = write_entry(dir.path(), "middle.webp", 100, 200);
        let newest = write_entry(dir.path(), "newest.webp", 100, 10);
        let stale_tmp = write_entry(dir.path(), "abandoned.1.tmp", 50, 1200);
        let fresh_tmp = write_entry(dir.path(), "active.1.tmp", 50, 5);

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 150);
        let status = cache.prune_to_limit();

        assert!(!oldest.exists(), "oldest should be evicted");
        assert!(!middle.exists(), "middle should be evicted to fit <= 150");
        assert!(newest.exists(), "newest should remain");
        assert!(!stale_tmp.exists(), "stale tmp should be cleaned");
        assert!(fresh_tmp.exists(), "fresh tmp should be kept");
        assert_eq!(
            status,
            CacheStatus {
                bytes: 100,
                file_count: 1,
                limit_bytes: 150
            }
        );
    }

    #[test]
    fn unlimited_mode_never_evicts_webp_entries() {
        let dir = tempfile::tempdir().unwrap();
        let a = write_entry(dir.path(), "a.webp", 200, 300);
        let b = write_entry(dir.path(), "b.webp", 200, 100);
        let stale_tmp = write_entry(dir.path(), "old.1.tmp", 50, 1200);

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 0);
        let status = cache.prune_to_limit();

        assert!(a.exists());
        assert!(b.exists());
        assert!(!stale_tmp.exists());
        assert_eq!(status.bytes, 400);
        assert_eq!(status.file_count, 2);
        assert_eq!(status.limit_bytes, 0);
    }

    #[test]
    fn prune_and_clear_skip_in_flight_keys_and_fresh_tmps() {
        let dir = tempfile::tempdir().unwrap();
        let active = write_entry(dir.path(), "activekey.webp", 100, 500);
        let active_tmp = write_entry(dir.path(), "activekey.1.tmp", 50, 1200);
        let fresh_tmp = write_entry(dir.path(), "other.1.tmp", 50, 5);
        let stale_tmp = write_entry(dir.path(), "abandoned.1.tmp", 50, 1200);
        let other = write_entry(dir.path(), "otherkey.webp", 100, 10);

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 50);
        cache
            .in_flight
            .lock()
            .unwrap()
            .insert("activekey".to_string(), Arc::new(OnceCell::new()));

        let status = cache.prune_to_limit();
        assert!(active.exists(), "in-flight webp must not be evicted");
        assert!(active_tmp.exists(), "in-flight tmp must not be evicted");
        assert!(fresh_tmp.exists(), "fresh tmp must not be evicted");
        assert!(!stale_tmp.exists(), "stale inactive tmp should be removed");
        assert!(!other.exists());
        assert_eq!(status.file_count, 1);

        let stale_tmp2 = write_entry(dir.path(), "abandoned2.1.tmp", 50, 1200);
        let cleared = cache.clear();
        assert!(active.exists(), "in-flight webp must not be cleared");
        assert!(active_tmp.exists(), "in-flight tmp must not be cleared");
        assert!(fresh_tmp.exists(), "fresh tmp must not be cleared");
        assert!(!stale_tmp2.exists(), "stale inactive tmp should be cleared");
        assert_eq!(cleared.removed_files, 0);
        assert_eq!(cleared.status.file_count, 1);
    }

    #[test]
    fn clear_removes_all_inactive_entries_and_reports_freed_bytes() {
        let dir = tempfile::tempdir().unwrap();
        write_entry(dir.path(), "a.webp", 120, 10);
        write_entry(dir.path(), "b.webp", 180, 20);
        write_entry(dir.path(), "leftover.1.tmp", 40, 1200);

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 1024);
        cache
            .bytes_written_since_prune
            .store(1000, Ordering::Release);
        let result = cache.clear();

        assert_eq!(result.freed_bytes, 300);
        assert_eq!(result.removed_files, 2);
        assert_eq!(result.status.bytes, 0);
        assert_eq!(result.status.file_count, 0);
        assert!(!dir.path().join("leftover.1.tmp").exists());
        assert_eq!(cache.bytes_written_since_prune.load(Ordering::Acquire), 0);
    }

    #[test]
    fn prune_in_background_works_without_a_tokio_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let old = write_entry(dir.path(), "old.webp", 200, 300);
        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 100);
        cache.prune_in_background();
        for _ in 0..100 {
            if !old.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!old.exists(), "background prune should evict the entry");
    }

    #[test]
    fn after_write_triggers_background_prune_above_threshold() {
        let dir = tempfile::tempdir().unwrap();
        let old = write_entry(dir.path(), "old.webp", 200, 300);
        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 100);
        cache.after_write(MIN_PRUNE_THRESHOLD_BYTES);
        for _ in 0..100 {
            if !old.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            !old.exists(),
            "after_write above threshold should trigger prune"
        );
    }

    #[test]
    fn set_limit_updates_limit_and_evicts_immediately() {
        let dir = tempfile::tempdir().unwrap();
        let old = write_entry(dir.path(), "old.webp", 200, 300);
        let fresh = write_entry(dir.path(), "fresh.webp", 200, 10);

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 1000);
        let status = cache.set_limit_bytes(250);

        assert!(!old.exists());
        assert!(fresh.exists());
        assert_eq!(status.bytes, 200);
        assert_eq!(status.limit_bytes, 250);
    }

    #[tokio::test]
    async fn cache_hit_refreshes_stale_mtime_for_lru() {
        let dir = tempfile::tempdir().unwrap();
        let key_parts = vec!["hit-test".to_string()];
        let webp_bytes = fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../tests/fixtures/scan/系列A/第1卷/001.webp"),
        )
        .unwrap();

        let cache = AssetCache::with_limit(dir.path().to_path_buf(), 10 * 1024 * 1024);
        let path = cache
            .cached_webp(&key_parts, || {
                let bytes = webp_bytes.clone();
                async move { Ok(bytes) }
            })
            .await
            .unwrap();

        let stale = SystemTime::now() - Duration::from_secs(3600);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(stale)
            .unwrap();

        let hit = cache
            .cached_webp(&key_parts, || async { Err("should not regenerate".into()) })
            .await
            .unwrap();
        assert_eq!(hit, path);
        let updated = fs::metadata(&path).unwrap().modified().unwrap();
        assert!(
            updated > stale + Duration::from_secs(1800),
            "cache hit should refresh stale mtime"
        );
    }
}
