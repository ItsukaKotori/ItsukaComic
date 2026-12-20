mod common;

use std::path::PathBuf;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    RelinkResult, SeriesRelinkResult, open_library, relink_comic, relink_series, remove_comic,
    remove_missing_comics, set_comic_cover,
};
use itsuka_comic_lib::scanner::{ScannedComic, VolumeMetadata};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn scanned(folder: &str, pages: &[&str]) -> ScannedComic {
    ScannedComic {
        folder_path: PathBuf::from(folder),
        series_path: PathBuf::from("/lib/Series"),
        title: "Relinked".into(),
        image_paths: pages.iter().map(PathBuf::from).collect(),
        page_count: pages.len(),
        kind: "images".into(),
        epub_mode: None,
        cover_path: pages.first().map(|page| (*page).to_string()),
        issue: None,
        metadata: VolumeMetadata::default(),
        comic_title: None,
        comic_series: None,
        comic_number: None,
        comic_count: None,
        comic_volume: None,
    }
}

fn add_volume(conn: &Connection, folder: &str, missing: i64, pages: &[&str]) {
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
         VALUES ('/lib/Series', 'Series', '', '', 0, 'series-1', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .ok();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, cover_path, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, '/lib/Series', 'Old', '', 'images', ?2, ?3, 1, 0.5, 0,
                 '2026-01-01T00:00:00.000Z', 0, ?4)",
        params![folder, pages.first(), pages.len() as i64, missing],
    )
    .unwrap();
    for (index, page) in pages.iter().enumerate() {
        conn.execute(
            "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
            params![folder, index as i64, page],
        )
        .unwrap();
    }
}

#[test]
fn relink_preserves_reading_data() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Old", 1, &["/old/1.webp", "/old/2.webp"]);
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, created_at) VALUES ('/lib/Series/Old', 1, 'x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at) VALUES ('/lib/Series/Old', '/old/1.webp', 'x')",
        [],
    )
    .unwrap();

    let result = relink_comic(
        &mut conn,
        "/lib/Series/Old",
        &scanned("/lib/Series/New", &["/new/1.webp", "/new/2.webp"]),
    );
    assert!(matches!(result, RelinkResult::Ok(_)));
    let (progress, missing, page_count): (f64, i64, i64) = conn
        .query_row(
            "SELECT progress, is_missing, page_count FROM comics WHERE folder_path = '/lib/Series/New'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    // 与 Electron 一致：非文本卷按 lastPageIndex 重算进度。
    assert_eq!(progress, 1.0);
    assert_eq!(missing, 0);
    assert_eq!(page_count, 2);
    let bookmarks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM bookmarks WHERE volume_path = '/lib/Series/New'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bookmarks, 1);
    let hidden: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = '/lib/Series/New'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(hidden, 1);
}

#[test]
fn relink_rejects_not_missing_duplicate_no_images() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Old", 0, &["/old/1.webp"]);
    assert!(
        matches!(relink_comic(&mut conn, "/lib/Series/Old", &scanned("/lib/Series/New", &["/new/1.webp"])), RelinkResult::Err(e) if e.reason == "not-missing")
    );

    conn.execute("UPDATE comics SET is_missing = 1", [])
        .unwrap();
    add_volume(&conn, "/lib/Series/New", 1, &["/new/1.webp"]);
    assert!(
        matches!(relink_comic(&mut conn, "/lib/Series/Old", &scanned("/lib/Series/New", &["/new/1.webp"])), RelinkResult::Err(e) if e.reason == "duplicate")
    );

    let mut empty = scanned("/lib/Series/Empty", &[]);
    empty.page_count = 0;
    assert!(
        matches!(relink_comic(&mut conn, "/lib/Series/Old", &empty), RelinkResult::Err(e) if e.reason == "no-images")
    );
}

#[test]
fn relink_series_moves_matching_volumes() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Vol 1", 1, &["/old/1.webp"]);
    let mut volume = scanned("/lib/SeriesRenamed/Vol 1", &["/new/1.webp"]);
    volume.series_path = PathBuf::from("/lib/SeriesRenamed");
    match relink_series(&mut conn, "/lib/Series", &[volume]) {
        SeriesRelinkResult::Ok(value) => assert_eq!(value.moved_volumes, 1),
        SeriesRelinkResult::Err(value) => panic!("failed: {}", value.reason),
    }
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM comics WHERE series_path = '/lib/SeriesRenamed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(exists, 1);
}

#[test]
fn set_comic_cover_requires_existing_non_hidden_page() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", 0, &["/p/1.webp", "/p/2.webp"]);
    assert!(set_comic_cover(&conn, "/lib/Series/Vol", "/p/2.webp"));
    assert!(!set_comic_cover(&conn, "/lib/Series/Vol", "/p/9.webp"));
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at) VALUES ('/lib/Series/Vol', '/p/2.webp', 'x')",
        [],
    )
    .unwrap();
    assert!(!set_comic_cover(&conn, "/lib/Series/Vol", "/p/2.webp"));
}

#[test]
fn remove_comic_deletes_only_target_and_empty_series() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Vol", 1, &["/p/1.webp"]);
    assert!(remove_comic(&mut conn, "/lib/Series/Vol"));
    let series: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM series WHERE series_path = '/lib/Series'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(series, 0);
    assert!(!remove_comic(&mut conn, "/lib/Series/Vol"));
}

