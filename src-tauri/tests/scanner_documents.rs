//! PDF 与 EPUB 文档检测集成测试。

use std::fs;
use std::path::{Path, PathBuf};

use itsuka_comic_lib::scanner::document::{
    DocumentScan, encode_uri_component, epub_cover_ref, epub_page_ref, inspect_document,
    pdf_page_ref,
};
use itsuka_comic_lib::scanner::{VolumeMetadata, scan_series_folder, scan_volume_path};
use tempfile::TempDir;

fn fixture_scan_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .join("tests/fixtures/scan")
}

fn fixture_series_a(name: &str) -> PathBuf {
    fixture_scan_root().join("系列A").join(name)
}

fn path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn pdf_page_count_and_info_metadata() {
    let pdf = fixture_series_a("第2卷.pdf");
    let scan: DocumentScan = inspect_document(&pdf);
    let raw = path_str(&pdf);

    assert_eq!(scan.kind, "pdf");
    assert_eq!(scan.page_count, 2);
    assert_eq!(
        scan.page_refs,
        vec![pdf_page_ref(&raw, 0), pdf_page_ref(&raw, 1)]
    );
    assert_eq!(scan.cover_path, Some(pdf_page_ref(&raw, 0)));
    assert_eq!(scan.epub_mode, None);
    assert_eq!(scan.issue, None);
    assert_eq!(
        scan.metadata,
        VolumeMetadata {
            year: Some(2022),
            author: "PDF信息作者".to_string(),
            tags: vec![
                "奇幻".to_string(),
                "机甲".to_string(),
                "科幻".to_string(),
                "悬疑".to_string(),
            ],
        }
    );

    // 验证 scan_volume_path 与 scan_series_folder 已接入文档卷
    let volume = scan_volume_path(&pdf).expect("scan_volume_path should scan pdf");
    assert_eq!(volume.folder_path, pdf);
    assert_eq!(volume.series_path, fixture_scan_root().join("系列A"));
    assert_eq!(volume.title, "第2卷");
    assert_eq!(volume.kind, "pdf");
    assert_eq!(volume.page_count, 2);
    assert_eq!(
        volume.image_paths,
        vec![
            PathBuf::from(pdf_page_ref(&raw, 0)),
            PathBuf::from(pdf_page_ref(&raw, 1)),
        ]
    );
    assert_eq!(volume.cover_path, Some(pdf_page_ref(&raw, 0)));
    assert_eq!(volume.epub_mode, None);
    assert_eq!(volume.issue, None);
    assert_eq!(volume.metadata, scan.metadata);

    let series_volumes = scan_series_folder(&fixture_scan_root().join("系列A"));
    assert_eq!(series_volumes.len(), 8);
    assert!(
        series_volumes
            .iter()
            .all(|v| v.series_path == fixture_scan_root().join("系列A"))
    );
    assert!(
        series_volumes
            .iter()
            .any(|v| v.folder_path == pdf && v.kind == "pdf")
    );
    assert!(
        series_volumes
            .iter()
            .any(|v| v.folder_path == fixture_series_a("第1卷") && v.kind == "images")
    );
}

#[test]
fn pdf_xmp_fallback_metadata() {
    let pdf = fixture_series_a("第8卷.pdf");
    let scan = inspect_document(&pdf);

    assert_eq!(scan.kind, "pdf");
    assert_eq!(scan.page_count, 2);
    assert_eq!(scan.issue, None);
    assert_eq!(
        scan.metadata,
        VolumeMetadata {
            year: Some(2021),
            author: "XMP回退作者".to_string(),
            tags: vec![
                "科幻".to_string(),
                "冒险".to_string(),
                "星际".to_string(),
                "探索".to_string(),
            ],
        }
    );
}

#[test]
fn pdf_encrypted_is_unopenable() {
    let pdf = fixture_series_a("第6卷.pdf");
    let scan = inspect_document(&pdf);

    assert_eq!(scan.kind, "pdf");
    assert_eq!(scan.page_count, 0);
    assert!(scan.page_refs.is_empty());
    assert_eq!(scan.cover_path, None);
    assert_eq!(scan.epub_mode, None);
    assert_eq!(scan.issue.as_deref(), Some("pdf-password"));
    assert_eq!(scan.metadata, VolumeMetadata::default());
}

