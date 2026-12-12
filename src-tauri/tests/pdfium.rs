use std::path::{Path, PathBuf};

use itsuka_comic_lib::pdfium::{
    DEFAULT_PDF_WIDTH, bind_pdfium, pdf_page_count, pdf_page_size, render_pdf_page,
};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("tests/fixtures/scan/系列A")
        .join(name)
}

#[test]
fn opens_fixture_pdf_and_counts_pages() {
    bind_pdfium().expect("bind pdfium");
    assert_eq!(pdf_page_count(&fixture("第2卷.pdf")), Some(2));
    assert_eq!(pdf_page_count(&fixture("第6卷.pdf")), None);
    assert_eq!(pdf_page_count(&fixture("missing.pdf")), None);
}

#[test]
fn renders_first_page_to_webp_with_fitted_size() {
    bind_pdfium().expect("bind pdfium");
    let (bytes, size) =
        render_pdf_page(&fixture("第2卷.pdf"), 0, DEFAULT_PDF_WIDTH).expect("render page");
    assert_eq!(size.width, 1600);
    assert!(size.height > 0);
    let image = image::load_from_memory(&bytes).expect("decode webp");
    assert_eq!(image.width(), size.width);
    assert_eq!(image.height(), size.height);
}

#[test]
fn renders_all_pages_without_panicking() {
    bind_pdfium().expect("bind pdfium");
    for page in 0..pdf_page_count(&fixture("第2卷.pdf")).unwrap() {
        assert!(render_pdf_page(&fixture("第2卷.pdf"), page, DEFAULT_PDF_WIDTH).is_some());
    }
}

#[test]
fn rejects_encrypted_or_invalid_pdf() {
    bind_pdfium().expect("bind pdfium");
    assert!(pdf_page_count(&fixture("第6卷.pdf")).is_none());
    assert!(pdf_page_size(&fixture("第6卷.pdf"), 0).is_none());
    assert!(render_pdf_page(&fixture("第6卷.pdf"), 0, 1600).is_none());
}

#[test]
fn binds_once_across_threads() {
    bind_pdfium().expect("bind pdfium");
    let handles: Vec<_> = (0..4)
        .map(|_| std::thread::spawn(|| bind_pdfium().is_ok()))
        .collect();
    assert!(handles.into_iter().all(|handle| handle.join().unwrap()));
}

#[test]
fn page_size_matches_render() {
    bind_pdfium().expect("bind pdfium");
    let size = pdf_page_size(&fixture("第2卷.pdf"), 1).unwrap();
    let (_, rendered) = render_pdf_page(&fixture("第2卷.pdf"), 1, DEFAULT_PDF_WIDTH).unwrap();
    assert_eq!(size, rendered);
}
