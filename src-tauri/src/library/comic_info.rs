//! ComicInfo.xml 写入预览与批量执行：数据库状态 + 文件改写。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::error::LibraryError;
pub use crate::scanner::comic_info_xml::ComicInfoWriteStatus;

use crate::scanner::comic_info_xml::{
    ComicInfoPatch, ComicInfoWriteError, check_comic_info_xml, find_comic_info_file,
    patch_comic_info_xml,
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

#[derive(Debug, Clone)]
pub struct ComicInfoWriteRequest {
    pub folder_path: String,
    pub patch: ComicInfoPatch,
}

pub fn error_message(error: ComicInfoWriteError) -> String {
    match error {
        ComicInfoWriteError::InvalidValue => "字段值不合法".to_string(),
        ComicInfoWriteError::InvalidYear => "年份需在 1900–2100 之间".to_string(),
        ComicInfoWriteError::InvalidMonth => "月份需在 1–12 之间".to_string(),
        ComicInfoWriteError::InvalidDay => "日期需在 1–31 之间".to_string(),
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

pub(crate) fn current_value(info: Option<&ComicInfo>, tag: &str) -> Option<String> {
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
        "PageCount" => info.page_count.clone(),
        "Month" => info.month.clone(),
        "Day" => info.day.clone(),
        "Imprint" => info.imprint.clone(),
        "Web" => info.web.clone(),
        "GTIN" => info.gtin.clone(),
        "ISBN" => info.isbn.clone(),
        "Digital" => info.digital.clone(),
        "AlternateSeries" => info.alternate_series.clone(),
        "AlternateNumber" => info.alternate_number.clone(),
        "AlternateCount" => info.alternate_count.clone(),
        "StoryArc" => info.story_arc.clone(),
        "StoryArcNumber" => info.story_arc_number.clone(),
        "SeriesGroup" => info.series_group.clone(),
        "Inker" => info.inker.clone(),
        "Colorist" => info.colorist.clone(),
        "Letterer" => info.letterer.clone(),
        "CoverArtist" => info.cover_artist.clone(),
        "Editor" => info.editor.clone(),
        "Translator" => info.translator.clone(),
        "AgeRating" => info.age_rating.clone(),
        "Manga" => info.manga.clone(),
        "BlackAndWhite" => info.black_and_white.clone(),
        "Characters" => info.characters.clone(),
        "Teams" => info.teams.clone(),
        "Locations" => info.locations.clone(),
        "MainCharacterOrTeam" => info.main_character_or_team.clone(),
        "Notes" => info.notes.clone(),
        "ScanInformation" => info.scan_information.clone(),
        _ => None,
    }
}

pub(crate) fn change_field(tag: &str) -> String {
    match tag {
        "LanguageISO" => "language".to_string(),
        "Genre" => "genres".to_string(),
        "Tags" => "tags".to_string(),
        "Month" => "month".to_string(),
        "Day" => "day".to_string(),
        "Imprint" => "imprint".to_string(),
        "Web" => "web".to_string(),
        "GTIN" => "gtin".to_string(),
        "ISBN" => "isbn".to_string(),
        "Digital" => "digital".to_string(),
        "AlternateSeries" => "alternateSeries".to_string(),
        "AlternateNumber" => "alternateNumber".to_string(),
        "AlternateCount" => "alternateCount".to_string(),
        "StoryArc" => "storyArc".to_string(),
        "StoryArcNumber" => "storyArcNumber".to_string(),
        "SeriesGroup" => "seriesGroup".to_string(),
        "Inker" => "inker".to_string(),
        "Colorist" => "colorist".to_string(),
        "Letterer" => "letterer".to_string(),
        "CoverArtist" => "coverArtist".to_string(),
        "Editor" => "editor".to_string(),
        "Translator" => "translator".to_string(),
        "AgeRating" => "ageRating".to_string(),
        "Manga" => "manga".to_string(),
        "BlackAndWhite" => "blackAndWhite".to_string(),
        "Characters" => "characters".to_string(),
        "Teams" => "teams".to_string(),
        "Locations" => "locations".to_string(),
        "MainCharacterOrTeam" => "mainCharacterOrTeam".to_string(),
        "Notes" => "notes".to_string(),
        "ScanInformation" => "scanInformation".to_string(),
        "PageCount" => "pageCount".to_string(),
        other => other.to_lowercase(),
    }
}

pub fn preview_volume_write(
    conn: &Connection,
    folder_path: &str,
    patch: &ComicInfoPatch,
) -> ComicInfoWritePreview {
    let kind: Option<String> = match conn
        .query_row(
            "SELECT kind FROM comics WHERE folder_path = ?1",
            params![folder_path],
            |row| row.get(0),
        )
        .optional()
    {
        Ok(kind) => kind,
        Err(error) => {
            return error_preview(
                folder_path,
                ComicInfoWriteError::WriteFailed,
                Some(format!("无法查询卷状态：{error}")),
            );
        }
    };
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
    preview_image_volume(folder_path, patch)
}

pub fn image_volumes(conn: &Connection, series_path: &str) -> Result<Vec<String>, LibraryError> {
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

/// 批量预览：只读文件，不碰数据库；卷列表由调用方在锁内取好。
pub fn preview_series_writes(
    volumes: &[String],
    patch: &ComicInfoPatch,
    auto_number: bool,
) -> Result<Vec<ComicInfoWritePreview>, LibraryError> {
    patch
        .validate()
        .map_err(|error| LibraryError::InvalidInput(error_code(error).to_string()))?;
    let total = volumes.len();
    Ok(volumes
        .iter()
        .enumerate()
        .map(|(index, folder)| {
            preview_image_volume(folder, &effective_patch(patch, auto_number, index, total))
        })
        .collect())
}

/// 预览一个已知图片卷（不查数据库）。
pub fn preview_image_volume(folder_path: &str, patch: &ComicInfoPatch) -> ComicInfoWritePreview {
    if let Err(error) = patch.validate() {
        return error_preview(folder_path, error, None);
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

    let status = match patch_comic_info_xml(existing.as_deref(), patch) {
        Ok(None) => ComicInfoWriteStatus::Unchanged,
        Ok(Some(_)) => ComicInfoWriteStatus::Write,
        Err(error) => return error_preview(folder_path, error, None),
    };
    if status == ComicInfoWriteStatus::Unchanged {
        changes.clear();
    }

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

pub fn error_code(error: ComicInfoWriteError) -> &'static str {
    match error {
        ComicInfoWriteError::InvalidValue => "invalid-value",
        ComicInfoWriteError::InvalidYear => "invalid-year",
        ComicInfoWriteError::InvalidMonth => "invalid-month",
        ComicInfoWriteError::InvalidDay => "invalid-day",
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
