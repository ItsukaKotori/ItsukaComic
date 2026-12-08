//! 首次启动:本地设置迁移与幂等标记。

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use itsuka_comic_lib::library::{LocalStorageMigration, get_setting, open_library, run_first_run};
use rusqlite::Connection;
use tempfile::TempDir;

const MARKER: &str = "migration.local-storage";

fn open(root: &TempDir) -> (PathBuf, Connection) {
    let data_dir = root.path().join("data");
    let conn = open_library(
        &common::library_path(&data_dir),
        &common::legacy_json_path(&data_dir),
    )
    .expect("open the library");
    (data_dir, conn)
}

/// Chromium 的 localStorage 库位置。
fn leveldb_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("Local Storage").join("leveldb")
}

/// 目录里的文件名(排序),用来确认迁移没有改动源库。
fn dir_entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// 用 rusty-leveldb 写一个 Electron 风格的 localStorage 库。
fn write_store(data_dir: &Path, entries: &[(Vec<u8>, Vec<u8>)]) {
    let dir = leveldb_dir(data_dir);
    fs::create_dir_all(&dir).unwrap();
    let mut db = rusty_leveldb::DB::open(&dir, rusty_leveldb::Options::default()).unwrap();
    for (key, value) in entries {
        db.put(key, value).unwrap();
    }
    db.flush().unwrap();
}

/// Chromium 的键:`_<origin>\x00\x01<键名>`。
fn chromium_key(name: &str) -> Vec<u8> {
    let mut key = b"_http://localhost\x00\x01".to_vec();
    key.extend_from_slice(name.as_bytes());
    key
}

fn utf16le(value: &str) -> Vec<u8> {
    std::iter::once(0x00u8)
        .chain(value.encode_utf16().flat_map(u16::to_le_bytes))
        .collect()
}

fn imports() -> Vec<(Vec<u8>, Vec<u8>)> {
    vec![
        (chromium_key("itsuka.reading-mode"), b"\x01page".to_vec()),
        (chromium_key("itsuka.library-filters"), b"\x01tags".to_vec()),
        // 未知键:解码时忽略,不写进 settings
        (chromium_key("itsuka.unknown"), b"\x01ignored".to_vec()),
        // UTF-16LE:0x00 前缀 + 小端码元
        (
            chromium_key("itsuka.reader.%2Fcomics%2F%E5%8D%B7.theme"),
            utf16le("night"),
        ),
    ]
}

fn setting_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn first_run_succeeds_without_local_storage() {
    let root = TempDir::new().unwrap();
    let (data_dir, conn) = open(&root);
    assert!(!data_dir.join("Local Storage").exists());

    let report = run_first_run(&conn, &data_dir);
    assert_eq!(
        report.local_storage,
        LocalStorageMigration::Skipped,
        "没有 localStorage 库时标记为跳过"
    );
    assert_eq!(
        get_setting(&conn, MARKER).unwrap().as_deref(),
        Some("skipped")
    );
    assert_eq!(setting_count(&conn), 1, "只写入标记行");

    // 第二次:标记已在,直接 AlreadyDone
    let report = run_first_run(&conn, &data_dir);
    assert_eq!(report.local_storage, LocalStorageMigration::AlreadyDone);
    assert_eq!(
        get_setting(&conn, MARKER).unwrap().as_deref(),
        Some("skipped")
    );
    assert_eq!(setting_count(&conn), 1);
}

#[test]
fn first_run_imports_local_storage() {
    let root = TempDir::new().unwrap();
    let (data_dir, conn) = open(&root);
    write_store(&data_dir, &imports());
    let source_before = dir_entries(&leveldb_dir(&data_dir));

    let report = run_first_run(&conn, &data_dir);
    assert_eq!(report.local_storage, LocalStorageMigration::Done(3));
    assert_eq!(
        dir_entries(&leveldb_dir(&data_dir)),
        source_before,
        "写入设置不会改动 Electron 的源库"
    );

    assert_eq!(
        get_setting(&conn, "itsuka.reading-mode")
            .unwrap()
            .as_deref(),
        Some("page")
    );
    assert_eq!(
        get_setting(&conn, "itsuka.library-filters")
            .unwrap()
            .as_deref(),
        Some("tags")
    );
    assert_eq!(
        get_setting(&conn, "itsuka.reader.%2Fcomics%2F%E5%8D%B7.theme")
            .unwrap()
            .as_deref(),
        Some("night"),
        "UTF-16LE 值按小端解开"
    );
    assert_eq!(get_setting(&conn, "itsuka.unknown").unwrap(), None);
    assert_eq!(get_setting(&conn, MARKER).unwrap().as_deref(), Some("done"));
}

#[test]
fn first_run_is_idempotent() {
    let root = TempDir::new().unwrap();
    let (data_dir, conn) = open(&root);
    write_store(&data_dir, &imports());

    let first = run_first_run(&conn, &data_dir);
    assert_eq!(first.local_storage, LocalStorageMigration::Done(3));
    let rows = setting_count(&conn);

    let second = run_first_run(&conn, &data_dir);
    assert_eq!(second.local_storage, LocalStorageMigration::AlreadyDone);
    assert_eq!(get_setting(&conn, MARKER).unwrap().as_deref(), Some("done"));
    assert_eq!(setting_count(&conn), rows, "第二次运行不新增行");
    assert_eq!(
        get_setting(&conn, "itsuka.reading-mode")
            .unwrap()
            .as_deref(),
        Some("page")
    );
}

/// 源库在但读不了(被占用/损坏):这次跳过,但不写标记,下次启动重试。
#[test]
fn present_but_unreadable_store_is_retried() {
    let root = TempDir::new().unwrap();
    let (data_dir, conn) = open(&root);
    let dir = leveldb_dir(&data_dir);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("CURRENT"), b"MANIFEST-000001\n").unwrap();

    let report = run_first_run(&conn, &data_dir);
    assert_eq!(report.local_storage, LocalStorageMigration::Skipped);
    assert_eq!(
        get_setting(&conn, MARKER).unwrap(),
        None,
        "暂时失败不写标记"
    );
    assert_eq!(setting_count(&conn), 0, "只跳过,没写任何设置");
    assert_eq!(
        dir_entries(&dir),
        ["CURRENT"],
        "源目录只读不写:副本在临时目录里打开"
    );

    // 第二次仍然会尝试,标记依旧没写
    let again = run_first_run(&conn, &data_dir);
    assert_eq!(again.local_storage, LocalStorageMigration::Skipped);
    assert_eq!(get_setting(&conn, MARKER).unwrap(), None);
    assert_eq!(setting_count(&conn), 0);
}
