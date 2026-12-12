//! 扫描器图片卷与元数据集成测试。

use std::fs;
use std::path::{Path, PathBuf};

use itsuka_comic_lib::scanner::metadata::{
    normalize_year, parse_folder_year, read_comic_info_metadata,
};
use itsuka_comic_lib::scanner::{
    VolumeMetadata, has_supported_volume_source, is_supported_document_file,
    is_supported_image_file, scan_comic_folder, scan_series_folder, scan_volume_path,
};
use tempfile::TempDir;

fn write_file(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(path, content).expect("write test file");
}

fn make_comic_dir(parent: &Path, name: &str, files: &[&str]) -> PathBuf {
    let dir = parent.join(name);
    fs::create_dir_all(&dir).expect("create comic dir");
    for file in files {
        write_file(&dir.join(file), "x");
    }
    dir
}

#[test]
fn detects_image_folder_volume() {
    let root = TempDir::new().unwrap();
    let parent = root.path().join("系列A");
    let vol = make_comic_dir(&parent, "第1卷", &["10.webp", "2.webp", "1.webp"]);

    let comics = scan_series_folder(&parent);
    assert_eq!(comics.len(), 1);
    let comic = &comics[0];

    assert_eq!(comic.folder_path, vol);
    assert_eq!(comic.series_path, parent);
    assert_eq!(comic.title, "第1卷");
    assert_eq!(comic.kind, "images");
    assert_eq!(comic.page_count, 3);
    assert_eq!(
        comic.image_paths,
        vec![vol.join("1.webp"), vol.join("2.webp"), vol.join("10.webp")]
    );
    assert_eq!(
        comic.cover_path.as_deref(),
        Some(vol.join("1.webp").to_string_lossy().as_ref())
    );
    assert_eq!(comic.epub_mode, None);
    assert_eq!(comic.issue, None);
    assert!(has_supported_volume_source(&vol));
}

#[test]
fn sorts_pages_naturally() {
    let root = TempDir::new().unwrap();
    let dir = make_comic_dir(root.path(), "Comic", &["1.webp", "10.webp", "2.webp"]);

    let comic = scan_comic_folder(&dir).expect("should scan image folder");
    let names: Vec<String> = comic
        .image_paths
        .iter()
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();

    assert_eq!(names, vec!["1.webp", "2.webp", "10.webp"]);
    assert_eq!(
        comic.cover_path.as_deref(),
        Some(dir.join("1.webp").to_string_lossy().as_ref())
    );
}

#[test]
fn single_volume_under_watched_root_keeps_own_series() {
    let root = TempDir::new().unwrap();
    let dir = make_comic_dir(root.path(), "单卷系列", &["01.webp", "02.jpg"]);

    let comic = scan_volume_path(&dir).expect("should scan standalone image folder");
    assert_eq!(comic.folder_path, dir);
    assert_eq!(comic.series_path, comic.folder_path);
    assert_eq!(comic.title, "单卷系列");
    assert_eq!(comic.kind, "images");
    assert_eq!(comic.page_count, 2);

    let from_folder = scan_comic_folder(&dir).expect("scan_comic_folder matches");
    assert_eq!(from_folder.series_path, from_folder.folder_path);
}

#[test]
fn missing_or_empty_folder_is_none() {
    let root = TempDir::new().unwrap();
    let empty = root.path().join("Empty");
    fs::create_dir_all(&empty).unwrap();
    let missing = root.path().join("Missing");

    assert!(scan_comic_folder(&empty).is_none());
    assert!(scan_comic_folder(&missing).is_none());
    assert!(scan_volume_path(&empty).is_none());
    assert!(scan_volume_path(&missing).is_none());
    assert!(!has_supported_volume_source(&empty));
    assert!(!has_supported_volume_source(&missing));
    assert!(scan_series_folder(&empty).is_empty());
    assert!(scan_series_folder(&missing).is_empty());
}

