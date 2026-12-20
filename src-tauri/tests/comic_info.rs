mod common;

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    ComicInfoWriteRequest, ComicInfoWriteStatus, image_volumes, open_library,
    preview_series_writes, preview_volume_write, series_write_requests,
};
use itsuka_comic_lib::library_service::LibraryService;
use itsuka_comic_lib::scanner::comic_info_xml::{ComicInfoPatch, ComicInfoWriteError};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn add_volume(
    conn: &Connection,
    series: &Path,
    name: &str,
    sort: i64,
    kind: &str,
    comic_info: Option<&str>,
) -> PathBuf {
    let folder = series.join(name);
    if kind == "images" {
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("001.webp"), b"1").unwrap();
        if let Some(xml) = comic_info {
            fs::write(folder.join("ComicInfo.xml"), xml).unwrap();
        }
    } else {
        fs::write(&folder, b"x").unwrap();
    }
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, ?3, '', ?4, 1, 0, 0, 0, '2026-01-01T00:00:00.000Z', ?5, 0)",
        params![
            folder.to_string_lossy(),
            series.to_string_lossy(),
            name,
            kind,
            sort
        ],
    )
    .unwrap();
    folder
}

fn changes(
    preview: &itsuka_comic_lib::library::ComicInfoWritePreview,
) -> Vec<(String, Option<String>, Option<String>)> {
    preview
        .changes
        .iter()
        .map(|change| (change.field.clone(), change.from.clone(), change.to.clone()))
        .collect()
}

#[test]
fn previews_single_volume_changes() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(
        &conn,
        &series,
        "vol",
        0,
        "images",
        Some("<ComicInfo><Title>Old</Title><Writer>A</Writer></ComicInfo>"),
    );

    let preview = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("New".into()),
            series: Some("S".into()),
            writer: None,
            ..ComicInfoPatch::default()
        },
    );

    assert_eq!(preview.status, ComicInfoWriteStatus::Write);
    assert!(!preview.created);
    assert_eq!(preview.folder_name, "vol");
    assert_eq!(
        changes(&preview),
        vec![
            (
                "title".to_string(),
                Some("Old".to_string()),
                Some("New".to_string())
            ),
            ("series".to_string(), None, Some("S".to_string())),
        ]
    );
}

#[test]
fn previews_unchanged_when_patch_matches() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(
        &conn,
        &series,
        "vol",
        0,
        "images",
        Some("<ComicInfo><Title>Old</Title></ComicInfo>"),
    );
    let preview = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("Old".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.status, ComicInfoWriteStatus::Unchanged);
    assert!(preview.changes.is_empty());
}

#[test]
fn reports_missing_directory_and_non_image_volume() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(&conn, &series, "gone", 0, "images", None);
    fs::remove_dir_all(&folder).unwrap();
    let preview = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("X".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.status, ComicInfoWriteStatus::Error);
    assert_eq!(preview.error, Some(ComicInfoWriteError::VolumeMissing));

    let pdf = add_volume(&conn, &series, "doc.pdf", 1, "pdf", None);
    let preview = preview_volume_write(
        &conn,
        &pdf.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("X".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.error, Some(ComicInfoWriteError::NotImageVolume));
}

