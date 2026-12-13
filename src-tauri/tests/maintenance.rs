mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::backup::{create_backup, library_path, list_backups};
use itsuka_comic_lib::commands::maintenance::restore_backup_for;
use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::library_service::LibraryService;
use itsuka_comic_lib::state::AppState;

fn data_dir() -> (TempDir, PathBuf, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().to_path_buf();
    let conn = open_library(&library_path(&data), &data.join("library.json")).unwrap();
    (dir, data, conn)
}

fn add_series(conn: &Connection, path: &str) {
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual)
         VALUES (?1, 'S', '', '', 0)",
        [path],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'v1', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
        params![format!("{path}/v1"), path],
    )
    .unwrap();
}

fn series_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT count(*) FROM series", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn restore_job_swaps_library_and_emits_snapshot() {
    let (_dir, data, conn) = data_dir();
    add_series(&conn, "/lib/A");
    let preferences = BTreeMap::from([("itsuka.library-view".to_string(), "flat".to_string())]);
    let backup = create_backup(&data, "0.7.0", &preferences).unwrap();
    add_series(&conn, "/lib/B");
    assert_eq!(series_count(&conn), 2);

    let service = LibraryService::new(conn);
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = changes.clone();
    service.set_on_change(move |_| {
        seen.fetch_add(1, Ordering::SeqCst);
    });

    let result = service
        .restore_backup(
            data.clone(),
            backup.path.clone(),
            preferences.clone(),
            "0.7.0".to_string(),
        )
        .unwrap();

    assert_eq!(result.backup.path, backup.path);
    assert_eq!(
        result
            .preferences
            .get("itsuka.library-view")
            .map(String::as_str),
        Some("flat")
    );
    let safety = result.safety_backup.expect("safety backup entry");
    assert!(safety.is_pre_restore);
    assert!(Path::new(&safety.path).is_file());
    assert_eq!(list_backups(&data).len(), 2);
    assert!(changes.load(Ordering::SeqCst) > 0);

    let snapshot = service.snapshot().unwrap();
    assert_eq!(snapshot.series.len(), 1);
    assert_eq!(snapshot.series[0].meta.series_path, "/lib/A");
}

#[test]
fn restore_job_leaves_library_untouched_when_backup_is_invalid() {
    let (_dir, data, conn) = data_dir();
    add_series(&conn, "/lib/A");
    let broken = data.join("broken.zip");
    fs::write(&broken, b"not a zip").unwrap();

    let service = LibraryService::new(conn);
    let error = service
        .restore_backup(
            data.clone(),
            broken.to_string_lossy().into_owned(),
            BTreeMap::new(),
            "0.7.0".to_string(),
        )
        .unwrap_err();
    assert!(!error.is_empty());

    let snapshot = service.snapshot().unwrap();
    assert_eq!(snapshot.series.len(), 1);
    assert!(
        list_backups(&data).is_empty(),
        "no safety backup on failure"
    );
}

#[test]
fn restore_result_reads_cache_limit_from_restored_library() {
    let (_dir, data, conn) = data_dir();
    add_series(&conn, "/lib/A");
    library_settings(&conn, 0);
    let backup = create_backup(&data, "0.7.0", &BTreeMap::new()).unwrap();
    library_settings(&conn, 1024 * 1024 * 1024);

    let service = LibraryService::new(conn);
    let result = service
        .restore_backup(
            data.clone(),
            backup.path,
            BTreeMap::new(),
            "0.7.0".to_string(),
        )
        .unwrap();
    assert_eq!(result.cache_limit_bytes, 0);
}

fn library_settings(conn: &Connection, limit: u64) {
    itsuka_comic_lib::library::settings::set_setting(
        conn,
        itsuka_comic_lib::asset_cache::CACHE_LIMIT_SETTING_KEY,
        Some(&limit.to_string()),
    )
    .unwrap();
}

#[test]
fn restore_migrates_old_schema_backup() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().to_path_buf();
    let path = library_path(&data);
    let v7 = common::build_v7_database(&path);
    add_series(&v7, "/lib/Old");
    drop(v7);

    let backup = create_backup(&data, "0.7.0", &BTreeMap::new()).unwrap();
    let conn = open_library(&path, &data.join("library.json")).unwrap();
    assert_eq!(series_count(&conn), 1, "live library migrated to v8");
    let service = LibraryService::new(conn);

    let result = service
        .restore_backup(
            data.clone(),
            backup.path,
            BTreeMap::new(),
            "0.7.0".to_string(),
        )
        .unwrap();
    assert_eq!(result.backup.schema_version, 7);

    let snapshot = service.snapshot().unwrap();
    assert_eq!(snapshot.series.len(), 1);
    assert_eq!(snapshot.series[0].meta.series_path, "/lib/Old");
}

#[test]
fn restore_backup_for_reloads_recent_archives_and_cache_limit() {
    let (_dir, data, conn) = data_dir();
    add_series(&conn, "/lib/A");
    let recent = data.join("recent-archives.json");
    fs::write(
        &recent,
        r#"{"version":1,"entries":[{"path":"/tmp/a.zip","displayName":"a.zip","pageCount":2,"lastPageIndex":1,"lastOpenedAt":"2026-01-01T00:00:00.000Z","size":10,"mtimeMs":1}]}"#,
    )
    .unwrap();
    library_settings(&conn, 1024 * 1024 * 1024);

    let backup = create_backup(&data, "0.7.0", &BTreeMap::new()).unwrap();

    // 备份后改动：清空最近打开、缓存上限设为 0。
    fs::write(&recent, r#"{"version":1,"entries":[]}"#).unwrap();
    library_settings(&conn, 0);

    let state = AppState::with_data_dir(conn, data.clone());
    assert_eq!(state.assets.limit_bytes(), 0);
    assert!(state.recent_archives.list().is_empty());

    let result = restore_backup_for(&state, backup.path, BTreeMap::new()).unwrap();
    assert_eq!(result.cache_limit_bytes, 1024 * 1024 * 1024);
    assert_eq!(state.assets.limit_bytes(), 1024 * 1024 * 1024);
    assert_eq!(state.recent_archives.list().len(), 1);
}