#[test]
fn pdf_invalid_is_unopenable() {
    let dir = TempDir::new().unwrap();
    let broken = dir.path().join("broken.pdf");
    fs::write(&broken, b"not a pdf").unwrap();

    let scan = inspect_document(&broken);
    assert_eq!(scan.kind, "pdf");
    assert_eq!(scan.page_count, 0);
    assert!(scan.page_refs.is_empty());
    assert_eq!(scan.cover_path, None);
    assert_eq!(scan.epub_mode, None);
    assert_eq!(scan.issue.as_deref(), Some("pdf-invalid"));
    assert_eq!(scan.metadata, VolumeMetadata::default());

    let volume = scan_volume_path(&broken).expect("broken pdf should still yield an issue volume");
    assert_eq!(volume.issue.as_deref(), Some("pdf-invalid"));
    assert_eq!(volume.page_count, 0);

    let missing = dir.path().join("missing.pdf");
    let missing_scan = inspect_document(&missing);
    assert_eq!(missing_scan.kind, "pdf");
    assert_eq!(missing_scan.issue.as_deref(), Some("pdf-invalid"));
    assert!(scan_volume_path(&missing).is_none());
}

#[test]
fn epub_images_classification_and_cover() {
    let epub = fixture_series_a("第3卷.epub");
    let scan = inspect_document(&epub);
    let raw = path_str(&epub);

    assert_eq!(scan.kind, "epub");
    assert_eq!(scan.epub_mode.as_deref(), Some("images"));
    assert_eq!(scan.page_count, 2);
    assert_eq!(
        scan.page_refs,
        vec![epub_page_ref(&raw, 0), epub_page_ref(&raw, 1)]
    );
    assert_eq!(scan.cover_path, Some(epub_cover_ref(&raw)));
    assert_eq!(scan.issue, None);
    assert_eq!(
        scan.metadata,
        VolumeMetadata {
            year: Some(2020),
            author: "EPUB纯图作者".to_string(),
            tags: vec!["漫画".to_string(), "日常".to_string()],
        }
    );

    let volume = scan_volume_path(&epub).expect("scan_volume_path should scan epub");
    assert_eq!(volume.title, "第3卷");
    assert_eq!(volume.kind, "epub");
    assert_eq!(volume.epub_mode.as_deref(), Some("images"));
    assert_eq!(volume.cover_path, Some(epub_cover_ref(&raw)));
    assert_eq!(
        volume.image_paths,
        vec![
            PathBuf::from(epub_page_ref(&raw, 0)),
            PathBuf::from(epub_page_ref(&raw, 1)),
        ]
    );
}

#[test]
fn epub_fixed_layout_classification() {
    let epub = fixture_series_a("第4卷.epub");
    let scan = inspect_document(&epub);
    let raw = path_str(&epub);

    assert_eq!(scan.kind, "epub");
    assert_eq!(scan.epub_mode.as_deref(), Some("fixed"));
    assert_eq!(scan.page_count, 2);
    assert!(scan.page_refs.is_empty());
    assert_eq!(scan.cover_path, Some(epub_cover_ref(&raw)));
    assert_eq!(scan.issue, None);
    assert_eq!(
        scan.metadata,
        VolumeMetadata {
            year: Some(2023),
            author: "固定版式作者".to_string(),
            tags: vec!["画集".to_string()],
        }
    );
}

#[test]
fn epub_reflowable_classification() {
    let epub = fixture_series_a("第5卷.epub");
    let scan = inspect_document(&epub);
    let raw = path_str(&epub);

    assert_eq!(scan.kind, "epub");
    assert_eq!(scan.epub_mode.as_deref(), Some("reflowable"));
    assert_eq!(scan.page_count, 3);
    assert!(scan.page_refs.is_empty());
    assert_eq!(scan.cover_path, Some(epub_cover_ref(&raw)));
    assert_eq!(scan.issue, None);
    assert_eq!(
        scan.metadata,
        VolumeMetadata {
            year: Some(2019),
            author: "文字章节作者".to_string(),
            tags: vec!["轻小说".to_string(), "幻想".to_string()],
        }
    );
}

