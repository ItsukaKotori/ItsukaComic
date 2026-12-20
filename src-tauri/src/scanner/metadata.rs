//! 卷元数据规范化与 ComicInfo.xml 解析，对应 `src/main/volumeMetadata.ts`。
//!
//! 保持与 Electron 相同的范围限制、标点裁剪（Unicode `\p{P}`）、大小写保留与去重规则。

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use icu::properties::CodePointMapData;
use icu::properties::props::{GeneralCategory, GeneralCategoryGroup};
use quick_xml::escape::resolve_xml_entity;
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde::Serialize;

pub const MIN_YEAR: i64 = 1900;
pub const MAX_YEAR: i64 = 2100;
pub const MAX_TAGS: usize = 30;
pub const MAX_TAG_LENGTH: usize = 32;
pub const MAX_AUTHOR_LENGTH: usize = 120;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeMetadata {
    pub year: Option<i64>,
    pub author: String,
    pub tags: Vec<String>,
}

pub fn empty_volume_metadata() -> VolumeMetadata {
    VolumeMetadata::default()
}

/// 按逗号/分号拆分标签；全角标点一并处理。
pub fn split_tag_list(value: &str) -> Vec<&str> {
    value.split([',', ';', '，', '；']).collect()
}

/// 把整数年份限制在 `[MIN_YEAR, MAX_YEAR]` 范围内。
pub fn normalize_year(value: i64) -> Option<i64> {
    (MIN_YEAR..=MAX_YEAR).contains(&value).then_some(value)
}

/// 从字符串提取第一段连续 4 位 ASCII 数字，校验是否在 `[MIN_YEAR, MAX_YEAR]` 范围内。
/// 对应 `volumeMetadata.ts` 中 `normalizeYear` 的字符串分支（`/\d{4}/`）。
pub fn normalize_year_str(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    let mut run_start: Option<usize> = None;
    for (idx, &byte) in bytes.iter().enumerate() {
        if byte.is_ascii_digit() {
            let start = *run_start.get_or_insert(idx);
            if idx - start + 1 == 4 {
                let year = value[start..=idx].parse::<i64>().ok()?;
                return normalize_year(year);
            }
        } else {
            run_start = None;
        }
    }
    None
}

/// 从文件夹名提取第一个 `19xx`/`20xx` 年份，对应 `/(?:19|20)\d{2}/`。
pub fn parse_folder_year(name: &str) -> Option<i64> {
    let bytes = name.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    for window in bytes.windows(4) {
        let is_19_or_20 =
            (window[0] == b'1' && window[1] == b'9') || (window[0] == b'2' && window[1] == b'0');
        if is_19_or_20 && window[2].is_ascii_digit() && window[3].is_ascii_digit() {
            let year = std::str::from_utf8(window).ok()?.parse::<i64>().ok()?;
            return normalize_year(year);
        }
    }
    None
}

/// 规范化标签列表（不设数量上限）：保留首次出现的大小写、按小写去重、裁剪边缘空白与 Unicode 标点并限长。
/// 系列自动/手动标签汇总可超过 `MAX_TAGS`，单卷标签由调用方截断。
pub(crate) fn normalize_tag_names<S: AsRef<str>>(raw_tags: &[S]) -> Vec<String> {
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    for raw_tag in raw_tags {
        let tag = normalize_tag(raw_tag.as_ref());
        if tag.is_empty() {
            continue;
        }
        let key = tag.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        tags.push(tag);
    }
    tags
}

/// 规范化年份、作者与标签列表：保留首次出现的大小写、按小写去重、裁剪边缘空白与 Unicode 标点并限长。
pub fn normalize_volume_metadata<S: AsRef<str>>(
    year: Option<i64>,
    author: Option<&str>,
    raw_tags: &[S],
) -> VolumeMetadata {
    let mut tags = normalize_tag_names(raw_tags);
    tags.truncate(MAX_TAGS);

    VolumeMetadata {
        year: year.and_then(normalize_year),
        author: author.map(normalize_author).unwrap_or_default(),
        tags,
    }
}

