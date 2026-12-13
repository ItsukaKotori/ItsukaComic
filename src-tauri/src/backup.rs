//! 书库备份与恢复：数据目录打包成 zip、校验、原子换库。
//!
//! 备份包含 `library.sqlite`（`VACUUM INTO` 一致快照）、`preferences.json`
//! （`itsuka.*` 偏好）、`recent-archives.json`（存在时）与 `manifest.json`。
//! 恢复先在临时目录完整校验并迁移，再在扫描线程上停监听、换库、重启监听。

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::clock::{now_iso, now_millis};
use crate::library::migrate::{init_schema, user_version};
use crate::library::open::open_library;
use crate::library::schema::SCHEMA_VERSION;
use crate::library::settings::get_setting;
use crate::paths::append;

pub const BACKUP_VERSION: u32 = 1;
pub const LIBRARY_ENTRY: &str = "library.sqlite";
pub const MANIFEST_ENTRY: &str = "manifest.json";
pub const PREFERENCES_ENTRY: &str = "preferences.json";
pub const RECENT_ARCHIVES_ENTRY: &str = "recent-archives.json";

const LIBRARY_LIMIT_BYTES: u64 = 512 * 1024 * 1024;
const PREFERENCES_LIMIT_BYTES: usize = 32 * 1024 * 1024;
const JSON_LIMIT_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PREFERENCE_KEY_BYTES: usize = 4096;
const MAX_PREFERENCE_VALUE_BYTES: usize = 64 * 1024;
const BACKUP_PREFIX: &str = "ItsukaComic-backup-";
const PRE_RESTORE_SUFFIX: &str = "-pre-restore";

