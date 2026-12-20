mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{open_comic, open_library};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn add_volume(conn: &Connection, folder: &str, title: &str, pages: &[&str], missing: i64) {
    conn.execute(
        "INSERT OR IGNORE INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
         VALUES ('/lib/Series', 'Series Title', 'Author', '', 0, 'series-1', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, '/lib/Series', ?2, '', 'images', ?3, 0, 0, 0,
                 '2026-01-01T00:00:00.000Z', ?4, ?5)",
        params![folder, title, pages.len() as i64, 0, missing],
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
fn open_comic_returns_page_state_and_titles() {
    let (_dir, conn) = database();
    add_volume(
        &conn,
        "/lib/Series/Vol 1",
        "Vol 1",
        &["/p/1.webp", "/p/2.webp"],
        0,
    );
    let result = open_comic(&conn, "/lib/Series/Vol 1").expect("open");
    assert_eq!(result.series_title, "Series Title");
    assert_eq!(result.volume_title, "第 1 卷");
    assert_eq!(result.reader, "pages");
    assert_eq!(result.page_count, 2);
    assert_eq!(result.image_paths, vec!["/p/1.webp", "/p/2.webp"]);
}

#[test]
fn open_comic_rejects_missing_issue_or_empty() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Missing", "Missing", &["/p/1.webp"], 1);
    add_volume(&conn, "/lib/Series/Issue", "Issue", &["/p/1.webp"], 0);
    conn.execute(
        "UPDATE comics SET issue = 'pdf-invalid' WHERE folder_path = '/lib/Series/Issue'",
        [],
    )
    .unwrap();
    add_volume(&conn, "/lib/Series/Empty", "Empty", &[], 0);
    assert!(open_comic(&conn, "/lib/Series/Missing").is_none());
    assert!(open_comic(&conn, "/lib/Series/Issue").is_none());
    assert!(open_comic(&conn, "/lib/Series/Empty").is_none());
}

#[test]
fn open_comic_uses_epub_reader_for_fixed_and_reflowable() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Book", "Book", &[], 0);
    conn.execute(
        "UPDATE comics SET kind = 'epub', epub_mode = 'reflowable', page_count = 3 WHERE folder_path = '/lib/Series/Book'",
        [],
    )
    .unwrap();
    let result = open_comic(&conn, "/lib/Series/Book").expect("open");
    assert_eq!(result.reader, "epub");
    assert!(result.image_paths.is_empty());
}

#[test]
fn open_comic_adjacent_volumes_skip_missing_and_issue() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol 1", "Vol 1", &["/p/1.webp"], 0);
    add_volume(&conn, "/lib/Series/Vol 2", "Vol 2", &["/p/2.webp"], 1);
    add_volume(&conn, "/lib/Series/Vol 3", "Vol 3", &["/p/3.webp"], 0);
    conn.execute(
        "UPDATE comics SET sort_order = CASE folder_path
            WHEN '/lib/Series/Vol 1' THEN 0 WHEN '/lib/Series/Vol 2' THEN 1 ELSE 2 END
         WHERE series_path = '/lib/Series'",
        [],
    )
    .unwrap();
    let result = open_comic(&conn, "/lib/Series/Vol 1").expect("open");
    assert_eq!(result.next_volume.as_ref().unwrap().title, "第 3 卷");
    assert!(result.previous_volume.is_none());
}

#[test]
fn open_comic_marks_previous_and_next() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol 1", "Vol 1", &["/p/1.webp"], 0);
    add_volume(&conn, "/lib/Series/Vol 2", "Vol 2", &["/p/2.webp"], 0);
    add_volume(&conn, "/lib/Series/Vol 3", "Vol 3", &["/p/3.webp"], 0);
    conn.execute(
        "UPDATE comics SET sort_order = CASE folder_path
            WHEN '/lib/Series/Vol 1' THEN 0 WHEN '/lib/Series/Vol 2' THEN 1 ELSE 2 END
         WHERE series_path = '/lib/Series'",
        [],
    )
    .unwrap();
    let result = open_comic(&conn, "/lib/Series/Vol 2").expect("open");
    assert_eq!(result.previous_volume.as_ref().unwrap().title, "第 1 卷");
    assert_eq!(result.next_volume.as_ref().unwrap().title, "第 3 卷");
}

#[test]
fn open_comic_uses_comic_info_volume_titles_and_adjacent_titles() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol 1", "Vol 1", &["/p/1.webp"], 0);
    add_volume(&conn, "/lib/Series/Vol 2", "Vol 2", &["/p/2.webp"], 0);
    add_volume(&conn, "/lib/Series/Vol 3", "Vol 3", &["/p/3.webp"], 0);
    conn.execute(
        "UPDATE comics SET sort_order = CASE folder_path
            WHEN '/lib/Series/Vol 1' THEN 0 WHEN '/lib/Series/Vol 2' THEN 1 ELSE 2 END,
            comic_number = CASE folder_path WHEN '/lib/Series/Vol 1' THEN '1'
                WHEN '/lib/Series/Vol 2' THEN '1.5' ELSE 'Extra' END,
            comic_title = CASE folder_path WHEN '/lib/Series/Vol 2' THEN '番外' END,
            comic_series = 'Series'
         WHERE series_path = '/lib/Series'",
        [],
    )
    .unwrap();
    let second = open_comic(&conn, "/lib/Series/Vol 2").expect("open");
    assert_eq!(second.volume_title, "第 1.5 卷 · 番外");
    assert_eq!(second.previous_volume.unwrap().title, "第 1 卷");
    assert_eq!(second.next_volume.unwrap().title, "Extra");
}
