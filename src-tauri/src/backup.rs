//! 书库备份与恢复：数据目录打包成 zip、校验、原子换库。
//!
//! 备份包含 `library.sqlite`（`VACUUM INTO` 一致快照）、`preferences.json`
//! （`itsuka.*` 偏好）、`recent-archives.json`（存在时）与 `manifest.json`。
//! 恢复先在临时目录完整校验并迁移，再在扫描线程上停监听、换库、重启监听。

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::clock::{now_iso, now_millis};
use crate::library::LibraryError;
use crate::library::migrate::{init_schema, user_version};
use crate::library::open::{open_connection_strict, open_library_strict};
use crate::library::schema::SCHEMA_VERSION;
use crate::library::settings::get_setting;
use crate::library::snapshot::get_snapshot;
use crate::paths::append;

pub const BACKUP_VERSION: u32 = 1;
pub const LIBRARY_ENTRY: &str = "library.sqlite";
pub const MANIFEST_ENTRY: &str = "manifest.json";
pub const PREFERENCES_ENTRY: &str = "preferences.json";
pub const RECENT_ARCHIVES_ENTRY: &str = "recent-archives.json";

const ALLOWED_ENTRIES: [&str; 4] = [
    MANIFEST_ENTRY,
    LIBRARY_ENTRY,
    PREFERENCES_ENTRY,
    RECENT_ARCHIVES_ENTRY,
];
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
    Library(#[from] LibraryError),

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
    let (date, time) = compact.split_at(compact.len().min(8));
    if time.is_empty() {
        format!("{BACKUP_PREFIX}{date}.zip")
    } else {
        format!("{BACKUP_PREFIX}{date}-{time}.zip")
    }
}

/// 预留一个不冲突的目标文件名（`create_new` 原子占位）。
fn reserve_path(dir: &Path, base: &str) -> Result<PathBuf, BackupError> {
    let stem = base.trim_end_matches(".zip");
    for index in 1..1000 {
        let name = if index == 1 {
            base.to_string()
        } else {
            format!("{stem}-{index}.zip")
        };
        let candidate = dir.join(name);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(_) => return Ok(candidate),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.into()),
        }
    }
    let fallback = dir.join(format!("{stem}-{}.zip", now_millis()));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&fallback)?;
    Ok(fallback)
}

fn unique_dir(parent: &Path, base: &str) -> Result<PathBuf, BackupError> {
    for index in 1..1000 {
        let name = if index == 1 {
            base.to_string()
        } else {
            format!("{base}-{index}")
        };
        let candidate = parent.join(name);
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.into()),
        }
    }
    let fallback = parent.join(format!("{base}-{}", now_millis()));
    fs::create_dir(&fallback)?;
    Ok(fallback)
}

