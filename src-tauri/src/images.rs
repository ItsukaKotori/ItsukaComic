//! 图片尺寸、超高图切片与 WebP 编码。

use std::path::Path;

use image::GenericImageView;

pub const MAX_TILE_HEIGHT: u32 = 8192;
const WEBP_QUALITY: f32 = 88.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageSize {
    pub width: u32,
    pub height: u32,
}

pub fn image_size(path: &Path) -> Option<ImageSize> {
    let (width, height) = image::image_dimensions(path).ok()?;
    Some(ImageSize { width, height })
}

pub fn tile_count(height: u32) -> u32 {
    height.div_ceil(MAX_TILE_HEIGHT).max(1)
}

pub fn decode_image(path: &Path) -> Option<image::DynamicImage> {
    image::open(path).ok()
}

/// 切出第 `tile` 张 8192px 高的 WebP；越界返回 None。
pub fn slice_webp(path: &Path, tile: u32) -> Option<Vec<u8>> {
    let image = decode_image(path)?;
    let (width, height) = image.dimensions();
    let top = tile.checked_mul(MAX_TILE_HEIGHT)?;
    if top >= height {
        return None;
    }
    let tile_height = MAX_TILE_HEIGHT.min(height - top);
    let cropped = image.crop_imm(0, top, width, tile_height);
    let encoder = webp::Encoder::from_image(&cropped).ok()?;
    Some(encoder.encode(WEBP_QUALITY).to_vec())
}
