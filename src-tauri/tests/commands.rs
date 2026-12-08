//! Tauri 命令背后的纯函数:不启动 Tauri 运行时也能测。

mod common;

use itsuka_comic_lib::commands::{library_snapshot, read_setting, write_setting};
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
