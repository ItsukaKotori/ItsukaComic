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

use itsuka_comic_lib::library::rename::apply_volume_renames;
use itsuka_comic_lib::library_service::LibraryService;

fn add_full_volume(
    conn: &Connection,
    series: &Path,
    name: &str,
    title: &str,
    sort: i64,
) -> PathBuf {
    let folder = add_volume(conn, series, name, sort, Some(title));
    fs::write(folder.join("001.webp"), b"1").unwrap();
    fs::write(folder.join("002.webp"), b"2").unwrap();
    let folder_str = folder.to_string_lossy().into_owned();
    conn.execute(
        "UPDATE comics SET page_count = 2, last_page_index = 1, progress = 0.5,
                cover_path = ?1, sort_order = ?2
         WHERE folder_path = ?3",
        params![folder.join("001.webp").to_string_lossy(), sort, folder_str],
    )
    .unwrap();
    for (index, page) in ["001.webp", "002.webp"].iter().enumerate() {
        conn.execute(
            "INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?1, ?2, ?3)",
            params![
                folder_str,
                index as i64,
                folder.join(page).to_string_lossy()
            ],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, created_at) VALUES (?1, 0, '2026-01-01')",
        params![folder_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO tags(name) VALUES ('tag') ON CONFLICT(name) DO NOTHING",
        [],
    )
    .unwrap();
    let tag_id: i64 = conn
        .query_row("SELECT id FROM tags WHERE name = 'tag'", [], |row| {
            row.get(0)
        })
        .unwrap();
    conn.execute(
        "INSERT INTO comic_tags(volume_path, tag_id) VALUES (?1, ?2)",
        params![folder_str, tag_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-01-01')",
        params![folder_str, folder.join("002.webp").to_string_lossy()],
    )
    .unwrap();
    folder
}

#[test]
fn renames_and_updates_all_path_refs() {
    let (dir, mut conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual)
         VALUES (?1, 'Series', '', '', 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    let old = add_full_volume(&conn, &series, "old", "新名字", 7);
    let old_str = old.to_string_lossy().into_owned();
    let new = series.join("新名字");

    let report = apply_volume_renames(&mut conn, &series.to_string_lossy()).unwrap();
    assert_eq!(report.renamed.len(), 1);
    assert!(report.failed.is_empty());
    assert!(report.unchanged.is_empty());
    assert!(!old.exists());
    assert!(new.is_dir());

    let new_str = new.to_string_lossy().into_owned();
    let (folder, title, cover, progress, sort): (String, String, String, f64, i64) = conn
        .query_row(
            "SELECT folder_path, title, cover_path, progress, sort_order FROM comics",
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
    assert_eq!(folder, new_str);
    assert_eq!(title, "新名字");
    assert_eq!(cover, new.join("001.webp").to_string_lossy());
    assert_eq!(progress, 0.5);
    assert_eq!(sort, 7);
    assert_eq!(
        conn.query_row(
            "SELECT group_concat(path, '|') FROM comic_pages ORDER BY page_index",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        format!(
            "{}|{}",
            new.join("001.webp").display(),
            new.join("002.webp").display()
        )
    );
    assert_eq!(
        conn.query_row("SELECT volume_path FROM bookmarks", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        new_str
    );
    assert_eq!(
        conn.query_row("SELECT volume_path FROM comic_tags", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        new_str
    );
    let (hidden_path, hidden_ref): (String, String) = conn
        .query_row(
            "SELECT volume_path, page_ref FROM hidden_pages",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(hidden_path, new_str);
    assert_eq!(hidden_ref, new.join("002.webp").to_string_lossy());
    let _ = old_str;
}

#[test]
fn partial_failure_keeps_other_volumes() {
    let (dir, mut conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_full_volume(&conn, &series, "good", "Good", 0);
    let missing = add_volume(&conn, &series, "missing", 1, None);

    let report = apply_volume_renames(&mut conn, &series.to_string_lossy()).unwrap();
    assert_eq!(report.renamed.len(), 1);
    assert_eq!(report.failed.len(), 1);
    assert_eq!(
        report.failed[0].error,
        Some(VolumeRenameError::MissingComicInfo)
    );
    assert!(series.join("Good").is_dir());
    assert!(missing.is_dir());
}

#[test]
fn rollback_when_database_update_fails() {
    let (dir, mut conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    let old = add_full_volume(&conn, &series, "old", "New", 0);
    conn.execute_batch(
        "CREATE TRIGGER fail_rename BEFORE UPDATE OF folder_path ON comics
         BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    )
    .unwrap();

    let report = apply_volume_renames(&mut conn, &series.to_string_lossy()).unwrap();
    assert!(report.renamed.is_empty());
    assert_eq!(report.failed.len(), 1);
    assert_eq!(
        report.failed[0].error,
        Some(VolumeRenameError::DatabaseFailed)
    );
    assert!(old.is_dir());
    assert!(!series.join("New").exists());
}

#[test]
fn apply_runs_on_scan_worker() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let old = series.join("old");
    write_comic_info(&old, "New");
    fs::write(old.join("001.webp"), b"1").unwrap();
    let service = LibraryService::new(conn);
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = changes.clone();
    service.set_on_change(move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });

    service
        .add_watched_folder(dir.path().to_path_buf())
        .unwrap();
    assert!(
        service
            .snapshot()
            .unwrap()
            .comics
            .iter()
            .any(|comic| comic.folder_path.ends_with("/old"))
    );

    let report = service
        .rename_volumes(series.to_string_lossy().into_owned())
        .unwrap();
    assert_eq!(report.renamed.len(), 1);
    service.refresh_all().unwrap();
    let snapshot = service.snapshot().unwrap();
    assert!(
        snapshot
            .comics
            .iter()
            .any(|comic| comic.folder_path.ends_with("/New") && !comic.is_missing)
    );
    assert!(
        !snapshot
            .comics
            .iter()
            .any(|comic| comic.folder_path.ends_with("/old"))
    );
    assert!(changes.load(Ordering::SeqCst) > 0);
}

#[test]
fn applies_case_only_and_unchanged_names() {
    let (dir, mut conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_full_volume(&conn, &series, "vol 1", "Vol 1", 0);
    add_full_volume(&conn, &series, "Same", "Same", 1);

    let report = apply_volume_renames(&mut conn, &series.to_string_lossy()).unwrap();
    assert_eq!(report.renamed.len(), 1);
    assert_eq!(report.unchanged.len(), 1);
    assert_eq!(report.unchanged[0].current_name, "Same");
    let names: Vec<String> = fs::read_dir(&series)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(names.iter().any(|name| name == "Vol 1"), "{names:?}");
    let folder: String = conn
        .query_row(
            "SELECT folder_path FROM comics WHERE title = 'Vol 1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(folder.ends_with("/Vol 1"), "{folder}");
}

#[test]
fn rejects_series_root_and_nested_ancestors() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    write_comic_info(&series, "Root Title");
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?1, 'Series', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        params![series.to_string_lossy()],
    )
    .unwrap();
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::InvalidName));

    let (dir, conn) = database();
    let series = dir.path().join("Series");
    let parent = series.join("Parent");
    write_comic_info(&parent, "Parent Title");
    write_comic_info(&parent.join("Child"), "Child Title");
    fs::write(parent.join("Child").join("001.webp"), b"x").unwrap();
    for (folder, name) in [(&parent, "Parent"), (&parent.join("Child"), "Child")] {
        conn.execute(
            "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                                last_page_index, progress, is_finished, added_at, sort_order, is_missing)
             VALUES (?1, ?2, ?3, '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
            params![folder.to_string_lossy(), series.to_string_lossy(), name],
        )
        .unwrap();
    }
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::InvalidName));
}

#[test]
fn broken_symlink_target_is_target_exists() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_volume(&conn, &series, "old", 0, Some("Target"));
    std::os::unix::fs::symlink(series.join("missing"), series.join("Target")).unwrap();
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::TargetExists));
}

#[test]
fn missing_directory_reports_rename_failed() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    let missing = series.join("gone");
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'gone', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        params![missing.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::RenameFailed));
}

#[test]
fn db_only_target_collision_is_target_exists() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_volume(&conn, &series, "old", 0, Some("Taken"));
    let ghost = series.join("Taken");
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'ghost', '', 'images', 1, 0, 0, 0, '2026-01-01', 1, 1)",
        params![ghost.to_string_lossy(), series.to_string_lossy()],
    )
    .unwrap();
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].error, Some(VolumeRenameError::TargetExists));
}

#[test]
fn unchanged_wins_over_duplicate() {
    let (dir, conn) = database();
    let series = dir.path().join("Series");
    fs::create_dir_all(&series).unwrap();
    add_volume(&conn, &series, "Book", 0, Some("Book"));
    add_volume(&conn, &series, "old", 1, Some("book"));
    let rows = preview(&conn, &series);
    assert_eq!(rows[0].status, VolumeRenameStatus::Unchanged);
    assert!(matches!(
        rows[1].error,
        Some(VolumeRenameError::TargetExists | VolumeRenameError::DuplicateTarget)
    ));
}
