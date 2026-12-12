use std::path::{Path, PathBuf};

use itsuka_comic_lib::epub::{extract_epub_cover, extract_epub_page, read_epub_bytes};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A")
        .join(name)
}

#[test]
fn extracts_image_only_pages() {
    for page in 0..2 {
        let (bytes, width, height) =
            extract_epub_page(&fixture("第3卷.epub"), page, 1600).expect("page");
        assert!(width > 0 && height > 0);
        let image = image::load_from_memory(&bytes).expect("webp");
        assert_eq!(image.width(), width);
        assert_eq!(image.height(), height);
    }
}

#[test]
fn extracts_cover() {
    let (bytes, width, height) = extract_epub_cover(&fixture("第3卷.epub"), 1600).expect("cover");
    assert!(width > 0 && height > 0);
    assert!(image::load_from_memory(&bytes).is_ok());
}

#[test]
fn resizes_without_enlarging() {
    let (small, width, height) = extract_epub_page(&fixture("第3卷.epub"), 0, 32).expect("small");
    assert!(width <= 32 || width == 32);
    assert!(height > 0);
    let (large, large_width, _) =
        extract_epub_page(&fixture("第3卷.epub"), 0, 4000).expect("large");
    assert!(large_width <= 4000);
    assert!(!small.is_empty() && !large.is_empty());
}

#[test]
fn rejects_drm_or_invalid_epub() {
    assert!(extract_epub_page(&fixture("第7卷.epub"), 0, 1600).is_none());
    assert!(extract_epub_page(&fixture("第5卷.epub"), 0, 1600).is_none());
    assert!(read_epub_bytes(&fixture("missing.epub")).is_none());
}
