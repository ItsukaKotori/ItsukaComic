mod common;

use std::fs;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{get_volume_info, open_library};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).unwrap();
    (dir, conn)
}

#[test]
fn returns_comic_info_details_and_database_state() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = series.join("Vol 1");
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        folder.join("ComicInfo.xml"),
        "<ComicInfo>\
          <Title>第1话</Title><Series>系列名</Series><Number>1</Number>\
          <Count>9</Count><Volume>1</Volume><Writer>作者</Writer>\
          <Penciller>作画</Penciller><Publisher>出版社</Publisher>\
          <Year>2017</Year><Summary>简介</Summary><Genre>恋爱, 喜剧</Genre>\
          <Tags>租借女友</Tags><LanguageISO>ja</LanguageISO>\
          <Status>Ongoing</Status><Format>Comic</Format><PageCount>20</PageCount>\
        </ComicInfo>",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual)
         VALUES (?1, '系列', '系列作者', '', 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, custom_title, author, kind,
                            page_count, last_page_index, progress, is_finished, added_at,
                            sort_order, is_missing)
         VALUES (?1, ?2, 'Vol 1', '自定义卷名', '系列作者', 'images', 2, 1, 0.5, 0,
                 '2026-01-01', 0, 0)",
        params![folder.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();

    let info = get_volume_info(&conn, &folder.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(info.title, "自定义卷名");
    assert_eq!(info.series_title, "系列");
    assert_eq!(info.folder_name, "Vol 1");
    assert_eq!(info.comic_title.as_deref(), Some("第1话"));
    assert_eq!(info.series.as_deref(), Some("系列名"));
    assert_eq!(info.number.as_deref(), Some("1"));
    assert_eq!(info.count.as_deref(), Some("9"));
    assert_eq!(info.volume.as_deref(), Some("1"));
    assert_eq!(info.writer, "作者");
    assert_eq!(info.penciller.as_deref(), Some("作画"));
    assert_eq!(info.publisher.as_deref(), Some("出版社"));
    assert_eq!(info.year, Some(2017));
    assert_eq!(info.summary.as_deref(), Some("简介"));
    assert_eq!(info.genres, vec!["恋爱", "喜剧"]);
    assert_eq!(info.tags, vec!["租借女友"]);
    assert_eq!(info.language.as_deref(), Some("ja"));
    assert_eq!(info.status.as_deref(), Some("Ongoing"));
    assert_eq!(info.format.as_deref(), Some("Comic"));
    assert_eq!(info.comic_info_page_count.as_deref(), Some("20"));
    assert_eq!(info.page_count, 2);
    assert_eq!(info.last_page_index, 1);
    assert_eq!(info.progress, 0.5);
}

#[test]
fn falls_back_to_series_auto_author_and_year_without_comic_info() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = series.join("Vol 1");
    fs::create_dir_all(&folder).unwrap();
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, year, year_auto, tags_manual)
         VALUES (?1, '系列', '', '自动作者', NULL, 2021, 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, custom_title, author, kind,
                            page_count, last_page_index, progress, is_finished, added_at,
                            sort_order, is_missing)
         VALUES (?1, ?2, 'Vol 1', NULL, '', 'images', 2, 0, 0.0, 0,
                 '2026-01-01', 0, 0)",
        params![folder.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();

    let info = get_volume_info(&conn, &folder.to_string_lossy())
        .unwrap()
        .unwrap();
    assert!(!info.comic_info_present);
    assert_eq!(info.writer, "自动作者");
    assert_eq!(info.year, Some(2021));
}

#[test]
fn returns_extended_comic_info_fields() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = series.join("Vol 1");
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        folder.join("ComicInfo.xml"),
        "<ComicInfo>\
          <Month>1</Month><Day>15</Day><Imprint>印</Imprint><Web>https://example.test</Web>\
          <GTIN>g</GTIN><ISBN>i</ISBN><Digital>Yes</Digital>\
          <AlternateSeries>外传</AlternateSeries><AlternateNumber>2</AlternateNumber>\
          <AlternateCount>3</AlternateCount><StoryArc>篇章</StoryArc>\
          <StoryArcNumber>1</StoryArcNumber><SeriesGroup>组</SeriesGroup>\
          <Inker>勾</Inker><Colorist>上</Colorist><Letterer>嵌</Letterer>\
          <CoverArtist>封</CoverArtist><Editor>编</Editor><Translator>译</Translator>\
          <AgeRating>Teen</AgeRating><Manga>YesAndRightToLeft</Manga>\
          <BlackAndWhite>Yes</BlackAndWhite><Characters>栞, 瑞樹</Characters>\
          <Teams>队</Teams><Locations>地</Locations>\
          <MainCharacterOrTeam>主</MainCharacterOrTeam><Notes>注</Notes>\
          <ScanInformation>扫</ScanInformation>\
        </ComicInfo>",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual)
         VALUES (?1, '系列', '', '', 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'Vol 1', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        params![folder.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();
    let info = get_volume_info(&conn, &folder.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(info.month.as_deref(), Some("1"));
    assert_eq!(info.day.as_deref(), Some("15"));
    assert_eq!(info.imprint.as_deref(), Some("印"));
    assert_eq!(info.web.as_deref(), Some("https://example.test"));
    assert_eq!(info.gtin.as_deref(), Some("g"));
    assert_eq!(info.isbn.as_deref(), Some("i"));
    assert_eq!(info.digital.as_deref(), Some("Yes"));
    assert_eq!(info.alternate_series.as_deref(), Some("外传"));
    assert_eq!(info.alternate_number.as_deref(), Some("2"));
    assert_eq!(info.alternate_count.as_deref(), Some("3"));
    assert_eq!(info.story_arc.as_deref(), Some("篇章"));
    assert_eq!(info.story_arc_number.as_deref(), Some("1"));
    assert_eq!(info.series_group.as_deref(), Some("组"));
    assert_eq!(info.inker.as_deref(), Some("勾"));
    assert_eq!(info.colorist.as_deref(), Some("上"));
    assert_eq!(info.letterer.as_deref(), Some("嵌"));
    assert_eq!(info.cover_artist.as_deref(), Some("封"));
    assert_eq!(info.editor.as_deref(), Some("编"));
    assert_eq!(info.translator.as_deref(), Some("译"));
    assert_eq!(info.age_rating.as_deref(), Some("Teen"));
    assert_eq!(info.manga.as_deref(), Some("YesAndRightToLeft"));
    assert_eq!(info.black_and_white.as_deref(), Some("Yes"));
    assert_eq!(info.characters.as_deref(), Some("栞, 瑞樹"));
    assert_eq!(info.teams.as_deref(), Some("队"));
    assert_eq!(info.locations.as_deref(), Some("地"));
    assert_eq!(info.main_character_or_team.as_deref(), Some("主"));
    assert_eq!(info.notes.as_deref(), Some("注"));
    assert_eq!(info.scan_information.as_deref(), Some("扫"));
}
