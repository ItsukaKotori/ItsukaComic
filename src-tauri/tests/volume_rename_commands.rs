mod common;

use std::fs;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::commands::volumes::{apply_volume_renames_for, preview_volume_renames_for};
use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::library_service::LibraryService;
use itsuka_comic_lib::state::AppState;

fn state() -> (TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).unwrap();
    (dir, AppState::with_library(LibraryService::new(conn)))
}

fn add_volume(conn: &Connection, series: &std::path::Path, name: &str, title: &str) {
    let folder = series.join(name);
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        folder.join("ComicInfo.xml"),
        format!("<ComicInfo><Title>{title}</Title></ComicInfo>"),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, ?3, '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        params![folder.to_string_lossy(), series.to_string_lossy(), name],
    )
    .unwrap();
}

#[test]
fn preview_and_apply_commands_round_trip() {
    let (dir, state) = state();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    {
        let conn = state.lock();
        add_volume(&conn, &series, "old", "New");
    }
    let series_path = series.to_string_lossy().into_owned();

    let previews = preview_volume_renames_for(&state, &series_path).unwrap();
    assert_eq!(previews.len(), 1);
    assert_eq!(previews[0].new_name.as_deref(), Some("New"));

    let report = apply_volume_renames_for(&state, &series_path).unwrap();
    assert_eq!(report.renamed.len(), 1);
    assert!(series.join("New").is_dir());
    assert!(!series.join("old").exists());
}
