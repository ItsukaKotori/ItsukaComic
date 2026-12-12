mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    PageVisibilityResult, get_hidden_pages, get_page_state, get_snapshot, hide_pages, open_library,
    restore_all_hidden_pages, restore_pages, toggle_bookmark,
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn add_volume(conn: &Connection, pages: &[&str], cover: Option<&str>) {
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
         VALUES ('/lib/Series', 'Series', '', '', 0, 'series-1', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, cover_path, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order)
         VALUES ('/lib/Series/Vol', '/lib/Series', 'Vol', '', 'images', ?1, ?2, 0, 0, 0,
                 '2026-01-01T00:00:00.000Z', 0)",
        params![cover, pages.len() as i64],
    )
    .unwrap();
    for (index, page) in pages.iter().enumerate() {
        conn.execute(
            "INSERT INTO comic_pages(folder_path, page_index, path) VALUES ('/lib/Series/Vol', ?1, ?2)",
            params![index as i64, page],
        )
        .unwrap();
    }
}

fn state(result: PageVisibilityResult) -> itsuka_comic_lib::library::ComicPageState {
    match result {
        PageVisibilityResult::Ok(value) => value.state,
        PageVisibilityResult::Err(value) => panic!("visibility failed: {}", value.reason),
    }
}

#[test]
fn hiding_last_visible_page_is_rejected() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp"], None);
    match hide_pages(&mut conn, "/lib/Series/Vol", &["/p/1.webp".into()], 0) {
        PageVisibilityResult::Err(value) => assert_eq!(value.reason, "last-page"),
        PageVisibilityResult::Ok(_) => panic!("expected rejection"),
    }
    assert_eq!(
        get_page_state(&conn, "/lib/Series/Vol").unwrap().page_count,
        1
    );
}

#[test]
fn hide_pages_requires_known_refs_and_non_missing_volume() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp", "/p/2.webp"], None);
    match hide_pages(&mut conn, "/lib/Series/Vol", &["/p/9.webp".into()], 0) {
        PageVisibilityResult::Err(value) => assert_eq!(value.reason, "invalid"),
        PageVisibilityResult::Ok(_) => panic!("expected invalid"),
    }
    conn.execute(
        "UPDATE comics SET is_missing = 1 WHERE folder_path = '/lib/Series/Vol'",
        [],
    )
    .unwrap();
    match hide_pages(&mut conn, "/lib/Series/Vol", &["/p/1.webp".into()], 0) {
        PageVisibilityResult::Err(value) => assert_eq!(value.reason, "invalid"),
        PageVisibilityResult::Ok(_) => panic!("expected invalid"),
    }
}

#[test]
fn hidden_pages_update_snapshot_and_restore() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp", "/p/2.webp", "/p/3.webp"], None);
    let after = state(hide_pages(
        &mut conn,
        "/lib/Series/Vol",
        &["/p/2.webp".into()],
        1,
    ));
    assert_eq!(after.page_count, 2);
    assert_eq!(after.image_paths, vec!["/p/1.webp", "/p/3.webp"]);
    assert_eq!(after.hidden_pages.len(), 1);

    let snapshot = get_snapshot(&conn).unwrap();
    let volume = snapshot
        .comics
        .iter()
        .find(|comic| comic.folder_path == "/lib/Series/Vol")
        .unwrap();
    assert_eq!(volume.page_count, 2);

    let restored = state(restore_pages(
        &mut conn,
        "/lib/Series/Vol",
        &["/p/2.webp".into()],
        1,
    ));
    assert_eq!(restored.page_count, 3);
    assert!(restored.hidden_pages.is_empty());
}

#[test]
fn restore_all_is_idempotent() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp", "/p/2.webp"], None);
    let _ = hide_pages(&mut conn, "/lib/Series/Vol", &["/p/1.webp".into()], 1);
    let first = state(restore_all_hidden_pages(&mut conn, "/lib/Series/Vol", 0));
    assert!(first.hidden_pages.is_empty());
    let second = state(restore_all_hidden_pages(&mut conn, "/lib/Series/Vol", 0));
    assert!(second.hidden_pages.is_empty());
}

#[test]
fn recompute_visibility_keeps_progress_consistent() {
    let (_dir, mut conn) = database();
    add_volume(
        &conn,
        &["/p/1.webp", "/p/2.webp", "/p/3.webp", "/p/4.webp"],
        None,
    );
    let _ = hide_pages(&mut conn, "/lib/Series/Vol", &["/p/2.webp".into()], 1);
    let (progress, finished): (f64, i64) = conn
        .query_row(
            "SELECT progress, is_finished FROM comics WHERE folder_path = '/lib/Series/Vol'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(progress > 0.0);
    assert_eq!(finished, 0);
}

#[test]
fn hidden_cover_falls_back_to_first_visible_page() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp", "/p/2.webp"], Some("/p/1.webp"));
    let _ = hide_pages(&mut conn, "/lib/Series/Vol", &["/p/1.webp".into()], 1);
    let snapshot = get_snapshot(&conn).unwrap();
    let volume = snapshot
        .comics
        .iter()
        .find(|comic| comic.folder_path == "/lib/Series/Vol")
        .unwrap();
    assert_eq!(volume.cover_path.as_deref(), Some("/p/2.webp"));
}

#[test]
fn hidden_bookmarks_return_after_restore() {
    let (_dir, mut conn) = database();
    add_volume(&conn, &["/p/1.webp", "/p/2.webp"], None);
    toggle_bookmark(&conn, "/lib/Series/Vol", 1, None, None);
    let _ = hide_pages(&mut conn, "/lib/Series/Vol", &["/p/2.webp".into()], 0);
    assert!(
        get_page_state(&conn, "/lib/Series/Vol")
            .unwrap()
            .bookmarks
            .is_empty()
    );
    let _ = restore_all_hidden_pages(&mut conn, "/lib/Series/Vol", 0);
    assert_eq!(
        get_page_state(&conn, "/lib/Series/Vol")
            .unwrap()
            .bookmarks
            .len(),
        1
    );
    assert!(get_hidden_pages(&conn, "/lib/Series/Vol").is_empty());
}

#[test]
fn hide_pages_reports_not_found_for_unknown_volume() {
    let (_dir, mut conn) = database();
    match hide_pages(&mut conn, "/lib/Nope", &["/p/1.webp".into()], 0) {
        PageVisibilityResult::Err(value) => assert_eq!(value.reason, "not-found"),
        PageVisibilityResult::Ok(_) => panic!("expected not-found"),
    }
}
