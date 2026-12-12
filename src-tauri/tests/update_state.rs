use std::path::Path;

use tempfile::TempDir;

use itsuka_comic_lib::update::state::{CachedUpdate, UpdateStateStore};
use itsuka_comic_lib::update::version::{
    MAX_RELEASE_NOTES_LENGTH, compare_versions, is_https_url, is_newer_version, is_repo_asset_url,
    parse_checksum, parse_version,
};

fn repo_zip() -> &'static str {
    "https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.7.0/ItsukaComic-mac-arm64.dmg"
}

fn cached(zip_url: &str) -> CachedUpdate {
    CachedUpdate {
        version: "0.7.0".to_string(),
        tag: "v0.7.0".to_string(),
        name: "0.7.0".to_string(),
        release_url: "https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.7.0"
            .to_string(),
        published_at: "2026-12-12T00:00:00.000Z".to_string(),
        asset_name: "ItsukaComic-mac-arm64.dmg".to_string(),
        checksum_name: "ItsukaComic-mac-arm64.dmg.sha256".to_string(),
        notes: "notes".to_string(),
        zip_url: zip_url.to_string(),
        sha256_url: "https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.7.0/ItsukaComic-mac-arm64.dmg.sha256".to_string(),
    }
}

fn open_store(root: &Path) -> UpdateStateStore {
    UpdateStateStore::new(root.join("update-state.json"))
}

#[test]
fn parses_and_compares_versions() {
    assert_eq!(parse_version("v0.6.0"), Some([0, 6, 0]));
    assert_eq!(parse_version("1.2.3-beta+build.7"), Some([1, 2, 3]));
    assert_eq!(parse_version("0.6"), None);
    assert_eq!(parse_version("v1.2.3.4"), None);
    assert_eq!(compare_versions("0.5.1", "0.6.0"), -1);
    assert_eq!(compare_versions("1.0.0", "1.0.0"), 0);
    assert_eq!(compare_versions("1.2.3", "1.2.3-rc"), 0);
    assert_eq!(compare_versions("nope", "1.2.3"), 0);
    assert!(is_newer_version("0.6.0", "0.6.1"));
    assert!(!is_newer_version("0.6.0", "0.6.0"));
    assert!(!is_newer_version("nope", "0.6.0"));
}

#[test]
fn parses_checksum_and_https_urls() {
    assert_eq!(
        parse_checksum("abc 0123456789abcdef0123456789ABCDEF0123456789abcdef0123456789abcdef done"),
        Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".to_string())
    );
    assert_eq!(parse_checksum("sha256: nope"), None);
    assert_eq!(parse_checksum("0123456789abcdef"), None);
    assert!(is_https_url(
        "https://github.com/ItsukaKotori/ItsukaComic/releases/latest"
    ));
    assert!(!is_https_url("http://github.com/x"));
    assert!(!is_https_url("file:///tmp/a.dmg"));
    assert!(!is_https_url("not a url"));
    assert!(!is_https_url("https://"));
    assert!(is_repo_asset_url(
        "https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.7.0/ItsukaComic-mac-arm64.dmg"
    ));
    assert!(!is_repo_asset_url(
        "https://github.com/ItsukaKotori/ItsukaComic/../../attacker/repo/x"
    ));
    assert!(!is_repo_asset_url(
        "https://api.github.com/ItsukaKotori/ItsukaComic/x"
    ));
    assert!(!is_repo_asset_url(
        "https://github.com:444/ItsukaKotori/ItsukaComic/x"
    ));
    assert!(!is_repo_asset_url(
        "https://user@github.com/ItsukaKotori/ItsukaComic/x"
    ));
}

