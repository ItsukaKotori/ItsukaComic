//! Tauri 命令背后的纯函数:不启动 Tauri 运行时也能测。

mod common;

use itsuka_comic_lib::commands::comic_info::{
    import_comic_info_for, preview_comic_info_import_for, read_import_file_for,
};
use itsuka_comic_lib::commands::{library_snapshot, read_setting, write_setting};
use itsuka_comic_lib::library::comic_info_import::{
    ComicInfoImportResultStatus, ComicInfoImportStatus,
};
use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::state::AppState;
use tempfile::TempDir;

/// 打开一个全新的 v8 书库,并放进 `AppState`。
fn state(root: &TempDir) -> AppState {
    let conn = open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .expect("open the library");
    AppState::new(conn)
}

#[test]
fn get_library_returns_the_snapshot() {
    let root = TempDir::new().unwrap();
    let conn = open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .expect("open the library");
    conn.execute("INSERT INTO watched_folders(path) VALUES (?1)", ["/comics"])
        .unwrap();
    drop(conn);

    // 重新打开,确认命令读的是库里的数据,而不是构造函数里的某种缓存
    let conn = open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .expect("reopen the library");
    let state = AppState::new(conn);

    let snapshot = library_snapshot(&state).expect("read the snapshot");
    assert_eq!(snapshot.watched_folders, ["/comics"]);
    assert!(snapshot.comics.is_empty());
    assert!(snapshot.series.is_empty());
}

#[test]
fn set_then_get_setting_round_trips() {
    let root = TempDir::new().unwrap();
    let state = state(&root);

    assert_eq!(read_setting(&state, "ui.theme").unwrap(), None);
    write_setting(&state, "ui.theme", Some("night")).unwrap();
    assert_eq!(
        read_setting(&state, "ui.theme").unwrap().as_deref(),
        Some("night")
    );

    // None 删除,之后读回 None
    write_setting(&state, "ui.theme", None).unwrap();
    assert_eq!(read_setting(&state, "ui.theme").unwrap(), None);
}

#[test]
fn invalid_setting_key_is_an_error_string() {
    let root = TempDir::new().unwrap();
    let state = state(&root);

    let error = read_setting(&state, "").unwrap_err();
    assert!(
        error.contains("invalid setting key"),
        "unexpected error: {error}"
    );

    let error = write_setting(&state, "a\nb", Some("x")).unwrap_err();
    assert!(
        error.contains("invalid setting key"),
        "unexpected error: {error}"
    );
}

#[test]
fn comic_info_import_commands_preview_pick_and_import() {
    let root = TempDir::new().unwrap();
    let state = state(&root);
    let series = root.path().join("library/Series");
    let folder = series.join("Vol 1");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("001.webp"), b"1").unwrap();
    let folder_str = folder.to_string_lossy().into_owned();
    {
        let conn = state.lock();
        conn.execute(
            "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                                last_page_index, progress, is_finished, added_at, sort_order, is_missing)
             VALUES (?1, ?2, 'Vol 1', '', 'images', 1, 0, 0, 0, '2026-01-01', 0, 0)",
            rusqlite::params![folder_str, series.to_string_lossy()],
        )
        .unwrap();
    }

    let xml = "<ComicInfo><Title>新</Title><Number>2.5</Number></ComicInfo>";
    let preview = preview_comic_info_import_for(&state, &folder_str, xml).unwrap();
    assert_eq!(preview.status, ComicInfoImportStatus::Create);
    assert_eq!(preview.incoming.as_ref().unwrap().number, "2.5");

    let selected = root.path().join("input.xml");
    std::fs::write(&selected, format!("\u{FEFF}{xml}")).unwrap();
    let file = read_import_file_for(&state, &folder_str, &selected).unwrap();
    assert_eq!(file.file_name, "input.xml");
    assert_eq!(file.xml.as_deref(), Some(xml));
    assert_eq!(file.preview.unwrap().status, ComicInfoImportStatus::Create);

    let report = import_comic_info_for(&state, &folder_str, xml).unwrap();
    assert_eq!(report.status, ComicInfoImportResultStatus::Created);
    assert!(folder.join("ComicInfo.xml").exists());

    let bad = preview_comic_info_import_for(&state, "/missing", xml).unwrap();
    assert_eq!(bad.status, ComicInfoImportStatus::Error);
    assert_eq!(
        bad.error,
        Some(itsuka_comic_lib::scanner::comic_info_xml::ComicInfoWriteError::VolumeMissing)
    );
}
