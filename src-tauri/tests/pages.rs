use std::path::{Path, PathBuf};

use itsuka_comic_lib::commands::pages::{page_size_for, read_epub_for};
use itsuka_comic_lib::state::AppState;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A")
        .join(name)
}

fn state(dir: &tempfile::TempDir) -> AppState {
    let path = dir.path().join("library.sqlite");
    let state = AppState::with_cache(
        itsuka_comic_lib::library::open_library(&path, &dir.path().join("library.json")).unwrap(),
        dir.path().join("cache"),
    );
    let conn = state.library.lock();
    conn.execute(
        "INSERT INTO series(series_path,title,author,author_auto,tags_manual,series_id,last_seen_at)
         VALUES ('/lib/S','S','','',0,'s','x')",
        [],
    )
    .unwrap();
    let pdf = fixture("第2卷.pdf");
    let epub = fixture("第3卷.epub");
    let pdf_ref = format!(
        "pdf:{}#0",
        percent_encoding::utf8_percent_encode(
            pdf.to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    conn.execute(
        "INSERT INTO comics(folder_path,series_path,title,author,kind,cover_path,page_count,added_at)
         VALUES (?1,'/lib/S','PDF','','pdf',?2,2,'x')",
        rusqlite::params![pdf.to_str().unwrap(), pdf_ref],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comic_pages(folder_path,page_index,path) VALUES (?1,0,?2)",
        rusqlite::params![pdf.to_str().unwrap(), pdf_ref],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics(folder_path,series_path,title,author,kind,cover_path,page_count,added_at)
         VALUES (?1,'/lib/S','EPUB','','epub',?2,2,'x')",
        rusqlite::params![epub.to_str().unwrap(), format!("epubcover:{}", percent_encoding::utf8_percent_encode(epub.to_str().unwrap(), percent_encoding::NON_ALPHANUMERIC))],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comic_pages(folder_path,page_index,path) VALUES (?1,0,?2)",
        rusqlite::params![
            epub.to_str().unwrap(),
            format!(
                "epub:{}#0",
                percent_encoding::utf8_percent_encode(
                    epub.to_str().unwrap(),
                    percent_encoding::NON_ALPHANUMERIC
                )
            )
        ],
    )
    .unwrap();
    drop(conn);
    state
}

#[test]
fn read_epub_returns_bytes_for_registered_epub() {
    let dir = tempfile::tempdir().unwrap();
    let state = state(&dir);
    let bytes = read_epub_for(&state, fixture("第3卷.epub").to_str().unwrap()).unwrap();
    assert!(!bytes.is_empty());
    assert!(read_epub_for(&state, fixture("第2卷.pdf").to_str().unwrap()).is_none());
}

#[test]
fn page_size_covers_documents() {
    let dir = tempfile::tempdir().unwrap();
    let state = state(&dir);
    let pdf_ref = format!(
        "pdf:{}#0",
        percent_encoding::utf8_percent_encode(
            fixture("第2卷.pdf").to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    let epub_ref = format!(
        "epub:{}#0",
        percent_encoding::utf8_percent_encode(
            fixture("第3卷.epub").to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    let cover_ref = format!(
        "epubcover:{}",
        percent_encoding::utf8_percent_encode(
            fixture("第3卷.epub").to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC
        )
    );
    assert_eq!(page_size_for(&state, &pdf_ref).unwrap().width, 1600);
    assert!(page_size_for(&state, &epub_ref).is_some());
    assert!(page_size_for(&state, &cover_ref).is_some());
    assert!(page_size_for(&state, "pdf:/unregistered.pdf#0").is_none());
}
