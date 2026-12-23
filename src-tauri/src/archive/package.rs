use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use zip::ZipArchive;

use crate::library::natural_sort::natural_compare;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveLimits {
    pub max_entries: usize,
    pub max_images: usize,
    pub max_page_bytes: u64,
    pub max_session_bytes: u64,
    pub max_concurrent_reads: usize,
}

pub const ARCHIVE_LIMITS: ArchiveLimits = ArchiveLimits {
    max_entries: 20_000,
    max_images: 10_000,
    max_page_bytes: 64 * 1024 * 1024,
    max_session_bytes: 2 * 1024 * 1024 * 1024,
    max_concurrent_reads: 2,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveFailureReason {
    Canceled,
    Missing,
    Unsupported,
    NotZip,
    Corrupt,
    Encrypted,
    NoImages,
    TooManyEntries,
    Epub,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchivePageError {
    TooLarge,
    Unavailable,
}

#[derive(Debug, Clone)]
pub struct ArchiveEntry {
    pub name: String,
    /// 压缩包内原始条目名，用于外部工具精确提取（`name` 已规范化）。
    pub source_name: String,
    pub ext: String,
    /// 自然排序后的页序号。
    pub index: usize,
    /// 在 zip 中央目录中的原始序号，用于避免重名条目歧义。
    pub zip_index: usize,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct ArchiveListing {
    pub archive_path: PathBuf,
    pub display_name: String,
    pub entries: Vec<ArchiveEntry>,
    pub page_count: usize,
    pub size: u64,
    pub mtime_ms: u64,
}

pub fn is_zip_archive_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("cbz" | "zip")
    )
}

/// 通过系统自带 bsdtar（libarchive）读取的外部压缩格式。
pub fn is_external_archive_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("cbr" | "rar" | "cb7" | "7z" | "cbt" | "tar")
    )
}

pub fn is_supported_archive_path(path: &Path) -> bool {
    is_zip_archive_path(path) || is_external_archive_path(path)
}

fn bsdtar_program() -> PathBuf {
    let system = PathBuf::from("/usr/bin/bsdtar");
    if system.is_file() {
        system
    } else {
        PathBuf::from("bsdtar")
    }
}

fn classify_bsdtar_error(stderr: &str) -> ArchiveFailureReason {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("encrypted")
        || lower.contains("passphrase")
        || lower.contains("password")
        || lower.contains("decryption")
    {
        ArchiveFailureReason::Encrypted
    } else if lower.contains("unrecognized archive")
        || lower.contains("unrecognized format")
        || lower.contains("not a archive")
    {
        ArchiveFailureReason::NotZip
    } else {
        ArchiveFailureReason::Corrupt
    }
}

fn list_external_archive(
    path: &Path,
    stat: &std::fs::Metadata,
    limits: &ArchiveLimits,
) -> Result<ArchiveListing, ArchiveFailureReason> {
    let mut child = Command::new(bsdtar_program())
        .arg("-tf")
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| ArchiveFailureReason::Corrupt)?;
    let stderr = child.stderr.take();
    let stderr_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(mut stderr) = stderr {
            let mut chunk = [0u8; 4096];
            loop {
                match stderr.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        let remaining = 8 * 1024usize.saturating_sub(buffer.len());
                        if remaining > 0 {
                            buffer.extend_from_slice(&chunk[..read.min(remaining)]);
                        }
                    }
                }
            }
        }
        buffer
    });
    let stdout = child.stdout.take().ok_or(ArchiveFailureReason::Corrupt)?;
    let mut reader = BufReader::new(stdout);
    let mut entries = Vec::new();
    let mut entry_count = 0usize;
    let mut image_count = 0usize;
    let mut too_many = false;
    let mut line = Vec::new();
    let mut discarding = false;
    let max_line_bytes = 16 * 1024usize;
    loop {
        line.clear();
        let read = match reader
            .by_ref()
            .take(max_line_bytes as u64 + 1)
            .read_until(b'\n', &mut line)
        {
            Ok(read) => read,
            Err(_) => break,
        };
        if read == 0 {
            break;
        }
        let terminated = line.last() == Some(&b'\n');
        if discarding {
            // 正在丢弃超长条目名的剩余字节，直到该行结束
            if terminated {
                discarding = false;
            }
            continue;
        }
        entry_count += 1;
        if entry_count > limits.max_entries {
            too_many = true;
            let _ = child.kill();
            break;
        }
        if line.len() > max_line_bytes {
            // 超长行：丢弃本次读到的部分及同一行后续字节
            discarding = !terminated;
            continue;
        }
        if terminated {
            line.pop();
        }
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        let source = String::from_utf8_lossy(&line);
        if source.ends_with('/') || source.contains('\u{0}') {
            continue;
        }
        let name = normalize_entry_name(&source);
        if !is_archive_image_path(&name) {
            continue;
        }
        image_count += 1;
        if image_count > limits.max_images {
            too_many = true;
            let _ = child.kill();
            break;
        }
        let ext = Path::new(&name)
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        entries.push(ArchiveEntry {
            name,
            source_name: source.into_owned(),
            ext,
            index: 0,
            zip_index: entry_count - 1,
            size: 0,
        });
    }
    let status = child.wait().map_err(|_| ArchiveFailureReason::Corrupt)?;
    let stderr = stderr_reader.join().unwrap_or_default();
    if too_many {
        return Err(ArchiveFailureReason::TooManyEntries);
    }
    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr);
        return Err(classify_bsdtar_error(&stderr));
    }
    if entries.is_empty() {
        return Err(ArchiveFailureReason::NoImages);
    }
    entries.sort_by(|left, right| natural_compare(&left.name, &right.name));
    for (index, entry) in entries.iter_mut().enumerate() {
        entry.index = index;
    }
    let mtime_ms = stat
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let page_count = entries.len();
    Ok(ArchiveListing {
        archive_path: path.to_path_buf(),
        display_name: archive_display_name(path),
        entries,
        page_count,
        size: stat.len(),
        mtime_ms,
    })
}

