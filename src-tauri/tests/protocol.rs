mod common;

use std::path::Path;

use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::protocol::{ComicRequest, content_type, is_registered, parse_comic_request};
use itsuka_comic_lib::state::AppState;

fn state() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).unwrap();
    conn.execute(
        "INSERT INTO series(series_path,title,author,author_auto,tags_manual,series_id,last_seen_at)
         VALUES ('/lib/S','S','','',0,'s','x')",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path,series_path,title,author,kind,cover_path,page_count,added_at)
         VALUES ('/lib/S/Vol','/lib/S','Vol','','images','/lib/S/Vol/p0.webp',2,'x')",
        [],
    ).unwrap();
    for index in 0..2 {
        conn.execute(
            "INSERT INTO comic_pages(folder_path,page_index,path) VALUES ('/lib/S/Vol',?1,?2)",
            rusqlite::params![index, format!("/lib/S/Vol/p{index}.webp")],
        )
        .unwrap();
    }
    let cache = dir.path().join("cache");
    (dir, AppState::with_cache(conn, cache))
}

#[test]
fn parses_file_and_doc_urls() {
    let file = parse_comic_request("comic://localhost/f/%2Flib%2Fpage.webp?tile=2").unwrap();
    assert_eq!(
        file,
        ComicRequest::File {
            path: "/lib/page.webp".into(),
            tile: Some(2),
            width: None
        }
    );
    let asset = parse_comic_request("comic://localhost/d/pdf%3A%2Fa.pdf%230?w=480").unwrap();
    assert_eq!(
        asset,
        ComicRequest::Asset {
            page_ref: "pdf:/a.pdf#0".into(),
            tile: None,
            width: Some(480)
        }
    );
}

#[test]
fn rejects_unknown_scheme_or_host() {
    assert!(parse_comic_request("file:///etc/passwd").is_err());
    assert!(parse_comic_request("comic://evil/f/x").is_err());
    assert!(parse_comic_request("comic://localhost/x/y").is_err());
}

#[test]
fn protocol_rejects_unregistered_paths() {
    let (_dir, state) = state();
    assert!(is_registered(&state, Path::new("/lib/S/Vol/p0.webp")));
    assert!(!is_registered(&state, Path::new("/etc/passwd")));
    assert!(!is_registered(&state, Path::new("/lib/S/Vol/missing.webp")));
}

#[test]
fn serves_registered_cover_path() {
    let (_dir, state) = state();
    assert!(is_registered(&state, Path::new("/lib/S/Vol/p0.webp")));
}

#[test]
fn cache_headers_and_content_types() {
    assert_eq!(content_type(Path::new("a.webp")), "image/webp");
    assert_eq!(content_type(Path::new("a.PNG")), "image/png");
    assert_eq!(content_type(Path::new("a.jpg")), "image/jpeg");
    assert_eq!(content_type(Path::new("a.pdf")), "application/pdf");
}

#[test]
fn rejects_malformed_queries_and_encoding() {
    for url in [
        "comic://f/%2Fa.webp?tile=-1",
        "comic://f/%2Fa.webp?tile=abc",
        "comic://f/%2Fa.webp?tile=1.5",
        "comic://f/%2Fa.webp?w=0",
        "comic://f/%2Fa.webp?w=5000",
        "comic://f/%zz",
        "comic://f/%2Fa.webp#frag",
        "comic://f/relative.webp",
        "comic://localhost/d/not-a-ref",
    ] {
        assert!(parse_comic_request(url).is_err(), "{url}");
    }
}

#[test]
fn accepts_legacy_and_localhost_hosts() {
    let legacy = parse_comic_request("comic://f/%2Fa.webp").unwrap();
    let canonical = parse_comic_request("comic://localhost/f/%2Fa.webp").unwrap();
    assert_eq!(legacy, canonical);
}
