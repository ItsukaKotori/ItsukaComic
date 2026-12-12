//! 页面资源解析:当前只支持文件夹图片;PDF/EPUB/封面留给 Plan 5。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::asset_cache::AssetCache;
use crate::epub::{extract_epub_cover, extract_epub_page};
use crate::images::{ImageSize, image_size, slice_webp, slice_webp_bytes};
use crate::pdfium::{pdf_page_size, render_pdf_page};
use percent_encoding::percent_decode_str;

pub struct ResolvedAsset {
    pub file_path: PathBuf,
    pub width: u32,
    pub height: u32,
}

/// 文档/封面/归档引用。归档引用需要会话管理器，只有 `protocol` 与
/// `commands::pages` 的 state-aware 路径能解析；这里保留前缀是为了让
/// 无状态的 free function 明确返回 `None`，而不是把引用当文件路径。
pub fn is_doc_ref(page_ref: &str) -> bool {
    ["pdf:", "epub:", "epubcover:", "archive:"]
        .iter()
        .any(|prefix| page_ref.starts_with(prefix))
}

enum DocRef {
    Pdf { path: String, page: u32 },
    Epub { path: String, page: usize },
    EpubCover { path: String },
}

fn parse_doc_ref(page_ref: &str) -> Option<DocRef> {
    let (kind, body) = page_ref.split_once(':')?;
    let decoded = percent_decode_str(body).decode_utf8().ok()?;
    if kind == "epubcover" {
        return Some(DocRef::EpubCover {
            path: decoded.into_owned(),
        });
    }
    let (path, index) = decoded.rsplit_once('#')?;
    let path = path.to_string();
    match kind {
        "pdf" => Some(DocRef::Pdf {
            path,
            page: index.parse().ok()?,
        }),
        "epub" => Some(DocRef::Epub {
            path,
            page: index.parse().ok()?,
        }),
        _ => None,
    }
}

fn document_bytes(page_ref: &str, width: u32) -> Option<Vec<u8>> {
    match parse_doc_ref(page_ref)? {
        DocRef::Pdf { path, page } => {
            render_pdf_page(Path::new(&path), page, width).map(|(bytes, _)| bytes)
        }
        DocRef::Epub { path, page } => {
            extract_epub_page(Path::new(&path), page, width).map(|(bytes, _, _)| bytes)
        }
        DocRef::EpubCover { path } => {
            extract_epub_cover(Path::new(&path), width).map(|(bytes, _, _)| bytes)
        }
    }
}

pub fn resolve_asset(_cache: &AssetCache, page_ref: &str) -> Option<ResolvedAsset> {
    if is_doc_ref(page_ref) {
        return None;
    }
    let file_path = PathBuf::from(page_ref);
    let size = image_size(&file_path)?;
    Some(ResolvedAsset {
        file_path,
        width: size.width,
        height: size.height,
    })
}

pub fn asset_size(page_ref: &str) -> Option<ImageSize> {
    if !is_doc_ref(page_ref) {
        return image_size(Path::new(page_ref));
    }
    match parse_doc_ref(page_ref)? {
        DocRef::Pdf { path, page } => pdf_page_size(Path::new(&path), page).map(|size| ImageSize {
            width: size.width,
            height: size.height,
        }),
        DocRef::Epub { path, page } => extract_epub_page(Path::new(&path), page, 1600)
            .map(|(_, width, height)| ImageSize { width, height }),
        DocRef::EpubCover { path } => extract_epub_cover(Path::new(&path), 1600)
            .map(|(_, width, height)| ImageSize { width, height }),
    }
}

pub fn asset_slice(page_ref: &str, tile: u32) -> Option<Vec<u8>> {
    if is_doc_ref(page_ref) {
        let bytes = document_bytes(page_ref, 1600)?;
        return slice_webp_bytes(&bytes, tile);
    }
    slice_webp(Path::new(page_ref), tile)
}

fn stat_stamp(path: &Path) -> (u64, u64) {
    std::fs::metadata(path)
        .ok()
        .map(|meta| {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            (mtime, meta.len())
        })
        .unwrap_or((0, 0))
}

fn doc_ref_path(page_ref: &str) -> Option<String> {
    match parse_doc_ref(page_ref)? {
        DocRef::Pdf { path, .. } | DocRef::Epub { path, .. } | DocRef::EpubCover { path } => {
            Some(path)
        }
    }
}

pub async fn cached_slice(cache: &AssetCache, page_ref: &str, tile: u32) -> Option<Vec<u8>> {
    let (kind, mtime, size) = if is_doc_ref(page_ref) {
        let path = doc_ref_path(page_ref)?;
        let (mtime, size) = stat_stamp(Path::new(&path));
        ("document", mtime, size)
    } else {
        let (mtime, size) = stat_stamp(Path::new(page_ref));
        ("image", mtime, size)
    };
    let key = vec![
        "tauri-v1".to_string(),
        kind.to_string(),
        page_ref.to_string(),
        mtime.to_string(),
        size.to_string(),
        tile.to_string(),
    ];
    let _permit = cache.decode_permit().await;
    let source = page_ref.to_string();
    let path = cache
        .cached_webp(&key, || async move {
            tokio::task::spawn_blocking(move || {
                asset_slice(&source, tile).ok_or_else(|| "failed to slice image".to_string())
            })
            .await
            .map_err(|error| error.to_string())?
        })
        .await
        .ok()?;
    tokio::fs::read(path).await.ok()
}

pub async fn cached_document(cache: &AssetCache, page_ref: &str, width: u32) -> Option<Vec<u8>> {
    let path = doc_ref_path(page_ref)?;
    let (mtime, size) = stat_stamp(Path::new(&path));
    let key = vec![
        "tauri-v1".to_string(),
        "document".to_string(),
        page_ref.to_string(),
        width.to_string(),
        mtime.to_string(),
        size.to_string(),
    ];
    let _permit = cache.decode_permit().await;
    let source = page_ref.to_string();
    let path = cache
        .cached_webp(&key, || async move {
            tokio::task::spawn_blocking(move || {
                document_bytes(&source, width)
                    .ok_or_else(|| "failed to render document".to_string())
            })
            .await
            .map_err(|error| error.to_string())?
        })
        .await
        .ok()?;
    tokio::fs::read(path).await.ok()
}
