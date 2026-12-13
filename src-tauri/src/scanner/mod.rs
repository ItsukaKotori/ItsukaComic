//! 书库扫描器：发现图片卷与 PDF/EPUB 文档卷、解析卷元数据。

pub mod comic_info_xml;
pub mod document;
pub mod images;
pub mod metadata;

pub use document::{
    DocumentScan, MAX_IMAGE_DIMENSION, TEXT_OVERLAY_LIMIT, clear_document_scan_cache,
    encode_uri_component, epub_cover_ref, epub_page_ref, inspect_document, pdf_page_ref,
};
pub use images::{
    SUPPORTED_DOCUMENT_EXTENSIONS, SUPPORTED_EXTENSIONS, ScannedComic, has_supported_images,
    has_supported_volume_source, is_supported_document_file, is_supported_image_file, rescan_dirs,
    scan_comic_folder, scan_series_folder, scan_volume_path, scan_watched_root,
};
pub use metadata::{
    MAX_AUTHOR_LENGTH, MAX_TAG_LENGTH, MAX_TAGS, MAX_YEAR, MIN_YEAR, VolumeMetadata,
    apply_folder_year, empty_volume_metadata, merge_volume_metadata, normalize_volume_metadata,
    normalize_year, normalize_year_str, parse_folder_year, read_comic_info_metadata,
    split_tag_list,
};
