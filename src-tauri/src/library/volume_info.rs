//! 卷信息详情：数据库状态 + ComicInfo.xml/文档内嵌元数据。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::error::LibraryError;
use crate::scanner::metadata::read_comic_info;
use crate::scanner::scan_volume_path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeInfo {
    pub folder_path: String,
    pub series_path: String,
    pub title: String,
    pub series_title: String,
    pub folder_name: String,
    pub kind: String,
    pub page_count: i64,
    pub last_page_index: i64,
    pub progress: f64,
    pub is_finished: bool,
    pub is_missing: bool,
    pub issue: Option<String>,
    pub comic_info_present: bool,
    pub comic_title: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
    pub count: Option<String>,
    pub volume: Option<String>,
    pub writer: String,
    pub penciller: Option<String>,
    pub publisher: Option<String>,
    pub year: Option<i64>,
    pub summary: Option<String>,
    pub genres: Vec<String>,
    pub tags: Vec<String>,
    pub language: Option<String>,
    pub status: Option<String>,
    pub format: Option<String>,
    pub comic_info_page_count: Option<String>,
    pub month: Option<String>,
    pub day: Option<String>,
    pub imprint: Option<String>,
    pub web: Option<String>,
    pub gtin: Option<String>,
    pub isbn: Option<String>,
    pub digital: Option<String>,
    pub alternate_series: Option<String>,
    pub alternate_number: Option<String>,
    pub alternate_count: Option<String>,
    pub story_arc: Option<String>,
    pub story_arc_number: Option<String>,
    pub series_group: Option<String>,
    pub inker: Option<String>,
    pub colorist: Option<String>,
    pub letterer: Option<String>,
    pub cover_artist: Option<String>,
    pub editor: Option<String>,
    pub translator: Option<String>,
    pub age_rating: Option<String>,
    pub manga: Option<String>,
    pub black_and_white: Option<String>,
    pub characters: Option<String>,
    pub teams: Option<String>,
    pub locations: Option<String>,
    pub main_character_or_team: Option<String>,
    pub notes: Option<String>,
    pub scan_information: Option<String>,
}

struct Row {
    folder_path: String,
    series_path: String,
    title: String,
    custom_title: Option<String>,
    kind: String,
    page_count: i64,
    last_page_index: i64,
    progress: f64,
    is_finished: bool,
    is_missing: bool,
    issue: Option<String>,
    series_title: Option<String>,
    series_custom_title: Option<String>,
    series_author: String,
    series_author_auto: String,
    series_year: Option<i64>,
    series_year_auto: Option<i64>,
}