/// 文件夹名年份只作为结构化年份缺失时的兜底。
pub fn apply_folder_year(mut metadata: VolumeMetadata, folder_name: &str) -> VolumeMetadata {
    if metadata.year.is_some() {
        return metadata;
    }
    if let Some(year) = parse_folder_year(folder_name) {
        metadata.year = Some(year);
    }
    metadata
}

/// 合并两组元数据；主值优先，标签取并集。
pub fn merge_volume_metadata(
    primary: &VolumeMetadata,
    fallback: &VolumeMetadata,
) -> VolumeMetadata {
    let year = primary.year.or(fallback.year);
    let author = if !primary.author.is_empty() {
        primary.author.as_str()
    } else {
        fallback.author.as_str()
    };
    let tags: Vec<&str> = primary
        .tags
        .iter()
        .chain(fallback.tags.iter())
        .map(String::as_str)
        .collect();
    normalize_volume_metadata(year, Some(author), &tags)
}

/// 扩展字段的规范 tag 顺序；`parse_comic_info_xml` 按此顺序落位。
pub(crate) const EXTRA_FIELD_TAGS: [&str; 28] = [
    "Month",
    "Day",
    "Imprint",
    "Web",
    "GTIN",
    "ISBN",
    "Digital",
    "AlternateSeries",
    "AlternateNumber",
    "AlternateCount",
    "StoryArc",
    "StoryArcNumber",
    "SeriesGroup",
    "Inker",
    "Colorist",
    "Letterer",
    "CoverArtist",
    "Editor",
    "Translator",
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

const CORE_FIELD_TAGS: [&str; 16] = [
    "Title",
    "Series",
    "Number",
    "Count",
    "Volume",
    "Year",
    "Writer",
    "Penciller",
    "Publisher",
    "Summary",
    "Genre",
    "Tags",
    "LanguageISO",
    "Status",
    "Format",
    "PageCount",
];

pub(crate) fn is_known_field_tag(name: &str) -> bool {
    CORE_FIELD_TAGS
        .iter()
        .chain(EXTRA_FIELD_TAGS.iter())
        .any(|tag| name.eq_ignore_ascii_case(tag))
}

/// ComicInfo.xml 的完整解析结果：标题用于卷目录重命名，其余给自动元数据。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComicInfo {
    pub title: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
    pub count: Option<String>,
    pub volume: Option<String>,
    pub penciller: Option<String>,
    pub publisher: Option<String>,
    pub summary: Option<String>,
    pub language: Option<String>,
    pub status: Option<String>,
    pub format: Option<String>,
    pub page_count: Option<String>,
    pub genres: Vec<String>,
    pub tags: Vec<String>,
    pub metadata: VolumeMetadata,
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

/// 读取目录下的 `ComicInfo.xml`（文件名大小写不敏感）。文件缺失或 XML 不合法返回 `None`。
pub fn read_comic_info(dir: &Path) -> Option<ComicInfo> {
    let entries = fs::read_dir(dir).ok()?;
    let mut file_path = None;
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case("comicinfo.xml")
        {
            file_path = Some(entry.path());
            break;
        }
    }
    let path = file_path?;
    let raw = fs::read_to_string(path).ok()?;
    let xml = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
    parse_comic_info_xml(xml)
}

