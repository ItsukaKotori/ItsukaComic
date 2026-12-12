//! 黄金对照:同一份 v7 夹具经 `open_library`(v7→v8)后取快照,JSON 必须与
//! Electron `LibraryStore.getSnapshot()` 生成的 `tests/golden/library-snapshot.json`
//! 完全一致(结构相等,键序无关)。

mod common;

use itsuka_comic_lib::library::{get_snapshot, open_library};
use serde_json::Value;
use tempfile::TempDir;

const FIXTURE: &str = include_str!("../../tests/fixtures/library-v7.sql");
const GOLDEN: &str = include_str!("../../tests/golden/library-snapshot.json");

#[test]
fn snapshot_matches_the_electron_golden() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(FIXTURE).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 7);
    }

    let conn = open_library(&path, &common::legacy_json_path(root.path())).unwrap();
    let snapshot = get_snapshot(&conn).unwrap();

    let actual = serde_json::to_value(&snapshot).unwrap();
    let expected: Value = serde_json::from_str(GOLDEN).unwrap();
    assert_eq!(actual, expected);

    // 黄金文件本身也覆盖这些顺序;这里把关键顺序再点一遍,失败时定位更快。
    assert_eq!(
        snapshot.watched_folders,
        ["/fixtures/系列A", "/fixtures/单卷系列"]
    );
    let series = &snapshot.series;
    assert_eq!(series.len(), 2);
    assert_eq!(series[0].meta.title, "系列A");
    assert_eq!(series[0].meta.tags, ["奇幻"]);
    assert_eq!(
        series[0]
            .volumes
            .iter()
            .map(|volume| volume.title.as_str())
            .collect::<Vec<_>>(),
        ["第1卷", "第2卷", "第10卷"]
    );
    assert_eq!(series[1].meta.tags, ["冒险"]);
    assert_eq!(series[1].meta.year, Some(2021));
}

#[test]
fn empty_database_returns_empty_snapshot() {
    let root = TempDir::new().unwrap();
    let conn = open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .unwrap();
    let snapshot = get_snapshot(&conn).unwrap();

    let actual = serde_json::to_value(&snapshot).unwrap();
    let expected = serde_json::json!({
        "watchedFolders": [],
        "comics": [],
        "series": [],
    });
    assert_eq!(actual, expected);
}