#[test]
fn remove_missing_comics_keeps_present_volumes() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Missing", 1, &["/p/1.webp"]);
    add_volume(&conn, "/lib/Series/Present", 0, &["/p/2.webp"]);
    assert_eq!(remove_missing_comics(&mut conn), 1);
    let present: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM comics WHERE is_missing = 0",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(present, 1);
}

#[test]
fn relink_comic_allows_same_path() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Old", 1, &["/p/1.webp"]);
    let result = relink_comic(
        &mut conn,
        "/lib/Series/Old",
        &scanned("/lib/Series/Old", &["/p/1.webp"]),
    );
    assert!(matches!(result, RelinkResult::Ok(_)));
    let missing: i64 = conn
        .query_row(
            "SELECT is_missing FROM comics WHERE folder_path = '/lib/Series/Old'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(missing, 0);
}

#[test]
fn relink_series_clears_missing_and_is_openable() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Vol 1", 1, &["/old/1.webp"]);
    let mut volume = scanned("/lib/SeriesRenamed/Vol 1", &["/new/1.webp"]);
    volume.series_path = PathBuf::from("/lib/SeriesRenamed");
    assert!(matches!(
        relink_series(&mut conn, "/lib/Series", &[volume]),
        SeriesRelinkResult::Ok(_)
    ));
    let missing: i64 = conn
        .query_row(
            "SELECT is_missing FROM comics WHERE folder_path = '/lib/SeriesRenamed/Vol 1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(missing, 0);
}

#[test]
fn series_relink_result_uses_camel_case() {
    let value = serde_json::to_value(SeriesRelinkResult::Ok(
        itsuka_comic_lib::library::relink::SeriesRelinkOk {
            ok: true,
            moved_volumes: 2,
        },
    ))
    .unwrap();
    assert_eq!(value["ok"], true);
    assert_eq!(value["movedVolumes"], 2);
}

#[test]
fn relink_series_merges_into_existing_target() {
    let (_dir, mut conn) = database();
    for (series, folder, missing, progress, read_at) in [
        (
            "/lib/Old",
            "/lib/Old/Vol 1",
            1,
            0.9,
            "2026-02-01T00:00:00.000Z",
        ),
        (
            "/lib/New",
            "/lib/New/Vol 1",
            0,
            0.1,
            "2026-01-01T00:00:00.000Z",
        ),
    ] {
        conn.execute(
            "INSERT OR IGNORE INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
             VALUES (?1, 'S', '', '', 0, ?1, '2026-01-01T00:00:00.000Z')",
            params![series],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                                last_page_index, progress, is_finished, added_at, sort_order, is_missing, last_read_at)
             VALUES (?1, ?2, 'Vol 1', '', 'images', 2, 0, ?3, 0, '2026-01-01T00:00:00.000Z', 0, ?4, ?5)",
            params![folder, series, progress, missing, read_at],
        )
        .unwrap();
        for index in 0..2 {
            conn.execute(
                "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
                params![folder, index, format!("{folder}/p{index}.webp")],
            )
            .unwrap();
        }
    }
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, created_at) VALUES ('/lib/Old/Vol 1', 0, 'x')",
        [],
    )
    .unwrap();

    let mut volume = scanned(
        "/lib/New/Vol 1",
        &["/lib/New/Vol 1/p0.webp", "/lib/New/Vol 1/p1.webp"],
    );
    volume.series_path = PathBuf::from("/lib/New");
    let result = relink_series(&mut conn, "/lib/Old", &[volume]);
    assert!(matches!(result, SeriesRelinkResult::Ok(value) if value.moved_volumes == 1));

    let old_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM series WHERE series_path = '/lib/Old'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(old_exists, 0);
    let (progress, missing): (f64, i64) = conn
        .query_row(
            "SELECT progress, is_missing FROM comics WHERE folder_path = '/lib/New/Vol 1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(progress, 0.9);
    assert_eq!(missing, 0);
    let bookmarks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM bookmarks WHERE volume_path = '/lib/New/Vol 1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bookmarks, 1);
}

#[test]
fn relink_keeps_stored_comic_info_volume_fields() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/Series/Old", 1, &["/old/1.webp"]);
    conn.execute(
        "UPDATE comics SET comic_title = 'T', comic_series = 'S', comic_number = '1.5',
                comic_count = '4', comic_volume = '2'
         WHERE folder_path = '/lib/Series/Old'",
        [],
    )
    .unwrap();

    let result = relink_comic(
        &mut conn,
        "/lib/Series/Old",
        &scanned("/lib/Series/New", &["/new/1.webp"]),
    );
    assert!(matches!(result, RelinkResult::Ok(_)));

    let (title, series, number, count, volume): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT comic_title, comic_series, comic_number, comic_count, comic_volume
             FROM comics WHERE folder_path = '/lib/Series/New'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(title.as_deref(), Some("T"));
    assert_eq!(series.as_deref(), Some("S"));
    assert_eq!(number.as_deref(), Some("1.5"));
    assert_eq!(count.as_deref(), Some("4"));
    assert_eq!(volume.as_deref(), Some("2"));
}