#[test]
fn state_round_trips_camel_case_json() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("update-state.json");
    {
        let store = UpdateStateStore::new(path.clone());
        assert_eq!(store.get().version, 1);
        assert!(store.get().auto_check);
        store.set_auto_check(false);
        store.record_check(
            Some(cached(repo_zip())),
            "2026-12-12T01:02:03.000Z".to_string(),
        );
    }

    let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(raw["version"], 1);
    assert_eq!(raw["autoCheck"], false);
    assert_eq!(raw["lastCheckAt"], "2026-12-12T01:02:03.000Z");
    assert_eq!(
        raw["latest"]["releaseUrl"],
        "https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.7.0"
    );
    assert_eq!(raw["latest"]["zipUrl"], repo_zip());
    assert_eq!(
        raw["latest"]["sha256Url"],
        "https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.7.0/ItsukaComic-mac-arm64.dmg.sha256"
    );

    let reloaded = UpdateStateStore::new(path);
    let state = reloaded.get();
    assert!(!state.auto_check);
    assert_eq!(
        state.last_check_at.as_deref(),
        Some("2026-12-12T01:02:03.000Z")
    );
    assert_eq!(state.latest.unwrap().tag, "v0.7.0");
}

#[test]
fn state_rejects_bad_shape_and_renames_corrupt() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("update-state.json");
    std::fs::write(&path, br#"{"version":2,"autoCheck":false}"#).unwrap();
    let store = UpdateStateStore::new(path.clone());
    let state = store.get();
    assert_eq!(state.version, 1);
    assert!(state.auto_check, "a rejected file resets to defaults");
    assert!(state.latest.is_none());

    let names: Vec<String> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(
        names
            .iter()
            .any(|name| name.starts_with("update-state.json.corrupt-")),
        "renamed files: {names:?}"
    );

    std::fs::write(&path, b"{not json").unwrap();
    let store = open_store(dir.path());
    assert!(store.get().auto_check);
}

#[test]
fn state_clamps_notes_and_ignores_unsafe_urls() {
    let dir = TempDir::new().unwrap();
    let store = open_store(dir.path());
    let mut unsafe_release = cached("http://github.com/ItsukaKotori/ItsukaComic/x.dmg");
    unsafe_release.notes = "x".repeat(MAX_RELEASE_NOTES_LENGTH + 50);
    store.record_check(Some(unsafe_release), "2026-12-12T00:00:00.000Z".to_string());
    let reloaded = open_store(dir.path());
    assert!(
        reloaded.get().latest.is_none(),
        "http download URL is rejected"
    );

    let mut long_notes = cached(repo_zip());
    long_notes.notes = "y".repeat(MAX_RELEASE_NOTES_LENGTH + 50);
    store.record_check(Some(long_notes), "2026-12-12T00:00:00.000Z".to_string());
    let latest = open_store(dir.path()).get().latest.unwrap();
    assert_eq!(latest.notes.chars().count(), MAX_RELEASE_NOTES_LENGTH);
}

#[test]
fn state_rejects_release_urls_outside_the_repo() {
    let dir = TempDir::new().unwrap();
    let store = open_store(dir.path());
    let mut outside = cached("https://evil.example/ItsukaComic-mac-arm64.dmg");
    outside.release_url = "https://evil.example/ItsukaComic".to_string();
    store.record_check(Some(outside), "2026-12-12T00:00:00.000Z".to_string());
    assert!(open_store(dir.path()).get().latest.is_none());
}

#[test]
fn concurrent_flushes_keep_a_valid_file() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("update-state.json");
    let store = std::sync::Arc::new(UpdateStateStore::new(path.clone()));
    let mut handles = Vec::new();
    for index in 0..8 {
        let store = store.clone();
        handles.push(std::thread::spawn(move || {
            store.set_auto_check(index % 2 == 0);
            store.record_check(None, format!("2026-12-12T00:00:0{index}.000Z"));
            store.flush();
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    let raw = std::fs::read(&path).unwrap();
    let parsed: serde_json::Value = serde_json::from_slice(&raw).unwrap();
    assert_eq!(parsed["version"], 1);
    assert!(parsed.get("lastCheckAt").is_some());
}