pub fn normalize_entry_name(name: &str) -> String {
    let mut normalized = name.replace('\\', "/");
    while normalized.starts_with("./") {
        normalized = normalized[2..].to_string();
    }
    normalized
}

pub fn is_archive_image_path(name: &str) -> bool {
    let normalized = normalize_entry_name(name);
    if normalized.contains('\0') {
        return false;
    }
    let segments: Vec<&str> = normalized.split('/').collect();
    for segment in &segments {
        if segment.is_empty()
            || *segment == "."
            || *segment == ".."
            || segment.starts_with('.')
            || segment.eq_ignore_ascii_case("__MACOSX")
        {
            return false;
        }
    }
    let Some(file_name) = segments.last() else {
        return false;
    };
    let lower = file_name.to_ascii_lowercase();
    if lower == "thumbs.db" || lower == "desktop.ini" {
        return false;
    }
    matches!(
        Path::new(file_name)
            .extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("webp" | "jpg" | "jpeg" | "png" | "gif")
    )
}

pub fn archive_display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string()
}

pub fn open_archive_listing(
    path: &Path,
    limits: &ArchiveLimits,
) -> Result<ArchiveListing, ArchiveFailureReason> {
    if !is_supported_archive_path(path) {
        return Err(ArchiveFailureReason::NotZip);
    }
    let stat = std::fs::metadata(path).map_err(|_| ArchiveFailureReason::NotZip)?;
    if is_external_archive_path(path) {
        return list_external_archive(path, &stat, limits);
    }
    let file = File::open(path).map_err(|_| ArchiveFailureReason::NotZip)?;
    let mut archive = ZipArchive::new(file).map_err(|_| ArchiveFailureReason::NotZip)?;

    let mut entry_count = 0usize;
    let mut image_count = 0usize;
    let mut mimetype_index = None;
    let mut entries = Vec::new();
    for zip_index in 0..archive.len() {
        // 只读元数据，不触发解密：加密条目要报 `encrypted` 而不是 `corrupt`。
        let entry = archive
            .by_index_raw(zip_index)
            .map_err(|_| ArchiveFailureReason::Corrupt)?;
        entry_count += 1;
        if entry_count > limits.max_entries {
            return Err(ArchiveFailureReason::TooManyEntries);
        }
        let name = normalize_entry_name(&entry.name().map_err(|_| ArchiveFailureReason::Corrupt)?);
        if name == "mimetype" {
            mimetype_index = Some(zip_index);
        }
        if entry.is_dir() || !is_archive_image_path(&name) {
            continue;
        }
        if entry.encrypted() {
            return Err(ArchiveFailureReason::Encrypted);
        }
        image_count += 1;
        if image_count > limits.max_images {
            return Err(ArchiveFailureReason::TooManyEntries);
        }
        let ext = Path::new(&name)
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        entries.push(ArchiveEntry {
            source_name: name.clone(),
            name,
            ext,
            index: 0,
            zip_index,
            size: entry.size(),
        });
    }
    drop(archive);

    if let Some(index) = mimetype_index {
        let mimetype = read_entry_prefix(path, index, 64)?;
        if String::from_utf8_lossy(&mimetype).trim() == "application/epub+zip" {
            return Err(ArchiveFailureReason::Epub);
        }
    }
    if entries.is_empty() {
        return Err(ArchiveFailureReason::NoImages);
    }
    entries.sort_by(|left, right| natural_compare(&left.name, &right.name));
    for (index, entry) in entries.iter_mut().enumerate() {
        entry.index = index;
    }
    let mtime_ms = stat
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let page_count = entries.len();
    Ok(ArchiveListing {
        archive_path: path.to_path_buf(),
        display_name: archive_display_name(path),
        entries,
        page_count,
        size: stat.len(),
        mtime_ms,
    })
}

