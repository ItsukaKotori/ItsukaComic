use image::{ImageBuffer, Rgba};
use tempfile::TempDir;

use itsuka_comic_lib::commands::pages::page_size_for;
use itsuka_comic_lib::state::AppState;

fn state(dir: &TempDir) -> AppState {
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
    conn.execute(
        "INSERT INTO comics(folder_path,series_path,title,author,kind,page_count,added_at)
         VALUES ('/lib/S/Vol','/lib/S','Vol','','images',1,'x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comic_pages(folder_path,page_index,path) VALUES ('/lib/S/Vol',0,?1)",
        [dir.path().join("page.png").to_str().unwrap()],
    )
    .unwrap();
    drop(conn);
    state
}

#[test]
fn get_page_size_handles_image_and_doc_refs() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("page.png");
    let image: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(100, 200, Rgba([1, 2, 3, 255]));
    image.save(&path).unwrap();
    let state = state(&dir);

    let size = page_size_for(&state, path.to_str().unwrap()).unwrap();
    assert_eq!(size.width, 100);
    assert_eq!(size.height, 200);
    assert!(page_size_for(&state, "pdf:/a.pdf#0").is_none());
    assert!(page_size_for(&state, "epub:/a.epub#1").is_none());
}

#[test]
fn get_page_size_rejects_unregistered_or_missing_path() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("unregistered.png");
    let image: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(10, 10, Rgba([1, 2, 3, 255]));
    image.save(&path).unwrap();
    let state = state(&dir);
    assert!(page_size_for(&state, path.to_str().unwrap()).is_none());
    assert!(page_size_for(&state, "/missing/page.webp").is_none());
}
