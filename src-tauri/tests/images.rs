use std::path::Path;

use image::{ImageBuffer, Rgba};
use tempfile::TempDir;

use itsuka_comic_lib::images::{MAX_TILE_HEIGHT, image_size, slice_webp, tile_count};

fn save_png(path: &Path, width: u32, height: u32) {
    let image: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(width, height, Rgba([20, 40, 60, 255]));
    image.save(path).expect("save png");
}

fn save_jpeg(path: &Path, width: u32, height: u32) {
    let image: ImageBuffer<image::Rgb<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(width, height, image::Rgb([20, 40, 60]));
    image.save(path).expect("save jpeg");
}

#[test]
fn reads_dimensions_for_webp_png_jpeg() {
    let dir = TempDir::new().unwrap();
    let png = dir.path().join("a.png");
    save_png(&png, 100, 200);
    assert_eq!(image_size(&png).unwrap().width, 100);
    assert_eq!(image_size(&png).unwrap().height, 200);

    let jpeg = dir.path().join("b.jpg");
    save_jpeg(&jpeg, 50, 60);
    assert_eq!(image_size(&jpeg).unwrap().width, 50);

    let webp = dir.path().join("c.webp");
    let rgba = vec![0u8; 30 * 40 * 4];
    let encoded = webp::Encoder::from_rgba(&rgba, 30, 40).encode(80.0);
    std::fs::write(&webp, encoded.to_vec()).unwrap();
    assert_eq!(image_size(&webp).unwrap().width, 30);
}

#[test]
fn slices_tall_image_into_8192_tiles() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("tall.png");
    save_png(&path, 100, 20000);
    assert_eq!(tile_count(20000), 3);

    let first = slice_webp(&path, 0).expect("tile 0");
    let second = slice_webp(&path, 1).expect("tile 1");
    let third = slice_webp(&path, 2).expect("tile 2");
    assert!(slice_webp(&path, 3).is_none());

    for (bytes, expected_height) in [
        (first, MAX_TILE_HEIGHT),
        (second, MAX_TILE_HEIGHT),
        (third, 20000 - 2 * MAX_TILE_HEIGHT),
    ] {
        let decoded = image::load_from_memory(&bytes).expect("decode webp");
        assert_eq!(decoded.width(), 100);
        assert_eq!(decoded.height(), expected_height);
    }
}

#[test]
fn rejects_out_of_range_tile() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("small.png");
    save_png(&path, 10, 10);
    assert!(slice_webp(&path, 1).is_none());
}

#[test]
fn handles_missing_or_corrupt_file() {
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("missing.png");
    assert!(image_size(&missing).is_none());
    assert!(slice_webp(&missing, 0).is_none());

    let corrupt = dir.path().join("bad.png");
    std::fs::write(&corrupt, b"not an image").unwrap();
    assert!(image_size(&corrupt).is_none());
    assert!(slice_webp(&corrupt, 0).is_none());
}
