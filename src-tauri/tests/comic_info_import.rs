mod common;

use std::fs;
use std::path::Path;

use rusqlite::Connection;
use tempfile::TempDir;

use itsuka_comic_lib::library::comic_info_import::{
    ComicInfoImportResultStatus, ComicInfoImportStatus, preview_import_xml, read_import_file,
    volume_import_error, write_import_file,
};
use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::scanner::comic_info_xml::ComicInfoWriteError;

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = common::library_path(dir.path());
    drop(common::build_v9_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).unwrap();
    (dir, conn)
}

fn add_image_volume(
    conn: &Connection,
    root: &Path,
    name: &str,
    xml: Option<&str>,
) -> std::path::PathBuf {
    let folder = root.join("Series").join(name);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("001.webp"), b"1").unwrap();
    if let Some(xml) = xml {
        fs::write(folder.join("ComicInfo.xml"), xml).unwrap();
    }
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, ?3, '', 'images', 1, 0, 0, 0, '2026-01-01T00:00:00.000Z', 0, 0)",
        rusqlite::params![
            folder.to_string_lossy(),
            root.join("Series").to_string_lossy(),
            name
        ],
    )
    .unwrap();
    folder
}

#[test]
fn previews_create_replace_and_unchanged_with_normalized_changes() {
    let (dir, conn) = database();
    let root = dir.path().join("lib");
    let folder = add_image_volume(&conn, &root, "new", None);
    let folder_str = folder.to_string_lossy().into_owned();

    let preview = preview_import_xml(
        &folder_str,
        volume_import_error(&conn, &folder_str).unwrap(),
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><ComicInfo><Title>T</Title><Number>1.5</Number><Month>1</Month></ComicInfo>",
    );
    assert_eq!(preview.status, ComicInfoImportStatus::Create);
    assert!(!preview.has_existing);
    assert!(preview.error.is_none());
    assert!(preview.existing.is_none());
    assert_eq!(preview.incoming.as_ref().unwrap().number, "1.5");
    assert_eq!(preview.incoming.as_ref().unwrap().month, "1");
    let fields: Vec<&str> = preview.changes.iter().map(|c| c.field.as_str()).collect();
    assert_eq!(fields, ["title", "number", "month"]);

    fs::write(
        folder.join("ComicInfo.xml"),
        "<ComicInfo><Title>A</Title><Genre>x,y</Genre><Month>1</Month></ComicInfo>",
    )
    .unwrap();
    let replace = preview_import_xml(
        &folder_str,
        None,
        "\u{FEFF}<ComicInfo>\r\n  <Title>B</Title><Genre>x, y</Genre><Month>2</Month><Custom>k</Custom>\r\n</ComicInfo>\r\n",
    );
    assert_eq!(replace.status, ComicInfoImportStatus::Replace);
    assert!(replace.has_existing);
    assert!(replace.existing_error.is_none());
    assert_eq!(replace.existing.as_ref().unwrap().title, "A");
    assert_eq!(replace.incoming.as_ref().unwrap().title, "B");
    assert_eq!(
        replace.existing_text.as_deref().map(str::trim_end),
        Some("<ComicInfo><Title>A</Title><Genre>x,y</Genre><Month>1</Month></ComicInfo>")
    );
    assert_eq!(replace.existing_other, Vec::<String>::new());
    assert_eq!(replace.incoming_other, vec!["Custom".to_string()]);
    assert_eq!(
        replace
            .changes
            .iter()
            .map(|c| (c.field.as_str(), c.from.as_deref(), c.to.as_deref()))
            .collect::<Vec<_>>(),
        [
            ("title", Some("A"), Some("B")),
            ("month", Some("1"), Some("2"))
        ]
    );

    // 仅 BOM/CRLF 不同 → 不改写
    fs::write(
        folder.join("ComicInfo.xml"),
        "\u{FEFF}<ComicInfo>\r\n  <Title>A</Title>\r\n</ComicInfo>\r\n",
    )
    .unwrap();
    let unchanged = preview_import_xml(
        &folder_str,
        None,
        "<ComicInfo>\n  <Title>A</Title>\n</ComicInfo>\n",
    );
    assert_eq!(unchanged.status, ComicInfoImportStatus::Unchanged);
    assert!(unchanged.changes.is_empty());
}

