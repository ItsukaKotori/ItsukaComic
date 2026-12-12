use std::path::Path;

use tempfile::TempDir;

use itsuka_comic_lib::archive::recent::{
    RecentArchiveOpenInput, RecentArchivesStore,
};

fn input(path: &Path, page_count: usize) -> RecentArchiveOpenInput {
    RecentArchiveOpenInput {
        path: path.to_string_lossy().into_owned(),
        display_name: path.file_name().unwrap().to_string_lossy().into_owned(),
        page_count,
        size: 1024,
        mtime_ms: 1_700_000_000_000,
    }
}

fn open_store(root: &Path) -> RecentArchivesStore {
    RecentArchivesStore::new(root.join("recent-archives.json"))
}

#[test]
fn records_and_orders_newest_first() {
    let dir = TempDir::new().unwrap();
    let first = dir.path().join("a.cbz");
    let second = dir.path().join("b.cbz");
    std::fs::write(&first, b"a").unwrap();
    std::fs::write(&second, b"b").unwrap();

    let store = open_store(dir.path());
    store.record_open(input(&first, 10));
    store.record_open(input(&second, 20));
    let entries = store.list();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].path, second.to_string_lossy());
    assert_eq!(entries[0].page_count, 20);
    assert!(entries[0].last_opened_at.ends_with('Z'));

    // 重新打开旧文件会移到最前，并且保留同尺寸/同 mtime 的进度。
    store.update_progress(&first.to_string_lossy(), 4);
    store.record_open(input(&first, 10));
    let entries = store.list();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].path, first.to_string_lossy());
    assert_eq!(entries[0].last_page_index, 4);
}

#[test]
fn caps_at_twenty() {
    let dir = TempDir::new().unwrap();
    let store = open_store(dir.path());
    for index in 0..25 {
        let path = dir.path().join(format!("book-{index}.cbz"));
        std::fs::write(&path, b"x").unwrap();
        store.record_open(input(&path, 1));
    }
    let entries = store.list();
    assert_eq!(entries.len(), 20);
    assert_eq!(entries[0].display_name, "book-24.cbz");
    assert_eq!(entries[19].display_name, "book-5.cbz");
}

#[test]
fn progress_update_does_not_duplicate() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    std::fs::write(&archive, b"a").unwrap();
    let store = open_store(dir.path());
    store.record_open(input(&archive, 3));
    store.update_progress(&archive.to_string_lossy(), 99);
    store.update_progress(&archive.to_string_lossy(), 1);
    store.flush();

    let reloaded = open_store(dir.path());
    let entries = reloaded.list();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].last_page_index, 1);

    let raw = std::fs::read(dir.path().join("recent-archives.json")).unwrap();
    let json: serde_json::Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(json["version"], 1);
    assert_eq!(json["entries"].as_array().unwrap().len(), 1);
    assert_eq!(json["entries"][0]["displayName"], "a.cbz");
}

#[test]
fn remove_and_clear() {
    let dir = TempDir::new().unwrap();
    let first = dir.path().join("a.cbz");
    let second = dir.path().join("b.cbz");
    std::fs::write(&first, b"a").unwrap();
    std::fs::write(&second, b"b").unwrap();
    let store = open_store(dir.path());
    store.record_open(input(&first, 1));
    store.record_open(input(&second, 1));
    store.remove(&first.to_string_lossy());
    assert_eq!(store.list().len(), 1);

    store.clear();
    assert!(store.list().is_empty());
    let raw = std::fs::read(dir.path().join("recent-archives.json")).unwrap();
    let json: serde_json::Value = serde_json::from_slice(&raw).unwrap();
    assert!(json["entries"].as_array().unwrap().is_empty());
}

#[test]
fn recent_archives_cap_and_missing() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    std::fs::write(&archive, b"a").unwrap();
    let store = RecentArchivesStore::with_max_entries(dir.path().join("recent.json"), 1);
    store.record_open(input(&archive, 1));
    std::fs::write(dir.path().join("b.cbz"), b"b").unwrap();
    store.record_open(input(&dir.path().join("b.cbz"), 1));
    let entries = store.list();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].missing);

    std::fs::remove_file(&dir.path().join("b.cbz")).unwrap();
    let entries = store.list();
    assert!(entries[0].missing);
}

#[test]
fn reads_existing_electron_json() {
    let dir = TempDir::new().unwrap();
    let existing = dir.path().join("old.cbz");
    std::fs::write(&existing, b"a").unwrap();
    let payload = format!(
        r#"{{"version":1,"entries":[
            {{"path":{},"displayName":"old.cbz","pageCount":30,"lastPageIndex":99,"lastOpenedAt":"2026-01-01T00:00:00.000Z","size":10,"mtimeMs":20}},
            {{"path":{},"displayName":"gone.cbz","pageCount":5,"lastPageIndex":-3,"lastOpenedAt":"2026-02-01T00:00:00.000Z","size":10,"mtimeMs":20}},
            {{"path":"","displayName":"bad","pageCount":1,"lastPageIndex":0,"lastOpenedAt":"2026-03-01T00:00:00.000Z","size":1,"mtimeMs":1}},
            {{"path":{},"displayName":"dup.cbz","pageCount":9,"lastPageIndex":2,"lastOpenedAt":"2025-01-01T00:00:00.000Z","size":1,"mtimeMs":1}}
        ]}}"#,
        serde_json::to_string(&existing.to_string_lossy()).unwrap(),
        serde_json::to_string(&dir.path().join("gone.cbz").to_string_lossy()).unwrap(),
        serde_json::to_string(&existing.to_string_lossy()).unwrap(),
    );
    std::fs::write(dir.path().join("recent-archives.json"), payload).unwrap();

    let store = open_store(dir.path());
    let entries = store.list();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].display_name, "gone.cbz");
    assert!(entries[0].missing);
    assert_eq!(entries[0].last_page_index, 0);
    assert_eq!(entries[1].display_name, "old.cbz");
    assert!(!entries[1].missing);
    assert_eq!(entries[1].last_page_index, 29);
}

#[test]
fn renames_a_corrupt_file_and_starts_empty() {
    let dir = TempDir::new().unwrap();
    std::fs::write(dir.path().join("recent-archives.json"), b"{not json").unwrap();
    let store = open_store(dir.path());
    assert!(store.list().is_empty());
    store.flush();
    let names: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(names.iter().any(|name| name.contains(".corrupt-")));
}