/// 兼容旧调用：只取自动元数据部分。
pub fn read_comic_info_metadata(dir: &Path) -> Option<VolumeMetadata> {
    read_comic_info(dir).map(|info| info.metadata)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ComicInfoField {
    Title,
    Series,
    Number,
    Count,
    Volume,
    Year,
    Writer,
    Penciller,
    Publisher,
    Summary,
    Genre,
    Tags,
    Language,
    Status,
    Format,
    PageCount,
    Extra(usize),
}

impl ComicInfoField {
    fn from_tag(name: &str) -> Option<Self> {
        if name.eq_ignore_ascii_case("Title") {
            Some(Self::Title)
        } else if name.eq_ignore_ascii_case("Series") {
            Some(Self::Series)
        } else if name.eq_ignore_ascii_case("Number") {
            Some(Self::Number)
        } else if name.eq_ignore_ascii_case("Count") {
            Some(Self::Count)
        } else if name.eq_ignore_ascii_case("Volume") {
            Some(Self::Volume)
        } else if name.eq_ignore_ascii_case("Writer") {
            Some(Self::Writer)
        } else if name.eq_ignore_ascii_case("Penciller") {
            Some(Self::Penciller)
        } else if name.eq_ignore_ascii_case("Publisher") {
            Some(Self::Publisher)
        } else if name.eq_ignore_ascii_case("Summary") {
            Some(Self::Summary)
        } else if name.eq_ignore_ascii_case("Genre") {
            Some(Self::Genre)
        } else if name.eq_ignore_ascii_case("Tags") {
            Some(Self::Tags)
        } else if name.eq_ignore_ascii_case("LanguageISO") {
            Some(Self::Language)
        } else if name.eq_ignore_ascii_case("Status") {
            Some(Self::Status)
        } else if name.eq_ignore_ascii_case("Format") {
            Some(Self::Format)
        } else if name.eq_ignore_ascii_case("PageCount") {
            Some(Self::PageCount)
        } else if name.eq_ignore_ascii_case("Year") {
            Some(Self::Year)
        } else if let Some(index) = EXTRA_FIELD_TAGS
            .iter()
            .position(|tag| name.eq_ignore_ascii_case(tag))
        {
            Some(Self::Extra(index))
        } else {
            None
        }
    }
}

fn set_first(target: &mut Option<String>, text: &str, has_child_elements: bool) {
    if has_child_elements || target.is_some() {
        return;
    }
    let trimmed = text.trim();
    if !trimmed.is_empty() {
        *target = Some(trimmed.to_string());
    }
}

pub(crate) fn parse_comic_info_xml(xml: &str) -> Option<ComicInfo> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_comments = true;

    let mut depth: usize = 0;
    let mut root_count: usize = 0;
    let mut in_comic_info = false;
    let mut active_field: Option<ComicInfoField> = None;
    let mut active_text = String::new();
    let mut active_has_child_elements = false;

    let mut title: Option<String> = None;
    let mut series: Option<String> = None;
    let mut number: Option<String> = None;
    let mut count: Option<String> = None;
    let mut volume: Option<String> = None;
    let mut penciller: Option<String> = None;
    let mut publisher: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut language: Option<String> = None;
    let mut status: Option<String> = None;
    let mut format: Option<String> = None;
    let mut comic_page_count: Option<String> = None;
    let mut year_count: usize = 0;
    let mut year_text: Option<String> = None;
    let mut writers: Vec<String> = Vec::new();
    let mut genres: Vec<String> = Vec::new();
    let mut raw_tags: Vec<String> = Vec::new();
    let mut extra_values: Vec<Option<String>> = vec![None; EXTRA_FIELD_TAGS.len()];

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                for attr in e.attributes() {
                    attr.ok()?;
                }
                depth += 1;
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 1 {
                    root_count += 1;
                    if root_count > 1 || !name.eq_ignore_ascii_case("ComicInfo") {
                        return None;
                    }
                    in_comic_info = true;
                } else if depth == 2 && in_comic_info {
                    active_field = ComicInfoField::from_tag(name);
                    active_text.clear();
                    active_has_child_elements = false;
                } else if depth == 3 && active_field.is_some() {
                    active_has_child_elements = true;
                }
            }
            Ok(Event::Empty(e)) => {
                for attr in e.attributes() {
                    attr.ok()?;
                }
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 0 {
                    root_count += 1;
                    if root_count > 1 || !name.eq_ignore_ascii_case("ComicInfo") {
                        return None;
                    }
                    in_comic_info = true;
                } else if depth == 1 && in_comic_info {
                    if let Some(ComicInfoField::Year) = ComicInfoField::from_tag(name) {
                        year_count += 1;
                    }
                } else if depth == 2 && active_field.is_some() {
                    active_has_child_elements = true;
                }
            }
            Ok(Event::Text(e)) => {
                let text = e.xml10_content();
                if depth == 0 {
                    if !text.trim().is_empty() {
                        return None;
                    }
                } else if depth == 2 && active_field.is_some() {
                    active_text.push_str(&text);
                }
            }
            Ok(Event::CData(e)) => {
                if depth == 0 {
                    return None;
                }
                if depth == 2 && active_field.is_some() {
                    active_text.push_str(&e.xml10_content());
                }
            }
            Ok(Event::GeneralRef(e)) => {
                if depth == 0 {
                    return None;
                }
                let resolved_char = e.resolve_char_ref().ok()?;
                if depth == 2 && active_field.is_some() {
                    if let Some(ch) = resolved_char {
                        active_text.push(ch);
                    } else if let Some(entity) = resolve_xml_entity(&e) {
                        active_text.push_str(entity);
                    } else {
                        active_text.push('&');
                        active_text.push_str(&e);
                        active_text.push(';');
                    }
                }
            }
            Ok(Event::End(_)) => {
                if depth == 2 {
                    if let Some(field) = active_field.take() {
                        let text = std::mem::take(&mut active_text);
                        match field {
                            ComicInfoField::Title => {
                                set_first(&mut title, &text, active_has_child_elements)
                            }
                            ComicInfoField::Series => {
                                set_first(&mut series, &text, active_has_child_elements)
                            }
                            ComicInfoField::Number => {
                                set_first(&mut number, &text, active_has_child_elements)
                            }
                            ComicInfoField::Count => {
                                set_first(&mut count, &text, active_has_child_elements)
                            }
                            ComicInfoField::Volume => {
                                set_first(&mut volume, &text, active_has_child_elements)
                            }
                            ComicInfoField::Penciller => {
                                set_first(&mut penciller, &text, active_has_child_elements)
                            }
                            ComicInfoField::Publisher => {
                                set_first(&mut publisher, &text, active_has_child_elements)
                            }
                            ComicInfoField::Summary => {
                                set_first(&mut summary, &text, active_has_child_elements)
                            }
                            ComicInfoField::Language => {
                                set_first(&mut language, &text, active_has_child_elements)
                            }
                            ComicInfoField::Status => {
                                set_first(&mut status, &text, active_has_child_elements)
                            }
                            ComicInfoField::Format => {
                                set_first(&mut format, &text, active_has_child_elements)
                            }
                            ComicInfoField::PageCount => {
                                set_first(&mut comic_page_count, &text, active_has_child_elements)
                            }
                            ComicInfoField::Year => {
                                year_count += 1;
                                if !active_has_child_elements {
                                    year_text = Some(text);
                                }
                            }
                            ComicInfoField::Writer => writers.push(text),
                            ComicInfoField::Genre => genres.push(text),
                            ComicInfoField::Tags => raw_tags.push(text),
                            ComicInfoField::Extra(index) => {
                                let mut value = extra_values[index].take();
                                set_first(&mut value, &text, active_has_child_elements);
                                extra_values[index] = value;
                            }
                        }
                    }
                    active_text.clear();
                    active_has_child_elements = false;
                }
                depth = depth.checked_sub(1)?;
            }
            Ok(Event::Decl(_) | Event::Comment(_) | Event::PI(_) | Event::DocType(_)) => {}
            Ok(Event::Eof) => break,
            Err(_) => return None,
        }
    }

    if depth != 0 || root_count != 1 || !in_comic_info {
        return None;
    }

    let year = if year_count == 1 {
        year_text.as_deref().and_then(normalize_year_str)
    } else {
        None
    };
    let author = writers
        .iter()
        .find(|text| !text.trim_matches(is_js_whitespace).is_empty())
        .map(String::as_str);
    let combined_tags: Vec<&str> = genres
        .iter()
        .chain(raw_tags.iter())
        .flat_map(|value| split_tag_list(value))
        .collect();

    let genre_names: Vec<String> = genres
        .iter()
        .flat_map(|value| split_tag_list(value))
        .map(str::to_string)
        .collect();
    let tag_names: Vec<String> = raw_tags
        .iter()
        .flat_map(|value| split_tag_list(value))
        .map(str::to_string)
        .collect();
    let [
        month,
        day,
        imprint,
        web,
        gtin,
        isbn,
        digital,
        alternate_series,
        alternate_number,
        alternate_count,
        story_arc,
        story_arc_number,
        series_group,
        inker,
        colorist,
        letterer,
        cover_artist,
        editor,
        translator,
        age_rating,
        manga,
        black_and_white,
        characters,
        teams,
        locations,
        main_character_or_team,
        notes,
        scan_information,
    ]: [Option<String>; 28] = extra_values.try_into().ok()?;
    Some(ComicInfo {
        title,
        series,
        number,
        count,
        volume,
        penciller,
        publisher,
        summary,
        language,
        status,
        format,
        page_count: comic_page_count,
        genres: normalize_tag_names(&genre_names),
        tags: normalize_tag_names(&tag_names),
        metadata: normalize_volume_metadata(year, author, &combined_tags),
        month,
        day,
        imprint,
        web,
        gtin,
        isbn,
        digital,
        alternate_series,
        alternate_number,
        alternate_count,
        story_arc,
        story_arc_number,
        series_group,
        inker,
        colorist,
        letterer,
        cover_artist,
        editor,
        translator,
        age_rating,
        manga,
        black_and_white,
        characters,
        teams,
        locations,
        main_character_or_team,
        notes,
        scan_information,
    })
}

