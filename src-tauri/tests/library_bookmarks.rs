mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    get_bookmarks, get_page_state, open_library, save_progress, toggle_bookmark,
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn add_volume(conn: &Connection, folder: &str, pages: &[&str]) {
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
         VALUES (?1, 'Series', '', '', 0, 'series-1', '2026-01-01T00:00:00.000Z')",
        params!["/lib/Series"],
    )
    .expect("insert series");
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order)
         VALUES (?1, '/lib/Series', 'Vol', '', 'images', ?2, 0, 0, 0, ?3, 0)",
        params![folder, pages.len() as i64, "2026-01-01T00:00:00.000Z"],
    )
    .expect("insert comic");
    for (index, page) in pages.iter().enumerate() {
        conn.execute(
            "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
            params![folder, index as i64, page],
        )
        .expect("insert page");
    }
}

fn hide(conn: &Connection, folder: &str, page: &str) {
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
        params![folder, page],
    )
    .expect("hide");
}

#[test]
fn get_page_state_filters_hidden_pages_and_remaps_indices() {
    let (_dir, conn) = database();
    let pages = ["/p/1.webp", "/p/2.webp", "/p/3.webp", "/p/4.webp"];
    add_volume(&conn, "/lib/Series/Vol", &pages);
    hide(&conn, "/lib/Series/Vol", "/p/2.webp");
    conn.execute(
        "UPDATE comics SET last_page_index = 2, progress = 0.5 WHERE folder_path = '/lib/Series/Vol'",
        [],
    )
    .unwrap();

    let state = get_page_state(&conn, "/lib/Series/Vol").expect("state");
    assert_eq!(
        state.image_paths,
        vec!["/p/1.webp", "/p/3.webp", "/p/4.webp"]
    );
    assert_eq!(state.page_count, 3);
    assert_eq!(state.last_page_index, 1);
    assert_eq!(state.hidden_pages.len(), 1);
    assert_eq!(state.hidden_pages[0].original_index, 1);
}

#[test]
fn toggle_bookmark_adds_and_removes_page_bookmark() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", &["/p/1.webp", "/p/2.webp"]);
    let after_add = toggle_bookmark(&conn, "/lib/Series/Vol", 1, None, None);
    assert_eq!(after_add.len(), 1);
    assert_eq!(after_add[0].page_index, 1);
    let after_remove = toggle_bookmark(&conn, "/lib/Series/Vol", 1, None, None);
    assert!(after_remove.is_empty());
}

#[test]
fn toggle_bookmark_maps_visible_to_raw_index() {
    let (_dir, conn) = database();
    add_volume(
        &conn,
        "/lib/Series/Vol",
        &["/p/1.webp", "/p/2.webp", "/p/3.webp"],
    );
    hide(&conn, "/lib/Series/Vol", "/p/2.webp");
    let bookmarks = toggle_bookmark(&conn, "/lib/Series/Vol", 1, None, None);
    assert_eq!(bookmarks.len(), 1);
    let raw: i64 = conn
        .query_row(
            "SELECT page_index FROM bookmarks WHERE volume_path = '/lib/Series/Vol'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(raw, 2);
}

#[test]
fn toggle_bookmark_ignores_out_of_range_index() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", &["/p/1.webp"]);
    assert!(toggle_bookmark(&conn, "/lib/Series/Vol", 5, None, None).is_empty());
}

#[test]
fn locator_bookmark_uses_raw_index_and_label() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", &["/p/1.webp", "/p/2.webp"]);
    let bookmarks = toggle_bookmark(
        &conn,
        "/lib/Series/Vol",
        1,
        Some("epubcfi(/6/2)"),
        Some("  Chapter  "),
    );
    assert_eq!(bookmarks.len(), 1);
    assert_eq!(bookmarks[0].page_index, 1);
    assert_eq!(bookmarks[0].label.as_deref(), Some("Chapter"));
}

#[test]
fn save_progress_maps_visible_index_and_clamps() {
    let (_dir, conn) = database();
    add_volume(
        &conn,
        "/lib/Series/Vol",
        &["/p/1.webp", "/p/2.webp", "/p/3.webp"],
    );
    hide(&conn, "/lib/Series/Vol", "/p/2.webp");
    save_progress(&conn, "/lib/Series/Vol", 2, 2.0, true, None).unwrap();
    let (last, progress, finished): (i64, f64, i64) = conn
        .query_row(
            "SELECT last_page_index, progress, is_finished FROM comics WHERE folder_path = '/lib/Series/Vol'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(last, 2);
    assert_eq!(progress, 1.0);
    assert_eq!(finished, 1);
}

#[test]
fn save_progress_updates_last_read_at() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", &["/p/1.webp"]);
    save_progress(&conn, "/lib/Series/Vol", 0, 0.0, false, None).unwrap();
    let last_read: Option<String> = conn
        .query_row(
            "SELECT last_read_at FROM comics WHERE folder_path = '/lib/Series/Vol'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(last_read.is_some());
}

#[test]
fn hidden_bookmarks_are_excluded_until_restored() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/Series/Vol", &["/p/1.webp", "/p/2.webp"]);
    toggle_bookmark(&conn, "/lib/Series/Vol", 1, None, None);
    hide(&conn, "/lib/Series/Vol", "/p/2.webp");
    assert!(get_bookmarks(&conn, "/lib/Series/Vol").is_empty());
    conn.execute(
        "DELETE FROM hidden_pages WHERE volume_path = '/lib/Series/Vol'",
        [],
    )
    .unwrap();
    assert_eq!(get_bookmarks(&conn, "/lib/Series/Vol").len(), 1);
}