#[test]
fn reports_malformed_and_unsupported_encoding() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let broken = add_volume(&conn, &series, "broken", 0, "images", None);
    fs::write(broken.join("ComicInfo.xml"), "<ComicInfo><Title>x</Title>").unwrap();
    let preview = preview_volume_write(
        &conn,
        &broken.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("X".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.error, Some(ComicInfoWriteError::MalformedXml));

    let shifted = add_volume(&conn, &series, "shifted", 1, "images", None);
    fs::write(
        shifted.join("ComicInfo.xml"),
        "<?xml version=\"1.0\" encoding=\"Shift_JIS\"?><ComicInfo><Title>x</Title></ComicInfo>",
    )
    .unwrap();
    let preview = preview_volume_write(
        &conn,
        &shifted.to_string_lossy(),
        &ComicInfoPatch {
            title: Some("X".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(
        preview.error,
        Some(ComicInfoWriteError::UnsupportedEncoding)
    );
}

#[test]
fn batch_preview_numbers_volumes_and_skips_pdf() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "a", 0, "images", None);
    add_volume(&conn, &series, "b", 1, "images", None);
    add_volume(&conn, &series, "c", 2, "images", None);
    add_volume(&conn, &series, "d.pdf", 3, "pdf", None);

    let volumes = image_volumes(&conn, &series.to_string_lossy()).unwrap();
    let previews = preview_series_writes(
        &volumes,
        &ComicInfoPatch {
            series: Some("S".into()),
            writer: Some("W".into()),
            ..ComicInfoPatch::default()
        },
        true,
    )
    .unwrap();

    assert_eq!(previews.len(), 3);
    assert_eq!(previews[0].folder_name, "a");
    assert_eq!(
        changes(&previews[0]),
        vec![
            ("series".to_string(), None, Some("S".to_string())),
            ("number".to_string(), None, Some("1".to_string())),
            ("count".to_string(), None, Some("3".to_string())),
            ("writer".to_string(), None, Some("W".to_string())),
        ]
    );
    assert_eq!(
        changes(&previews[2]),
        vec![
            ("series".to_string(), None, Some("S".to_string())),
            ("number".to_string(), None, Some("3".to_string())),
            ("count".to_string(), None, Some("3".to_string())),
            ("writer".to_string(), None, Some("W".to_string())),
        ]
    );
}

fn apply_series(
    service: &LibraryService,
    series: &Path,
    patch: &ComicInfoPatch,
    auto_number: bool,
) -> itsuka_comic_lib::library::ComicInfoWriteReport {
    let requests = {
        let conn = service.lock();
        series_write_requests(&conn, &series.to_string_lossy(), patch, auto_number).unwrap()
    };
    service.write_comic_info(requests).unwrap()
}

#[test]
fn batch_apply_writes_all_and_reports() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let a = add_volume(&conn, &series, "a", 0, "images", None);
    let b = add_volume(&conn, &series, "b", 1, "images", None);
    let service = LibraryService::new(conn);

    let patch = ComicInfoPatch {
        series: Some("S".into()),
        year: Some("2017".into()),
        ..ComicInfoPatch::default()
    };
    let report = apply_series(&service, &series, &patch, false);
    assert_eq!(report.written.len(), 2);
    assert!(report.failed.is_empty());
    for folder in [&a, &b] {
        let xml = fs::read_to_string(folder.join("ComicInfo.xml")).unwrap();
        assert!(xml.contains("<Series>S</Series>"), "{xml}");
        assert!(xml.contains("<Year>2017</Year>"), "{xml}");
    }

    let again = apply_series(&service, &series, &patch, false);
    assert!(again.written.is_empty());
    assert_eq!(again.unchanged.len(), 2);
}

#[test]
fn batch_apply_continues_after_a_failure() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "a", 0, "images", None);
    let broken = add_volume(&conn, &series, "b", 1, "images", None);
    fs::write(broken.join("ComicInfo.xml"), "<ComicInfo>").unwrap();
    add_volume(&conn, &series, "c", 2, "images", None);
    let service = LibraryService::new(conn);

    let report = apply_series(
        &service,
        &series,
        &ComicInfoPatch {
            series: Some("S".into()),
            ..ComicInfoPatch::default()
        },
        false,
    );

    assert_eq!(report.written.len(), 2);
    assert_eq!(report.failed.len(), 1);
    assert_eq!(report.failed[0].folder_name, "b");
    assert_eq!(
        report.failed[0].error,
        Some(ComicInfoWriteError::MalformedXml)
    );
    assert_eq!(
        fs::read_to_string(broken.join("ComicInfo.xml")).unwrap(),
        "<ComicInfo>"
    );
}