#[test]
fn structural_validation_and_volume_errors() {
    let (dir, conn) = database();
    let root = dir.path().join("lib");
    let folder = add_image_volume(&conn, &root, "vol", None);
    let folder_str = folder.to_string_lossy().into_owned();

    for (xml, error) in [
        (
            "<ComicInfo><Title>x</Title>",
            ComicInfoWriteError::MalformedXml,
        ),
        (
            "<Other><Title>x</Title></Other>",
            ComicInfoWriteError::MalformedXml,
        ),
        (
            "<?xml version=\"1.0\" encoding=\"Shift_JIS\"?><ComicInfo><Title>x</Title></ComicInfo>",
            ComicInfoWriteError::UnsupportedEncoding,
        ),
    ] {
        let preview = preview_import_xml(&folder_str, None, xml);
        assert_eq!(preview.status, ComicInfoImportStatus::Error);
        assert_eq!(preview.error, Some(error));
    }
    let huge = format!(
        "<ComicInfo><Title>{}</Title></ComicInfo>",
        "x".repeat(300 * 1024)
    );
    let too_large = preview_import_xml(&folder_str, None, &huge);
    assert_eq!(too_large.error, Some(ComicInfoWriteError::TooLarge));

    assert_eq!(
        volume_import_error(&conn, "/missing").unwrap(),
        Some(ComicInfoWriteError::VolumeMissing)
    );
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES ('/doc.pdf', '/', 'doc', '', 'pdf', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        [],
    )
    .unwrap();
    assert_eq!(
        volume_import_error(&conn, "/doc.pdf").unwrap(),
        Some(ComicInfoWriteError::NotImageVolume)
    );
    let non_image = preview_import_xml(
        "/doc.pdf",
        Some(ComicInfoWriteError::NotImageVolume),
        "<ComicInfo><Title>x</Title></ComicInfo>",
    );
    assert_eq!(non_image.status, ComicInfoImportStatus::Error);
    assert_eq!(non_image.error, Some(ComicInfoWriteError::NotImageVolume));

    // 结构性校验不做月份/年份语义校验
    let raw_semantics = preview_import_xml(
        &folder_str,
        None,
        "<ComicInfo><Month>13</Month><Year>abc</Year></ComicInfo>",
    );
    assert_eq!(raw_semantics.status, ComicInfoImportStatus::Create);
}

#[test]
fn invalid_existing_files_can_still_be_previewed_and_replaced() {
    let (dir, conn) = database();
    let root = dir.path().join("lib");
    let folder = add_image_volume(&conn, &root, "broken", None);
    fs::write(folder.join("ComicInfo.xml"), "<ComicInfo><Title>x</Title>").unwrap();
    let preview = preview_import_xml(
        &folder.to_string_lossy(),
        None,
        "<ComicInfo><Title>new</Title></ComicInfo>",
    );
    assert_eq!(preview.status, ComicInfoImportStatus::Replace);
    assert!(preview.has_existing);
    assert_eq!(
        preview.existing_error,
        Some(ComicInfoWriteError::MalformedXml)
    );
    assert!(preview.existing.is_none());
    assert!(preview.existing_text.is_some());
    assert_eq!(
        write_import_file(&folder, "<ComicInfo><Title>new</Title></ComicInfo>").unwrap(),
        ComicInfoImportResultStatus::Replaced
    );
    assert_eq!(
        fs::read_to_string(folder.join("ComicInfo.xml")).unwrap(),
        "<ComicInfo><Title>new</Title></ComicInfo>"
    );

    let shifted = add_image_volume(&conn, &root, "shifted", None);
    fs::write(shifted.join("ComicInfo.xml"), [0xFF, 0xFE, b'<', b'C']).unwrap();
    let preview = preview_import_xml(
        &shifted.to_string_lossy(),
        None,
        "<ComicInfo><Title>new</Title></ComicInfo>",
    );
    assert_eq!(
        preview.existing_error,
        Some(ComicInfoWriteError::UnsupportedEncoding)
    );
    assert!(preview.existing_text.is_none());
    assert_eq!(preview.status, ComicInfoImportStatus::Replace);
    assert_eq!(
        write_import_file(&shifted, "<ComicInfo><Title>new</Title></ComicInfo>").unwrap(),
        ComicInfoImportResultStatus::Replaced
    );

    let oversized = add_image_volume(&conn, &root, "huge", None);
    let huge = format!(
        "<ComicInfo><Title>{}</Title></ComicInfo>",
        "x".repeat(300 * 1024)
    );
    fs::write(oversized.join("ComicInfo.xml"), &huge).unwrap();
    let preview = preview_import_xml(
        &oversized.to_string_lossy(),
        None,
        "<ComicInfo><Title>small</Title></ComicInfo>",
    );
    assert_eq!(preview.existing_error, Some(ComicInfoWriteError::TooLarge));
    assert!(preview.existing_text.is_none());
    assert_eq!(preview.status, ComicInfoImportStatus::Replace);
    assert_eq!(
        write_import_file(&oversized, "<ComicInfo><Title>small</Title></ComicInfo>").unwrap(),
        ComicInfoImportResultStatus::Replaced
    );
}

