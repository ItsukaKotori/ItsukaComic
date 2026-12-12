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
    let reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let (width, height) = reader.into_dimensions().ok()?;
    if width == 0 || height == 0 {
        return None;
    }
    Some(ImageSize { width, height })
}

pub fn tile_count(height: u32) -> u32 {
    height.div_ceil(MAX_TILE_HEIGHT).max(1)
}

pub fn decode_image(path: &Path) -> Option<image::DynamicImage> {
    image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()
}

/// 切出第 `tile` 张 8192px 高的 WebP；越界返回 None。
pub fn slice_webp(path: &Path, tile: u32) -> Option<Vec<u8>> {
    let size = image_size(path)?;
    let top = tile.checked_mul(MAX_TILE_HEIGHT)?;
    if top >= size.height {
        return None;
    }
    let image = decode_image(path)?;
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return None;
    }
    let tile_height = MAX_TILE_HEIGHT.min(height - top);
    let cropped = image.crop_imm(0, top, width, tile_height);
    drop(image);

    let owned = match cropped {
        image::DynamicImage::ImageRgb8(rgb) => image::DynamicImage::ImageRgb8(rgb),
        image::DynamicImage::ImageRgba8(rgba) => image::DynamicImage::ImageRgba8(rgba),
        other => {
            let has_alpha = other.color().has_alpha();
            if has_alpha {
                image::DynamicImage::ImageRgba8(other.into_rgba8())
            } else {
                image::DynamicImage::ImageRgb8(other.into_rgb8())
            }
        }
    };
    encode_webp(&owned)
}

pub fn encode_webp(image: &image::DynamicImage) -> Option<Vec<u8>> {
    let owned = match image {
        image::DynamicImage::ImageRgb8(rgb) => image::DynamicImage::ImageRgb8(rgb.clone()),
        image::DynamicImage::ImageRgba8(rgba) => image::DynamicImage::ImageRgba8(rgba.clone()),
        other => {
            if other.color().has_alpha() {
                image::DynamicImage::ImageRgba8(other.to_rgba8())
            } else {
                image::DynamicImage::ImageRgb8(other.to_rgb8())
            }
        }
    };
    let encoder = webp::Encoder::from_image(&owned).ok()?;
    encoder
        .encode_simple(false, WEBP_QUALITY)
        .ok()
        .map(|memory| memory.to_vec())
}

pub fn slice_webp_bytes(bytes: &[u8], tile: u32) -> Option<Vec<u8>> {
    let image = image::load_from_memory(bytes).ok()?;
    let (width, height) = image.dimensions();
    let top = tile.checked_mul(MAX_TILE_HEIGHT)?;
    if top >= height {
        return None;
    }
    let cropped = image.crop_imm(0, top, width, MAX_TILE_HEIGHT.min(height - top));
    encode_webp(&cropped)
}
