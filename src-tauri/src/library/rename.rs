//! 按 ComicInfo.xml 的 `<Title>` 预览/重命名卷目录，并迁移数据库路径。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use super::error::LibraryError;
use crate::scanner::metadata::read_comic_info;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VolumeRenameError {
    MissingComicInfo,
    EmptyTitle,
    InvalidName,
    TargetExists,
    DuplicateTarget,
    RenameFailed,
    DatabaseFailed,
    RollbackFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VolumeRenameStatus {
    Rename,
    Unchanged,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenamePreview {
    pub folder_path: String,
    pub current_name: String,
    pub title: Option<String>,
    pub new_name: Option<String>,
    pub status: VolumeRenameStatus,
    pub error: Option<VolumeRenameError>,
    pub message: Option<String>,
}

fn error_preview(
    folder_path: &str,
    current_name: &str,
    title: Option<String>,
    error: VolumeRenameError,
    message: Option<String>,
) -> VolumeRenamePreview {
    VolumeRenamePreview {
        folder_path: folder_path.to_string(),
        current_name: current_name.to_string(),
        title,
        new_name: None,
        status: VolumeRenameStatus::Error,
        error: Some(error),
        message,
    }
}

fn current_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn invalid_name(name: &str) -> bool {
    name.is_empty()
        || name == "."
        || name == ".."
        || name.starts_with('.')
        || name.contains('/')
        || name.contains(':')
        || name.contains('\0')
        || name.len() > 255
}

fn duplicate_key(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

#[cfg(unix)]
fn same_inode(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    left.ino() == right.ino() && left.dev() == right.dev()
}

#[cfg(not(unix))]
fn same_inode(_left: &fs::Metadata, _right: &fs::Metadata) -> bool {
    false
}

pub fn preview_volume_renames(
    conn: &Connection,
    series_path: &str,
) -> Result<Vec<VolumeRenamePreview>, LibraryError> {
    let mut statement = conn.prepare(
        "SELECT folder_path FROM comics
         WHERE series_path = ?1 AND kind = 'images'
         ORDER BY sort_order, folder_path",
    )?;
    let folders = statement
        .query_map(params![series_path], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let mut seen_targets: HashSet<String> = HashSet::new();
    let mut previews = Vec::with_capacity(folders.len());
    for folder in folders {
        let path = PathBuf::from(&folder);
        let name = current_name(&path);
        let Some(info) = read_comic_info(&path) else {
            previews.push(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::MissingComicInfo,
                Some("缺少 ComicInfo.xml 或 XML 无法解析".to_string()),
            ));
            continue;
        };
        let Some(title) = info.title else {
            previews.push(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::EmptyTitle,
                Some("ComicInfo.xml 的 <Title> 为空".to_string()),
            ));
            continue;
        };
        let title = title.trim().to_string();
        if title.is_empty() {
            previews.push(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::EmptyTitle,
                Some("ComicInfo.xml 的 <Title> 为空".to_string()),
            ));
            continue;
        }
        if invalid_name(&title) {
            previews.push(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::InvalidName,
                Some(
                    "目录名非法（不能为空、不能以 . 开头、不能含 / : NUL，且不能超过 255 字节）"
                        .to_string(),
                ),
            ));
            continue;
        }
        let Some(parent) = path.parent() else {
            previews.push(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::InvalidName,
                Some("卷目录没有父目录".to_string()),
            ));
            continue;
        };
        let target = parent.join(&title);
        if !path.is_dir() {
            previews.push(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::RenameFailed,
                Some("卷目录不存在".to_string()),
            ));
            continue;
        }
        if target != path {
            if let (Ok(old_meta), Ok(target_meta)) = (fs::metadata(&path), fs::metadata(&target)) {
                if !same_inode(&old_meta, &target_meta) {
                    previews.push(error_preview(
                        &folder,
                        &name,
                        Some(title),
                        VolumeRenameError::TargetExists,
                        Some(format!("目标目录已存在：{}", target.display())),
                    ));
                    continue;
                }
            }
        }
        let key = duplicate_key(&title);
        if !seen_targets.insert(key) {
            previews.push(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::DuplicateTarget,
                Some("同一批里另一卷的新目录名相同".to_string()),
            ));
            continue;
        }
        let status = if target == path {
            VolumeRenameStatus::Unchanged
        } else {
            VolumeRenameStatus::Rename
        };
        previews.push(VolumeRenamePreview {
            folder_path: folder,
            current_name: name,
            title: Some(title.clone()),
            new_name: Some(title),
            status,
            error: None,
            message: None,
        });
    }
    Ok(previews)
}
