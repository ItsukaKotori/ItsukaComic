use std::io::Write;
use std::path::Path;

use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use itsuka_comic_lib::archive::package::{
    ARCHIVE_LIMITS, ArchiveFailureReason, is_archive_image_path, materialize_page,
    normalize_entry_name, open_archive_listing,
};

fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let file = std::fs::File::create(path).unwrap();
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, data) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn lists_images_in_natural_order() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    make_zip(
        &path,
        &[
            ("10.jpg", b"a"),
            ("2.jpg", b"b"),
            ("1.jpg", b"c"),
            ("readme.txt", b"d"),
        ],
    );
    let listing = open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap();
    assert_eq!(listing.page_count, 3);
    assert_eq!(
        listing
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        vec!["1.jpg", "2.jpg", "10.jpg"]
    );
}

#[test]
fn filters_macos_and_unsupported_entries() {
    assert!(!is_archive_image_path("__MACOSX/a.jpg"));
    assert!(!is_archive_image_path(".hidden/a.jpg"));
    assert!(!is_archive_image_path("a/../b.jpg"));
    assert!(!is_archive_image_path("Thumbs.db"));
    assert!(is_archive_image_path("a\\b.JPG"));
    assert_eq!(normalize_entry_name("./a\\b.jpg"), "a/b.jpg");
}

#[test]
fn classifies_archive_failures() {
    let dir = TempDir::new().unwrap();
    let not_zip = dir.path().join("a.cbr");
    std::fs::write(&not_zip, b"x").unwrap();
    assert_eq!(
        open_archive_listing(&not_zip, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::NotZip
    );

    let empty = dir.path().join("empty.zip");
    make_zip(&empty, &[("readme.txt", b"x")]);
    assert_eq!(
        open_archive_listing(&empty, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::NoImages
    );

    let epub = dir.path().join("book.zip");
    make_zip(&epub, &[("mimetype", b"application/epub+zip")]);
    assert_eq!(
        open_archive_listing(&epub, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::Epub
    );

    let bad = dir.path().join("bad.zip");
    std::fs::write(&bad, b"not a zip").unwrap();
    assert_eq!(
        open_archive_listing(&bad, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::NotZip
    );
}

#[test]
fn materializes_page_and_rejects_oversized_entry() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    make_zip(&path, &[("1.jpg", b"hello")]);
    let listing = open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap();
    let (page, size) =
        materialize_page(&listing, 0, &dir.path().join("temp"), &ARCHIVE_LIMITS).unwrap();
    assert_eq!(std::fs::read(&page).unwrap(), b"hello");
    assert_eq!(size, 5);
    assert!(materialize_page(&listing, 1, &dir.path().join("temp"), &ARCHIVE_LIMITS).is_err());
}

#[test]
fn enforces_entry_limit() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    let mut entries = Vec::new();
    for index in 0..5 {
        entries.push((format!("{index}.jpg"), b"x".to_vec()));
    }
    let refs: Vec<(&str, &[u8])> = entries
        .iter()
        .map(|(name, data)| (name.as_str(), data.as_slice()))
        .collect();
    make_zip(&path, &refs);
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_entries: 3,
        ..ARCHIVE_LIMITS
    };
    assert_eq!(
        open_archive_listing(&path, &limits).unwrap_err(),
        ArchiveFailureReason::TooManyEntries
    );
}

#[test]
fn keeps_zips_whose_mimetype_is_not_epub() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.zip");
    make_zip(&path, &[("mimetype", b"text/plain"), ("1.jpg", b"x")]);
    let listing = open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap();
    assert_eq!(listing.page_count, 1);
}

#[test]
fn rejects_pages_above_the_declared_size() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    make_zip(&path, &[("1.jpg", b"0123456789")]);
    let listing = open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap();
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_page_bytes: 4,
        ..ARCHIVE_LIMITS
    };
    assert_eq!(
        materialize_page(&listing, 0, &dir.path().join("temp"), &limits),
        Err(itsuka_comic_lib::archive::package::ArchivePageError::TooLarge)
    );
    assert!(!dir.path().join("temp").join("page-0.jpg").exists());
}
