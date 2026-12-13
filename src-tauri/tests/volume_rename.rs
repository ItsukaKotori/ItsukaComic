mod common;

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    open_library,
    rename::{VolumeRenameError, VolumeRenameStatus, preview_volume_renames},
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn write_comic_info(dir: &Path, title: &str) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join("ComicInfo.xml"),
        format!("<ComicInfo><Title>{title}</Title><Writer>Author</Writer></ComicInfo>"),
    )
    .unwrap();
}

fn add_volume(
    conn: &Connection,
    series: &Path,
    name: &str,
    sort: i64,
    title: Option<&str>,
) -> PathBuf {
    let folder = series.join(name);
    match title {
        Some(title) => write_comic_info(&folder, title),
        None => {
            fs::create_dir_all(&folder).unwrap();
        }
    }
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, ?3, '', 'images', 1, 0, 0, 0, '2026-01-01T00:00:00.000Z', ?4, 0)",
        params![
            folder.to_string_lossy(),
            series.to_string_lossy(),
            name,
            sort
        ],
    )
    .unwrap();
    folder
}

fn preview(
    conn: &Connection,
    series: &Path,
) -> Vec<itsuka_comic_lib::library::rename::VolumeRenamePreview> {
    preview_volume_renames(conn, &series.to_string_lossy()).expect("preview")
}

#[test]
fn previews_titles_and_errors() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_volume(&conn, &series, "old-a", 0, Some("Title A"));
    add_volume(&conn, &series, "old-b", 1, Some("  Title B  "));
    add_volume(&conn, &series, "missing", 2, None);
    add_volume(&conn, &series, "empty", 3, Some("  "));
    add_volume(&conn, &series, "slash", 4, Some("bad/name"));
    add_volume(&conn, &series, "dot", 5, Some(".hidden"));
    add_volume(&conn, &series, "long", 6, Some(&"x".repeat(256)));

    let rows = preview(&conn, &series);
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[0].new_name.as_deref(), Some("Title A"));
    assert_eq!(rows[0].status, VolumeRenameStatus::Rename);
    assert_eq!(rows[1].new_name.as_deref(), Some("Title B"));
    assert_eq!(rows[2].error, Some(VolumeRenameError::MissingComicInfo));
    assert_eq!(rows[3].error, Some(VolumeRenameError::EmptyTitle));
    assert_eq!(rows[4].error, Some(VolumeRenameError::InvalidName));
    assert_eq!(rows[5].error, Some(VolumeRenameError::InvalidName));
    assert_eq!(rows[6].error, Some(VolumeRenameError::InvalidName));
}

#[test]
fn unchanged_and_case_only_names() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_volume(&conn, &series, "Title A", 0, Some("Title A"));
    add_volume(&conn, &series, "vol 1", 1, Some("Vol 1"));

    let rows = preview(&conn, &series);
    assert_eq!(rows[0].status, VolumeRenameStatus::Unchanged);
    assert_eq!(rows[0].new_name.as_deref(), Some("Title A"));
    assert_eq!(rows[1].status, VolumeRenameStatus::Rename);
    assert_eq!(rows[1].new_name.as_deref(), Some("Vol 1"));
}

#[test]
fn rejects_existing_and_duplicate_targets() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    fs::create_dir_all(series.join("Taken")).unwrap();
    add_volume(&conn, &series, "one", 0, Some("Taken"));
    add_volume(&conn, &series, "two", 1, Some("Same"));
    add_volume(&conn, &series, "three", 2, Some("same"));

    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::TargetExists));
    assert_eq!(rows[1].status, VolumeRenameStatus::Rename);
    assert_eq!(rows[2].error, Some(VolumeRenameError::DuplicateTarget));
}