#[test]
fn reads_comicinfo_xml() {
    let root = TempDir::new().unwrap();
    let dir = make_comic_dir(root.path(), "Vol 2016", &["1.webp"]);
    write_file(
        &dir.join("ComicInfo.xml"),
        r#"<?xml version="1.0" encoding="utf-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Writer>  Jane   Doe </Writer>
  <Year>2018</Year>
  <Genre>Fantasy, [Adventure]; Drama</Genre>
  <Tags>Magic; Demons, magic, 【奇幻】</Tags>
</ComicInfo>"#,
    );

    let comic = scan_comic_folder(&dir).expect("should scan comic with ComicInfo.xml");
    assert_eq!(
        comic.metadata,
        VolumeMetadata {
            year: Some(2018),
            author: "Jane Doe".to_string(),
            tags: vec![
                "Fantasy".to_string(),
                "Adventure".to_string(),
                "Drama".to_string(),
                "Magic".to_string(),
                "Demons".to_string(),
                "奇幻".to_string(),
            ],
        }
    );

    // 文件名大小写不敏感
    let lower_dir = make_comic_dir(root.path(), "Lower", &["1.webp"]);
    write_file(
        &lower_dir.join("comicinfo.XML"),
        "<ComicInfo><Writer>Ada Lovelace</Writer><Year>2021</Year></ComicInfo>",
    );
    assert_eq!(
        read_comic_info_metadata(&lower_dir),
        Some(VolumeMetadata {
            year: Some(2021),
            author: "Ada Lovelace".to_string(),
            tags: vec![],
        })
    );

    // 格式损坏时返回 None，扫描时退回文件夹名年份
    let broken_dir = make_comic_dir(root.path(), "Broken 2019", &["1.webp"]);
    write_file(
        &broken_dir.join("ComicInfo.xml"),
        "<ComicInfo><Writer>Broken</Writer>",
    );
    assert_eq!(read_comic_info_metadata(&broken_dir), None);
    let broken_comic = scan_comic_folder(&broken_dir).unwrap();
    assert_eq!(broken_comic.metadata.year, Some(2019));
    assert_eq!(broken_comic.metadata.author, "");
}

#[test]
fn parses_folder_year() {
    assert_eq!(parse_folder_year("第2020卷"), Some(2020));
    assert_eq!(parse_folder_year("Series (1999)"), Some(1999));
    assert_eq!(parse_folder_year("Vol. 1 2001-2018"), Some(2001));

    // 超出范围或不含 19xx/20xx 年份
    assert_eq!(parse_folder_year("第1899卷"), None);
    assert_eq!(parse_folder_year("第2100卷"), None);
    assert_eq!(parse_folder_year("第2101卷"), None);
    assert_eq!(parse_folder_year("无年份目录"), None);

    // normalize_year 接受 1900..=2100
    assert_eq!(normalize_year(1899), None);
    assert_eq!(normalize_year(1900), Some(1900));
    assert_eq!(normalize_year(2100), Some(2100));
    assert_eq!(normalize_year(2101), None);

    // 文件夹名年份作为扫描兜底
    let root = TempDir::new().unwrap();
    let in_range = make_comic_dir(root.path(), "第2020卷", &["1.webp"]);
    assert_eq!(
        scan_comic_folder(&in_range).unwrap().metadata.year,
        Some(2020)
    );
    let out_of_range = make_comic_dir(root.path(), "第1899卷", &["1.webp"]);
    assert_eq!(
        scan_comic_folder(&out_of_range).unwrap().metadata.year,
        None
    );
}

#[test]
fn unsupported_extensions_are_ignored() {
    for ext in [".webp", ".jpg", ".jpeg", ".png", ".gif"] {
        assert!(is_supported_image_file(Path::new(&format!("x{ext}"))));
    }
    assert!(is_supported_image_file(Path::new("X.JPG")));
    assert!(is_supported_image_file(Path::new("X.WebP")));
    assert!(!is_supported_image_file(Path::new("x.txt")));
    assert!(!is_supported_image_file(Path::new("x.webpx")));
    assert!(!is_supported_image_file(Path::new("webp")));
    assert!(!is_supported_image_file(Path::new("book.pdf")));

    assert!(is_supported_document_file(Path::new("a.pdf")));
    assert!(is_supported_document_file(Path::new("A.EPUB")));
    assert!(!is_supported_document_file(Path::new("a.txt")));
    assert!(!is_supported_document_file(Path::new("a.pdfx")));
    assert!(!is_supported_document_file(Path::new("pdf")));

    let root = TempDir::new().unwrap();
    let dir = make_comic_dir(
        root.path(),
        "Mixed",
        &[
            "1.webp",
            "2.JPG",
            "3.jpeg",
            "4.png",
            "5.GIF",
            "notes.txt",
            "fake.webpx",
            "webp",
            ".hidden.webp",
            ".DS_Store",
            "book.pdf",
        ],
    );

    let comic = scan_comic_folder(&dir).expect("should scan only supported images");
    let names: Vec<String> = comic
        .image_paths
        .iter()
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["1.webp", "2.JPG", "3.jpeg", "4.png", "5.GIF"]);
    assert_eq!(comic.page_count, 5);

    let only_unsupported = make_comic_dir(
        root.path(),
        "OnlyUnsupported",
        &["notes.txt", ".DS_Store", ".hidden.jpg"],
    );
    assert!(scan_comic_folder(&only_unsupported).is_none());
    assert!(scan_volume_path(&only_unsupported.join("notes.txt")).is_none());
    assert!(!has_supported_volume_source(&only_unsupported));
}
