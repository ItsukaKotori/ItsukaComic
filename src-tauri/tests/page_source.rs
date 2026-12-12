use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use image::{ImageBuffer, Rgba};
use tempfile::TempDir;

use itsuka_comic_lib::asset_cache::AssetCache;
use itsuka_comic_lib::page_source::{asset_size, cached_document, cached_slice, resolve_asset};

fn image_path(dir: &TempDir) -> std::path::PathBuf {
    let path = dir.path().join("page.png");
    let image: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(120, 240, Rgba([10, 20, 30, 255]));
    image.save(&path).unwrap();
    path
}

#[test]
fn resolves_image_dimensions() {
    let dir = TempDir::new().unwrap();
    let path = image_path(&dir);
    let cache = AssetCache::new(dir.path().join("cache"));
    let resolved = resolve_asset(&cache, path.to_str().unwrap()).unwrap();
    assert_eq!(resolved.width, 120);
    assert_eq!(resolved.height, 240);
    assert_eq!(asset_size(path.to_str().unwrap()).unwrap().height, 240);
}

#[test]
fn rejects_doc_refs_until_plan_5() {
    let dir = TempDir::new().unwrap();
    let cache = AssetCache::new(dir.path().join("cache"));
    for reference in ["pdf:/x.pdf#0", "epub:/x.epub#1", "epubcover:/x.epub"] {
        assert!(resolve_asset(&cache, reference).is_none());
        assert!(asset_size(reference).is_none());
    }
}

#[tokio::test]
async fn in_flight_requests_share_one_generation() {
    let dir = TempDir::new().unwrap();
    let cache = Arc::new(AssetCache::new(dir.path().join("cache")));
    let calls = Arc::new(AtomicUsize::new(0));
    let mut tasks = Vec::new();
    for _ in 0..5 {
        let cache = cache.clone();
        let calls = calls.clone();
        tasks.push(tokio::spawn(async move {
            cache
                .cached_webp(&["key".to_string()], || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Ok(vec![1u8, 2, 3])
                })
                .await
        }));
    }
    let mut paths = Vec::new();
    for task in tasks {
        paths.push(task.await.unwrap().unwrap());
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(paths.windows(2).all(|pair| pair[0] == pair[1]));
    assert!(paths[0].is_file());
}

#[tokio::test]
async fn cache_file_is_webp_and_reused() {
    let dir = TempDir::new().unwrap();
    let path = image_path(&dir);
    let cache = AssetCache::new(dir.path().join("cache"));
    let first = cached_slice(&cache, path.to_str().unwrap(), 0)
        .await
        .expect("first slice");
    let second = cached_slice(&cache, path.to_str().unwrap(), 0)
        .await
        .expect("second slice");
    assert_eq!(first, second);
    assert!(image::load_from_memory(&first).is_ok());
}

fn encoded(path: &std::path::Path) -> String {
    percent_encoding::utf8_percent_encode(
        path.to_str().unwrap(),
        percent_encoding::NON_ALPHANUMERIC,
    )
    .to_string()
}

#[test]
fn resolves_pdf_and_epub_document_sizes() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A");
    let pdf = format!("pdf:{}#0", encoded(&fixture.join("第2卷.pdf")));
    assert!(asset_size(&pdf).is_some());
    let epub = format!("epub:{}#0", encoded(&fixture.join("第3卷.epub")));
    assert!(asset_size(&epub).is_some());
    let cover = format!("epubcover:{}", encoded(&fixture.join("第3卷.epub")));
    assert!(asset_size(&cover).is_some());
}

#[tokio::test]
async fn serves_pdf_and_epub_document_bytes() {
    let dir = TempDir::new().unwrap();
    let cache = AssetCache::new(dir.path().join("cache"));
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A");
    let pdf = format!("pdf:{}#0", encoded(&fixture.join("第2卷.pdf")));
    let bytes = cached_document(&cache, &pdf, 1600).await.expect("pdf webp");
    assert!(image::load_from_memory(&bytes).is_ok());
    let epub = format!("epub:{}#0", encoded(&fixture.join("第3卷.epub")));
    let bytes = cached_document(&cache, &epub, 1600)
        .await
        .expect("epub webp");
    assert!(image::load_from_memory(&bytes).is_ok());
}

#[tokio::test]
async fn slices_document_pages_for_tall_readers() {
    let dir = TempDir::new().unwrap();
    let cache = AssetCache::new(dir.path().join("cache"));
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A");
    let pdf = format!("pdf:{}#0", encoded(&fixture.join("第2卷.pdf")));
    let bytes = cached_slice(&cache, &pdf, 0).await.expect("pdf tile");
    let image = image::load_from_memory(&bytes).expect("webp");
    assert!(image.height() <= 8192);
}
