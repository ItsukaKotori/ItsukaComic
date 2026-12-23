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

#[test]
fn enforces_image_limit() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    make_zip(&path, &[("1.jpg", b"a"), ("2.jpg", b"b"), ("3.jpg", b"c")]);
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_images: 2,
        ..ARCHIVE_LIMITS
    };
    assert_eq!(
        open_archive_listing(&path, &limits).unwrap_err(),
        ArchiveFailureReason::TooManyEntries
    );
}

fn patch_member_fields(path: &Path, flags: u16, method: Option<u16>) {
    let mut bytes = std::fs::read(path).unwrap();
    for (signature, flag_offset, method_offset) in [
        (0x0403_4b50u32.to_le_bytes(), 6usize, 8usize),
        (0x0201_4b50u32.to_le_bytes(), 8usize, 10usize),
    ] {
        let mut index = 0;
        while index + 4 <= bytes.len() {
            if bytes[index..index + 4] == signature {
                bytes[index + flag_offset] |= (flags & 0xff) as u8;
                bytes[index + flag_offset + 1] |= (flags >> 8) as u8;
                if let Some(method) = method {
                    let encoded = method.to_le_bytes();
                    bytes[index + method_offset] = encoded[0];
                    bytes[index + method_offset + 1] = encoded[1];
                }
                index += 4;
            } else {
                index += 1;
            }
        }
    }
    std::fs::write(path, bytes).unwrap();
}

#[test]
fn rejects_encrypted_entries() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.cbz");
    let file = std::fs::File::create(&path).unwrap();
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .with_aes_encryption(zip::AesMode::Aes256, "password");
    writer.start_file("1.jpg", options).unwrap();
    writer.write_all(b"secret").unwrap();
    writer.finish().unwrap();

    assert_eq!(
        open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::Encrypted
    );
}

#[test]
fn classifies_unreadable_entries_as_corrupt() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("a.zip");
    make_zip(&path, &[("mimetype", b"text/plain"), ("1.jpg", b"page")]);
    // 未知压缩方法：能打开中央目录，但读取 mimetype 数据时失败。
    patch_member_fields(&path, 0, Some(99));
    assert_eq!(
        open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap_err(),
        ArchiveFailureReason::Corrupt
    );
}

#[test]
fn lists_and_materializes_tar_archive() {
    let dir = TempDir::new().unwrap();
    let source = dir.path().join("src");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("10.jpg"), b"ten").unwrap();
    std::fs::write(source.join("2.jpg"), b"two").unwrap();
    std::fs::write(source.join("notes.txt"), b"skip").unwrap();
    // 带 glob 字符的条目名必须按字面提取，不能匹配到别的条目
    std::fs::write(source.join("a*.jpg"), b"star").unwrap();
    std::fs::write(source.join("abc.jpg"), b"other").unwrap();
    let path = dir.path().join("a.cbt");
    let status = std::process::Command::new("/usr/bin/bsdtar")
        .arg("-cf")
        .arg(&path)
        .arg("-C")
        .arg(&source)
        .args(["10.jpg", "2.jpg", "notes.txt", "a*.jpg", "abc.jpg"])
        .status()
        .unwrap();
    assert!(status.success());
    let listing = open_archive_listing(&path, &ARCHIVE_LIMITS).unwrap();
    assert_eq!(listing.page_count, 4);
    assert_eq!(
        listing
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        vec!["2.jpg", "10.jpg", "a*.jpg", "abc.jpg"]
    );
    let (page, size) =
        materialize_page(&listing, 0, &dir.path().join("temp"), &ARCHIVE_LIMITS).unwrap();
    assert_eq!(std::fs::read(page).unwrap(), b"two");
    assert_eq!(size, 3);
    let star = listing
        .entries
        .iter()
        .position(|entry| entry.name == "a*.jpg")
        .unwrap();
    let (page, size) =
        materialize_page(&listing, star, &dir.path().join("temp3"), &ARCHIVE_LIMITS).unwrap();
    assert_eq!(std::fs::read(page).unwrap(), b"star");
    assert_eq!(size, 4);

    let tight = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_page_bytes: 2,
        ..ARCHIVE_LIMITS
    };
    assert_eq!(
        materialize_page(&listing, 0, &dir.path().join("temp2"), &tight),
        Err(itsuka_comic_lib::archive::package::ArchivePageError::TooLarge)
    );
    assert!(!dir.path().join("temp2").join("page-0.jpg").exists());
}