#[test]
fn epub_page_refs_match_page_ref_format() {
    // 精确对齐 JS encodeURIComponent（含中文、空格、# 与 71 个不转义 ASCII 字符）
    assert_eq!(
        encode_uri_component("/a b/系列A/第3卷 #1.epub"),
        "%2Fa%20b%2F%E7%B3%BB%E5%88%97A%2F%E7%AC%AC3%E5%8D%B7%20%231.epub"
    );
    assert_eq!(
        encode_uri_component(
            "!'()*-.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz~"
        ),
        "!'()*-.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz~"
    );
    assert_eq!(
        epub_page_ref("/a b/系列A/第3卷 #1.epub", 2),
        "epub:%2Fa%20b%2F%E7%B3%BB%E5%88%97A%2F%E7%AC%AC3%E5%8D%B7%20%231.epub#2"
    );
    assert_eq!(
        epub_cover_ref("/a b/系列A/第3卷 #1.epub"),
        "epubcover:%2Fa%20b%2F%E7%B3%BB%E5%88%97A%2F%E7%AC%AC3%E5%8D%B7%20%231.epub"
    );
    assert_eq!(
        pdf_page_ref("/a b/漫画#1.pdf", 3),
        "pdf:%2Fa%20b%2F%E6%BC%AB%E7%94%BB%231.pdf#3"
    );

    // 真实 CJK 夹具路径生成的引用也符合相同编码格式
    let epub = fixture_series_a("第3卷.epub");
    let scan = inspect_document(&epub);
    let encoded_tail = "%2F%E7%B3%BB%E5%88%97A%2F%E7%AC%AC3%E5%8D%B7.epub";
    assert!(scan.page_refs[0].starts_with("epub:"));
    assert!(scan.page_refs[0].ends_with(&format!("{encoded_tail}#0")));
    assert!(scan.page_refs[1].ends_with(&format!("{encoded_tail}#1")));
    let cover = scan.cover_path.expect("image epub should have cover");
    assert!(cover.starts_with("epubcover:"));
    assert!(cover.ends_with(encoded_tail));
}

#[test]
fn epub_encrypted_is_unopenable() {
    // DRM encryption.xml 内容加密 → epub-drm（与 Electron documentScanner.ts 一致）
    let drm = fixture_series_a("第7卷.epub");
    let scan = inspect_document(&drm);
    assert_eq!(scan.kind, "epub");
    assert_eq!(scan.page_count, 0);
    assert!(scan.page_refs.is_empty());
    assert_eq!(scan.cover_path, None);
    assert_eq!(scan.epub_mode, None);
    assert_eq!(scan.issue.as_deref(), Some("epub-drm"));
    assert_eq!(scan.metadata, VolumeMetadata::default());

    // ZIP 层加密或损坏的 EPUB → epub-invalid
    let dir = TempDir::new().unwrap();
    let zip_encrypted = dir.path().join("zip-encrypted.epub");
    let encrypted_zip_fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .join("tests/fixtures/encrypted.zip");
    fs::copy(&encrypted_zip_fixture, &zip_encrypted).unwrap();
    let zip_scan = inspect_document(&zip_encrypted);
    assert_eq!(zip_scan.kind, "epub");
    assert_eq!(zip_scan.page_count, 0);
    assert!(zip_scan.page_refs.is_empty());
    assert_eq!(zip_scan.issue.as_deref(), Some("epub-invalid"));

    let broken = dir.path().join("broken.epub");
    fs::write(&broken, b"not a zip").unwrap();
    let broken_scan = inspect_document(&broken);
    assert_eq!(broken_scan.kind, "epub");
    assert_eq!(broken_scan.issue.as_deref(), Some("epub-invalid"));
}
