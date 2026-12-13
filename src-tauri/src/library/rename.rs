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

    let series_resolved = crate::paths::resolve_path(series_path);
    let watched: std::collections::HashSet<String> = {
        let mut statement = conn.prepare("SELECT path FROM watched_folders")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            row.map(|value| {
                crate::paths::resolve_path(&value)
                    .to_string_lossy()
                    .into_owned()
            })
        })
        .collect::<Result<_, _>>()?
    };
    let all_paths: Vec<String> = {
        let mut statement = conn.prepare("SELECT folder_path FROM comics")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    enum Candidate {
        Ready(VolumeRenamePreview),
        Rename {
            folder: String,
            name: String,
            title: String,
            key: String,
        },
    }
    let mut candidates: Vec<Candidate> = Vec::with_capacity(folders.len());
    let mut reserved: HashSet<String> = HashSet::new();

    for folder in folders {
        let path = PathBuf::from(&folder);
        let name = current_name(&path);
        let resolved = crate::paths::resolve_path(&folder);

        let protected = resolved == series_resolved
            || watched.contains(&resolved.to_string_lossy().to_string())
            || all_paths.iter().any(|other| {
                other != &folder
                    && crate::paths::resolve_path(other).starts_with(&resolved)
                    && crate::paths::resolve_path(other) != resolved
            })
            || watched.iter().any(|root| {
                let root = PathBuf::from(root);
                root.starts_with(&resolved) && root != resolved
            });
        if protected {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::InvalidName,
                Some("不能重命名系列根目录、监控根目录或包含其他卷/系列的目录".to_string()),
            )));
            continue;
        }

        if !path.is_dir() {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::RenameFailed,
                Some("卷目录不存在".to_string()),
            )));
            continue;
        }

        let Some(info) = read_comic_info(&path) else {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::MissingComicInfo,
                Some("缺少 ComicInfo.xml 或 XML 无法解析".to_string()),
            )));
            continue;
        };
        let Some(title) = info.title else {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                None,
                VolumeRenameError::EmptyTitle,
                Some("ComicInfo.xml 的 <Title> 为空".to_string()),
            )));
            continue;
        };
        let title = title.trim().to_string();
        if title.is_empty() {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::EmptyTitle,
                Some("ComicInfo.xml 的 <Title> 为空".to_string()),
            )));
            continue;
        }
        if invalid_name(&title) {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::InvalidName,
                Some(
                    "目录名非法（不能为空、不能以 . 开头、不能含 / : NUL，且不能超过 255 字节）"
                        .to_string(),
                ),
            )));
            continue;
        }
        let Some(parent) = path.parent() else {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::InvalidName,
                Some("卷目录没有父目录".to_string()),
            )));
            continue;
        };
        let target = parent.join(&title);
        let target_str = target.to_string_lossy().into_owned();
        let key = duplicate_key(&title);

        if target == path {
            reserved.insert(key);
            candidates.push(Candidate::Ready(VolumeRenamePreview {
                folder_path: folder,
                current_name: name,
                title: Some(title.clone()),
                new_name: Some(title),
                status: VolumeRenameStatus::Unchanged,
                error: None,
                message: None,
            }));
            continue;
        }

        match fs::symlink_metadata(&target) {
            Ok(target_meta) => {
                let old_meta = fs::symlink_metadata(&path);
                let same = match (old_meta, target_meta.file_type().is_symlink()) {
                    (Ok(old_meta), false) => same_inode(&old_meta, &target_meta),
                    _ => false,
                };
                if !same {
                    candidates.push(Candidate::Ready(error_preview(
                        &folder,
                        &name,
                        Some(title),
                        VolumeRenameError::TargetExists,
                        Some(format!("目标目录已存在：{}", target.display())),
                    )));
                    continue;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                candidates.push(Candidate::Ready(error_preview(
                    &folder,
                    &name,
                    Some(title),
                    VolumeRenameError::RenameFailed,
                    Some(format!("无法检查目标目录：{error}")),
                )));
                continue;
            }
        }

        let target_resolved = crate::paths::resolve_path(&target_str);
        if all_paths
            .iter()
            .any(|other| other != &folder && crate::paths::resolve_path(other) == target_resolved)
        {
            candidates.push(Candidate::Ready(error_preview(
                &folder,
                &name,
                Some(title),
                VolumeRenameError::TargetExists,
                Some(format!("书库里已有卷指向目标目录：{}", target.display())),
            )));
            continue;
        }

        candidates.push(Candidate::Rename {
            folder,
            name,
            title,
            key,
        });
    }

    let mut seen_targets: HashSet<String> = HashSet::new();
    let mut previews = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        match candidate {
            Candidate::Ready(preview) => previews.push(preview),
            Candidate::Rename {
                folder,
                name,
                title,
                key,
            } => {
                if reserved.contains(&key) || !seen_targets.insert(key) {
                    previews.push(error_preview(
                        &folder,
                        &name,
                        Some(title),
                        VolumeRenameError::DuplicateTarget,
                        Some("同一批里另一卷的新目录名相同".to_string()),
                    ));
                    continue;
                }
                previews.push(VolumeRenamePreview {
                    folder_path: folder,
                    current_name: name,
                    title: Some(title.clone()),
                    new_name: Some(title),
                    status: VolumeRenameStatus::Rename,
                    error: None,
                    message: None,
                });
            }
        }
    }
    Ok(previews)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenameResult {
    pub folder_path: String,
    pub old_name: String,
    pub new_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenameReport {
    pub renamed: Vec<VolumeRenameResult>,
    pub failed: Vec<VolumeRenamePreview>,
    pub unchanged: Vec<VolumeRenamePreview>,
}

fn rename_directory(old: &Path, new: &Path) -> std::io::Result<()> {
    if old == new {
        return Ok(());
    }
    match fs::symlink_metadata(new) {
        Ok(target_meta) => {
            if target_meta.file_type().is_symlink() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    format!("目标路径是符号链接：{}", new.display()),
                ));
            }
            let old_meta = fs::symlink_metadata(old)?;
            if old_meta.file_type().is_symlink() || !same_inode(&old_meta, &target_meta) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    format!("目标目录已存在：{}", new.display()),
                ));
            }
            // 仅大小写/Unicode 规范化不同：先改到临时名，再改成目标名。
            let parent = old.parent().unwrap_or(Path::new("."));
            let temp = parent.join(format!(".itsuka-rename-{}", uuid::Uuid::new_v4()));
            fs::rename(old, &temp)?;
            if let Err(error) = fs::rename(&temp, new) {
                return match fs::rename(&temp, old) {
                    Ok(()) => Err(error),
                    Err(rollback_error) => Err(std::io::Error::new(
                        error.kind(),
                        format!(
                            "{error}；临时目录 {} 回滚失败：{rollback_error}",
                            temp.display()
                        ),
                    )),
                };
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::rename(old, new),
        Err(error) => Err(error),
    }
}

