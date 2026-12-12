//! PDF 渲染：绑定随包 libpdfium.dylib，按 1600px 宽渲染 WebP。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use pdfium_render::prelude::*;

use crate::images::encode_webp;

pub const DEFAULT_PDF_WIDTH: u32 = 1600;
pub const PDF_RENDER_TIMEOUT_MS: u64 = 20000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PdfPageSize {
    pub width: u32,
    pub height: u32,
}

fn candidate_library_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(path) = std::env::var("PDFIUM_DYNAMIC_LIB_PATH") {
        paths.push(PathBuf::from(path).join("libpdfium.dylib"));
    }
    paths.push(PathBuf::from("src-tauri/resources/libpdfium.dylib"));
    paths.push(PathBuf::from("resources/libpdfium.dylib"));
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        paths.push(dir.join("libpdfium.dylib"));
        paths.push(dir.join("../Resources/libpdfium.dylib"));
        paths.push(dir.join("../Resources/resources/libpdfium.dylib"));
    }
    paths
}

fn pdfium() -> Result<&'static Pdfium, String> {
    static PDFIUM: OnceLock<Result<Pdfium, String>> = OnceLock::new();
    PDFIUM
        .get_or_init(|| {
            for path in candidate_library_paths() {
                if !path.is_file() {
                    continue;
                }
                if let Some(dir) = path.parent() {
                    let bindings =
                        Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(dir))
                            .map_err(|error| error.to_string())?;
                    return Ok(Pdfium::new(bindings));
                }
            }
            Err("libpdfium.dylib not found".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub fn bind_pdfium() -> Result<(), String> {
    pdfium().map(|_| ())
}

pub fn pdf_page_count(path: &Path) -> Option<u32> {
    let pdfium = pdfium().ok()?;
    let document = pdfium.load_pdf_from_file(path, None).ok()?;
    Some(document.pages().len() as u32)
}

fn fitted_size(width: f32, height: f32, target_width: u32) -> Option<PdfPageSize> {
    if width <= 0.0 || height <= 0.0 || target_width == 0 {
        return None;
    }
    let scale = (target_width as f32 / width).min(16383.0 / height);
    let fitted_width = (width * scale).round().max(1.0) as u32;
    let fitted_height = (height * scale).round().max(1.0) as u32;
    Some(PdfPageSize {
        width: fitted_width.min(16383),
        height: fitted_height.min(16383),
    })
}

pub fn pdf_page_size(path: &Path, page_index: u32) -> Option<PdfPageSize> {
    let pdfium = pdfium().ok()?;
    let document = pdfium.load_pdf_from_file(path, None).ok()?;
    let page = document.pages().get(page_index as i32).ok()?;
    fitted_size(page.width().value, page.height().value, DEFAULT_PDF_WIDTH)
}

pub fn render_pdf_page(path: &Path, page_index: u32, width: u32) -> Option<(Vec<u8>, PdfPageSize)> {
    let pdfium = pdfium().ok()?;
    let document = pdfium.load_pdf_from_file(path, None).ok()?;
    let page = document.pages().get(page_index as i32).ok()?;
    let size = fitted_size(page.width().value, page.height().value, width)?;
    let config = PdfRenderConfig::new()
        .set_target_width(size.width as i32)
        .set_maximum_height(size.height as i32);
    let bitmap = page.render_with_config(&config).ok()?;
    let image = bitmap.as_image().ok()?;
    let encoded = encode_webp(&image)?;
    Some((encoded, size))
}