fn read_entry_prefix(
    path: &Path,
    index: usize,
    max_bytes: usize,
) -> Result<Vec<u8>, ArchiveFailureReason> {
    let file = File::open(path).map_err(|_| ArchiveFailureReason::Corrupt)?;
    let mut archive = ZipArchive::new(file).map_err(|_| ArchiveFailureReason::Corrupt)?;
    let mut entry = archive
        .by_index(index)
        .map_err(|_| ArchiveFailureReason::Corrupt)?;
    let mut buffer = vec![0u8; max_bytes];
    let mut filled = 0usize;
    while filled < max_bytes {
        let read = entry
            .read(&mut buffer[filled..])
            .map_err(|_| ArchiveFailureReason::Corrupt)?;
        if read == 0 {
            break;
        }
        filled += read;
    }
    buffer.truncate(filled);
    Ok(buffer)
}

pub fn materialize_page(
    listing: &ArchiveListing,
    page: usize,
    temp_dir: &Path,
    limits: &ArchiveLimits,
) -> Result<(PathBuf, u64), ArchivePageError> {
    let entry = listing
        .entries
        .get(page)
        .ok_or(ArchivePageError::Unavailable)?;
    if entry.size > limits.max_page_bytes {
        return Err(ArchivePageError::TooLarge);
    }
    // 每页单独打开 zip：会话不再持有文件句柄，页面可以真正并行提取；
    // 代价是压缩包在会话中途被替换时，列表和页面可能来自不同文件（按失败处理）。
    if is_external_archive_path(&listing.archive_path) {
        return materialize_external_page(listing, entry, page, temp_dir, limits);
    }
    let file = File::open(&listing.archive_path).map_err(|_| ArchivePageError::Unavailable)?;
    let mut archive = ZipArchive::new(file).map_err(|_| ArchivePageError::Unavailable)?;
    let mut zip_entry = archive
        .by_index(entry.zip_index)
        .map_err(|_| ArchivePageError::Unavailable)?;
    std::fs::create_dir_all(temp_dir).map_err(|_| ArchivePageError::Unavailable)?;
    let target = temp_dir.join(format!("page-{page}.{}", entry.ext));
    let temp = temp_dir.join(format!("page-{page}.{}.tmp", std::process::id()));
    let written = (|| -> Result<u64, ArchivePageError> {
        let mut output = File::create(&temp).map_err(|_| ArchivePageError::Unavailable)?;
        let mut buffer = vec![0u8; 64 * 1024];
        let mut written = 0u64;
        loop {
            let read = zip_entry
                .read(&mut buffer)
                .map_err(|_| ArchivePageError::Unavailable)?;
            if read == 0 {
                break;
            }
            written += read as u64;
            if written > limits.max_page_bytes {
                return Err(ArchivePageError::TooLarge);
            }
            output
                .write_all(&buffer[..read])
                .map_err(|_| ArchivePageError::Unavailable)?;
        }
        drop(output);
        std::fs::rename(&temp, &target).map_err(|_| ArchivePageError::Unavailable)?;
        Ok(written)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written.map(|written| (target, written))
}

/// bsdtar 把条目参数当 glob；转义特殊字符以精确匹配单个条目。
fn escape_bsdtar_pattern(name: &str) -> String {
    let mut escaped = String::with_capacity(name.len());
    for ch in name.chars() {
        if matches!(ch, '\\' | '*' | '?' | '[' | ']') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn materialize_external_page(
    listing: &ArchiveListing,
    entry: &ArchiveEntry,
    page: usize,
    temp_dir: &Path,
    limits: &ArchiveLimits,
) -> Result<(PathBuf, u64), ArchivePageError> {
    std::fs::create_dir_all(temp_dir).map_err(|_| ArchivePageError::Unavailable)?;
    let target = temp_dir.join(format!("page-{page}.{}", entry.ext));
    let temp = temp_dir.join(format!("page-{page}.{}.tmp", std::process::id()));
    let mut child = Command::new(bsdtar_program())
        .arg("-xOf")
        .arg(&listing.archive_path)
        .arg("--")
        .arg(escape_bsdtar_pattern(&entry.source_name))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ArchivePageError::Unavailable)?;
    let result = (|| -> Result<u64, ArchivePageError> {
        let mut stdout = child.stdout.take().ok_or(ArchivePageError::Unavailable)?;
        let mut output = File::create(&temp).map_err(|_| ArchivePageError::Unavailable)?;
        let mut buffer = vec![0u8; 64 * 1024];
        let mut written = 0u64;
        loop {
            let read = stdout
                .read(&mut buffer)
                .map_err(|_| ArchivePageError::Unavailable)?;
            if read == 0 {
                break;
            }
            written += read as u64;
            if written > limits.max_page_bytes {
                return Err(ArchivePageError::TooLarge);
            }
            output
                .write_all(&buffer[..read])
                .map_err(|_| ArchivePageError::Unavailable)?;
        }
        drop(output);
        let status = child.wait().map_err(|_| ArchivePageError::Unavailable)?;
        if !status.success() {
            return Err(ArchivePageError::Unavailable);
        }
        std::fs::rename(&temp, &target).map_err(|_| ArchivePageError::Unavailable)?;
        Ok(written)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&temp);
    }
    result.map(|written| (target, written))
}
