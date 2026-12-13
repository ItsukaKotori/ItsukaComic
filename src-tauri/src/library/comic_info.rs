//! ComicInfo.xml 写入预览与批量执行：数据库状态 + 文件改写。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::error::LibraryError;
pub use crate::scanner::comic_info_xml::ComicInfoWriteStatus;

use crate::scanner::comic_info_xml::{
    ComicInfoPatch, ComicInfoWriteError, check_comic_info_xml, find_comic_info_file,
    write_comic_info_file,
};
use crate::scanner::metadata::{ComicInfo, parse_comic_info_xml};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoChange {
    pub field: String,
    pub from: Option<String>,
    pub to: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoWritePreview {
    pub folder_path: String,
    pub folder_name: String,
    pub status: ComicInfoWriteStatus,
    pub created: bool,
    pub changes: Vec<ComicInfoChange>,
    pub error: Option<ComicInfoWriteError>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoWriteReport {
    pub written: Vec<ComicInfoWritePreview>,
    pub unchanged: Vec<ComicInfoWritePreview>,
    pub failed: Vec<ComicInfoWritePreview>,
}

impl ComicInfoWriteReport {
    /// 单卷请求的结果：成功/无需修改/失败里的那一条。
    pub fn into_single(mut self) -> Option<ComicInfoWritePreview> {
        if let Some(item) = self.written.pop() {
            return Some(item);
        }
        if let Some(item) = self.unchanged.pop() {
            return Some(item);
        }
        self.failed.pop()
    }
}

#[derive(Debug, Clone)]
pub struct ComicInfoWriteRequest {
    pub folder_path: String,
    pub patch: ComicInfoPatch,
}

pub fn error_message(error: ComicInfoWriteError) -> String {
    match error {
        ComicInfoWriteError::InvalidValue => "字段值不合法".to_string(),
        ComicInfoWriteError::InvalidYear => "年份需在 1900–2100 之间".to_string(),
        ComicInfoWriteError::InvalidCharacter => "包含 XML 不允许的控制字符".to_string(),
        ComicInfoWriteError::MalformedXml => "ComicInfo.xml 无法解析，未写入".to_string(),
        ComicInfoWriteError::UnsupportedEncoding => "ComicInfo.xml 不是 UTF-8，未写入".to_string(),
        ComicInfoWriteError::TooLarge => "ComicInfo.xml 过大，未写入".to_string(),
        ComicInfoWriteError::VolumeMissing => "卷目录不存在".to_string(),
        ComicInfoWriteError::NotImageVolume => "只有图片卷可以写入 ComicInfo.xml".to_string(),
        ComicInfoWriteError::WriteFailed => "写入文件失败".to_string(),
    }
}

fn error_preview(
    folder_path: &str,
    error: ComicInfoWriteError,
    message: Option<String>,
) -> ComicInfoWritePreview {
    ComicInfoWritePreview {
        folder_path: folder_path.to_string(),
        folder_name: Path::new(folder_path)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        status: ComicInfoWriteStatus::Error,
        created: false,
        changes: Vec::new(),
        error: Some(error),
        message: Some(message.unwrap_or_else(|| error_message(error))),
    }
}

fn read_existing(dir: &Path) -> Result<Option<String>, ComicInfoWriteError> {
    let Some(path) = find_comic_info_file(dir) else {
        return Ok(None);
    };
    let bytes = std::fs::read(path).map_err(|_| ComicInfoWriteError::WriteFailed)?;
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let text = std::str::from_utf8(body).map_err(|_| ComicInfoWriteError::UnsupportedEncoding)?;
    check_comic_info_xml(text)?;
    Ok(Some(text.to_string()))
}

fn join(values: &[String]) -> Option<String> {
    (!values.is_empty()).then(|| values.join(", "))
}

fn current_value(info: Option<&ComicInfo>, tag: &str) -> Option<String> {
    let info = info?;
    match tag {
        "Title" => info.title.clone(),
        "Series" => info.series.clone(),
        "Number" => info.number.clone(),
        "Count" => info.count.clone(),
        "Volume" => info.volume.clone(),
        "Writer" => Some(info.metadata.author.clone()).filter(|value| !value.is_empty()),
        "Penciller" => info.penciller.clone(),
        "Publisher" => info.publisher.clone(),
        "Year" => info.metadata.year.map(|year| year.to_string()),
        "Summary" => info.summary.clone(),
        "Genre" => join(&info.genres),
        "Tags" => join(&info.tags),
        "LanguageISO" => info.language.clone(),
        "Status" => info.status.clone(),
        "Format" => info.format.clone(),
        _ => None,
    }
}

fn change_field(tag: &str) -> String {
    match tag {
        "LanguageISO" => "language".to_string(),
        "Genre" => "genres".to_string(),
        "Tags" => "tags".to_string(),
        other => other.to_lowercase(),
    }
}

pub fn preview_volume_write(
    conn: &Connection,
    folder_path: &str,
    patch: &ComicInfoPatch,
) -> ComicInfoWritePreview {
    if let Err(error) = patch.validate() {
        return error_preview(folder_path, error, None);
    }

    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM comics WHERE folder_path = ?1",
            params![folder_path],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let Some(kind) = kind else {
        return error_preview(
            folder_path,
            ComicInfoWriteError::VolumeMissing,
            Some("书库里没有这个卷".to_string()),
        );
    };
    if kind != "images" {
        return error_preview(folder_path, ComicInfoWriteError::NotImageVolume, None);
    }

    let dir = Path::new(folder_path);
    if !dir.is_dir() {
        return error_preview(folder_path, ComicInfoWriteError::VolumeMissing, None);
    }

    let existing = match read_existing(dir) {
        Ok(existing) => existing,
        Err(error) => return error_preview(folder_path, error, None),
    };
    let parsed = match existing.as_deref() {
        Some(xml) => match parse_comic_info_xml(xml) {
            Some(info) => Some(info),
            None => return error_preview(folder_path, ComicInfoWriteError::MalformedXml, None),
        },
        None => None,
    };

    let mut changes = Vec::new();
    for entry in patch.entries() {
        let from = current_value(parsed.as_ref(), entry.tag);
        if from == entry.text {
            continue;
        }
        changes.push(ComicInfoChange {
            field: change_field(entry.tag),
            from,
            to: entry.text,
        });
    }

    let status = if changes.is_empty() {
        ComicInfoWriteStatus::Unchanged
    } else {
        ComicInfoWriteStatus::Write
    };

    ComicInfoWritePreview {
        folder_path: folder_path.to_string(),
        folder_name: dir
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        status,
        created: existing.is_none(),
        changes,
        error: None,
        message: None,
    }
}

fn image_volumes(conn: &Connection, series_path: &str) -> Result<Vec<String>, LibraryError> {
    let mut statement = conn.prepare(
        "SELECT folder_path FROM comics
         WHERE series_path = ?1 AND kind = 'images'
         ORDER BY sort_order, folder_path",
    )?;
    let rows = statement.query_map(params![series_path], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn effective_patch(
    patch: &ComicInfoPatch,
    auto_number: bool,
    index: usize,
    total: usize,
) -> ComicInfoPatch {
    let mut effective = patch.clone();
    if auto_number {
        effective.number = Some((index + 1).to_string());
        effective.count = Some(total.to_string());
    }
    effective
}

pub fn preview_series_writes(
    conn: &Connection,
    series_path: &str,
    patch: &ComicInfoPatch,
    auto_number: bool,
) -> Result<Vec<ComicInfoWritePreview>, LibraryError> {
    patch
        .validate()
        .map_err(|error| LibraryError::InvalidInput(error_code(error).to_string()))?;
    let volumes = image_volumes(conn, series_path)?;
    let total = volumes.len();
    Ok(volumes
        .iter()
        .enumerate()
        .map(|(index, folder)| {
            preview_volume_write(
                conn,
                folder,
                &effective_patch(patch, auto_number, index, total),
            )
        })
        .collect())
}

pub fn apply_series_writes(
    conn: &Connection,
    series_path: &str,
    patch: &ComicInfoPatch,
    auto_number: bool,
) -> Result<ComicInfoWriteReport, LibraryError> {
    patch
        .validate()
        .map_err(|error| LibraryError::InvalidInput(error_code(error).to_string()))?;
    let volumes = image_volumes(conn, series_path)?;
    let total = volumes.len();
    let mut report = ComicInfoWriteReport {
        written: Vec::new(),
        unchanged: Vec::new(),
        failed: Vec::new(),
    };
    for (index, folder) in volumes.iter().enumerate() {
        let effective = effective_patch(patch, auto_number, index, total);
        let preview = preview_volume_write(conn, folder, &effective);
        match preview.status {
            ComicInfoWriteStatus::Error => report.failed.push(preview),
            ComicInfoWriteStatus::Unchanged => report.unchanged.push(preview),
            ComicInfoWriteStatus::Write => {
                match write_comic_info_file(Path::new(folder), &effective) {
                    Ok(outcome) => report.written.push(ComicInfoWritePreview {
                        created: outcome.created,
                        ..preview
                    }),
                    Err(error) => report.failed.push(ComicInfoWritePreview {
                        status: ComicInfoWriteStatus::Error,
                        error: Some(error),
                        message: Some(error_message(error)),
                        ..preview
                    }),
                }
            }
        }
    }
    Ok(report)
}

pub fn error_code(error: ComicInfoWriteError) -> &'static str {
    match error {
        ComicInfoWriteError::InvalidValue => "invalid-value",
        ComicInfoWriteError::InvalidYear => "invalid-year",
        ComicInfoWriteError::InvalidCharacter => "invalid-character",
        ComicInfoWriteError::MalformedXml => "malformed-xml",
        ComicInfoWriteError::UnsupportedEncoding => "unsupported-encoding",
        ComicInfoWriteError::TooLarge => "too-large",
        ComicInfoWriteError::VolumeMissing => "volume-missing",
        ComicInfoWriteError::NotImageVolume => "not-image-volume",
        ComicInfoWriteError::WriteFailed => "write-failed",
    }
}

/// 批量写入的逐卷请求：校验补丁、展开自动编号，供扫描工作线程执行。
pub fn series_write_requests(
    conn: &Connection,
    series_path: &str,
    patch: &ComicInfoPatch,
    auto_number: bool,
) -> Result<Vec<ComicInfoWriteRequest>, LibraryError> {
    patch
        .validate()
        .map_err(|error| LibraryError::InvalidInput(error_code(error).to_string()))?;
    let volumes = image_volumes(conn, series_path)?;
    let total = volumes.len();
    Ok(volumes
        .iter()
        .enumerate()
        .map(|(index, folder)| ComicInfoWriteRequest {
            folder_path: folder.clone(),
            patch: effective_patch(patch, auto_number, index, total),
        })
        .collect())
}
