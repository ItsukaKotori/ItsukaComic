use image::{ImageBuffer, Rgba};
use tempfile::TempDir;

use itsuka_comic_lib::commands::pages::get_page_size;

#[test]
fn get_page_size_handles_image_and_doc_refs() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("page.png");
    let image: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(100, 200, Rgba([1, 2, 3, 255]));
    image.save(&path).unwrap();

    let size = get_page_size(path.to_string_lossy().into_owned())
        .unwrap()
        .unwrap();
    assert_eq!(size.width, 100);
    assert_eq!(size.height, 200);
    assert!(get_page_size("pdf:/a.pdf#0".into()).unwrap().is_none());
    assert!(get_page_size("epub:/a.epub#1".into()).unwrap().is_none());
}

#[test]
fn get_page_size_rejects_unknown_path() {
    assert!(
        get_page_size("/missing/page.webp".into())
            .unwrap()
            .is_none()
    );
}
