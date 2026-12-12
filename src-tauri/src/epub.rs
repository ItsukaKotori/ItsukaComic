#![allow(deprecated)]
//! EPUB 页/封面提取与原始字节读取。

use std::collections::HashMap;
use std::fs::File;
use std::path::{Component, Path};

use quick_xml::Reader;
use quick_xml::events::Event;
use zip::ZipArchive;

use crate::images::encode_webp;

fn normalize_path(base_dir: &str, href: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(base_dir)
        .join(href.trim_start_matches('/'))
        .components()
    {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            Component::ParentDir => {
                parts.pop();
            }
            Component::CurDir => {}
            _ => {}
        }
    }
    parts.join("/")
}

fn read_entry(archive: &mut ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let mut entry = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut entry, &mut bytes).ok()?;
    Some(bytes)
}

struct ManifestItem {
    href: String,
    media_type: String,
}

struct Opf {
    base_dir: String,
    manifest: HashMap<String, ManifestItem>,
    spine: Vec<String>,
    cover_id: Option<String>,
}

fn parse_container(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event().ok()? {
            Event::Start(element) | Event::Empty(element) => {
                if element.name().as_ref() == "rootfile" {
                    for attribute in element.attributes().flatten() {
                        if attribute.key.as_ref() == "full-path" {
                            return Some(attribute.unescape_value().ok()?.into_owned());
                        }
                    }
                }
            }
            Event::Eof => return None,
            _ => {}
        }
    }
}

#[allow(clippy::collapsible_if, clippy::collapsible_match)]
fn parse_opf(xml: &str, base_dir: String) -> Option<Opf> {
    let mut reader = Reader::from_str(xml);
    let mut manifest = HashMap::new();
    let mut spine = Vec::new();
    let mut cover_id = None;
    loop {
        match reader.read_event().ok()? {
            Event::Start(element) | Event::Empty(element) => {
                let name = element.name();
                let name = name.as_ref();
                let attributes: HashMap<String, String> = element
                    .attributes()
                    .flatten()
                    .map(|attribute| {
                        (
                            attribute.key.as_ref().to_string(),
                            attribute
                                .unescape_value()
                                .map(|value| value.into_owned())
                                .unwrap_or_default(),
                        )
                    })
                    .collect();
                match name {
                    "item" => {
                        let id = attributes.get("id")?.clone();
                        manifest.insert(
                            id.clone(),
                            ManifestItem {
                                href: attributes.get("href")?.clone(),
                                media_type: attributes
                                    .get("media-type")
                                    .cloned()
                                    .unwrap_or_default(),
                            },
                        );
                        if attributes
                            .get("properties")
                            .is_some_and(|value| value == "cover-image")
                        {
                            cover_id = Some(id);
                        }
                    }
                    "itemref" => {
                        if let Some(idref) = attributes.get("idref") {
                            spine.push(idref.clone());
                        }
                    }
                    "meta" => {
                        if attributes.get("name").map(String::as_str) == Some("cover") {
                            cover_id = attributes.get("content").cloned();
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Some(Opf {
        base_dir,
        manifest,
        spine,
        cover_id,
    })
}

fn open_package(path: &Path) -> Option<(ZipArchive<File>, Opf)> {
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;
    if let Some(encryption) = read_entry(&mut archive, "META-INF/encryption.xml") {
        let encryption = String::from_utf8_lossy(&encryption).to_lowercase();
        if encryption.contains("encrypteddata") && !encryption.contains("font") {
            return None;
        }
    }
    let container = read_entry(&mut archive, "META-INF/container.xml")?;
    let opf_path = parse_container(&String::from_utf8_lossy(&container))?;
    let opf_bytes = read_entry(&mut archive, &opf_path)?;
    let base_dir = Path::new(&opf_path)
        .parent()
        .and_then(|parent| parent.to_str())
        .unwrap_or("")
        .to_string();
    let opf = parse_opf(&String::from_utf8_lossy(&opf_bytes), base_dir)?;
    Some((archive, opf))
}

fn first_image_in_markup(markup: &str) -> Option<String> {
    let mut reader = Reader::from_str(markup);
    loop {
        match reader.read_event().ok()? {
            Event::Start(element) | Event::Empty(element) => {
                let name = element.name();
                let name = name.as_ref();
                if matches!(name, "img" | "image") {
                    for attribute in element.attributes().flatten() {
                        let key = attribute.key.as_ref();
                        if matches!(key, "src" | "xlink:href" | "href") {
                            return Some(attribute.unescape_value().ok()?.into_owned());
                        }
                    }
                }
            }
            Event::Eof => return None,
            _ => {}
        }
    }
}

fn resize_to_width(image: image::DynamicImage, width: u32) -> image::DynamicImage {
    if image.width() <= width {
        return image;
    }
    let height = ((image.height() as f32) * (width as f32) / (image.width() as f32))
        .round()
        .max(1.0) as u32;
    image.resize_exact(width, height, image::imageops::FilterType::CatmullRom)
}

fn extract_image(
    archive: &mut ZipArchive<File>,
    href: &str,
    width: u32,
) -> Option<(Vec<u8>, u32, u32)> {
    let bytes = read_entry(archive, href)?;
    let decoded = image::load_from_memory(&bytes).ok()?;
    let resized = resize_to_width(decoded, width);
    let (w, h) = (resized.width(), resized.height());
    let encoded = encode_webp(&resized)?;
    Some((encoded, w, h))
}

pub fn extract_epub_page(
    path: &Path,
    spine_index: usize,
    width: u32,
) -> Option<(Vec<u8>, u32, u32)> {
    let (mut archive, opf) = open_package(path)?;
    let idref = opf.spine.get(spine_index)?;
    let item = opf.manifest.get(idref)?;
    let href = if item.media_type.starts_with("image/") {
        normalize_path(&opf.base_dir, &item.href)
    } else {
        let markup = read_entry(&mut archive, &normalize_path(&opf.base_dir, &item.href))?;
        let image_href = first_image_in_markup(&String::from_utf8_lossy(&markup))?;
        normalize_path(
            &normalize_path(&opf.base_dir, &item.href)
                .rsplit_once('/')
                .map(|(dir, _)| dir.to_string())
                .unwrap_or_default(),
            &image_href,
        )
    };
    extract_image(&mut archive, &href, width)
}

pub fn extract_epub_cover(path: &Path, width: u32) -> Option<(Vec<u8>, u32, u32)> {
    let (mut archive, opf) = open_package(path)?;
    let href = opf
        .cover_id
        .as_ref()
        .and_then(|id| opf.manifest.get(id))
        .map(|item| normalize_path(&opf.base_dir, &item.href))
        .or_else(|| {
            opf.spine
                .iter()
                .find_map(|id| opf.manifest.get(id))
                .filter(|item| item.media_type.starts_with("image/"))
                .map(|item| normalize_path(&opf.base_dir, &item.href))
        })?;
    extract_image(&mut archive, &href, width)
}

pub fn read_epub_bytes(path: &Path) -> Option<Vec<u8>> {
    std::fs::read(path).ok()
}