#[test]
fn writes_create_replace_unchanged_and_preserves_existing_bom_and_bytes() {
    let dir = TempDir::new().unwrap();
    let folder = dir.path().join("vol");
    fs::create_dir_all(&folder).unwrap();

    let incoming = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<ComicInfo>\r\n  <Title>新</Title>\r\n  <!-- kept -->\r\n  <Custom a=\"1\">x</Custom>\r\n</ComicInfo>\r\n";
    assert_eq!(
        write_import_file(&folder, &format!("\u{FEFF}{incoming}")).unwrap(),
        ComicInfoImportResultStatus::Created
    );
    assert_eq!(
        fs::read(folder.join("ComicInfo.xml")).unwrap(),
        incoming.as_bytes()
    );

    // 已有 UTF-8 BOM：保留 BOM，文件名大小写不变
    fs::rename(folder.join("ComicInfo.xml"), folder.join("comicinfo.xml")).unwrap();
    let bom_input = format!("\u{FEFF}{}", incoming.replace("新", "改"));
    let bytes = {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(bom_input.trim_start_matches('\u{FEFF}').as_bytes());
        bytes
    };
    fs::write(folder.join("comicinfo.xml"), &bytes).unwrap();
    assert_eq!(
        write_import_file(
            &folder,
            &format!("\u{FEFF}{}", incoming.replace("新", "再改"))
        )
        .unwrap(),
        ComicInfoImportResultStatus::Replaced
    );
    let after = fs::read(folder.join("comicinfo.xml")).unwrap();
    assert!(after.starts_with(&[0xEF, 0xBB, 0xBF]));
    assert_eq!(&after[3..], incoming.replace("新", "再改").as_bytes());
    let mut names: Vec<String> = fs::read_dir(&folder)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.eq_ignore_ascii_case("comicinfo.xml"))
        .collect();
    names.sort();
    assert_eq!(names, vec!["comicinfo.xml".to_string()]);

    // 只差 BOM/换行 → Unchanged 且文件字节不动
    // 当前文件带 BOM + CRLF；给同内容的无 BOM LF 输入
    let same_without_bom = incoming.replace("新", "再改");
    let before = fs::read(folder.join("comicinfo.xml")).unwrap();
    assert_eq!(
        write_import_file(&folder, &same_without_bom).unwrap(),
        ComicInfoImportResultStatus::Unchanged
    );
    assert_eq!(fs::read(folder.join("comicinfo.xml")).unwrap(), before);

    let mut invalid = incoming.as_bytes().to_vec();
    invalid.push(b'\n');
    assert!(write_import_file(&folder, "<ComicInfo><Title>x</Title>").is_err());
    assert_eq!(fs::read(folder.join("comicinfo.xml")).unwrap(), before);
}

#[test]
fn reads_picked_file_and_reports_file_errors() {
    let dir = TempDir::new().unwrap();
    let folder = dir.path().join("vol");
    fs::create_dir_all(&folder).unwrap();
    let file = dir.path().join("input.xml");
    fs::write(&file, "\u{FEFF}<ComicInfo><Title>T</Title></ComicInfo>").unwrap();
    let result = read_import_file(&file, &folder.to_string_lossy(), None);
    assert_eq!(result.file_name, "input.xml");
    assert_eq!(
        result.xml.as_deref(),
        Some("<ComicInfo><Title>T</Title></ComicInfo>")
    );
    assert!(result.error.is_none());
    assert_eq!(
        result.preview.unwrap().status,
        ComicInfoImportStatus::Create
    );

    fs::write(&file, [0xFF, 0xFE, 0x00]).unwrap();
    let result = read_import_file(&file, &folder.to_string_lossy(), None);
    assert_eq!(result.error, Some(ComicInfoWriteError::UnsupportedEncoding));
    assert!(result.xml.is_none());
    assert!(result.preview.is_none());

    let huge = "x".repeat(300 * 1024);
    fs::write(&file, &huge).unwrap();
    let result = read_import_file(&file, &folder.to_string_lossy(), None);
    assert_eq!(result.error, Some(ComicInfoWriteError::TooLarge));
    assert!(result.xml.is_none());

    let result = read_import_file(
        Path::new("/does/not/exist.xml"),
        &folder.to_string_lossy(),
        None,
    );
    assert_eq!(result.error, Some(ComicInfoWriteError::WriteFailed));
    assert!(result.xml.is_none());
}
