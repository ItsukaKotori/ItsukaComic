//! `settings` 表:读写、删除、键校验。

mod common;

use itsuka_comic_lib::library::{
    SettingsError, get_setting, open_library, set_setting, validate_key,
};
use rusqlite::Connection;
use tempfile::TempDir;

/// 打开一个全新的 v8 书库。
fn open(root: &TempDir) -> Connection {
    open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .expect("open the library")
}

fn invalid_key(error: SettingsError) -> bool {
    matches!(error, SettingsError::InvalidKey(_))
}

#[test]
fn round_trips_a_value() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    assert_eq!(get_setting(&conn, "ui.theme").unwrap(), None);
    set_setting(&conn, "ui.theme", Some("night")).unwrap();
    assert_eq!(
        get_setting(&conn, "ui.theme").unwrap().as_deref(),
        Some("night")
    );

    set_setting(&conn, "ui.theme", Some("sepia")).unwrap();
    assert_eq!(
        get_setting(&conn, "ui.theme").unwrap().as_deref(),
        Some("sepia"),
        "the upsert replaces the previous value"
    );
}

#[test]
fn deleting_a_missing_key_is_ok() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    // 删除不存在的键不是错误,也不会凭空插入一行
    set_setting(&conn, "missing.key", None).unwrap();
    assert_eq!(get_setting(&conn, "missing.key").unwrap(), None);

    set_setting(&conn, "ui.theme", Some("night")).unwrap();
    set_setting(&conn, "ui.theme", None).unwrap();
    assert_eq!(get_setting(&conn, "ui.theme").unwrap(), None);

    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn rejects_empty_key() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    assert!(invalid_key(validate_key("").unwrap_err()));
    assert!(invalid_key(get_setting(&conn, "").unwrap_err()));
    assert!(invalid_key(set_setting(&conn, "", Some("x")).unwrap_err()));

    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn rejects_overlong_key() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    // 4096 字节是上限,4097 字节越界
    let longest = "k".repeat(4096);
    validate_key(&longest).unwrap();
    set_setting(&conn, &longest, Some("ok")).unwrap();
    assert_eq!(get_setting(&conn, &longest).unwrap().as_deref(), Some("ok"));

    let too_long = "k".repeat(4097);
    assert!(invalid_key(validate_key(&too_long).unwrap_err()));
    assert!(invalid_key(
        set_setting(&conn, &too_long, Some("x")).unwrap_err()
    ));
    assert!(invalid_key(get_setting(&conn, &too_long).unwrap_err()));
}

#[test]
fn rejects_control_characters() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    for key in ["a\nb", "a\tb", "a\u{0}b", "a\u{7f}b", "a\u{85}b"] {
        assert!(
            invalid_key(validate_key(key).unwrap_err()),
            "validate_key({key:?}) should be invalid"
        );
        assert!(
            invalid_key(set_setting(&conn, key, Some("x")).unwrap_err()),
            "set_setting({key:?}) should be invalid"
        );
    }

    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn reads_back_the_exact_value() {
    let root = TempDir::new().unwrap();
    let conn = open(&root);

    let value = "中文\r\n第二行\t制表符 ' \" \\ 尾随空格  ";
    set_setting(&conn, "imported.json", Some(value)).unwrap();
    assert_eq!(
        get_setting(&conn, "imported.json").unwrap().as_deref(),
        Some(value)
    );

    // 空字符串与 NULL 是不一样的两件事:空串要原样读回
    set_setting(&conn, "empty", Some("")).unwrap();
    assert_eq!(get_setting(&conn, "empty").unwrap().as_deref(), Some(""));
}