/// 打包当前书库为备份（调用方负责持有数据库连接以与扫描串行）。
pub fn create_backup_with(
    conn: &Connection,
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<BackupEntry, BackupError> {
    let dir = backups_dir(data_dir);
    fs::create_dir_all(&dir)?;
    let created_at = now_iso();
    let temp_dir = tempfile::Builder::new()
        .prefix(".snapshot-")
        .tempdir_in(&dir)?;
    let snapshot = temp_dir.path().join(LIBRARY_ENTRY);

    // VACUUM INTO 生成一致快照：包含所有已提交的 WAL 事务。
    conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy().as_ref()])?;
    if let Ok(file) = fs::File::open(&snapshot) {
        let _ = file.sync_all();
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

    let target = reserve_path(&dir, &backup_file_name(&created_at))?;
    let temp_zip = dir.join(format!(".tmp-{}.zip", uuid::Uuid::new_v4()));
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
        let _ = fs::remove_file(&target);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temp_zip, &target) {
        let _ = fs::remove_file(&temp_zip);
        let _ = fs::remove_file(&target);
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

/// 测试/独立调用用：自己打开一个连接打包。
pub fn create_backup(
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<BackupEntry, BackupError> {
    let conn = open_connection_strict(&library_path(data_dir))?;
    create_backup_with(&conn, data_dir, app_version, preferences)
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
        if !valid_preference(key, value) {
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

fn valid_preference(key: &str, value: &str) -> bool {
    key.starts_with("itsuka.")
        && key.len() <= MAX_PREFERENCE_KEY_BYTES
        && value.len() <= MAX_PREFERENCE_VALUE_BYTES
}

fn read_recent_archives(data_dir: &Path) -> Result<Option<Vec<u8>>, BackupError> {
    let path = data_dir.join(RECENT_ARCHIVES_ENTRY);
    let Ok(metadata) = fs::metadata(&path) else {
        return Ok(None);
    };
    if !metadata.is_file() || metadata.len() > JSON_LIMIT_BYTES {
        return Ok(None);
    }
    Ok(Some(fs::read(path)?))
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

/// 拒绝路径穿越、目录、符号链接、重复条目与未知条目。
fn validate_entries(archive: &mut ZipArchive<fs::File>) -> Result<(), BackupError> {
    if archive.len() > ALLOWED_ENTRIES.len() {
        return Err(BackupError::InvalidManifest);
    }
    let mut seen: HashSet<String> = HashSet::new();
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|error| BackupError::Zip(error.to_string()))?;
        let name = file
            .name()
            .map_err(|error| BackupError::Zip(error.to_string()))?
            .to_string();
        if !ALLOWED_ENTRIES.contains(&name.as_str()) || !seen.insert(name.clone()) {
            return Err(BackupError::InvalidManifest);
        }
        let enclosed = file
            .enclosed_name()
            .ok_or_else(|| BackupError::Zip(format!("非法条目路径：{name}")))?;
        if enclosed != Path::new(&name) || file.is_dir() {
            return Err(BackupError::Zip(format!("非法条目：{name}")));
        }
        if let Some(mode) = file.unix_mode()
            && mode & 0o170000 == 0o120000
        {
            return Err(BackupError::Zip(format!("条目是符号链接：{name}")));
        }
    }
    Ok(())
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
        if path
            .file_name()
            .map(|name| name.to_string_lossy().starts_with('.'))
            .unwrap_or(true)
        {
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
    entries.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| right.file_name.cmp(&left.file_name))
    });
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
    _temp: tempfile::TempDir,
}

pub fn prepare_restore(data_dir: &Path, path: &Path) -> Result<PreparedRestore, BackupError> {
    let file = fs::File::open(path)?;
    let mut archive = ZipArchive::new(file).map_err(|error| BackupError::Zip(error.to_string()))?;
    validate_entries(&mut archive)?;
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
    let preferences: BTreeMap<String, String> = preferences
        .entries
        .into_iter()
        .filter(|(key, value)| valid_preference(key, value))
        .collect();

    let staging = backups_dir(data_dir);
    fs::create_dir_all(&staging)?;
    let temp = tempfile::Builder::new()
        .prefix(".restore-")
        .tempdir_in(staging)?;
    let library = temp.path().join(LIBRARY_ENTRY);
    fs::write(&library, &library_bytes)?;

    // 严格校验：不隔离损坏文件、不导入 legacy.json。
    let conn = open_connection_strict(&library)?;
    let version = user_version(&conn)?;
    if !(1..=SCHEMA_VERSION).contains(&version) {
        return Err(BackupError::UnsupportedSchema(version));
    }
    drop(conn);

    let legacy = temp.path().join("no-legacy.json");
    let mut conn = open_connection_strict(&library)?;
    init_schema(&mut conn, &legacy)?;
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    // 表结构必须能被书库快照读取，避免换库后才发现缺表。
    get_snapshot(&conn).map_err(|_| BackupError::CorruptLibrary)?;
    let stats = read_stats(&library)?;
    if stats.series_count != manifest.series_count
        || stats.volume_count != manifest.volume_count
        || stats.bookmark_count != manifest.bookmark_count
    {
        return Err(BackupError::Checksum("清单统计与书库不一致".to_string()));
    }
    drop(conn);

    Ok(PreparedRestore {
        manifest,
        library,
        preferences,
        recent_archives: recent,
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

pub fn create_safety_backup_with(
    conn: &Connection,
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<SafetyBackup, BackupError> {
    match create_backup_with(conn, data_dir, app_version, preferences) {
        Ok(entry) => {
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

/// 测试/独立调用用：自己打开一个连接做安全备份。
pub fn create_safety_backup(
    data_dir: &Path,
    app_version: &str,
    preferences: &BTreeMap<String, String>,
) -> Result<SafetyBackup, BackupError> {
    let conn = open_connection_strict(&library_path(data_dir))?;
    create_safety_backup_with(&conn, data_dir, app_version, preferences)
}

fn mark_pre_restore(path: &Path) -> Result<PathBuf, BackupError> {
    let stem = path
        .file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| BACKUP_PREFIX.to_string());
    for index in 1..1000 {
        let name = if index == 1 {
            format!("{stem}{PRE_RESTORE_SUFFIX}.zip")
        } else {
            format!("{stem}{PRE_RESTORE_SUFFIX}-{index}.zip")
        };
        let target = path.with_file_name(name);
        if !target.exists() {
            fs::rename(path, &target)?;
            return Ok(target);
        }
    }
    let fallback = path.with_file_name(format!("{stem}{PRE_RESTORE_SUFFIX}-{}.zip", now_millis()));
    fs::rename(path, &fallback)?;
    Ok(fallback)
}

pub fn copy_raw_library(data_dir: &Path) -> Result<PathBuf, BackupError> {
    let parent = backups_dir(data_dir);
    fs::create_dir_all(&parent)?;
    let stamp: String = now_iso()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .take(14)
        .collect();
    let target = unique_dir(&parent, &format!("pre-restore-raw-{stamp}"))?;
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
    let temp = data_dir.join(format!(".library-restore-{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) = copy_with_sync(&prepared.library, &temp) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    let placeholder = Connection::open_in_memory()?;
    let old = std::mem::replace(conn, placeholder);
    drop(old);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(append(&target, suffix));
    }

    if let Err(error) = fs::rename(&temp, &target) {
        let _ = fs::remove_file(&temp);
        if let Ok(reopened) = open_library_strict(&target) {
            *conn = reopened;
        }
        return Err(error.into());
    }

    match open_library_strict(&target) {
        Ok(new_conn) => {
            *conn = new_conn;
            Ok(())
        }
        Err(error) => {
            let rollback = restore_safety_library(data_dir, safety);
            let reopen = open_library_strict(&target).or_else(|_| {
                crate::library::open::open_library(&target, &data_dir.join("library.json"))
            });
            if let Ok(reopened) = reopen {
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

fn copy_with_sync(source: &Path, target: &Path) -> Result<(), BackupError> {
    let mut input = fs::File::open(source)?;
    let mut output = fs::File::create(target)?;
    std::io::copy(&mut input, &mut output)?;
    output.sync_all()?;
    Ok(())
}

fn restore_safety_library(data_dir: &Path, safety: &SafetyBackup) -> Result<(), BackupError> {
    let target = library_path(data_dir);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(append(&target, suffix));
    }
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
            fs::rename(&temp, &target)?;
            Ok(())
        }
        SafetyBackup::RawDir(dir) => {
            fs::copy(dir.join(LIBRARY_ENTRY), &target)?;
            // 原始拷贝保存了 -wal/-shm，一并还原才能回到一致状态。
            for suffix in ["-wal", "-shm"] {
                let sidecar = append(&target, suffix);
                let saved = dir.join(format!("{}{suffix}", LIBRARY_ENTRY));
                if saved.is_file() {
                    fs::copy(&saved, &sidecar)?;
                } else {
                    let _ = fs::remove_file(&sidecar);
                }
            }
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
            let result = (|| -> Result<(), BackupError> {
                let mut file = fs::File::create(&temp)?;
                file.write_all(bytes)?;
                file.sync_all()?;
                fs::rename(&temp, &target)?;
                Ok(())
            })();
            if result.is_err() {
                let _ = fs::remove_file(&temp);
            }
            result
        }
        None => {
            let _ = fs::remove_file(&target);
            Ok(())
        }
    }
}

/// 从连接读取缓存上限设置。
pub fn cache_limit_from(conn: &Connection) -> u64 {
    let stored = get_setting(conn, crate::asset_cache::CACHE_LIMIT_SETTING_KEY)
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
    {
        return Err(BackupError::PathNotAllowed);
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| BackupError::PathNotAllowed)?;
    if !metadata.file_type().is_file() {
        return Err(BackupError::PathNotAllowed);
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::open::open_library;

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

    fn read_manifest_of(path: &Path) -> BackupManifest {
        let file = fs::File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        read_manifest(&mut archive).unwrap()
    }

    fn read_library_bytes(path: &Path) -> Vec<u8> {
        let file = fs::File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        read_entry_limited(&mut archive, LIBRARY_ENTRY, LIBRARY_LIMIT_BYTES)
            .unwrap()
            .unwrap()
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

        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &preferences()).unwrap();
        assert!(Path::new(&entry.path).is_file());
        assert!(entry.file_name.starts_with(BACKUP_PREFIX));
        assert!(
            entry.file_name.contains('-') && entry.file_name.ends_with(".zip"),
            "name keeps date-time separator: {}",
            entry.file_name
        );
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
    }

    #[test]
    fn backup_includes_uncheckpointed_wal_writes() {
        let (_dir, data_dir, conn) = temp_library();
        conn.execute_batch("PRAGMA wal_autocheckpoint = 0").unwrap();
        insert_series(&conn, "/lib/wal-only");
        assert!(data_dir.join("library.sqlite-wal").is_file());

        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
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
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let manifest = read_manifest_of(Path::new(&entry.path));
        let preferences_bytes = br#"{"version":1,"entries":{}}"#.to_vec();

        let tampered = data_dir.join("tampered.zip");
        write_zip(
            &tampered,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, b"tampered".to_vec()),
                (PREFERENCES_ENTRY, preferences_bytes.clone()),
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
                (PREFERENCES_ENTRY, preferences_bytes),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &missing),
            Err(BackupError::MissingLibrary)
        ));
    }

    #[test]
    fn rejects_zip_with_path_traversal_entries() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let manifest = read_manifest_of(Path::new(&entry.path));
        let library = read_library_bytes(Path::new(&entry.path));

        let mut evil = manifest.clone();
        evil.sha256
            .insert(LIBRARY_ENTRY.to_string(), sha256_hex(&library));
        let path = data_dir.join("evil.zip");
        write_zip(
            &path,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&evil)),
                (LIBRARY_ENTRY, library),
                (PREFERENCES_ENTRY, br#"{"version":1,"entries":{}}"#.to_vec()),
                ("../evil.txt", b"x".to_vec()),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &path),
            Err(BackupError::Zip(_)) | Err(BackupError::InvalidManifest)
        ));
    }

    #[test]
    fn rejects_zip_with_unknown_entries() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let manifest = read_manifest_of(Path::new(&entry.path));
        let preferences_bytes = br#"{"version":1,"entries":{}}"#.to_vec();

        let unknown = data_dir.join("unknown.zip");
        write_zip(
            &unknown,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (PREFERENCES_ENTRY, preferences_bytes),
                ("extra.bin", b"x".to_vec()),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &unknown),
            Err(BackupError::InvalidManifest)
        ));
    }

    #[test]
    fn rejects_corrupt_library_and_unsupported_schema() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let mut manifest = read_manifest_of(Path::new(&entry.path));
        let preferences_bytes = br#"{"version":1,"entries":{}}"#.to_vec();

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
                (PREFERENCES_ENTRY, preferences_bytes.clone()),
            ],
        );
        assert!(inspect_backup(&data_dir, &corrupt).is_err());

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
                (PREFERENCES_ENTRY, preferences_bytes),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &unsupported),
            Err(BackupError::UnsupportedSchema(_))
        ));
    }

    #[test]
    fn rejects_manifest_counts_that_disagree_with_library() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let mut manifest = read_manifest_of(Path::new(&entry.path));
        manifest.series_count = 99;
        let library = read_library_bytes(Path::new(&entry.path));
        let path = data_dir.join("mismatch.zip");
        write_zip(
            &path,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, library),
                (PREFERENCES_ENTRY, br#"{"version":1,"entries":{}}"#.to_vec()),
            ],
        );
        assert!(matches!(
            inspect_backup(&data_dir, &path),
            Err(BackupError::Checksum(_))
        ));
    }

    #[test]
    fn restore_swaps_library_and_creates_safety_backup() {
        let (_dir, data_dir, mut conn) = temp_library();
        insert_series(&conn, "/lib/A");
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        insert_series(&conn, "/lib/B");
        let before: i64 = conn
            .query_row("SELECT count(*) FROM series", [], |row| row.get(0))
            .unwrap();
        assert_eq!(before, 2);

        let prepared = prepare_restore(&data_dir, Path::new(&entry.path)).unwrap();
        let safety =
            create_safety_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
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
    fn raw_safety_backup_restores_library_and_sidecars() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let raw = copy_raw_library(&data_dir).unwrap();
        assert!(raw.join(LIBRARY_ENTRY).is_file());

        fs::write(library_path(&data_dir), b"corrupted").unwrap();
        restore_safety_library(&data_dir, &SafetyBackup::RawDir(raw)).unwrap();

        let restored = open_library_strict(&library_path(&data_dir)).unwrap();
        let count: i64 = restored
            .query_row("SELECT count(*) FROM series", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        drop(conn);
    }

    #[test]
    fn delete_backup_only_accepts_managed_paths() {
        let (_dir, data_dir, conn) = temp_library();
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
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

    #[cfg(unix)]
    #[test]
    fn delete_backup_rejects_symlinks() {
        let (_dir, data_dir, conn) = temp_library();
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let link = backups_dir(&data_dir).join("link.zip");
        std::os::unix::fs::symlink(&entry.path, &link).unwrap();
        assert!(matches!(
            delete_backup(&data_dir, &link),
            Err(BackupError::PathNotAllowed)
        ));
        assert!(Path::new(&entry.path).is_file());
    }

    #[test]
    fn unique_names_avoid_collisions_and_dotfiles_are_ignored() {
        let (_dir, data_dir, conn) = temp_library();
        let first = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        let second = create_backup_with(&conn, &data_dir, "0.7.0", &BTreeMap::new()).unwrap();
        assert_ne!(first.path, second.path);

        let dotfile = backups_dir(&data_dir).join(".tmp-hidden.zip");
        fs::copy(&first.path, &dotfile).unwrap();
        let listed = list_backups(&data_dir);
        assert_eq!(listed.len(), 2, "dotfiles are not listed");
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
    fn restore_filters_invalid_preferences() {
        let (_dir, data_dir, conn) = temp_library();
        insert_series(&conn, "/lib/S");
        let mut prefs = BTreeMap::new();
        prefs.insert("itsuka.ok".to_string(), "v".to_string());
        prefs.insert("other".to_string(), "x".to_string());
        let entry = create_backup_with(&conn, &data_dir, "0.7.0", &prefs).unwrap();

        let mut manifest = read_manifest_of(Path::new(&entry.path));
        let malicious = serde_json::to_vec(&PreferencesFile {
            version: 1,
            entries: BTreeMap::from([
                ("itsuka.ok".to_string(), "v".to_string()),
                ("evil".to_string(), "x".to_string()),
            ]),
        })
        .unwrap();
        manifest
            .sha256
            .insert(PREFERENCES_ENTRY.to_string(), sha256_hex(&malicious));
        let library = read_library_bytes(Path::new(&entry.path));
        let path = data_dir.join("prefs.zip");
        write_zip(
            &path,
            &[
                (MANIFEST_ENTRY, manifest_bytes(&manifest)),
                (LIBRARY_ENTRY, library),
                (PREFERENCES_ENTRY, malicious),
            ],
        );
        let prepared = prepare_restore(&data_dir, &path).unwrap();
        assert_eq!(prepared.preferences.len(), 1);
        assert!(prepared.preferences.contains_key("itsuka.ok"));
    }

    #[test]
    fn reads_cache_limit_from_settings() {
        let (_dir, _data_dir, conn) = temp_library();
        assert_eq!(
            cache_limit_from(&conn),
            crate::asset_cache::DEFAULT_CACHE_LIMIT_BYTES
        );
        crate::library::settings::set_setting(
            &conn,
            crate::asset_cache::CACHE_LIMIT_SETTING_KEY,
            Some("0"),
        )
        .unwrap();
        assert_eq!(cache_limit_from(&conn), 0);
    }

    #[test]
    fn backup_file_name_uses_date_and_time_separator() {
        assert_eq!(
            backup_file_name("2026-12-13T14:00:00.000Z"),
            "ItsukaComic-backup-20261213-140000.zip"
        );
    }
}