#[test]
fn batch_apply_rejects_invalid_year() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "a", 0, "images", None);
    let error = series_write_requests(
        &conn,
        &series.to_string_lossy(),
        &ComicInfoPatch {
            year: Some("17".into()),
            ..ComicInfoPatch::default()
        },
        false,
    )
    .unwrap_err();
    assert_eq!(error.to_string(), "invalid-year");
}

#[test]
fn preview_marks_whitespace_only_differences_as_write() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(
        &conn,
        &series,
        "vol",
        0,
        "images",
        Some("<ComicInfo><Tags> a </Tags></ComicInfo>"),
    );
    let preview = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            tags: Some(vec!["a".into()]),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.status, ComicInfoWriteStatus::Write);
    assert!(preview.changes.is_empty());
}

#[test]
fn batch_apply_keeps_manual_series_metadata() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "vol", 0, "images", None);
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, year, year_auto, tags_manual)
         VALUES (?1, 'Series', '手动作者', '旧自动作者', 2000, 1999, 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    let service = LibraryService::new(conn);

    let report = apply_series(
        &service,
        &series,
        &ComicInfoPatch {
            writer: Some("新自动作者".into()),
            year: Some("2019".into()),
            ..ComicInfoPatch::default()
        },
        false,
    );
    assert_eq!(report.written.len(), 1);

    let (author, year, author_auto, year_auto): (String, i64, String, i64) = service
        .lock()
        .query_row(
            "SELECT author, year, author_auto, year_auto FROM series WHERE series_path = ?1",
            params![series.to_string_lossy()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(author, "手动作者");
    assert_eq!(year, 2000);
    assert_eq!(author_auto, "新自动作者");
    assert_eq!(year_auto, 2019);
}

#[test]
fn write_job_refreshes_relinked_volume_inside_watched_root() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "inside", 0, "images", None);
    let relinked = dir.path().join("elsewhere").join("vol");
    fs::create_dir_all(&relinked).unwrap();
    fs::write(relinked.join("001.webp"), b"1").unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'vol', '', 'images', 1, 0, 0, 0,
                 '2026-01-01T00:00:00.000Z', 1, 0)",
        params![relinked.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();
    let service = LibraryService::new(conn);
    service
        .add_watched_folder(dir.path().to_path_buf())
        .unwrap();
    let series_count_before: i64 = service
        .lock()
        .query_row("SELECT COUNT(*) FROM series", [], |row| row.get(0))
        .unwrap();

    let report = service
        .write_comic_info(vec![ComicInfoWriteRequest {
            folder_path: relinked.to_string_lossy().into_owned(),
            patch: ComicInfoPatch {
                series: Some("S".into()),
                writer: Some("W".into()),
                year: Some("2019".into()),
                ..ComicInfoPatch::default()
            },
        }])
        .unwrap();
    assert_eq!(report.written.len(), 1);

    let conn = service.lock();
    let series_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM series", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        series_count, series_count_before,
        "write adds no series row"
    );
    let (author_auto, year_auto): (String, i64) = conn
        .query_row(
            "SELECT author_auto, year_auto FROM series WHERE series_path = ?1",
            params![series.to_string_lossy()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(author_auto, "W");
    assert_eq!(year_auto, 2019);
}

#[test]
fn write_job_rescans_and_updates_auto_metadata() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(&conn, &series, "vol", 0, "images", None);
    let service = LibraryService::new(conn);
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = changes.clone();
    service.set_on_change(move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    service
        .add_watched_folder(dir.path().to_path_buf())
        .unwrap();

    let report = service
        .write_comic_info(vec![ComicInfoWriteRequest {
            folder_path: folder.to_string_lossy().into_owned(),
            patch: ComicInfoPatch {
                series: Some("S".into()),
                writer: Some("W".into()),
                year: Some("2019".into()),
                ..ComicInfoPatch::default()
            },
        }])
        .unwrap();
    assert_eq!(report.written.len(), 1);
    assert_eq!(report.written[0].status, ComicInfoWriteStatus::Write);
    assert!(changes.load(Ordering::SeqCst) > 0);

    let snapshot = service.snapshot().unwrap();
    let item = snapshot
        .comics
        .iter()
        .find(|comic| comic.folder_path == folder.to_string_lossy())
        .expect("comic in snapshot");
    assert_eq!(item.kind, "images");
    let series_summary = snapshot
        .series
        .iter()
        .find(|entry| entry.meta.series_path == series.to_string_lossy())
        .expect("series in snapshot");
    assert_eq!(series_summary.meta.year, Some(2019));
    assert_eq!(series_summary.meta.author, "W");

    let preview = preview_volume_write(
        &service.lock(),
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            series: Some("S".into()),
            writer: Some("W".into()),
            year: Some("2019".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.status, ComicInfoWriteStatus::Unchanged);
}

#[test]
fn write_job_refreshes_volumes_outside_watched_roots() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (dir, conn) = database();
    let outside = tempfile::tempdir().unwrap();
    let series = dir.path().join("Series");
    add_volume(&conn, &series, "inside", 0, "images", None);
    let external = outside.path().join("relinked");
    fs::create_dir_all(&external).unwrap();
    fs::write(external.join("001.webp"), b"1").unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'relinked', '', 'images', 1, 0, 0, 0,
                 '2026-01-01T00:00:00.000Z', 1, 0)",
        params![
            external.to_string_lossy(),
            series.to_string_lossy()
        ],
    )
    .unwrap();

    let service = LibraryService::new(conn);
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = changes.clone();
    service.set_on_change(move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    service
        .add_watched_folder(dir.path().to_path_buf())
        .unwrap();

    let report = service
        .write_comic_info(vec![ComicInfoWriteRequest {
            folder_path: external.to_string_lossy().into_owned(),
            patch: ComicInfoPatch {
                series: Some("S".into()),
                writer: Some("W".into()),
                year: Some("2019".into()),
                ..ComicInfoPatch::default()
            },
        }])
        .unwrap();
    assert_eq!(report.written.len(), 1);
    assert!(changes.load(Ordering::SeqCst) > 0);

    let snapshot = service.snapshot().unwrap();
    let series_summary = snapshot
        .series
        .iter()
        .find(|entry| entry.meta.series_path == series.to_string_lossy())
        .expect("series in snapshot");
    assert_eq!(series_summary.meta.author, "W");
    assert_eq!(series_summary.meta.year, Some(2019));
    assert!(
        snapshot
            .comics
            .iter()
            .any(|comic| comic.folder_path == external.to_string_lossy())
    );
}