#[derive(Debug, Error)]
pub enum BackupError {
    #[error("{0}")]
    Io(#[from] std::io::Error),

    #[error("备份文件无法读取：{0}")]
    Zip(String),

    #[error("{0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("{0}")]
    Library(#[from] crate::library::LibraryError),

    #[error("备份清单无效")]
    InvalidManifest,

    #[error("备份缺少 library.sqlite")]
    MissingLibrary,

    #[error("备份校验失败：{0}")]
    Checksum(String),

    #[error("备份里的书库无法读取")]
    CorruptLibrary,

    #[error("备份里的书库版本 {0} 无法恢复")]
    UnsupportedSchema(i64),

    #[error("备份路径不在允许的目录内")]
    PathNotAllowed,

    #[error("{0}")]
    Message(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub version: u32,
    pub app_version: String,
    pub created_at: String,
    pub schema_version: i64,
    pub series_count: i64,
    pub volume_count: i64,
    pub bookmark_count: i64,
    pub has_recent_archives: bool,
    pub preferences_count: usize,
    #[serde(default)]
    pub preferences_truncated: bool,
    pub sha256: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub path: String,
    pub file_name: String,
    pub created_at: String,
    pub app_version: String,
    pub size_bytes: u64,
    pub schema_version: i64,
    pub series_count: i64,
    pub volume_count: i64,
    pub bookmark_count: i64,
    pub is_pre_restore: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub path: String,
    pub manifest: BackupManifest,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResult {
    pub backup: BackupEntry,
    pub safety_backup: Option<BackupEntry>,
    pub safety_backup_dir: Option<String>,
    pub preferences: BTreeMap<String, String>,
    pub cache_limit_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct PreferencesFile {
    version: u32,
    entries: BTreeMap<String, String>,
}

pub fn backups_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

pub fn library_path(data_dir: &Path) -> PathBuf {
    data_dir.join(LIBRARY_ENTRY)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn backup_file_name(timestamp: &str) -> String {
    // 2026-12-13T14:00:00.000Z → 20261213-140000
    let compact: String = timestamp
        .chars()
        .filter(|c| c.is_ascii_digit())
        .take(14)
        .collect();
    format!("{BACKUP_PREFIX}{compact}.zip")
}

fn unique_path(dir: &Path, base: &str) -> PathBuf {
    let candidate = dir.join(base);
    if !candidate.exists() {
        return candidate;
    }
    let stem = base.trim_end_matches(".zip");
    for index in 2..1000 {
        let candidate = dir.join(format!("{stem}-{index}.zip"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.zip", now_millis()))
}

/// 打包当前数据目录为备份，返回新备份的条目。
pub fn create_backup(
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<BackupEntry, BackupError> {
    let dir = backups_dir(data_dir);
    fs::create_dir_all(&dir)?;
    let created_at = now_iso();
    let target = unique_path(&dir, &backup_file_name(&created_at));
    let temp_zip = dir.join(format!(".tmp-{}.zip", uuid::Uuid::new_v4()));
    let temp_dir = tempfile::Builder::new()
        .prefix(".snapshot-")
        .tempdir_in(&dir)?;
    let snapshot = temp_dir.path().join(LIBRARY_ENTRY);

    // VACUUM INTO 生成一致快照：包含所有已提交的 WAL 事务，不影响在线读写。
    {
        let conn = Connection::open(library_path(data_dir))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy().as_ref()])?;
    }
    let library_bytes = fs::read(&snapshot)?;
    let stats = read_stats(&snapshot)?;

    let (preferences_bytes, preferences_count, preferences_truncated) =
        preferences_payload(preferences)?;
    let recent = read_recent_archives(data_dir)?;

    let mut hashes = BTreeMap::new();
    hashes.insert(LIBRARY_ENTRY.to_string(), sha256_hex(&library_bytes));
    hashes.insert(
        PREFERENCES_ENTRY.to_string(),
        sha256_hex(&preferences_bytes),
    );
    if let Some(bytes) = &recent {
        hashes.insert(RECENT_ARCHIVES_ENTRY.to_string(), sha256_hex(bytes));
    }

    let manifest = BackupManifest {
        version: BACKUP_VERSION,
        app_version: app_version.to_string(),
        created_at: created_at.clone(),
        schema_version: stats.schema_version,
        series_count: stats.series_count,
        volume_count: stats.volume_count,
        bookmark_count: stats.bookmark_count,
        has_recent_archives: recent.is_some(),
        preferences_count,
        preferences_truncated,
        sha256: hashes,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|error| BackupError::Message(error.to_string()))?;

    let write_result = (|| -> Result<(), BackupError> {
        let file = fs::File::create(&temp_zip)?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer
            .start_file(MANIFEST_ENTRY, options)
            .map_err(|error| BackupError::Zip(error.to_string()))?;
        writer.write_all(&manifest_bytes)?;
        writer
            .start_file(LIBRARY_ENTRY, options)
            .map_err(|error| BackupError::Zip(error.to_string()))?;
        writer.write_all(&library_bytes)?;
        writer
            .start_file(PREFERENCES_ENTRY, options)
            .map_err(|error| BackupError::Zip(error.to_string()))?;
        writer.write_all(&preferences_bytes)?;
        if let Some(bytes) = &recent {
            writer
                .start_file(RECENT_ARCHIVES_ENTRY, options)
                .map_err(|error| BackupError::Zip(error.to_string()))?;
            writer.write_all(bytes)?;
        }
        let file = writer
            .finish()
            .map_err(|error| BackupError::Zip(error.to_string()))?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_zip);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temp_zip, &target) {
        let _ = fs::remove_file(&temp_zip);
        return Err(error.into());
    }

    let size_bytes = fs::metadata(&target)?.len();
    Ok(BackupEntry {
        path: target.to_string_lossy().into_owned(),
        file_name: target
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        created_at,
        app_version: app_version.to_string(),
        size_bytes,
        schema_version: stats.schema_version,
        series_count: stats.series_count,
        volume_count: stats.volume_count,
        bookmark_count: stats.bookmark_count,
        is_pre_restore: false,
    })
}

struct LibraryStats {
    schema_version: i64,
    series_count: i64,
    volume_count: i64,
    bookmark_count: i64,
}

fn read_stats(path: &Path) -> Result<LibraryStats, BackupError> {
    let conn = Connection::open(path)?;
    Ok(LibraryStats {
        schema_version: user_version(&conn)?,
        series_count: conn.query_row("SELECT count(*) FROM series", [], |row| row.get(0))?,
        volume_count: conn.query_row("SELECT count(*) FROM comics", [], |row| row.get(0))?,
        bookmark_count: conn.query_row("SELECT count(*) FROM bookmarks", [], |row| row.get(0))?,
    })
}

fn preferences_payload(
    preferences: &BTreeMap<String, String>,
) -> Result<(Vec<u8>, usize, bool), BackupError> {
    let mut kept: BTreeMap<String, String> = BTreeMap::new();
    let mut truncated = false;
    let mut estimate = 32usize;
    for (key, value) in preferences {
        if !key.starts_with("itsuka.")
            || key.len() > MAX_PREFERENCE_KEY_BYTES
            || value.len() > MAX_PREFERENCE_VALUE_BYTES
        {
            continue;
        }
        estimate += key.len() + value.len() + 8;
        if estimate > PREFERENCES_LIMIT_BYTES {
            truncated = true;
            break;
        }
        kept.insert(key.clone(), value.clone());
    }
    let mut bytes = serde_json::to_vec(&PreferencesFile {
        version: 1,
        entries: kept.clone(),
    })
    .map_err(|error| BackupError::Message(error.to_string()))?;
    while bytes.len() > PREFERENCES_LIMIT_BYTES {
        let Some(last) = kept.keys().next_back().cloned() else {
            break;
        };
        kept.remove(&last);
        truncated = true;
        bytes = serde_json::to_vec(&PreferencesFile {
            version: 1,
            entries: kept.clone(),
        })
        .map_err(|error| BackupError::Message(error.to_string()))?;
    }
    let count = kept.len();
    Ok((bytes, count, truncated))
}

fn read_recent_archives(data_dir: &Path) -> Result<Option<Vec<u8>>, BackupError> {
    let path = data_dir.join(RECENT_ARCHIVES_ENTRY);
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(path)?;
    if bytes.len() as u64 > JSON_LIMIT_BYTES {
        return Ok(None);
    }
    Ok(Some(bytes))
}

fn read_entry_limited(
    archive: &mut ZipArchive<fs::File>,
    name: &str,
    limit: u64,
) -> Result<Option<Vec<u8>>, BackupError> {
    let file = match archive.by_name(name) {
        Ok(file) => file,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(BackupError::Zip(error.to_string())),
    };
    if file.size() > limit {
        return Err(BackupError::Checksum(format!("{name} 超出大小上限")));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| BackupError::Zip(error.to_string()))?;
    if bytes.len() as u64 > limit {
        return Err(BackupError::Checksum(format!("{name} 超出大小上限")));
    }
    Ok(Some(bytes))
}

fn read_manifest(archive: &mut ZipArchive<fs::File>) -> Result<BackupManifest, BackupError> {
    let Some(bytes) = read_entry_limited(archive, MANIFEST_ENTRY, JSON_LIMIT_BYTES)? else {
        return Err(BackupError::InvalidManifest);
    };
    let manifest: BackupManifest =
        serde_json::from_slice(&bytes).map_err(|_| BackupError::InvalidManifest)?;
    if manifest.version != BACKUP_VERSION || manifest.created_at.is_empty() {
        return Err(BackupError::InvalidManifest);
    }
    Ok(manifest)
}

pub fn entry_for(path: &Path, manifest: &BackupManifest) -> BackupEntry {
    let size = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    entry_from_manifest(path, manifest, size)
}

fn entry_from_manifest(path: &Path, manifest: &BackupManifest, size_bytes: u64) -> BackupEntry {
    BackupEntry {
        path: path.to_string_lossy().into_owned(),
        file_name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        created_at: manifest.created_at.clone(),
        app_version: manifest.app_version.clone(),
        size_bytes,
        schema_version: manifest.schema_version,
        series_count: manifest.series_count,
        volume_count: manifest.volume_count,
        bookmark_count: manifest.bookmark_count,
        is_pre_restore: path
            .file_name()
            .map(|name| name.to_string_lossy().contains(PRE_RESTORE_SUFFIX))
            .unwrap_or(false),
    }
}

/// 列出本地备份；损坏或不合法的 zip 直接跳过。
pub fn list_backups(data_dir: &Path) -> Vec<BackupEntry> {
    let dir = backups_dir(data_dir);
    let Ok(read_dir) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("zip") {
            continue;
        }
        let Ok(metadata) = item.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let Ok(file) = fs::File::open(&path) else {
            continue;
        };
        let Ok(mut archive) = ZipArchive::new(file) else {
            continue;
        };
        let Ok(manifest) = read_manifest(&mut archive) else {
            continue;
        };
        entries.push(entry_from_manifest(&path, &manifest, metadata.len()));
    }
    entries.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    entries
}

/// 校验备份 zip 并返回清单（不改动任何线上状态）。
pub fn inspect_backup(data_dir: &Path, path: &Path) -> Result<BackupInspection, BackupError> {
    let prepared = prepare_restore(data_dir, path)?;
    Ok(BackupInspection {
        path: path.to_string_lossy().into_owned(),
        manifest: prepared.manifest.clone(),
    })
}

/// 恢复前的准备结果：解压到临时目录、校验并迁移到当前 schema。
pub struct PreparedRestore {
    pub manifest: BackupManifest,
    pub library: PathBuf,
    pub preferences: BTreeMap<String, String>,
    pub recent_archives: Option<Vec<u8>>,
    pub stats: RestoreStats,
    _temp: tempfile::TempDir,
}

pub struct RestoreStats {
    pub schema_version: i64,
    pub series_count: i64,
    pub volume_count: i64,
    pub bookmark_count: i64,
}

pub fn prepare_restore(data_dir: &Path, path: &Path) -> Result<PreparedRestore, BackupError> {
    let file = fs::File::open(path)?;
    let mut archive = ZipArchive::new(file).map_err(|error| BackupError::Zip(error.to_string()))?;
    let manifest = read_manifest(&mut archive)?;

    let Some(library_bytes) = read_entry_limited(&mut archive, LIBRARY_ENTRY, LIBRARY_LIMIT_BYTES)?
    else {
        return Err(BackupError::MissingLibrary);
    };
    let preferences_bytes = read_entry_limited(
        &mut archive,
        PREFERENCES_ENTRY,
        PREFERENCES_LIMIT_BYTES as u64,
    )?
    .ok_or(BackupError::InvalidManifest)?;
    let recent = read_entry_limited(&mut archive, RECENT_ARCHIVES_ENTRY, JSON_LIMIT_BYTES)?;

    let expected = |name: &str| {
        manifest
            .sha256
            .get(name)
            .cloned()
            .ok_or_else(|| BackupError::Checksum(format!("清单缺少 {name}")))
    };
    if sha256_hex(&library_bytes) != expected(LIBRARY_ENTRY)? {
        return Err(BackupError::Checksum(LIBRARY_ENTRY.to_string()));
    }
    if sha256_hex(&preferences_bytes) != expected(PREFERENCES_ENTRY)? {
        return Err(BackupError::Checksum(PREFERENCES_ENTRY.to_string()));
    }
    match (&recent, manifest.has_recent_archives) {
        (Some(bytes), true) => {
            if sha256_hex(bytes) != expected(RECENT_ARCHIVES_ENTRY)? {
                return Err(BackupError::Checksum(RECENT_ARCHIVES_ENTRY.to_string()));
            }
        }
        (None, false) => {}
        _ => return Err(BackupError::Checksum(RECENT_ARCHIVES_ENTRY.to_string())),
    }

    let preferences: PreferencesFile =
        serde_json::from_slice(&preferences_bytes).map_err(|_| BackupError::InvalidManifest)?;
    if preferences.version != 1 {
        return Err(BackupError::InvalidManifest);
    }

    let staging = backups_dir(data_dir);
    fs::create_dir_all(&staging)?;
    let temp = tempfile::Builder::new()
        .prefix(".restore-")
        .tempdir_in(staging)?;
    let library = temp.path().join(LIBRARY_ENTRY);
    fs::write(&library, &library_bytes)?;

    // 严格校验：不隔离损坏文件、不导入 legacy.json。
    let conn = Connection::open(&library)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let version = user_version(&conn)?;
    if version == 0 || version > SCHEMA_VERSION {
        return Err(BackupError::UnsupportedSchema(version));
    }
    let check: String = conn.pragma_query_value(None, "quick_check", |row| row.get(0))?;
    if check != "ok" {
        return Err(BackupError::CorruptLibrary);
    }
    drop(conn);

    let legacy = Path::new("/nonexistent/library.json");
    let mut conn = Connection::open(&library)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    init_schema(&mut conn, legacy)?;
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    let stats = RestoreStats {
        schema_version: user_version(&conn)?,
        series_count: conn.query_row("SELECT count(*) FROM series", [], |row| row.get(0))?,
        volume_count: conn.query_row("SELECT count(*) FROM comics", [], |row| row.get(0))?,
        bookmark_count: conn.query_row("SELECT count(*) FROM bookmarks", [], |row| row.get(0))?,
    };
    drop(conn);

    Ok(PreparedRestore {
        manifest,
        library,
        preferences: preferences.entries,
        recent_archives: recent,
        stats,
        _temp: temp,
    })
}

/// 安全备份：优先 zip；在线库损坏导致 VACUUM INTO 失败时退化为原始文件拷贝。
pub enum SafetyBackup {
    Zip(BackupEntry),
    RawDir(PathBuf),
}

impl SafetyBackup {
    pub fn entry(&self) -> Option<&BackupEntry> {
        match self {
            Self::Zip(entry) => Some(entry),
            Self::RawDir(_) => None,
        }
    }

    pub fn raw_dir(&self) -> Option<String> {
        match self {
            Self::Zip(_) => None,
            Self::RawDir(dir) => Some(dir.to_string_lossy().into_owned()),
        }
    }
}

pub fn create_safety_backup(
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<SafetyBackup, BackupError> {
    match create_backup(data_dir, app_version, preferences) {
        Ok(entry) => {
            // 追加 -pre-restore 标记，便于列表里识别。
            let marked = mark_pre_restore(Path::new(&entry.path))?;
            let mut entry = entry;
            entry.path = marked.to_string_lossy().into_owned();
            entry.file_name = marked
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            entry.is_pre_restore = true;
            Ok(SafetyBackup::Zip(entry))
        }
        Err(error) => match copy_raw_library(data_dir) {
            Ok(dir) => Ok(SafetyBackup::RawDir(dir)),
            Err(fallback) => Err(BackupError::Message(format!(
                "无法创建恢复前安全备份：{error}；原始文件拷贝也失败：{fallback}"
            ))),
        },
    }
}

fn mark_pre_restore(path: &Path) -> Result<PathBuf, BackupError> {
    let stem = path
        .file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| BACKUP_PREFIX.to_string());
    let base = format!("{stem}{PRE_RESTORE_SUFFIX}.zip");
    let mut target = path.with_file_name(&base);
    for index in 2..1000 {
        if !target.exists() {
            break;
        }
        let unique = format!("{stem}{PRE_RESTORE_SUFFIX}-{index}.zip");
        target = path.with_file_name(unique);
    }
    fs::rename(path, &target)?;
    Ok(target)
}

pub fn copy_raw_library(data_dir: &Path) -> Result<PathBuf, BackupError> {
    let target = backups_dir(data_dir).join(format!(
        "pre-restore-raw-{}",
        now_iso()
            .chars()
            .filter(|c| c.is_ascii_digit())
            .take(14)
            .collect::<String>()
    ));
    fs::create_dir_all(&target)?;
    let source = library_path(data_dir);
    fs::copy(&source, target.join(LIBRARY_ENTRY))?;
    for suffix in ["-wal", "-shm"] {
        let sidecar = append(&source, suffix);
        if sidecar.is_file() {
            let name = sidecar
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            fs::copy(&sidecar, target.join(name))?;
        }
    }
    Ok(target)
}

/// 把准备好的书库换入数据目录并重新打开连接；失败时尽力回滚到安全备份。
pub fn swap_library(
    conn: &mut Connection,
    data_dir: &Path,
    prepared: &PreparedRestore,
    safety: &SafetyBackup,
) -> Result<(), BackupError> {
    let target = library_path(data_dir);
    let legacy = data_dir.join("library.json");

    let placeholder = Connection::open_in_memory()?;
    let old = std::mem::replace(conn, placeholder);
    drop(old);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(append(&target, suffix));
    }

    fs::rename(&prepared.library, &target)?;
    match open_library(&target, &legacy) {
        Ok(new_conn) => {
            *conn = new_conn;
            Ok(())
        }
        Err(error) => {
            let rollback = restore_safety_library(data_dir, safety);
            if let Ok(reopened) = open_library(&target, &legacy) {
                *conn = reopened;
            }
            Err(BackupError::Message(match rollback {
                Ok(()) => format!("恢复后无法打开书库，已回滚到恢复前状态：{error}"),
                Err(rollback_error) => {
                    format!("恢复后无法打开书库：{error}；回滚失败：{rollback_error}")
                }
            }))
        }
    }
}

fn restore_safety_library(data_dir: &Path, safety: &SafetyBackup) -> Result<(), BackupError> {
    let target = library_path(data_dir);
    match safety {
        SafetyBackup::Zip(entry) => {
            let file = fs::File::open(&entry.path)?;
            let mut archive =
                ZipArchive::new(file).map_err(|error| BackupError::Zip(error.to_string()))?;
            let Some(bytes) = read_entry_limited(&mut archive, LIBRARY_ENTRY, LIBRARY_LIMIT_BYTES)?
            else {
                return Err(BackupError::MissingLibrary);
            };
            let temp = data_dir.join(format!(".library-restore-{}.tmp", uuid::Uuid::new_v4()));
            fs::write(&temp, &bytes)?;
            for suffix in ["-wal", "-shm"] {
                let _ = fs::remove_file(append(&target, suffix));
            }
            fs::rename(&temp, &target)?;
            Ok(())
        }
        SafetyBackup::RawDir(dir) => {
            for suffix in ["-wal", "-shm"] {
                let _ = fs::remove_file(append(&target, suffix));
            }
            fs::copy(dir.join(LIBRARY_ENTRY), &target)?;
            Ok(())
        }
    }
}

/// 恢复 `recent-archives.json`（备份没有该条目时删除现有文件）。
pub fn install_recent_archives(
    data_dir: &Path,
    prepared: &PreparedRestore,
) -> Result<(), BackupError> {
    let target = data_dir.join(RECENT_ARCHIVES_ENTRY);
    match &prepared.recent_archives {
        Some(bytes) => {
            let temp = data_dir.join(format!(".recent-{}.tmp", uuid::Uuid::new_v4()));
            fs::write(&temp, bytes)?;
            fs::rename(&temp, &target)?;
        }
        None => {
            let _ = fs::remove_file(&target);
        }
    }
    Ok(())
}

pub fn read_cache_limit(data_dir: &Path) -> u64 {
    let Ok(conn) = Connection::open(library_path(data_dir)) else {
        return crate::asset_cache::DEFAULT_CACHE_LIMIT_BYTES;
    };
    let stored = get_setting(&conn, crate::asset_cache::CACHE_LIMIT_SETTING_KEY)
        .ok()
        .flatten();
    crate::asset_cache::AssetCache::parse_stored_limit(stored.as_deref())
}

/// 删除本地备份：只允许 `backups/` 下的常规 `.zip`。
pub fn delete_backup(data_dir: &Path, path: &Path) -> Result<(), BackupError> {
    let allowed = ensure_managed_path(data_dir, path)?;
    fs::remove_file(allowed)?;
    Ok(())
}

pub fn ensure_managed_path(data_dir: &Path, path: &Path) -> Result<PathBuf, BackupError> {
    let dir = fs::canonicalize(backups_dir(data_dir)).map_err(|_| BackupError::PathNotAllowed)?;
    let target = fs::canonicalize(path).map_err(|_| BackupError::PathNotAllowed)?;
    if target.parent() != Some(dir.as_path())
        || target.extension().and_then(|ext| ext.to_str()) != Some("zip")
        || !target.is_file()
    {
        return Err(BackupError::PathNotAllowed);
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_library() -> (tempfile::TempDir, PathBuf, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().to_path_buf();
        let conn = open_library(&library_path(&data_dir), &data_dir.join("library.json")).unwrap();
        (dir, data_dir, conn)
    }

    fn insert_series(conn: &Connection, path: &str) {
        conn.execute(
            "INSERT INTO series(series_path, title, author, author_auto, tags_manual)
             VALUES (?1, 'S', '', '', 0)",
            [path],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                                last_page_index, progress, is_finished, added_at, sort_order, is_missing)
             VALUES (?1, ?2, 'v1', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
            [format!("{path}/v1"), path.to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
             VALUES (?1, 0, NULL, NULL, '2026-01-01T00:00:00.000Z')",
            [format!("{path}/v1")],
        )
        .unwrap();
    }

    fn preferences() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("itsuka.library-view".to_string(), "flat".to_string()),
            ("other.key".to_string(), "ignored".to_string()),
        ])
    }

    fn write_zip(path: &Path, entries: &[(&str, Vec<u8>)]) {
        let file = fs::File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    fn manifest_bytes(manifest: &BackupManifest) -> Vec<u8> {
        serde_json::to_vec(manifest).unwrap()
    }

    #[test]
    fn creates_backup_with_manifest_stats_and_preferences() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        fs::write(
            data_dir.join(RECENT_ARCHIVES_ENTRY),
            r#"{"version":1,"entries":[]}"#,
        )
        .unwrap();

        let entry = create_backup(&data_dir, "0.7.0", &preferences()).unwrap();
        assert!(Path::new(&entry.path).is_file());
        assert!(entry.file_name.starts_with(BACKUP_PREFIX));
        assert_eq!(entry.series_count, 1);
        assert_eq!(entry.volume_count, 1);
        assert_eq!(entry.bookmark_count, 1);
        assert_eq!(entry.app_version, "0.7.0");
        assert!(!entry.is_pre_restore);

        let listed = list_backups(&data_dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, entry.path);

        let inspection = inspect_backup(&data_dir, Path::new(&entry.path)).unwrap();
        assert_eq!(inspection.manifest.series_count, 1);
        assert_eq!(inspection.manifest.preferences_count, 1);
        assert!(inspection.manifest.has_recent_archives);
        assert_eq!(inspection.manifest.sha256.len(), 3);
        assert!(!inspection.manifest.preferences_truncated);

        let prepared = prepare_restore(&data_dir, Path::new(&entry.path)).unwrap();
        assert_eq!(
            prepared
                .preferences
                .get("itsuka.library-view")
                .map(String::as_str),
            Some("flat")
        );
        assert!(!prepared.preferences.contains_key("other.key"));
        assert!(prepared.recent_archives.is_some());
        assert_eq!(prepared.stats.series_count, 1);
    }

    #[test]
    fn backup_includes_uncheckpointed_wal_writes() {
        let (_dir, data_dir, conn) = temp_library();
        conn.execute_batch("PRAGMA wal_autocheckpoint = 0").unwrap();
        insert_series(&conn, "/lib/wal-only");
        // 连接仍开着，行只存在于 WAL 里。
        assert!(data_dir.join("library.sqlite-wal").is_file());

        let entry = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let prepared = prepare_restore(&data_dir, Path::new(&entry.path)).unwrap();
        let restored = Connection::open(&prepared.library).unwrap();
        let count: i64 = restored
            .query_row("SELECT count(*) FROM comics", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1, "WAL-only write must be in the snapshot");
    }

    #[test]
    fn rejects_tampered_checksum_and_missing_library() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();

        // 重写 zip：库字节被替换，清单里的 SHA-256 仍是旧的。
        let file = fs::File::open(&entry.path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let manifest: BackupManifest = serde_json::from_slice(
            &read_entry_limited(&mut archive, MANIFEST_ENTRY, JSON_LIMIT_BYTES)
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        let tampered = data_dir.join("tampered.zip");
        write_zip(
            &tampered,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, b"tampered".to_vec()),
                (PREFERENCES_ENTRY, br#"{"version":1,"entries":{}}"#.to_vec()),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &tampered),
            Err(BackupError::Checksum(_))
        ));

        let mut no_library = manifest.clone();
        no_library.sha256.remove(LIBRARY_ENTRY);
        let missing = data_dir.join("missing.zip");
        write_zip(
            &missing,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&no_library)),
                (PREFERENCES_ENTRY, br#"{"version":1,"entries":{}}"#.to_vec()),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &missing),
            Err(BackupError::MissingLibrary)
        ));
    }

    #[test]
    fn rejects_corrupt_library_and_unsupported_schema() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let file = fs::File::open(&entry.path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut manifest: BackupManifest = serde_json::from_slice(
            &read_entry_limited(&mut archive, MANIFEST_ENTRY, JSON_LIMIT_BYTES)
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        let preferences = br#"{"version":1,"entries":{}}"#.to_vec();

        let garbage = b"this is not a sqlite database".to_vec();
        manifest
            .sha256
            .insert(LIBRARY_ENTRY.to_string(), sha256_hex(&garbage));
        let corrupt = data_dir.join("corrupt.zip");
        write_zip(
            &corrupt,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, garbage),
                (PREFERENCES_ENTRY, preferences.clone()),
            ],
        );
        assert!(inspect_backup(&data_dir, &corrupt).is_err());

        // 高版本 schema：复制一份库，把 user_version 改高。
        let high = data_dir.join("high.sqlite");
        fs::copy(library_path(&data_dir), &high).unwrap();
        let high_conn = Connection::open(&high).unwrap();
        high_conn
            .pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        drop(high_conn);
        let high_bytes = fs::read(&high).unwrap();
        manifest
            .sha256
            .insert(LIBRARY_ENTRY.to_string(), sha256_hex(&high_bytes));
        let unsupported = data_dir.join("unsupported.zip");
        write_zip(
            &unsupported,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, high_bytes),
                (PREFERENCES_ENTRY, preferences),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &unsupported),
            Err(BackupError::UnsupportedSchema(_))
        ));
    }

    #[test]
    fn restore_swaps_library_and_creates_safety_backup() {
        let (_dir, data_dir, mut conn) = temp_library();
        insert_series(&conn, "/lib/A");
        let entry = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        insert_series(&conn, "/lib/B");
        let before: i64 = conn
            .query_row("SELECT count(*) FROM series", [], |row| row.get(0))
            .unwrap();
        assert_eq!(before, 2);

        let prepared = prepare_restore(&data_dir, Path::new(&entry.path)).unwrap();
        let safety = create_safety_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let safety_entry = safety.entry().cloned().expect("zip safety backup");
        assert!(safety_entry.is_pre_restore);
        swap_library(&mut conn, &data_dir, &prepared, &safety).unwrap();
        install_recent_archives(&data_dir, &prepared).unwrap();

        let after: i64 = conn
            .query_row("SELECT count(*) FROM series", [], |row| row.get(0))
            .unwrap();
        assert_eq!(after, 1, "library restored to the backup state");

        let safety_prepared = prepare_restore(&data_dir, Path::new(&safety_entry.path)).unwrap();
        let safety_conn = Connection::open(&safety_prepared.library).unwrap();
        let safety_count: i64 = safety_conn
            .query_row("SELECT count(*) FROM series", [], |row| row.get(0))
            .unwrap();
        assert_eq!(safety_count, 2, "safety backup holds the pre-restore state");
    }

    #[test]
    fn safety_backup_falls_back_to_raw_copy_when_vacuum_fails() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        drop(conn);
        fs::write(library_path(&data_dir), b"corrupted").unwrap();

        let safety = create_safety_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let dir = safety.raw_dir().expect("raw fallback");
        assert!(Path::new(&dir).join(LIBRARY_ENTRY).is_file());
        assert_eq!(
            fs::read(Path::new(&dir).join(LIBRARY_ENTRY)).unwrap(),
            b"corrupted"
        );
    }

    #[test]
    fn delete_backup_only_accepts_managed_paths() {
        let (_dir, data_dir, _conn) = temp_library();
        let entry = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        delete_backup(&data_dir, Path::new(&entry.path)).unwrap();
        assert!(!Path::new(&entry.path).exists());

        let outside = data_dir.join("outside.zip");
        fs::write(&outside, b"x").unwrap();
        assert!(matches!(
            delete_backup(&data_dir, &outside),
            Err(BackupError::PathNotAllowed)
        ));
        assert!(outside.exists());
    }

    #[test]
    fn unique_names_avoid_collisions() {
        let (_dir, data_dir, _conn) = temp_library();
        let first = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let second = create_backup(&data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        assert_ne!(first.path, second.path);
        assert_eq!(list_backups(&data_dir).len(), 2);
    }

    #[test]
    fn preferences_payload_filters_and_truncates() {
        let mut prefs = BTreeMap::new();
        prefs.insert("itsuka.ok".to_string(), "v".to_string());
        prefs.insert("nope".to_string(), "v".to_string());
        prefs.insert(
            "itsuka.huge".to_string(),
            "x".repeat(MAX_PREFERENCE_VALUE_BYTES + 1),
        );
        let (bytes, count, truncated) = preferences_payload(&prefs).unwrap();
        let parsed: PreferencesFile = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(count, 1);
        assert!(!truncated);
        assert!(parsed.entries.contains_key("itsuka.ok"));
        assert!(!parsed.entries.contains_key("nope"));

        let mut many = BTreeMap::new();
        for index in 0..2000 {
            many.insert(format!("itsuka.reader.{index}"), "x".repeat(32 * 1024));
        }
        let (bytes, count, truncated) = preferences_payload(&many).unwrap();
        assert!(bytes.len() <= PREFERENCES_LIMIT_BYTES);
        assert!(count < 2000);
        assert!(truncated);
    }

    #[test]
    fn reads_cache_limit_from_settings() {
        let (_dir, data_dir, conn) = temp_library();
        assert_eq!(
            read_cache_limit(&data_dir),
            crate::asset_cache::DEFAULT_CACHE_LIMIT_BYTES
        );
        crate::library::settings::set_setting(
            &conn,
            crate::asset_cache::CACHE_LIMIT_SETTING_KEY,
            Some("0"),
        )
        .unwrap();
        assert_eq!(read_cache_limit(&data_dir), 0);
    }
}
