//! 原文导入 ComicInfo.xml：结构/编码校验、预览（字段差异 + 原文 + 未识别元素）与原子写入。

use std::fs;
use std::io::Write;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::comic_info::{change_field, current_value, error_message};
use crate::scanner::comic_info_xml::{
    ComicInfoForm, ComicInfoWriteError, MAX_XML_BYTES, check_comic_info_xml, find_comic_info_file,
    inspect_comic_info_xml,
};
use crate::scanner::metadata::{ComicInfo, parse_comic_info_xml};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ComicInfoImportStatus {
    Create,
    Replace,
    Unchanged,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ComicInfoImportResultStatus {
    Created,
    Replaced,
    Unchanged,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoImportPreview {
    pub folder_path: String,
    pub folder_name: String,
    pub status: ComicInfoImportStatus,
    pub has_existing: bool,
    pub existing_error: Option<ComicInfoWriteError>,
    pub error: Option<ComicInfoWriteError>,
    pub message: Option<String>,
    pub existing: Option<ComicInfoForm>,
    pub incoming: Option<ComicInfoForm>,
    pub changes: Vec<super::comic_info::ComicInfoChange>,
    pub existing_text: Option<String>,
    pub existing_other: Vec<String>,
    pub incoming_other: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoImportFile {
    pub file_name: String,
    pub xml: Option<String>,
    pub error: Option<ComicInfoWriteError>,
    pub message: Option<String>,
    pub preview: Option<ComicInfoImportPreview>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoImportReport {
    pub status: ComicInfoImportResultStatus,
    pub error: Option<ComicInfoWriteError>,
    pub message: Option<String>,
}

/// 与 TS `COMIC_INFO_FIELDS` 同序的 tag 列表，用于生成预览差异顺序。
const IMPORT_CHANGE_TAGS: [&str; 44] = [
    "Title",
    "Series",
    "Number",
    "Count",
    "Volume",
    "Summary",
    "Genre",
    "Tags",
    "LanguageISO",
    "Status",
    "Format",
    "PageCount",
    "Year",
    "Month",
    "Day",
    "Publisher",
    "Imprint",
    "Web",
    "GTIN",
    "ISBN",
    "Digital",
    "Writer",
    "Penciller",
    "Inker",
    "Colorist",
    "Letterer",
    "CoverArtist",
    "Editor",
    "Translator",
    "AlternateSeries",
    "AlternateNumber",
    "AlternateCount",
    "StoryArc",
    "StoryArcNumber",
    "SeriesGroup",
    "AgeRating",
    "Manga",
    "BlackAndWhite",
    "Characters",
    "Teams",
    "Locations",
    "MainCharacterOrTeam",
    "Notes",
    "ScanInformation",
];

fn folder_name(folder_path: &str) -> String {
    Path::new(folder_path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{FEFF}').unwrap_or(text)
}

fn normalize_for_compare(text: &str) -> String {
    let normalized = strip_bom(text).replace("\r\n", "\n").replace('\r', "\n");
    // 忽略标签之间的纯格式空白与末尾换行，只比较实际内容差异。
    let mut out = String::with_capacity(normalized.len());
    let mut pending_whitespace = String::new();
    let mut last_non_whitespace: Option<char> = None;
    for ch in normalized.chars() {
        if ch.is_whitespace() {
            pending_whitespace.push(ch);
            continue;
        }
        if !(ch == '<' && last_non_whitespace == Some('>')) {
            out.push_str(&pending_whitespace);
        }
        pending_whitespace.clear();
        out.push(ch);
        last_non_whitespace = Some(ch);
    }
    out
}

fn incoming_body(xml: &str) -> &str {
    strip_bom(xml)
}

fn validate_incoming(xml: &str) -> Result<&str, ComicInfoWriteError> {
    let body = incoming_body(xml);
    if body.len() > MAX_XML_BYTES {
        return Err(ComicInfoWriteError::TooLarge);
    }
    check_comic_info_xml(body)?;
    Ok(body)
}

pub fn volume_import_error(
    conn: &Connection,
    folder_path: &str,
) -> Result<Option<ComicInfoWriteError>, rusqlite::Error> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM comics WHERE folder_path = ?1",
            params![folder_path],
            |row| row.get(0),
        )
        .optional()?;
    match kind.as_deref() {
        None => Ok(Some(ComicInfoWriteError::VolumeMissing)),
        Some("images") => {
            if Path::new(folder_path).is_dir() {
                Ok(None)
            } else {
                Ok(Some(ComicInfoWriteError::VolumeMissing))
            }
        }
        Some(_) => Ok(Some(ComicInfoWriteError::NotImageVolume)),
    }
}

enum ExistingFile {
    Missing,
    Unreadable {
        text: Option<String>,
        error: ComicInfoWriteError,
    },
    Readable {
        text: String,
        form: Option<Box<ComicInfoForm>>,
        other: Vec<String>,
        parsed: Option<Box<ComicInfo>>,
        error: Option<ComicInfoWriteError>,
    },
}

fn read_existing(dir: &Path) -> ExistingFile {
    let Some(path) = find_comic_info_file(dir) else {
        return ExistingFile::Missing;
    };
    let len = match fs::metadata(&path) {
        Ok(meta) => meta.len(),
        Err(_) => {
            return ExistingFile::Unreadable {
                text: None,
                error: ComicInfoWriteError::WriteFailed,
            };
        }
    };
    if len > MAX_XML_BYTES as u64 {
        return ExistingFile::Unreadable {
            text: None,
            error: ComicInfoWriteError::TooLarge,
        };
    }
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(_) => {
            return ExistingFile::Unreadable {
                text: None,
                error: ComicInfoWriteError::WriteFailed,
            };
        }
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let text = match std::str::from_utf8(body) {
        Ok(text) => text.to_string(),
        Err(_) => {
            return ExistingFile::Unreadable {
                text: None,
                error: ComicInfoWriteError::UnsupportedEncoding,
            };
        }
    };
    match inspect_comic_info_xml(&text) {
        Ok((form, other)) => match parse_comic_info_xml(&text) {
            Some(parsed) => ExistingFile::Readable {
                text,
                form: Some(Box::new(form)),
                other,
                parsed: Some(Box::new(parsed)),
                error: None,
            },
            None => ExistingFile::Readable {
                text,
                form: None,
                other: Vec::new(),
                parsed: None,
                error: Some(ComicInfoWriteError::MalformedXml),
            },
        },
        Err(error) => ExistingFile::Readable {
            text,
            form: None,
            other: Vec::new(),
            parsed: None,
            error: Some(error),
        },
    }
}

fn error_preview(
    folder_path: &str,
    error: ComicInfoWriteError,
    existing: &ExistingFile,
) -> ComicInfoImportPreview {
    let (has_existing, existing_error, existing_text) = match existing {
        ExistingFile::Missing => (false, None, None),
        ExistingFile::Unreadable { text, error } => (true, Some(*error), text.clone()),
        ExistingFile::Readable { text, error, .. } => (true, *error, Some(text.clone())),
    };
    ComicInfoImportPreview {
        folder_path: folder_path.to_string(),
        folder_name: folder_name(folder_path),
        status: ComicInfoImportStatus::Error,
        has_existing,
        existing_error,
        error: Some(error),
        message: Some(error_message(error)),
        existing: None,
        incoming: None,
        changes: Vec::new(),
        existing_text,
        existing_other: Vec::new(),
        incoming_other: Vec::new(),
    }
}

pub fn preview_import_xml(
    folder_path: &str,
    volume_error: Option<ComicInfoWriteError>,
    xml: &str,
) -> ComicInfoImportPreview {
    let dir = Path::new(folder_path);
    if let Some(error) = volume_error {
        return error_preview(folder_path, error, &ExistingFile::Missing);
    }
    let existing = read_existing(dir);
    let body = match validate_incoming(xml) {
        Ok(body) => body,
        Err(error) => return error_preview(folder_path, error, &existing),
    };
    let (incoming_form, incoming_other) = match inspect_comic_info_xml(body) {
        Ok(value) => value,
        Err(error) => return error_preview(folder_path, error, &existing),
    };
    let incoming_parsed = match parse_comic_info_xml(body) {
        Some(parsed) => parsed,
        None => return error_preview(folder_path, ComicInfoWriteError::MalformedXml, &existing),
    };

    let (
        has_existing,
        existing_form,
        existing_other,
        existing_parsed,
        existing_error,
        existing_text,
    ) = match &existing {
        ExistingFile::Missing => (false, None, Vec::new(), None, None, None),
        ExistingFile::Unreadable { text, error } => {
            (true, None, Vec::new(), None, Some(*error), text.clone())
        }
        ExistingFile::Readable {
            text,
            form,
            other,
            parsed,
            error,
        } => (
            true,
            form.as_deref().cloned(),
            other.clone(),
            parsed.as_deref(),
            *error,
            Some(text.clone()),
        ),
    };

    let mut changes = Vec::new();
    if existing_parsed.is_some() {
        for tag in IMPORT_CHANGE_TAGS {
            let from = current_value(existing_parsed, tag);
            let to = current_value(Some(&incoming_parsed), tag);
            if from != to {
                changes.push(super::comic_info::ComicInfoChange {
                    field: change_field(tag),
                    from,
                    to,
                });
            }
        }
    } else if !has_existing {
        for tag in IMPORT_CHANGE_TAGS {
            let to = current_value(Some(&incoming_parsed), tag);
            if to.is_some() {
                changes.push(super::comic_info::ComicInfoChange {
                    field: change_field(tag),
                    from: None,
                    to,
                });
            }
        }
    }

    let status = if !has_existing {
        ComicInfoImportStatus::Create
    } else if let Some(text) = &existing_text
        && existing_error.is_none()
        && normalize_for_compare(text) == normalize_for_compare(body)
    {
        ComicInfoImportStatus::Unchanged
    } else {
        ComicInfoImportStatus::Replace
    };

    ComicInfoImportPreview {
        folder_path: folder_path.to_string(),
        folder_name: folder_name(folder_path),
        status,
        has_existing,
        existing_error,
        error: None,
        message: None,
        existing: existing_form,
        incoming: Some(incoming_form),
        changes,
        existing_text,
        existing_other,
        incoming_other,
    }
}

pub fn write_import_file(
    dir: &Path,
    xml: &str,
) -> Result<ComicInfoImportResultStatus, ComicInfoWriteError> {
    if !dir.is_dir() {
        return Err(ComicInfoWriteError::VolumeMissing);
    }
    let body = validate_incoming(xml)?;
    let existing_path = find_comic_info_file(dir);
    let mut preserve_bom = false;
    if let Some(path) = &existing_path {
        let bytes = fs::read(path).map_err(|_| ComicInfoWriteError::WriteFailed)?;
        preserve_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
        if bytes.len() <= MAX_XML_BYTES {
            let existing_body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
            if let Ok(existing_text) = std::str::from_utf8(existing_body)
                && normalize_for_compare(existing_text) == normalize_for_compare(body)
            {
                return Ok(ComicInfoImportResultStatus::Unchanged);
            }
        }
    }
    let created = existing_path.is_none();
    let target = existing_path.unwrap_or_else(|| dir.join("ComicInfo.xml"));
    let temp = dir.join(format!(".ComicInfo.xml.{}.tmp", uuid::Uuid::new_v4()));
    let mut bytes = Vec::with_capacity(body.len() + 3);
    if preserve_bom {
        bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    bytes.extend_from_slice(body.as_bytes());
    let written = fs::File::create(&temp).and_then(|mut file| {
        file.write_all(&bytes)?;
        file.sync_all()
    });
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(ComicInfoWriteError::WriteFailed);
    }
    if fs::rename(&temp, &target).is_err() {
        let _ = fs::remove_file(&temp);
        return Err(ComicInfoWriteError::WriteFailed);
    }
    Ok(if created {
        ComicInfoImportResultStatus::Created
    } else {
        ComicInfoImportResultStatus::Replaced
    })
}

pub fn read_import_file(
    path: &Path,
    folder_path: &str,
    volume_error: Option<ComicInfoWriteError>,
) -> ComicInfoImportFile {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let len = match fs::metadata(path) {
        Ok(meta) => meta.len(),
        Err(_) => {
            return ComicInfoImportFile {
                file_name,
                xml: None,
                error: Some(ComicInfoWriteError::WriteFailed),
                message: Some("无法读取所选文件".to_string()),
                preview: None,
            };
        }
    };
    if len > MAX_XML_BYTES as u64 {
        return ComicInfoImportFile {
            file_name,
            xml: None,
            error: Some(ComicInfoWriteError::TooLarge),
            message: Some(error_message(ComicInfoWriteError::TooLarge)),
            preview: None,
        };
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(_) => {
            return ComicInfoImportFile {
                file_name,
                xml: None,
                error: Some(ComicInfoWriteError::WriteFailed),
                message: Some("无法读取所选文件".to_string()),
                preview: None,
            };
        }
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let text = match std::str::from_utf8(body) {
        Ok(text) => text.to_string(),
        Err(_) => {
            return ComicInfoImportFile {
                file_name,
                xml: None,
                error: Some(ComicInfoWriteError::UnsupportedEncoding),
                message: Some(error_message(ComicInfoWriteError::UnsupportedEncoding)),
                preview: None,
            };
        }
    };
    let preview = preview_import_xml(folder_path, volume_error, &text);
    ComicInfoImportFile {
        file_name,
        xml: Some(text),
        error: None,
        message: None,
        preview: Some(preview),
    }
}