#[test]
fn previews_extended_patch_fields_with_camel_case_change_keys() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let folder = add_volume(
        &conn,
        &series,
        "vol",
        0,
        "images",
        Some("<ComicInfo><Month>1</Month><BlackAndWhite>Yes</BlackAndWhite></ComicInfo>"),
    );
    let preview = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            month: Some("2".into()),
            alternate_series: Some("外传".into()),
            black_and_white: Some("No".into()),
            notes: Some("备注".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(preview.status, ComicInfoWriteStatus::Write);
    assert_eq!(
        changes(&preview),
        vec![
            (
                "month".to_string(),
                Some("1".to_string()),
                Some("2".to_string())
            ),
            (
                "alternateSeries".to_string(),
                None,
                Some("外传".to_string())
            ),
            (
                "blackAndWhite".to_string(),
                Some("Yes".to_string()),
                Some("No".to_string())
            ),
            ("notes".to_string(), None, Some("备注".to_string())),
        ]
    );

    let invalid = preview_volume_write(
        &conn,
        &folder.to_string_lossy(),
        &ComicInfoPatch {
            month: Some("13".into()),
            ..ComicInfoPatch::default()
        },
    );
    assert_eq!(invalid.error, Some(ComicInfoWriteError::InvalidMonth));
    assert_eq!(invalid.message.as_deref(), Some("月份需在 1–12 之间"));
}