fn rename_one(
    conn: &mut Connection,
    preview: &VolumeRenamePreview,
    new_name: &str,
) -> Result<VolumeRenameResult, (VolumeRenameError, String)> {
    let old = PathBuf::from(&preview.folder_path);
    let Some(parent) = old.parent() else {
        return Err((
            VolumeRenameError::InvalidName,
            "卷目录没有父目录".to_string(),
        ));
    };
    let new = parent.join(new_name);
    rename_directory(&old, &new).map_err(|error| {
        let reason = if error.kind() == std::io::ErrorKind::AlreadyExists {
            VolumeRenameError::TargetExists
        } else {
            VolumeRenameError::RenameFailed
        };
        (reason, format!("无法重命名目录：{error}"))
    })?;

    let old_str = preview.folder_path.clone();
    let new_str = new.to_string_lossy().into_owned();
    let old_prefix = format!("{old_str}/");
    let result = super::scan::with_immediate_tx(conn, |tx| {
        let cover: Option<String> = tx.query_row(
            "SELECT cover_path FROM comics WHERE folder_path = ?1",
            params![old_str],
            |row| row.get::<_, Option<String>>(0),
        )?;
        if cover
            .as_deref()
            .is_some_and(|value| !value.starts_with(&old_prefix))
        {
            return Err(LibraryError::Migration(format!(
                "封面路径不在旧卷目录下：{}",
                cover.unwrap_or_default()
            )));
        }
        let new_cover =
            cover.map(|value| super::scan::rewrite_page_ref(&value, &old_str, &new_str));
        let hidden_refs: Vec<String> = {
            let mut statement =
                tx.prepare("SELECT page_ref FROM hidden_pages WHERE volume_path = ?1")?;
            let rows = statement.query_map(params![old_str], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if let Some(page_ref) = hidden_refs
            .iter()
            .find(|page_ref| !page_ref.starts_with(&old_prefix))
        {
            return Err(LibraryError::Migration(format!(
                "隐藏页引用不在旧卷目录下：{page_ref}"
            )));
        }

        tx.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        super::scan::move_hidden_pages(tx, &old_str, &new_str, |page_ref| {
            super::scan::rewrite_page_ref(page_ref, &old_str, &new_str)
        })?;
        let updated = tx.execute(
            "UPDATE comics SET folder_path = ?1, title = ?2, cover_path = ?3 WHERE folder_path = ?4",
            params![new_str, new_name, new_cover, old_str],
        )?;
        if updated != 1 {
            return Err(LibraryError::Migration(format!(
                "卷记录不存在或重复：{}",
                old_str
            )));
        }
        let pages: Vec<(i64, String)> = {
            let mut statement =
                tx.prepare("SELECT page_index, path FROM comic_pages WHERE folder_path = ?1")?;
            let rows =
                statement.query_map(params![old_str], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (page_index, page_path) in pages {
            if !page_path.starts_with(&old_prefix) {
                return Err(LibraryError::Migration(format!(
                    "页路径不在旧卷目录下：{page_path}"
                )));
            }
            let rewritten = super::scan::rewrite_page_ref(&page_path, &old_str, &new_str);
            tx.execute(
                "UPDATE comic_pages SET folder_path = ?1, path = ?2
                 WHERE folder_path = ?3 AND page_index = ?4",
                params![new_str, rewritten, old_str, page_index],
            )?;
        }
        tx.execute(
            "UPDATE bookmarks SET volume_path = ?1 WHERE volume_path = ?2",
            params![new_str, old_str],
        )?;
        tx.execute(
            "UPDATE comic_tags SET volume_path = ?1 WHERE volume_path = ?2",
            params![new_str, old_str],
        )?;
        Ok(())
    });
    match result {
        Ok(()) => Ok(VolumeRenameResult {
            folder_path: new_str,
            old_name: preview.current_name.clone(),
            new_name: new_name.to_string(),
        }),
        Err(error) => match rename_directory(&new, &old) {
            Ok(()) => Err((
                VolumeRenameError::DatabaseFailed,
                format!("数据库更新失败，已回滚目录名：{error}"),
            )),
            Err(rollback_error) => Err((
                VolumeRenameError::RollbackFailed,
                format!(
                    "数据库更新失败且目录回滚失败；目录现在是 {}，请手动改回。原始错误：{error}；回滚错误：{rollback_error}",
                    new.display()
                ),
            )),
        },
    }
}

pub fn apply_volume_renames(
    conn: &mut Connection,
    series_path: &str,
) -> Result<VolumeRenameReport, LibraryError> {
    let previews = preview_volume_renames(conn, series_path)?;
    let mut report = VolumeRenameReport {
        renamed: Vec::new(),
        failed: Vec::new(),
        unchanged: Vec::new(),
    };
    for preview in previews {
        match preview.status {
            VolumeRenameStatus::Error => report.failed.push(preview),
            VolumeRenameStatus::Unchanged => report.unchanged.push(preview),
            VolumeRenameStatus::Rename => {
                let Some(new_name) = preview.new_name.clone() else {
                    report.failed.push(VolumeRenamePreview {
                        status: VolumeRenameStatus::Error,
                        error: Some(VolumeRenameError::InvalidName),
                        message: Some("缺少新目录名".to_string()),
                        ..preview
                    });
                    continue;
                };
                match rename_one(conn, &preview, &new_name) {
                    Ok(result) => report.renamed.push(result),
                    Err((error, message)) => report.failed.push(VolumeRenamePreview {
                        status: VolumeRenameStatus::Error,
                        error: Some(error),
                        message: Some(message),
                        ..preview
                    }),
                }
            }
        }
    }
    Ok(report)
}