fn display(value: Option<&str>, fallback: &str) -> String {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn get_volume_info(
    conn: &Connection,
    folder_path: &str,
) -> Result<Option<VolumeInfo>, LibraryError> {
    let row = conn
        .query_row(
            "SELECT c.folder_path, c.series_path, c.title, c.custom_title, c.kind,
                    c.page_count, c.last_page_index, c.progress, c.is_finished,
                    c.is_missing, c.issue, s.title, s.custom_title,
                    COALESCE(s.author, ''), COALESCE(s.author_auto, ''),
                    s.year, s.year_auto
             FROM comics c
             LEFT JOIN series s ON s.series_path = c.series_path
             WHERE c.folder_path = ?1",
            params![folder_path],
            |row| {
                Ok(Row {
                    folder_path: row.get(0)?,
                    series_path: row.get(1)?,
                    title: row.get(2)?,
                    custom_title: row.get(3)?,
                    kind: row.get(4)?,
                    page_count: row.get(5)?,
                    last_page_index: row.get(6)?,
                    progress: row.get(7)?,
                    is_finished: row.get::<_, i64>(8)? != 0,
                    is_missing: row.get::<_, i64>(9)? != 0,
                    issue: row.get(10)?,
                    series_title: row.get(11)?,
                    series_custom_title: row.get(12)?,
                    series_author: row.get(13)?,
                    series_author_auto: row.get(14)?,
                    series_year: row.get(15)?,
                    series_year_auto: row.get(16)?,
                })
            },
        )
        .optional()?;
    let Some(row) = row else { return Ok(None) };
    let path = Path::new(&row.folder_path);
    let title = display(row.custom_title.as_deref(), &row.title);
    let series_title = display(
        row.series_custom_title.as_deref(),
        row.series_title.as_deref().unwrap_or(&row.series_path),
    );
    let series_author = if row.series_author.trim().is_empty() {
        row.series_author_auto
    } else {
        row.series_author
    };
    let series_year = row.series_year.or(row.series_year_auto);
    let folder_name = folder_name(path);

    let mut info = VolumeInfo {
        folder_path: row.folder_path.clone(),
        series_path: row.series_path.clone(),
        title,
        series_title,
        folder_name,
        kind: row.kind.clone(),
        page_count: row.page_count,
        last_page_index: row.last_page_index,
        progress: row.progress,
        is_finished: row.is_finished,
        is_missing: row.is_missing,
        issue: row.issue.clone(),
        comic_info_present: false,
        comic_title: None,
        series: None,
        number: None,
        count: None,
        volume: None,
        writer: series_author.clone(),
        penciller: None,
        publisher: None,
        year: series_year,
        summary: None,
        genres: Vec::new(),
        tags: Vec::new(),
        language: None,
        status: None,
        format: None,
        comic_info_page_count: None,
        month: None,
        day: None,
        imprint: None,
        web: None,
        gtin: None,
        isbn: None,
        digital: None,
        alternate_series: None,
        alternate_number: None,
        alternate_count: None,
        story_arc: None,
        story_arc_number: None,
        series_group: None,
        inker: None,
        colorist: None,
        letterer: None,
        cover_artist: None,
        editor: None,
        translator: None,
        age_rating: None,
        manga: None,
        black_and_white: None,
        characters: None,
        teams: None,
        locations: None,
        main_character_or_team: None,
        notes: None,
        scan_information: None,
    };

    if row.kind == "images" {
        if let Some(comic) = read_comic_info(path) {
            info.comic_info_present = true;
            info.comic_title = comic.title;
            info.series = comic.series;
            info.number = comic.number;
            info.count = comic.count;
            info.volume = comic.volume;
            info.writer = if comic.metadata.author.trim().is_empty() {
                series_author
            } else {
                comic.metadata.author
            };
            info.penciller = comic.penciller;
            info.publisher = comic.publisher;
            info.year = comic.metadata.year.or(series_year);
            info.summary = comic.summary;
            info.genres = comic.genres;
            info.tags = comic.tags;
            info.language = comic.language;
            info.status = comic.status;
            info.format = comic.format;
            info.comic_info_page_count = comic.page_count;
            info.month = comic.month;
            info.day = comic.day;
            info.imprint = comic.imprint;
            info.web = comic.web;
            info.gtin = comic.gtin;
            info.isbn = comic.isbn;
            info.digital = comic.digital;
            info.alternate_series = comic.alternate_series;
            info.alternate_number = comic.alternate_number;
            info.alternate_count = comic.alternate_count;
            info.story_arc = comic.story_arc;
            info.story_arc_number = comic.story_arc_number;
            info.series_group = comic.series_group;
            info.inker = comic.inker;
            info.colorist = comic.colorist;
            info.letterer = comic.letterer;
            info.cover_artist = comic.cover_artist;
            info.editor = comic.editor;
            info.translator = comic.translator;
            info.age_rating = comic.age_rating;
            info.manga = comic.manga;
            info.black_and_white = comic.black_and_white;
            info.characters = comic.characters;
            info.teams = comic.teams;
            info.locations = comic.locations;
            info.main_character_or_team = comic.main_character_or_team;
            info.notes = comic.notes;
            info.scan_information = comic.scan_information;
        }
    } else if let Some(scanned) = scan_volume_path(path) {
        info.writer = if scanned.metadata.author.trim().is_empty() {
            series_author
        } else {
            scanned.metadata.author
        };
        info.year = scanned.metadata.year.or(series_year);
        info.tags = scanned.metadata.tags;
        info.format = Some(row.kind.to_uppercase());
    }

    Ok(Some(info))
}