pub(crate) fn is_js_whitespace(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

fn is_edge_trim_char(c: char) -> bool {
    is_js_whitespace(c)
        || GeneralCategoryGroup::Punctuation
            .contains(CodePointMapData::<GeneralCategory>::new().get(c))
}

fn collapse_whitespace(value: &str) -> String {
    value
        .split(is_js_whitespace)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_edge_punctuation(value: &str) -> &str {
    value.trim_matches(is_edge_trim_char)
}

fn normalize_tag(value: &str) -> String {
    let collapsed = collapse_whitespace(value);
    let trimmed = strip_edge_punctuation(&collapsed);
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.chars().count() <= MAX_TAG_LENGTH {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(MAX_TAG_LENGTH).collect();
    strip_edge_punctuation(&truncated).to_string()
}

fn normalize_author(value: &str) -> String {
    let author = collapse_whitespace(value);
    if author.chars().count() <= MAX_AUTHOR_LENGTH {
        return author;
    }
    let truncated: String = author.chars().take(MAX_AUTHOR_LENGTH).collect();
    truncated.trim_matches(is_js_whitespace).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write_comic_info(xml: &str) -> TempDir {
        let dir = TempDir::new().unwrap();
        fs::write(dir.path().join("ComicInfo.xml"), xml).unwrap();
        dir
    }

    #[test]
    fn splits_ascii_and_fullwidth_tag_lists() {
        assert_eq!(
            split_tag_list("a, b; c，d；e"),
            vec!["a", " b", " c", "d", "e"]
        );
    }

    #[test]
    fn normalizes_tags_with_unicode_punctuation_and_limits() {
        let meta = normalize_volume_metadata(
            Some(2018),
            Some("  Jane    Doe  "),
            &[
                "  Fantasy  ",
                "fantasy",
                "FANTASY",
                "[Adventure]",
                "「校园」",
                "A   B",
                "!!!",
                "  ",
                "Magic.",
            ],
        );
        assert_eq!(
            meta,
            VolumeMetadata {
                year: Some(2018),
                author: "Jane Doe".to_string(),
                tags: vec![
                    "Fantasy".to_string(),
                    "Adventure".to_string(),
                    "校园".to_string(),
                    "A B".to_string(),
                    "Magic".to_string(),
                ],
            }
        );

        let many: Vec<String> = (0..35).map(|idx| format!("tag {idx}")).collect();
        let capped = normalize_volume_metadata(None, None, &many);
        assert_eq!(capped.tags.len(), MAX_TAGS);
        assert_eq!(capped.tags[0], "tag 0");
        assert_eq!(capped.tags[29], "tag 29");

        let long_tag = "x".repeat(40);
        assert_eq!(
            normalize_volume_metadata(None, None, &[long_tag]).tags,
            vec!["x".repeat(MAX_TAG_LENGTH)]
        );

        // 截断后末尾露出标点/空格需再次裁剪
        let trailing_punct = format!("{} - tail", "a".repeat(30));
        assert_eq!(
            normalize_volume_metadata(None, None, &[trailing_punct]).tags,
            vec!["a".repeat(30)]
        );

        let long_author = "a".repeat(130);
        assert_eq!(
            normalize_volume_metadata(None, Some(&long_author), &[] as &[&str])
                .author
                .chars()
                .count(),
            MAX_AUTHOR_LENGTH
        );
    }

    #[test]
    fn normalizes_year_numbers_and_strings() {
        assert_eq!(normalize_year(1899), None);
        assert_eq!(normalize_year(1900), Some(1900));
        assert_eq!(normalize_year(2100), Some(2100));
        assert_eq!(normalize_year(2101), None);

        assert_eq!(normalize_year_str("2018-05-01"), Some(2018));
        assert_eq!(normalize_year_str("D:20200101120000Z"), Some(2020));
        assert_eq!(normalize_year_str("D:18990101000000Z"), None);
        assert_eq!(normalize_year_str("1899 2020"), None);
        assert_eq!(normalize_year_str("2100"), Some(2100));
        assert_eq!(normalize_year_str("2101"), None);
        assert_eq!(normalize_year_str("202"), None);
    }

    #[test]
    fn merges_and_applies_folder_year() {
        let merged = merge_volume_metadata(
            &VolumeMetadata {
                year: Some(2018),
                author: "Primary".to_string(),
                tags: vec!["Fantasy".to_string()],
            },
            &VolumeMetadata {
                year: Some(2020),
                author: "Fallback".to_string(),
                tags: vec!["fantasy".to_string(), "Adventure".to_string()],
            },
        );
        assert_eq!(
            merged,
            VolumeMetadata {
                year: Some(2018),
                author: "Primary".to_string(),
                tags: vec!["Fantasy".to_string(), "Adventure".to_string()],
            }
        );

        assert_eq!(
            apply_folder_year(empty_volume_metadata(), "Series (2018)").year,
            Some(2018)
        );
        assert_eq!(
            apply_folder_year(
                VolumeMetadata {
                    year: Some(2019),
                    ..Default::default()
                },
                "Series (2018)"
            )
            .year,
            Some(2019)
        );
    }

    #[test]
    fn reads_full_comic_info_details() {
        let dir = write_comic_info(
            "<ComicInfo>\
              <Title>第1话</Title>\
              <Series>彼女、お借りします</Series>\
              <Number>1</Number>\
              <Count>9</Count>\
              <Volume>1</Volume>\
              <Writer>宫岛礼吏</Writer>\
              <Penciller>宫岛礼吏</Penciller>\
              <Publisher>讲谈社</Publisher>\
              <Year>2017</Year>\
              <Summary>简介文本</Summary>\
              <Genre>恋爱, 喜剧</Genre>\
              <Tags>租借女友, 校园</Tags>\
              <LanguageISO>ja</LanguageISO>\
              <Status>Ongoing</Status>\
              <Format>Comic</Format>\
              <PageCount>20</PageCount>\
            </ComicInfo>",
        );
        let info = read_comic_info(dir.path()).unwrap();
        assert_eq!(info.title.as_deref(), Some("第1话"));
        assert_eq!(info.series.as_deref(), Some("彼女、お借りします"));
        assert_eq!(info.number.as_deref(), Some("1"));
        assert_eq!(info.count.as_deref(), Some("9"));
        assert_eq!(info.volume.as_deref(), Some("1"));
        assert_eq!(info.penciller.as_deref(), Some("宫岛礼吏"));
        assert_eq!(info.publisher.as_deref(), Some("讲谈社"));
        assert_eq!(info.summary.as_deref(), Some("简介文本"));
        assert_eq!(info.language.as_deref(), Some("ja"));
        assert_eq!(info.status.as_deref(), Some("Ongoing"));
        assert_eq!(info.format.as_deref(), Some("Comic"));
        assert_eq!(info.page_count.as_deref(), Some("20"));
        assert_eq!(info.genres, vec!["恋爱", "喜剧"]);
        assert_eq!(info.tags, vec!["租借女友", "校园"]);
        assert_eq!(info.metadata.author, "宫岛礼吏");
    }

    #[test]
    fn reads_title_and_keeps_metadata() {
        let dir = write_comic_info(
            "<ComicInfo>              <Title>  彼女、お借りします 第1巻  </Title>              <Writer>ぽぽちち</Writer>              <Year>2020</Year>              <Genre>同人</Genre>              <Tags>恋爱</Tags>            </ComicInfo>",
        );
        let info = read_comic_info(dir.path()).expect("comic info");
        assert_eq!(info.title.as_deref(), Some("彼女、お借りします 第1巻"));
        assert_eq!(info.metadata.year, Some(2020));
        assert_eq!(info.metadata.author, "ぽぽちち");
        assert_eq!(info.metadata.tags, vec!["同人", "恋爱"]);

        let empty_title = write_comic_info("<ComicInfo><Title>  </Title></ComicInfo>");
        assert_eq!(read_comic_info(empty_title.path()).unwrap().title, None);
    }

    #[test]
    fn parses_comic_info_edge_cases() {
        // 空标签与自闭合根
        let empty = write_comic_info("<ComicInfo><Writer> </Writer><Year></Year></ComicInfo>");
        assert_eq!(
            read_comic_info_metadata(empty.path()),
            Some(empty_volume_metadata())
        );
        let self_closing = write_comic_info("<ComicInfo/>");
        assert_eq!(
            read_comic_info_metadata(self_closing.path()),
            Some(empty_volume_metadata())
        );

        // BOM、实体与 CDATA、Genre 先于 Tags
        let rich = write_comic_info(
            "\u{FEFF}<?xml version=\"1.0\"?>\
            <comicinfo>\
              <Tags>alpha, Beta</Tags>\
              <Genre>Alpha; <![CDATA[Sci-Fi & Fantasy]]></Genre>\
              <Writer>Tom &amp; Jerry &#x31;</Writer>\
              <Year>2022</Year>\
            </comicinfo>",
        );
        assert_eq!(
            read_comic_info_metadata(rich.path()),
            Some(VolumeMetadata {
                year: Some(2022),
                author: "Tom & Jerry 1".to_string(),
                tags: vec![
                    "Alpha".to_string(),
                    "Sci-Fi & Fantasy".to_string(),
                    "Beta".to_string(),
                ],
            })
        );

        // 非 ComicInfo 根、多根、截断标签、非法字符引用
        for invalid in [
            "<Other><Year>2020</Year></Other>",
            "<ComicInfo/><ComicInfo/>",
            "<ComicInfo><Writer>Broken</Writer>",
            "<ComicInfo><Writer>&#xyz;</Writer></ComicInfo>",
            "junk<ComicInfo/>",
            "",
        ] {
            let dir = write_comic_info(invalid);
            assert_eq!(
                read_comic_info_metadata(dir.path()),
                None,
                "expected None for {invalid:?}"
            );
        }
    }

    #[test]
    fn parses_extended_fields_case_insensitively_and_trims() {
        let fields = [
            ("Month", "v-Month"),
            ("Day", "v-Day"),
            ("Imprint", "v-Imprint"),
            ("Web", "v-Web"),
            ("GTIN", "v-GTIN"),
            ("ISBN", "v-ISBN"),
            ("Digital", "v-Digital"),
            ("AlternateSeries", "v-AlternateSeries"),
            ("AlternateNumber", "v-AlternateNumber"),
            ("AlternateCount", "v-AlternateCount"),
            ("StoryArc", "v-StoryArc"),
            ("StoryArcNumber", "v-StoryArcNumber"),
            ("SeriesGroup", "v-SeriesGroup"),
            ("Inker", "v-Inker"),
            ("Colorist", "v-Colorist"),
            ("Letterer", "v-Letterer"),
            ("CoverArtist", "v-CoverArtist"),
            ("Editor", "v-Editor"),
            ("Translator", "v-Translator"),
            ("AgeRating", "v-AgeRating"),
            ("Manga", "v-Manga"),
            ("BlackAndWhite", "v-BlackAndWhite"),
            ("Characters", "v-Characters"),
            ("Teams", "v-Teams"),
            ("Locations", "v-Locations"),
            ("MainCharacterOrTeam", "v-MainCharacterOrTeam"),
            ("Notes", "v-Notes"),
            ("ScanInformation", "v-ScanInformation"),
        ];
        let body: String = fields
            .iter()
            .enumerate()
            .map(|(index, (tag, value))| {
                let tag = if index == 0 {
                    "mOnTh".to_string()
                } else {
                    tag.to_string()
                };
                format!("<{tag}>  {value}  </{tag}>")
            })
            .collect();
        let info = parse_comic_info_xml(&format!("<ComicInfo>{body}</ComicInfo>")).unwrap();
        assert_eq!(info.month.as_deref(), Some("v-Month"));
        assert_eq!(info.day.as_deref(), Some("v-Day"));
        assert_eq!(info.imprint.as_deref(), Some("v-Imprint"));
        assert_eq!(info.web.as_deref(), Some("v-Web"));
        assert_eq!(info.gtin.as_deref(), Some("v-GTIN"));
        assert_eq!(info.isbn.as_deref(), Some("v-ISBN"));
        assert_eq!(info.digital.as_deref(), Some("v-Digital"));
        assert_eq!(info.alternate_series.as_deref(), Some("v-AlternateSeries"));
        assert_eq!(info.alternate_number.as_deref(), Some("v-AlternateNumber"));
        assert_eq!(info.alternate_count.as_deref(), Some("v-AlternateCount"));
        assert_eq!(info.story_arc.as_deref(), Some("v-StoryArc"));
        assert_eq!(info.story_arc_number.as_deref(), Some("v-StoryArcNumber"));
        assert_eq!(info.series_group.as_deref(), Some("v-SeriesGroup"));
        assert_eq!(info.inker.as_deref(), Some("v-Inker"));
        assert_eq!(info.colorist.as_deref(), Some("v-Colorist"));
        assert_eq!(info.letterer.as_deref(), Some("v-Letterer"));
        assert_eq!(info.cover_artist.as_deref(), Some("v-CoverArtist"));
        assert_eq!(info.editor.as_deref(), Some("v-Editor"));
        assert_eq!(info.translator.as_deref(), Some("v-Translator"));
        assert_eq!(info.age_rating.as_deref(), Some("v-AgeRating"));
        assert_eq!(info.manga.as_deref(), Some("v-Manga"));
        assert_eq!(info.black_and_white.as_deref(), Some("v-BlackAndWhite"));
        assert_eq!(info.characters.as_deref(), Some("v-Characters"));
        assert_eq!(info.teams.as_deref(), Some("v-Teams"));
        assert_eq!(info.locations.as_deref(), Some("v-Locations"));
        assert_eq!(
            info.main_character_or_team.as_deref(),
            Some("v-MainCharacterOrTeam")
        );
        assert_eq!(info.notes.as_deref(), Some("v-Notes"));
        assert_eq!(info.scan_information.as_deref(), Some("v-ScanInformation"));
    }

    #[test]
    fn keeps_first_non_empty_extended_value_and_ignores_markup() {
        let info = parse_comic_info_xml(
            "<ComicInfo>\
               <Month> </Month><MONTH> 5 </MONTH><Month>6</Month>\
               <Day><b>1</b></Day><Day> 2 </Day>\
               <Notes> raw </Notes><Notes>later</Notes>\
             </ComicInfo>",
        )
        .unwrap();
        assert_eq!(info.month.as_deref(), Some("5"));
        assert_eq!(info.day.as_deref(), Some("2"));
        assert_eq!(info.notes.as_deref(), Some("raw"));
    }

    #[test]
    fn known_field_tags_cover_existing_and_extended_tags_but_not_pages() {
        for tag in ["Title", "PageCount", "Month", "scaninformation"] {
            assert!(is_known_field_tag(tag), "{tag}");
        }
        assert!(!is_known_field_tag("Pages"));
        assert!(!is_known_field_tag("Custom"));
        assert_eq!(EXTRA_FIELD_TAGS.len(), 28);
    }
}
