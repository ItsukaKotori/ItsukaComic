//! PDF 与 EPUB 文档元数据及结构检测，对应 Electron 的 `documentScanner.ts` /
//! `pdfDocument.ts` / `epubPackage.ts` / `pageRef.ts`。
//!
//! 仅做轻量元信息提取、页数/模式分类与加密检测，不渲染页面（渲染在 Plan 4）。

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use lopdf::{Dictionary, Document, Object, Stream};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use quick_xml::XmlVersion;
use quick_xml::escape::resolve_xml_entity;
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;
use zip::ZipArchive;

use crate::scanner::metadata::{
    VolumeMetadata, empty_volume_metadata, normalize_volume_metadata, normalize_year_str,
    split_tag_list,
};

/// 判定纯图片 EPUB 时单页允许叠加的最大可见文字长度（UTF-16 码元，与 JS `string.length` 一致）。
pub const TEXT_OVERLAY_LIMIT: usize = 20;

/// 渲染/提取图片的单边像素上限（与 `epubReader.ts` / `pdfDocument.ts` 保持一致；
/// 扫描阶段仅保留常量，不在此处栅格化）。
pub const MAX_IMAGE_DIMENSION: u32 = 16383;

/// 解压 XMP 或 EPUB 文本条目时的内存上限，避免恶意压缩炸弹耗尽内存。
const MAX_XMP_BYTES: usize = 4 * 1024 * 1024;
const MAX_EPUB_TEXT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_EPUB_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
/// 文档扫描结果 LRU 缓存条目上限，避免大书库反复重扫重复解析未改动的 PDF/EPUB。
const DOCUMENT_CACHE_MAX_ENTRIES: usize = 4096;

/// 对应 JS `encodeURIComponent` 的不编码字符集：字母数字及 `- _ . ! ~ * ' ( )`。
const JS_ENCODE_URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentScan {
    pub kind: String,
    pub page_count: usize,
    pub page_refs: Vec<String>,
    pub cover_path: Option<String>,
    pub epub_mode: Option<String>,
    pub issue: Option<String>,
    pub metadata: VolumeMetadata,
}

/// 与 JavaScript `encodeURIComponent` 等价的 UTF-8 百分号编码。
pub fn encode_uri_component(input: &str) -> String {
    utf8_percent_encode(input, JS_ENCODE_URI_COMPONENT).to_string()
}

pub fn pdf_page_ref(path: &str, page: usize) -> String {
    format!("pdf:{}#{page}", encode_uri_component(path))
}

pub fn epub_page_ref(path: &str, index: usize) -> String {
    format!("epub:{}#{index}", encode_uri_component(path))
}

pub fn epub_cover_ref(path: &str) -> String {
    format!("epubcover:{}", encode_uri_component(path))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: SystemTime,
    size: u64,
}

struct CachedDocumentScan {
    stamp: FileStamp,
    scan: Arc<DocumentScan>,
    last_used: u64,
}

struct DocumentScanCache {
    max_entries: usize,
    clock: u64,
    entries: HashMap<PathBuf, CachedDocumentScan>,
    lru: BTreeMap<u64, PathBuf>,
}

impl DocumentScanCache {
    fn new(max_entries: usize) -> Self {
        Self {
            max_entries,
            clock: 0,
            entries: HashMap::new(),
            lru: BTreeMap::new(),
        }
    }

    fn get(&mut self, path: &Path, stamp: FileStamp) -> Option<Arc<DocumentScan>> {
        let entry = self.entries.get_mut(path)?;
        if entry.stamp != stamp {
            return None;
        }
        let previous_tick = entry.last_used;
        self.clock += 1;
        let next_tick = self.clock;
        entry.last_used = next_tick;
        let scan = Arc::clone(&entry.scan);
        self.lru.remove(&previous_tick);
        self.lru.insert(next_tick, path.to_path_buf());
        Some(scan)
    }

    fn insert(&mut self, path: PathBuf, stamp: FileStamp, scan: Arc<DocumentScan>) {
        if self.max_entries == 0 {
            return;
        }
        if let Some(previous) = self.entries.remove(&path) {
            self.lru.remove(&previous.last_used);
        }
        while self.entries.len() >= self.max_entries {
            let Some((_, oldest)) = self.lru.pop_first() else {
                break;
            };
            self.entries.remove(&oldest);
        }
        self.clock += 1;
        let tick = self.clock;
        self.lru.insert(tick, path.clone());
        self.entries.insert(
            path,
            CachedDocumentScan {
                stamp,
                scan,
                last_used: tick,
            },
        );
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.lru.clear();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

fn document_scan_cache() -> &'static Mutex<DocumentScanCache> {
    static CACHE: OnceLock<Mutex<DocumentScanCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(DocumentScanCache::new(DOCUMENT_CACHE_MAX_ENTRIES)))
}

/// 清空进程内文档扫描结果缓存。
pub fn clear_document_scan_cache() {
    let mut cache = document_scan_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.clear();
}

/// 检测单个 PDF 或 EPUB 文件：页数、页引用、封面、EPUB 模式、元数据及不可打开原因。
/// 按 `(path, mtime, size)` 命中进程内有界 LRU 缓存，重复扫描未修改文件时不再重复解析。
pub fn inspect_document(path: &Path) -> DocumentScan {
    (*inspect_document_arc(path)).clone()
}

fn inspect_document_arc(path: &Path) -> Arc<DocumentScan> {
    inspect_document_with_cache(path, document_scan_cache(), parse_document)
}

fn parse_document(path: &Path, kind: &str) -> DocumentScan {
    if kind == "epub" {
        inspect_epub(path)
    } else {
        inspect_pdf(path)
    }
}

fn inspect_document_with_cache(
    path: &Path,
    cache: &Mutex<DocumentScanCache>,
    parse: impl FnOnce(&Path, &str) -> DocumentScan,
) -> Arc<DocumentScan> {
    let kind = file_kind(path);
    let Ok(meta) = fs::metadata(path) else {
        return Arc::new(empty_scan(kind, issue_for_kind(kind)));
    };
    if !meta.is_file() {
        return Arc::new(empty_scan(kind, issue_for_kind(kind)));
    }
    let stamp = meta.modified().ok().map(|modified| FileStamp {
        modified,
        size: meta.len(),
    });
    if let Some(stamp) = stamp {
        let mut guard = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(hit) = guard.get(path, stamp) {
            return hit;
        }
    }

    let scan = Arc::new(parse(path, kind));
    if let Some(stamp) = stamp {
        let mut guard = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(path.to_path_buf(), stamp, Arc::clone(&scan));
    }
    scan
}

fn file_kind(path: &Path) -> &'static str {
    let is_epub = path
        .extension()
        .is_some_and(|ext| ext.to_string_lossy().eq_ignore_ascii_case("epub"));
    if is_epub { "epub" } else { "pdf" }
}

fn issue_for_kind(kind: &str) -> &'static str {
    if kind == "epub" {
        "epub-invalid"
    } else {
        "pdf-invalid"
    }
}

fn empty_scan(kind: &str, issue: &str) -> DocumentScan {
    DocumentScan {
        kind: kind.to_string(),
        page_count: 0,
        page_refs: Vec::new(),
        cover_path: None,
        epub_mode: None,
        issue: Some(issue.to_string()),
        metadata: empty_volume_metadata(),
    }
}

// ---------------------------------------------------------------------------
// PDF 检测
// ---------------------------------------------------------------------------

fn inspect_pdf(path: &Path) -> DocumentScan {
    let doc = match Document::load(path) {
        Ok(doc) => doc,
        Err(err) => {
            let issue = if is_pdf_password_error(&err) {
                "pdf-password"
            } else {
                "pdf-invalid"
            };
            return empty_scan("pdf", issue);
        }
    };

    // lopdf 加载时会尝试空密码解密；若仍处于加密状态说明需要用户密码或受 DRM 保护。
    if doc.is_encrypted() {
        return empty_scan("pdf", "pdf-password");
    }

    let Ok(catalog) = doc.catalog() else {
        return empty_scan("pdf", "pdf-invalid");
    };
    if catalog
        .get_deref(b"Pages", &doc)
        .and_then(Object::as_dict)
        .is_err()
    {
        return empty_scan("pdf", "pdf-invalid");
    }

    let page_count = doc.page_iter().count();
    let path_str = path.to_string_lossy();
    let page_refs: Vec<String> = (0..page_count)
        .map(|index| pdf_page_ref(&path_str, index))
        .collect();
    let cover_path = page_refs.first().cloned();
    let metadata = read_pdf_metadata(&doc);

    DocumentScan {
        kind: "pdf".to_string(),
        page_count,
        page_refs,
        cover_path,
        epub_mode: None,
        issue: None,
        metadata,
    }
}

fn is_pdf_password_error(err: &lopdf::Error) -> bool {
    matches!(
        err,
        lopdf::Error::Decryption(_)
            | lopdf::Error::InvalidPassword
            | lopdf::Error::AlreadyEncrypted
            | lopdf::Error::UnsupportedSecurityHandler(_)
    )
}

fn read_pdf_metadata(doc: &Document) -> VolumeMetadata {
    let info = read_pdf_info_dict(doc);
    let xmp = read_pdf_xmp(doc).unwrap_or_default();

    let info_author = info
        .as_ref()
        .and_then(|dict| get_info_field(doc, dict, "Author"))
        .filter(|value| !value.trim().is_empty());
    let mut tags: Vec<String> = Vec::new();
    if let Some(dict) = info.as_ref() {
        if let Some(keywords) = get_info_field(doc, dict, "Keywords") {
            tags.extend(split_tag_list(&keywords).into_iter().map(str::to_string));
        }
        if let Some(subject) = get_info_field(doc, dict, "Subject") {
            tags.extend(split_tag_list(&subject).into_iter().map(str::to_string));
        }
    }
    let info_year = info.as_ref().and_then(|dict| {
        get_info_field(doc, dict, "CreationDate")
            .and_then(|value| normalize_year_str(&value))
            .or_else(|| {
                get_info_field(doc, dict, "ModDate").and_then(|value| normalize_year_str(&value))
            })
    });

    let xmp_author = xmp
        .creators
        .iter()
        .find(|value| !value.trim().is_empty())
        .cloned();
    for value in &xmp.keywords {
        tags.extend(split_tag_list(value).into_iter().map(str::to_string));
    }
    for value in &xmp.subjects {
        tags.extend(split_tag_list(value).into_iter().map(str::to_string));
    }
    let xmp_year = xmp
        .create_date
        .as_deref()
        .and_then(normalize_year_str)
        .or_else(|| xmp.modify_date.as_deref().and_then(normalize_year_str))
        .or_else(|| xmp.dc_date.as_deref().and_then(normalize_year_str))
        .or_else(|| xmp.pdf_create_date.as_deref().and_then(normalize_year_str));

    let author = info_author.or(xmp_author);
    normalize_volume_metadata(info_year.or(xmp_year), author.as_deref(), &tags)
}

fn read_pdf_info_dict(doc: &Document) -> Option<&Dictionary> {
    let info_obj = doc.trailer.get(b"Info").ok()?;
    let resolved = doc.dereference(info_obj).ok()?.1;
    resolved.as_dict().ok()
}

fn get_info_field(doc: &Document, info: &Dictionary, name: &str) -> Option<String> {
    let value = info.iter().find_map(|(key, val)| {
        let key_str = std::str::from_utf8(key).ok()?;
        key_str.eq_ignore_ascii_case(name).then_some(val)
    })?;
    let resolved = doc.dereference(value).ok()?.1;
    decode_pdf_text(resolved)
}

fn decode_pdf_text(obj: &Object) -> Option<String> {
    if let Ok(text) = lopdf::decode_text_string(obj) {
        return Some(text);
    }
    let bytes = obj.as_str().ok()?;
    Some(decode_bom_bytes(bytes))
}

#[derive(Debug, Default)]
struct XmpFields {
    creators: Vec<String>,
    keywords: Vec<String>,
    subjects: Vec<String>,
    create_date: Option<String>,
    modify_date: Option<String>,
    dc_date: Option<String>,
    pdf_create_date: Option<String>,
}

fn read_pdf_xmp(doc: &Document) -> Option<XmpFields> {
    let catalog = doc.catalog().ok()?;
    let meta_obj = catalog.get(b"Metadata").ok()?;
    let resolved = doc.dereference(meta_obj).ok()?.1;
    let stream = resolved.as_stream().ok()?;
    let bytes = read_xmp_stream_bytes(stream)?;
    let xml = decode_bom_bytes(&bytes);
    Some(parse_xmp_metadata(&xml))
}

fn read_xmp_stream_bytes(stream: &Stream) -> Option<Vec<u8>> {
    if stream.is_compressed() {
        stream.decompressed_content_with_limit(MAX_XMP_BYTES).ok()
    } else if stream.content.len() <= MAX_XMP_BYTES {
        Some(stream.content.clone())
    } else {
        None
    }
}

fn decode_bom_bytes(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(b"\xFE\xFF") {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| u16::from_be_bytes(pair))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = bytes.strip_prefix(b"\xFF\xFE") {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| u16::from_le_bytes(pair))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let stripped = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    String::from_utf8_lossy(stripped).into_owned()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum XmpTarget {
    Creator,
    Keywords,
    Subject,
    CreateDate,
    ModifyDate,
    DcDate,
    PdfCreateDate,
}

impl XmpTarget {
    fn from_name(lower: &str) -> Option<Self> {
        match lower {
            "dc:creator" => Some(Self::Creator),
            "pdf:keywords" => Some(Self::Keywords),
            "dc:subject" => Some(Self::Subject),
            "xmp:createdate" | "xap:createdate" => Some(Self::CreateDate),
            "xmp:modifydate" | "xap:modifydate" => Some(Self::ModifyDate),
            "dc:date" => Some(Self::DcDate),
            "pdf:createdate" => Some(Self::PdfCreateDate),
            _ => None,
        }
    }
}

fn parse_xmp_metadata(raw: &str) -> XmpFields {
    let trimmed = raw
        .strip_prefix('\u{FEFF}')
        .unwrap_or(raw)
        .trim_start_matches(|ch| ch != '<');
    let mut reader = Reader::from_str(trimmed);
    let mut fields = XmpFields::default();

    let mut in_description: usize = 0;
    let mut active_target: Option<(XmpTarget, usize)> = None;
    let mut in_li = false;
    let mut li_text = String::new();
    let mut li_items: Vec<String> = Vec::new();
    let mut direct_text = String::new();
    let mut depth: usize = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                let tag = qname_lower(e.name().as_ref());
                if tag == "rdf:description" {
                    in_description += 1;
                    collect_xmp_description_attrs(&e, &mut fields);
                } else if in_description > 0 {
                    if active_target.is_none() {
                        if let Some(target) = XmpTarget::from_name(&tag) {
                            active_target = Some((target, depth));
                            li_items.clear();
                            direct_text.clear();
                            in_li = false;
                        }
                    } else if tag == "rdf:li" {
                        in_li = true;
                        li_text.clear();
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = qname_lower(e.name().as_ref());
                if tag == "rdf:description" {
                    collect_xmp_description_attrs(&e, &mut fields);
                }
            }
            Ok(Event::Text(e)) => {
                let text = e.xml10_content();
                if in_li {
                    li_text.push_str(&text);
                } else if active_target.is_some() {
                    direct_text.push_str(&text);
                }
            }
            Ok(Event::CData(e)) => {
                let text = e.xml10_content();
                if in_li {
                    li_text.push_str(&text);
                } else if active_target.is_some() {
                    direct_text.push_str(&text);
                }
            }
            Ok(Event::GeneralRef(e)) => {
                let resolved = resolve_xml_ref(&e);
                if in_li {
                    li_text.push_str(&resolved);
                } else if active_target.is_some() {
                    direct_text.push_str(&resolved);
                }
            }
            Ok(Event::End(e)) => {
                let tag = qname_lower(e.name().as_ref());
                if in_li && tag == "rdf:li" {
                    let value = li_text.trim().to_string();
                    if !value.is_empty() {
                        li_items.push(value);
                    }
                    li_text.clear();
                    in_li = false;
                }
                if let Some((target, target_depth)) = active_target
                    && depth == target_depth
                {
                    let values = if !li_items.is_empty() {
                        std::mem::take(&mut li_items)
                    } else {
                        let text = direct_text.trim().to_string();
                        if text.is_empty() {
                            Vec::new()
                        } else {
                            vec![text]
                        }
                    };
                    apply_xmp_values(target, values, &mut fields);
                    active_target = None;
                    direct_text.clear();
                }
                if tag == "rdf:description" {
                    in_description = in_description.saturating_sub(1);
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    fields
}

fn collect_xmp_description_attrs(element: &BytesStart<'_>, fields: &mut XmpFields) {
    for attr in element.attributes().flatten() {
        let key = qname_lower(attr.key.as_ref());
        let Some(target) = XmpTarget::from_name(&key) else {
            continue;
        };
        let Ok(value) = attr.normalized_value(XmlVersion::Implicit1_0) else {
            continue;
        };
        let trimmed = value.trim().to_string();
        if !trimmed.is_empty() {
            apply_xmp_values(target, vec![trimmed], fields);
        }
    }
}

fn apply_xmp_values(target: XmpTarget, values: Vec<String>, fields: &mut XmpFields) {
    if values.is_empty() {
        return;
    }
    match target {
        XmpTarget::Creator => fields.creators.extend(values),
        XmpTarget::Keywords => fields.keywords.extend(values),
        XmpTarget::Subject => fields.subjects.extend(values),
        XmpTarget::CreateDate => fields.create_date = Some(values.join(" ")),
        XmpTarget::ModifyDate => fields.modify_date = Some(values.join(" ")),
        XmpTarget::DcDate => fields.dc_date = Some(values.join(" ")),
        XmpTarget::PdfCreateDate => fields.pdf_create_date = Some(values.join(" ")),
    }
}

// ---------------------------------------------------------------------------
// EPUB 检测
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct EpubManifestItem {
    id: String,
    media_type: String,
    properties: String,
    path: String,
}

#[derive(Debug, Clone)]
struct EpubSpineItem {
    index: usize,
    item: EpubManifestItem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EpubLayout {
    PrePaginated,
    Reflowable,
}

#[derive(Debug)]
struct EpubPackage {
    spine: Vec<EpubSpineItem>,
    cover_path: Option<String>,
    layout: Option<EpubLayout>,
    content_encrypted: bool,
    metadata: VolumeMetadata,
}

#[derive(Debug, Clone)]
struct ParsedSpineMarkup {
    image_path: Option<String>,
    image_count: usize,
    text_utf16_len: usize,
}

#[derive(Debug)]
struct SpineContent {
    spine_index: usize,
    image_path: Option<String>,
    image_count: usize,
    text_utf16_len: usize,
}

#[derive(Debug, Clone, Copy)]
struct EpubReadBudget {
    max_entry_bytes: u64,
    remaining_total_bytes: u64,
}

impl EpubReadBudget {
    fn new(max_entry_bytes: u64, max_total_bytes: u64) -> Self {
        Self {
            max_entry_bytes,
            remaining_total_bytes: max_total_bytes,
        }
    }
}

fn inspect_epub(path: &Path) -> DocumentScan {
    inspect_epub_with_budget(
        path,
        EpubReadBudget::new(MAX_EPUB_TEXT_BYTES, MAX_EPUB_TOTAL_BYTES),
    )
}

fn inspect_epub_with_budget(path: &Path, mut budget: EpubReadBudget) -> DocumentScan {
    let Ok(file) = File::open(path) else {
        return empty_scan("epub", "epub-invalid");
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return empty_scan("epub", "epub-invalid");
    };

    let entry_index = index_zip_entries(&archive);
    let Ok(pkg) = read_epub_package(&mut archive, &entry_index, &mut budget) else {
        return empty_scan("epub", "epub-invalid");
    };

    if pkg.content_encrypted {
        return empty_scan("epub", "epub-drm");
    }
    if pkg.spine.is_empty() {
        return empty_scan("epub", "epub-empty");
    }

    let mut parsed_cache: HashMap<String, ParsedSpineMarkup> = HashMap::new();
    let mut contents = Vec::with_capacity(pkg.spine.len());
    for spine_item in &pkg.spine {
        if spine_item.item.media_type.starts_with("image/") {
            contents.push(SpineContent {
                spine_index: spine_item.index,
                image_path: Some(spine_item.item.path.clone()),
                image_count: 1,
                text_utf16_len: 0,
            });
            continue;
        }
        let cache_key = normalize_entry_path(&spine_item.item.path);
        let parsed = if let Some(cached) = parsed_cache.get(&cache_key) {
            cached.clone()
        } else {
            let Ok(entry_bytes) = read_zip_entry(
                &mut archive,
                &entry_index,
                &spine_item.item.path,
                &mut budget,
            ) else {
                return empty_scan("epub", "epub-invalid");
            };
            let markup = entry_bytes
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            let parsed = parse_spine_markup(&spine_item.item.path, &markup);
            parsed_cache.insert(cache_key, parsed.clone());
            parsed
        };
        contents.push(SpineContent {
            spine_index: spine_item.index,
            image_path: parsed.image_path,
            image_count: parsed.image_count,
            text_utf16_len: parsed.text_utf16_len,
        });
    }

    let has_images = contents.iter().any(|c| c.image_path.is_some());
    let has_text = contents.iter().any(|c| c.text_utf16_len > 0);
    if !has_images && !has_text {
        return empty_scan("epub", "epub-empty");
    }

    let path_str = path.to_string_lossy();
    let cover = pkg.cover_path.as_ref().map(|_| epub_cover_ref(&path_str));
    let non_image_mode = if pkg.layout == Some(EpubLayout::PrePaginated) {
        "fixed"
    } else {
        "reflowable"
    };

    if !has_images {
        return DocumentScan {
            kind: "epub".to_string(),
            page_count: pkg.spine.len(),
            page_refs: Vec::new(),
            cover_path: cover,
            epub_mode: Some(non_image_mode.to_string()),
            issue: None,
            metadata: pkg.metadata,
        };
    }

    let first_image = contents
        .iter()
        .position(|c| c.image_path.is_some())
        .unwrap_or(0);
    let last_image = contents
        .iter()
        .rposition(|c| c.image_path.is_some())
        .unwrap_or(0);
    let retained = &contents[first_image..=last_image];
    let outside_has_substantial_text = contents[..first_image]
        .iter()
        .chain(&contents[last_image + 1..])
        .any(|c| c.text_utf16_len > TEXT_OVERLAY_LIMIT);

    let image_only = !outside_has_substantial_text
        && !retained.is_empty()
        && retained.iter().all(|c| {
            c.image_path.is_some() && c.image_count == 1 && c.text_utf16_len <= TEXT_OVERLAY_LIMIT
        });

    if image_only {
        let page_refs: Vec<String> = retained
            .iter()
            .map(|c| epub_page_ref(&path_str, c.spine_index))
            .collect();
        return DocumentScan {
            kind: "epub".to_string(),
            page_count: page_refs.len(),
            cover_path: cover.or_else(|| page_refs.first().cloned()),
            page_refs,
            epub_mode: Some("images".to_string()),
            issue: None,
            metadata: pkg.metadata,
        };
    }

    DocumentScan {
        kind: "epub".to_string(),
        page_count: pkg.spine.len(),
        page_refs: Vec::new(),
        cover_path: cover,
        epub_mode: Some(non_image_mode.to_string()),
        issue: None,
        metadata: pkg.metadata,
    }
}

fn index_zip_entries(archive: &ZipArchive<File>) -> HashMap<String, usize> {
    let mut map = HashMap::with_capacity(archive.len());
    for idx in 0..archive.len() {
        if let Some(Ok(name)) = archive.name_for_index(idx) {
            let key = normalize_entry_path(&name);
            if !key.is_empty() {
                map.insert(key, idx);
            }
        }
    }
    map
}

/// 读取 zip 中指定规范化路径的条目；条目不存在返回 `Ok(None)`，解密/解压失败或超出单条/总量上限返回 `Err(())`。
fn read_zip_entry(
    archive: &mut ZipArchive<File>,
    entry_index: &HashMap<String, usize>,
    entry_path: &str,
    budget: &mut EpubReadBudget,
) -> Result<Option<Vec<u8>>, ()> {
    let key = normalize_entry_path(entry_path);
    let Some(&idx) = entry_index.get(&key) else {
        return Ok(None);
    };
    let entry = archive.by_index(idx).map_err(|_| ())?;
    let allowed = budget.max_entry_bytes.min(budget.remaining_total_bytes);
    let mut buf = Vec::new();
    entry
        .take(allowed.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|_| ())?;
    if (buf.len() as u64) > allowed {
        return Err(());
    }
    budget.remaining_total_bytes = budget
        .remaining_total_bytes
        .saturating_sub(buf.len() as u64);
    Ok(Some(buf))
}

fn read_epub_package(
    archive: &mut ZipArchive<File>,
    entry_index: &HashMap<String, usize>,
    budget: &mut EpubReadBudget,
) -> Result<EpubPackage, ()> {
    let container_bytes =
        read_zip_entry(archive, entry_index, "META-INF/container.xml", budget)?.ok_or(())?;
    let container_xml = String::from_utf8_lossy(&container_bytes);
    let opf_path = parse_container_opf_path(&container_xml).ok_or(())?;
    let opf_key = normalize_entry_path(&opf_path);
    if opf_key.is_empty() {
        return Err(());
    }

    let opf_bytes = read_zip_entry(archive, entry_index, &opf_key, budget)?.ok_or(())?;
    let opf_xml = String::from_utf8_lossy(&opf_bytes);
    let opf_dir = match posix_dirname(&opf_path) {
        "." => "",
        dir => dir,
    };

    let parsed = parse_opf(&opf_xml, opf_dir).ok_or(())?;
    let encryption_bytes = read_zip_entry(archive, entry_index, "META-INF/encryption.xml", budget)?;
    let content_encrypted = encryption_bytes.is_some_and(|bytes| {
        let xml = String::from_utf8_lossy(&bytes);
        has_content_encryption(&xml, &parsed.manifest)
    });

    Ok(EpubPackage {
        spine: parsed.spine,
        cover_path: parsed.cover_path,
        layout: parsed.layout,
        content_encrypted,
        metadata: parsed.metadata,
    })
}

fn parse_container_opf_path(xml: &str) -> Option<String> {
    let xml = xml.strip_prefix('\u{FEFF}').unwrap_or(xml);
    let mut reader = Reader::from_str(xml);
    let mut in_container = false;
    let mut in_rootfiles = false;
    let mut depth: usize = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                let name = e.name();
                let local = local_name(name.as_ref());
                if depth == 1 && local == "container" {
                    in_container = true;
                } else if depth == 2 && in_container && local == "rootfiles" {
                    in_rootfiles = true;
                } else if depth == 3
                    && in_rootfiles
                    && local == "rootfile"
                    && let Some(full_path) = attr_value(&e, "full-path")
                    && !full_path.is_empty()
                {
                    return Some(full_path);
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if depth == 2
                    && in_rootfiles
                    && local == "rootfile"
                    && let Some(full_path) = attr_value(&e, "full-path")
                    && !full_path.is_empty()
                {
                    return Some(full_path);
                }
            }
            Ok(Event::End(_)) => {
                if depth == 2 {
                    in_rootfiles = false;
                } else if depth == 1 {
                    in_container = false;
                }
                depth = depth.checked_sub(1)?;
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }
    None
}

struct ParsedOpf {
    manifest: Vec<EpubManifestItem>,
    spine: Vec<EpubSpineItem>,
    cover_path: Option<String>,
    layout: Option<EpubLayout>,
    metadata: VolumeMetadata,
}

struct OpfMetaTag {
    name: String,
    content: String,
    property: String,
    text: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OpfSection {
    Metadata,
    Manifest,
    Spine,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OpfMetaField {
    Meta,
    Creator,
    Date,
    Subject,
}

fn parse_opf(xml: &str, opf_dir: &str) -> Option<ParsedOpf> {
    let xml = xml.strip_prefix('\u{FEFF}').unwrap_or(xml);
    let mut reader = Reader::from_str(xml);

    let mut depth: usize = 0;
    let mut has_package = false;
    let mut section: Option<OpfSection> = None;
    let mut active_meta: Option<OpfMetaField> = None;
    let mut pending_meta_tag: Option<OpfMetaTag> = None;
    let mut active_text = String::new();

    let mut metas: Vec<OpfMetaTag> = Vec::new();
    let mut creators: Vec<String> = Vec::new();
    let mut dates: Vec<String> = Vec::new();
    let mut subjects: Vec<String> = Vec::new();
    let mut manifest: Vec<EpubManifestItem> = Vec::new();
    let mut spine_idrefs: Vec<String> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                let name = e.name();
                let local = local_name(name.as_ref());
                if depth == 1 {
                    if local != "package" {
                        return None;
                    }
                    has_package = true;
                } else if depth == 2 && has_package {
                    section = match local {
                        "metadata" => Some(OpfSection::Metadata),
                        "manifest" => Some(OpfSection::Manifest),
                        "spine" => Some(OpfSection::Spine),
                        _ => None,
                    };
                } else if depth == 3 {
                    match section {
                        Some(OpfSection::Metadata) => {
                            active_text.clear();
                            active_meta = match local {
                                "meta" => {
                                    pending_meta_tag = Some(OpfMetaTag {
                                        name: attr_value(&e, "name").unwrap_or_default(),
                                        content: attr_value(&e, "content").unwrap_or_default(),
                                        property: attr_value(&e, "property").unwrap_or_default(),
                                        text: String::new(),
                                    });
                                    Some(OpfMetaField::Meta)
                                }
                                "creator" => Some(OpfMetaField::Creator),
                                "date" => Some(OpfMetaField::Date),
                                "subject" => Some(OpfMetaField::Subject),
                                _ => None,
                            };
                        }
                        Some(OpfSection::Manifest) if local == "item" => {
                            push_manifest_item(&e, opf_dir, &mut manifest);
                        }
                        Some(OpfSection::Spine) if local == "itemref" => {
                            if let Some(idref) = attr_value(&e, "idref") {
                                spine_idrefs.push(idref);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if depth == 0 && local == "package" {
                    has_package = true;
                } else if depth == 2 {
                    match section {
                        Some(OpfSection::Metadata) if local == "meta" => {
                            metas.push(OpfMetaTag {
                                name: attr_value(&e, "name").unwrap_or_default(),
                                content: attr_value(&e, "content").unwrap_or_default(),
                                property: attr_value(&e, "property").unwrap_or_default(),
                                text: String::new(),
                            });
                        }
                        Some(OpfSection::Manifest) if local == "item" => {
                            push_manifest_item(&e, opf_dir, &mut manifest);
                        }
                        Some(OpfSection::Spine) if local == "itemref" => {
                            if let Some(idref) = attr_value(&e, "idref") {
                                spine_idrefs.push(idref);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if active_meta.is_some() {
                    active_text.push_str(&e.xml10_content());
                }
            }
            Ok(Event::CData(e)) => {
                if active_meta.is_some() {
                    active_text.push_str(&e.xml10_content());
                }
            }
            Ok(Event::GeneralRef(e)) => {
                if active_meta.is_some() {
                    active_text.push_str(&resolve_xml_ref(&e));
                }
            }
            Ok(Event::End(_)) => {
                if depth == 3 {
                    if let Some(field) = active_meta.take() {
                        let text = std::mem::take(&mut active_text);
                        match field {
                            OpfMetaField::Meta => {
                                if let Some(mut tag) = pending_meta_tag.take() {
                                    tag.text = text;
                                    metas.push(tag);
                                }
                            }
                            OpfMetaField::Creator => creators.push(text),
                            OpfMetaField::Date => dates.push(text),
                            OpfMetaField::Subject => subjects.push(text),
                        }
                    }
                    active_text.clear();
                } else if depth == 2 {
                    section = None;
                }
                depth = depth.checked_sub(1)?;
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    if !has_package {
        return None;
    }

    let mut spine = Vec::new();
    for idref in spine_idrefs {
        if let Some(item) = manifest.iter().find(|candidate| candidate.id == idref) {
            spine.push(EpubSpineItem {
                index: spine.len(),
                item: item.clone(),
            });
        }
    }

    let cover_path = find_cover_path(&manifest, &metas);
    let layout = find_layout(&metas);
    let metadata = build_epub_metadata(&creators, &dates, &subjects);

    Some(ParsedOpf {
        manifest,
        spine,
        cover_path,
        layout,
        metadata,
    })
}

fn push_manifest_item(e: &BytesStart<'_>, opf_dir: &str, manifest: &mut Vec<EpubManifestItem>) {
    let id = attr_value(e, "id").unwrap_or_default();
    let href = attr_value(e, "href").unwrap_or_default();
    let media_type = attr_value(e, "media-type").unwrap_or_default();
    let properties = attr_value(e, "properties").unwrap_or_default();
    let path = resolve_epub_path(opf_dir, &href);
    if !id.is_empty() && !path.is_empty() {
        manifest.push(EpubManifestItem {
            id,
            media_type,
            properties,
            path,
        });
    }
}

fn find_cover_path(manifest: &[EpubManifestItem], metas: &[OpfMetaTag]) -> Option<String> {
    if let Some(cover_meta) = metas.iter().find(|meta| meta.name == "cover")
        && let Some(item) = manifest
            .iter()
            .find(|candidate| candidate.id == cover_meta.content)
    {
        return Some(item.path.clone());
    }
    manifest
        .iter()
        .find(|item| {
            item.properties
                .split_whitespace()
                .any(|p| p == "cover-image")
        })
        .map(|item| item.path.clone())
}

fn find_layout(metas: &[OpfMetaTag]) -> Option<EpubLayout> {
    for meta in metas {
        if meta.property == "rendition:layout" {
            let raw = if !meta.text.trim().is_empty() {
                meta.text.trim()
            } else {
                meta.content.trim()
            };
            match raw {
                "pre-paginated" => return Some(EpubLayout::PrePaginated),
                "reflowable" => return Some(EpubLayout::Reflowable),
                _ => {}
            }
        }
        if meta.name == "fixed-layout" {
            let raw = if !meta.content.trim().is_empty() {
                meta.content.trim()
            } else {
                meta.text.trim()
            };
            if raw.eq_ignore_ascii_case("true") || raw.eq_ignore_ascii_case("yes") {
                return Some(EpubLayout::PrePaginated);
            }
        }
    }
    None
}

fn build_epub_metadata(
    creators: &[String],
    dates: &[String],
    subjects: &[String],
) -> VolumeMetadata {
    let author = creators
        .iter()
        .find(|value| !value.trim().is_empty())
        .map(String::as_str);
    let year = dates.iter().find_map(|value| normalize_year_str(value));
    let tags: Vec<&str> = subjects
        .iter()
        .flat_map(|value| split_tag_list(value))
        .collect();
    normalize_volume_metadata(year, author, &tags)
}

fn has_content_encryption(xml: &str, manifest: &[EpubManifestItem]) -> bool {
    let xml = xml.strip_prefix('\u{FEFF}').unwrap_or(xml);
    let mut reader = Reader::from_str(xml);

    let mut depth: usize = 0;
    let mut in_encrypted_data = false;
    let mut algorithm = String::new();
    let mut uri = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                let name = e.name();
                let local = local_name(name.as_ref());
                if local.eq_ignore_ascii_case("EncryptedData") {
                    if in_encrypted_data {
                        return true;
                    }
                    in_encrypted_data = true;
                    algorithm.clear();
                    uri.clear();
                } else if in_encrypted_data {
                    capture_encryption_attrs(&e, local, &mut algorithm, &mut uri);
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if local.eq_ignore_ascii_case("EncryptedData") {
                    return true;
                } else if in_encrypted_data {
                    capture_encryption_attrs(&e, local, &mut algorithm, &mut uri);
                }
            }
            Ok(Event::End(e)) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if in_encrypted_data && local.eq_ignore_ascii_case("EncryptedData") {
                    in_encrypted_data = false;
                    if is_encrypted_content_entry(&algorithm, &uri, manifest) {
                        return true;
                    }
                }
                let Some(next_depth) = depth.checked_sub(1) else {
                    return true;
                };
                depth = next_depth;
            }
            Ok(Event::Eof) => break,
            Err(_) => return true,
            _ => {}
        }
    }

    in_encrypted_data || depth != 0
}

fn capture_encryption_attrs(
    e: &BytesStart<'_>,
    local: &str,
    algorithm: &mut String,
    uri: &mut String,
) {
    if local.eq_ignore_ascii_case("EncryptionMethod")
        && algorithm.is_empty()
        && let Some(val) = attr_value_ignore_case(e, "Algorithm")
    {
        *algorithm = val;
    } else if local.eq_ignore_ascii_case("CipherReference")
        && uri.is_empty()
        && let Some(val) = attr_value_ignore_case(e, "URI")
    {
        *uri = val;
    }
}

fn is_encrypted_content_entry(algorithm: &str, uri: &str, manifest: &[EpubManifestItem]) -> bool {
    if algorithm == "http://www.idpf.org/2008/embedding"
        || algorithm == "http://ns.adobe.com/pdf/enc#RC"
    {
        return false;
    }
    if !uri.is_empty() {
        let normalized = normalize_entry_path(uri);
        if let Some(item) = manifest.iter().find(|c| c.path == normalized)
            && is_font_media_type(&item.media_type)
        {
            return false;
        }
    }
    true
}

fn is_font_media_type(media_type: &str) -> bool {
    let lower = media_type.to_ascii_lowercase();
    lower.starts_with("font/")
        || lower == "application/vnd.ms-opentype"
        || lower == "application/font-woff"
        || lower == "application/font-sfnt"
}

fn parse_spine_markup(item_path: &str, markup: &str) -> ParsedSpineMarkup {
    let hrefs = extract_image_hrefs(markup);
    let base_dir = posix_dirname(item_path);
    let image_path = hrefs
        .first()
        .map(|href| resolve_epub_path(base_dir, href))
        .filter(|resolved| !resolved.is_empty());

    ParsedSpineMarkup {
        image_path,
        image_count: hrefs.len(),
        text_utf16_len: visible_text(markup).encode_utf16().count(),
    }
}

// ---------------------------------------------------------------------------
// EPUB 路径、图片引用与可见文本解析（对齐 epubPackage.ts）
// ---------------------------------------------------------------------------

fn resolve_epub_path(base_dir: &str, href: &str) -> String {
    let Some(decoded) = decode_uri_component(href) else {
        return String::new();
    };
    let absolute = decoded.starts_with('/');
    let without_fragment = decoded.split('#').next().unwrap_or("");
    let without_query = without_fragment.split('?').next().unwrap_or("");
    let clean = without_query.trim_start_matches('/');
    if clean.is_empty() {
        return String::new();
    }
    let combined = if absolute || base_dir.is_empty() || base_dir == "." {
        clean.to_string()
    } else {
        format!("{base_dir}/{clean}")
    };
    let joined = posix_normalize(&combined);
    if joined.is_empty() || joined == "." || joined == ".." || joined.starts_with("../") {
        return String::new();
    }
    joined
}

fn normalize_entry_path(path: &str) -> String {
    let clean = path.trim_start_matches('/');
    if clean.is_empty() {
        return String::new();
    }
    let normalized = posix_normalize(clean);
    if normalized.is_empty()
        || normalized == "."
        || normalized == ".."
        || normalized.starts_with("../")
    {
        return String::new();
    }
    normalized
}

fn posix_dirname(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return if path.starts_with('/') { "/" } else { "." };
    }
    match trimmed.rfind('/') {
        Some(0) => "/",
        Some(idx) => &trimmed[..idx],
        None => ".",
    }
}

fn posix_normalize(path: &str) -> String {
    if path.is_empty() {
        return ".".to_string();
    }
    let is_abs = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if let Some(&last) = parts.last()
                    && last != ".."
                {
                    parts.pop();
                } else if !is_abs {
                    parts.push("..");
                }
            }
            seg => parts.push(seg),
        }
    }
    let joined = parts.join("/");
    if is_abs {
        format!("/{joined}")
    } else if joined.is_empty() {
        ".".to_string()
    } else {
        joined
    }
}

/// 严格对齐 JS `decodeURIComponent`：非法 `%` 转义或无效 UTF-8 返回 `None`。
pub(crate) fn decode_uri_component(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0;
    while idx < bytes.len() {
        if bytes[idx] == b'%' {
            if idx + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_digit(bytes[idx + 1])?;
            let lo = hex_digit(bytes[idx + 2])?;
            out.push((hi << 4) | lo);
            idx += 3;
        } else {
            out.push(bytes[idx]);
            idx += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn extract_image_hrefs(markup: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = markup.as_bytes();
    let mut i = 0;

    // 1. 提取 <img> / <image> 标签里的 xlink:href / href / src
    while i < bytes.len() {
        let Some(rel_lt) = markup[i..].find('<') else {
            break;
        };
        let tag_start = i + rel_lt;
        let Some(rel_gt) = markup[tag_start + 1..].find('>') else {
            break;
        };
        let tag_end = tag_start + 1 + rel_gt;
        let tag_body = &markup[tag_start + 1..tag_end];

        if let Some(after_name) = strip_img_tag_name(tag_body)
            && let Some(href) = find_first_image_attr(after_name)
            && !href.is_empty()
        {
            out.push(href.to_string());
        }
        i = tag_end + 1;
    }

    // 2. 提取 CSS url(...) 里的图片引用（固定版式常见 background-image）
    let mut pos = 0;
    while pos < bytes.len() {
        let Some(url_start) = find_ascii_case_insensitive(&markup[pos..], "url(") else {
            break;
        };
        let content_start = pos + url_start + 4;
        let Some(rel_close) = markup[content_start..].find(')') else {
            break;
        };
        let raw = markup[content_start..content_start + rel_close].trim();
        let unquoted = strip_matching_quotes(raw).trim();
        if !unquoted.is_empty()
            && is_image_href(unquoted)
            && !out.iter().any(|existing| existing == unquoted)
        {
            out.push(unquoted.to_string());
        }
        pos = content_start + rel_close + 1;
    }

    out
}

fn strip_img_tag_name(tag_body: &str) -> Option<&str> {
    let bytes = tag_body.as_bytes();
    for prefix in ["image", "img"] {
        if bytes.len() >= prefix.len()
            && bytes[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
        {
            let rest = &tag_body[prefix.len()..];
            if rest.is_empty()
                || rest
                    .as_bytes()
                    .first()
                    .is_some_and(|b| !b.is_ascii_alphanumeric() && *b != b'_')
            {
                return Some(rest);
            }
        }
    }
    None
}

fn find_first_image_attr(attrs: &str) -> Option<&str> {
    let bytes = attrs.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && !is_attr_name_char(bytes[i]) {
            i += 1;
        }
        let name_start = i;
        while i < bytes.len() && is_attr_name_char(bytes[i]) {
            i += 1;
        }
        let name = &attrs[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                let val_start = i + 1;
                if let Some(rel_end) = attrs[val_start..].find(quote as char) {
                    let val = &attrs[val_start..val_start + rel_end];
                    i = val_start + rel_end + 1;
                    if name.eq_ignore_ascii_case("xlink:href")
                        || name.eq_ignore_ascii_case("href")
                        || name.eq_ignore_ascii_case("src")
                    {
                        return Some(val);
                    }
                    continue;
                }
            }
        }
    }
    None
}

fn is_attr_name_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b':')
}

fn strip_matching_quotes(value: &str) -> &str {
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

fn is_image_href(href: &str) -> bool {
    let bytes = href.as_bytes();
    if bytes.len() >= 5 && bytes[..5].eq_ignore_ascii_case(b"data:") {
        return false;
    }
    let clean = href
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]
        .iter()
        .any(|ext| clean.ends_with(ext))
}

fn visible_text(markup: &str) -> String {
    let mut cleaned = strip_html_blocks(markup, "head");
    cleaned = strip_html_blocks(&cleaned, "script");
    cleaned = strip_html_blocks(&cleaned, "style");
    cleaned = strip_html_comments(&cleaned);
    let without_tags = strip_html_tags(&cleaned);
    let decoded = decode_html_entities(&without_tags);
    decoded
        .split(|c: char| c.is_whitespace() || c == '\u{FEFF}')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_html_blocks(input: &str, tag: &str) -> String {
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;

    while pos < input.len() {
        let Some(rel_open) = find_ascii_case_insensitive(&input[pos..], &open_prefix) else {
            out.push_str(&input[pos..]);
            break;
        };
        let open_idx = pos + rel_open;
        let after_name = open_idx + open_prefix.len();
        let boundary_ok = input
            .as_bytes()
            .get(after_name)
            .is_none_or(|b| !b.is_ascii_alphanumeric() && *b != b'_');
        if !boundary_ok {
            out.push_str(&input[pos..after_name]);
            pos = after_name;
            continue;
        }
        let Some(rel_close) = find_ascii_case_insensitive(&input[after_name..], &close_tag) else {
            out.push_str(&input[pos..]);
            break;
        };
        out.push_str(&input[pos..open_idx]);
        out.push(' ');
        pos = after_name + rel_close + close_tag.len();
    }
    out
}

fn strip_html_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let Some(rel_start) = input[pos..].find("<!--") else {
            out.push_str(&input[pos..]);
            break;
        };
        let start = pos + rel_start;
        let Some(rel_end) = input[start + 4..].find("-->") else {
            out.push_str(&input[pos..]);
            break;
        };
        out.push_str(&input[pos..start]);
        out.push(' ');
        pos = start + 4 + rel_end + 3;
    }
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let Some(rel_lt) = input[pos..].find('<') else {
            out.push_str(&input[pos..]);
            break;
        };
        let lt = pos + rel_lt;
        let Some(rel_gt) = input[lt + 1..].find('>') else {
            out.push_str(&input[pos..]);
            break;
        };
        if rel_gt == 0 {
            out.push_str(&input[pos..lt + 2]);
            pos = lt + 2;
            continue;
        }
        out.push_str(&input[pos..lt]);
        out.push(' ');
        pos = lt + 1 + rel_gt + 1;
    }
    out
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let Some(rel_amp) = input[pos..].find('&') else {
            out.push_str(&input[pos..]);
            break;
        };
        let amp = pos + rel_amp;
        out.push_str(&input[pos..amp]);
        let rest = &input[amp + 1..];
        let rest_bytes = rest.as_bytes();
        let mut scan = 0;
        while scan < rest_bytes.len() {
            let b = rest_bytes[scan];
            if (scan == 0 && b == b'#') || b.is_ascii_alphanumeric() {
                scan += 1;
            } else {
                break;
            }
        }
        if scan > 0 && rest_bytes.get(scan) == Some(&b';') {
            let entity = &rest[..scan];
            if let Some(decoded) = decode_single_entity(entity) {
                out.push_str(&decoded);
            } else {
                out.push_str(&input[amp..amp + 1 + scan + 1]);
            }
            pos = amp + 1 + scan + 1;
        } else {
            // `rest[..scan]` 内不含 `&`，可一次输出并跳过，避免回退造成 O(n²)。
            out.push_str(&input[amp..amp + 1 + scan]);
            pos = amp + 1 + scan;
        }
    }
    out
}

fn decode_single_entity(entity: &str) -> Option<String> {
    if let Some(hex) = entity
        .strip_prefix("#x")
        .or_else(|| entity.strip_prefix("#X"))
    {
        if !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let code = u32::from_str_radix(hex, 16).ok()?;
            return char::from_u32(code).map(|ch| ch.to_string());
        }
        return None;
    }
    if let Some(dec) = entity.strip_prefix('#') {
        if !dec.is_empty() && dec.bytes().all(|b| b.is_ascii_digit()) {
            let code = dec.parse::<u32>().ok()?;
            return char::from_u32(code).map(|ch| ch.to_string());
        }
        return None;
    }
    if entity.eq_ignore_ascii_case("nbsp") {
        Some(" ".to_string())
    } else if entity.eq_ignore_ascii_case("amp") {
        Some("&".to_string())
    } else if entity.eq_ignore_ascii_case("lt") {
        Some("<".to_string())
    } else if entity.eq_ignore_ascii_case("gt") {
        Some(">".to_string())
    } else if entity.eq_ignore_ascii_case("quot") {
        Some("\"".to_string())
    } else if entity.eq_ignore_ascii_case("apos") {
        Some("'".to_string())
    } else {
        None
    }
}

fn find_ascii_case_insensitive(haystack: &str, needle: &str) -> Option<usize> {
    let nlen = needle.len();
    if nlen == 0 {
        return Some(0);
    }
    if haystack.len() < nlen {
        return None;
    }
    let hbytes = haystack.as_bytes();
    let nbytes = needle.as_bytes();
    for start in 0..=hbytes.len() - nlen {
        if hbytes[start..start + nlen].eq_ignore_ascii_case(nbytes) {
            return Some(start);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// XML 通用小工具
// ---------------------------------------------------------------------------

fn qname_lower(raw: &str) -> String {
    raw.to_ascii_lowercase()
}

fn local_name(raw: &str) -> &str {
    raw.rsplit_once(':').map_or(raw, |(_, local)| local)
}

fn attr_value(e: &BytesStart<'_>, target: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if local_name(attr.key.as_ref()) == target {
            return attr
                .normalized_value(XmlVersion::Implicit1_0)
                .ok()
                .map(|v| v.into_owned());
        }
    }
    None
}

fn attr_value_ignore_case(e: &BytesStart<'_>, target: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if local_name(attr.key.as_ref()).eq_ignore_ascii_case(target) {
            return attr
                .normalized_value(XmlVersion::Implicit1_0)
                .ok()
                .map(|v| v.into_owned());
        }
    }
    None
}

fn resolve_xml_ref(e: &quick_xml::events::BytesRef<'_>) -> String {
    if let Ok(Some(ch)) = e.resolve_char_ref() {
        return ch.to_string();
    }
    if let Some(entity) = resolve_xml_entity(e) {
        return entity.to_string();
    }
    format!("&{};", e.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;
    use zip::write::SimpleFileOptions;

    fn write_test_epub(entries: &[(&str, &[u8])]) -> (TempDir, std::path::PathBuf) {
        let dir = TempDir::new().unwrap();
        let file_path = dir.path().join("book.epub");
        let file = File::create(&file_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, data) in entries {
            let options = SimpleFileOptions::default().compression_method(if *name == "mimetype" {
                zip::CompressionMethod::Stored
            } else {
                zip::CompressionMethod::Deflated
            });
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        (dir, file_path)
    }

    const CONTAINER: &[u8] = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

    #[test]
    fn epub_paths_and_html_helpers_match_electron() {
        assert_eq!(
            resolve_epub_path("OEBPS", "../Images/a.jpg"),
            "Images/a.jpg"
        );
        assert_eq!(
            resolve_epub_path("OEBPS", "page1.xhtml"),
            "OEBPS/page1.xhtml"
        );
        assert_eq!(
            resolve_epub_path("", "OEBPS/page1.xhtml"),
            "OEBPS/page1.xhtml"
        );
        assert_eq!(resolve_epub_path("OEBPS", "../../etc/passwd"), "");
        assert_eq!(
            resolve_epub_path("OEBPS", "/OEBPS/page1.xhtml"),
            "OEBPS/page1.xhtml"
        );
        assert_eq!(resolve_epub_path("OEBPS", "%zz"), "");

        assert_eq!(
            extract_image_hrefs(
                r#"<div><img src="a.jpg"/><image href="b.svg"/><image xlink:href="c.png"/></div>"#
            ),
            vec!["a.jpg", "b.svg", "c.png"]
        );
        assert_eq!(
            extract_image_hrefs(
                r#"<中文/><div style="background-image:url('中文.png')"></div><style>.x{background:url(images/2.png)}</style>"#
            ),
            vec!["中文.png", "images/2.png"]
        );
        assert_eq!(
            visible_text(
                "<html><head><style>.x{}</style><title>标题不算正文</title></head><body><p>Hello &amp; 世界</p><script>x()</script></body></html>"
            ),
            "Hello & 世界"
        );
    }

    #[test]
    fn epub_image_only_skips_short_front_and_back_matter() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata><meta name="cover" content="c"/></metadata>
  <manifest>
    <item id="c" href="cover.jpg" media-type="image/jpeg"/>
    <item id="t" href="title.xhtml" media-type="application/xhtml+xml"/>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="p2.xhtml" media-type="application/xhtml+xml"/>
    <item id="col" href="colophon.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="t"/><itemref idref="p1"/><itemref idref="p2"/><itemref idref="col"/>
  </spine>
</package>"#;

        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/title.xhtml", b"<html><body><h1>Title</h1></body></html>"),
            ("OEBPS/p1.xhtml", b"<html><body><img src=\"images/1.png\"/><p>1</p></body></html>"),
            ("OEBPS/p2.xhtml", b"<html><body><div style=\"background-image:url(images/2.png)\"></div></body></html>"),
            ("OEBPS/colophon.xhtml", b"<html><body><p>\xe7\x89\x88\xe6\x9d\x83\xe9\xa1\xb5</p></body></html>"),
        ]);

        let scan = inspect_document(&path);
        let raw = path.to_string_lossy();
        assert_eq!(scan.epub_mode.as_deref(), Some("images"));
        assert_eq!(scan.page_count, 2);
        assert_eq!(
            scan.page_refs,
            vec![epub_page_ref(&raw, 1), epub_page_ref(&raw, 2)]
        );
        assert_eq!(scan.cover_path, Some(epub_cover_ref(&raw)));
        assert_eq!(scan.issue, None);
    }

    #[test]
    fn epub_cover_plus_long_chapters_stays_reflowable() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="p1"/><itemref idref="p2"/></spine>
</package>"#;
        let long_chapter = format!("<html><body><p>{}</p></body></html>", "长文本".repeat(30));
        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            (
                "OEBPS/cover.xhtml",
                b"<html><body><img src=\"1.png\"/></body></html>",
            ),
            ("OEBPS/ch1.xhtml", long_chapter.as_bytes()),
        ]);

        let scan = inspect_document(&path);
        assert_eq!(scan.epub_mode.as_deref(), Some("reflowable"));
        assert_eq!(scan.page_count, 2);
        assert!(scan.page_refs.is_empty());
        assert_eq!(scan.issue, None);
    }

    #[test]
    fn epub_font_obfuscation_is_not_drm_and_empty_spine_is_empty() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="f1" href="fonts/a.otf" media-type="font/otf"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>"#;
        let enc = br#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <CipherData><CipherReference URI="OEBPS/p1.xhtml"/></CipherData>
  </EncryptedData>
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
    <CipherData><CipherReference URI="OEBPS/fonts/a.otf"/></CipherData>
  </EncryptedData>
</encryption>"#;

        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("META-INF/encryption.xml", enc),
            ("OEBPS/content.opf", opf),
            (
                "OEBPS/p1.xhtml",
                b"<html><body><img src=\"1.png\"/></body></html>",
            ),
        ]);
        let scan = inspect_document(&path);
        assert_eq!(scan.issue, None);
        assert_eq!(scan.epub_mode.as_deref(), Some("images"));

        let empty_opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/><manifest/><spine/>
</package>"#;
        let (_dir2, empty_path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", empty_opf),
        ]);
        assert_eq!(
            inspect_document(&empty_path).issue.as_deref(),
            Some("epub-empty")
        );
    }

    #[test]
    fn xmp_parses_attributes_and_pdf_createdate_fallback() {
        let xml = r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:dc="http://purl.org/dc/elements/1.1/"
      xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
      pdf:Keywords="Alpha, Beta"
      pdf:CreateDate="2018-09-01">
      <dc:creator><rdf:Seq><rdf:li>Attr Author</rdf:li></rdf:Seq></dc:creator>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>"#;
        let fields = parse_xmp_metadata(xml);
        assert_eq!(fields.creators, vec!["Attr Author"]);
        assert_eq!(fields.keywords, vec!["Alpha, Beta"]);
        assert_eq!(fields.pdf_create_date.as_deref(), Some("2018-09-01"));
    }

    #[test]
    fn pdf_info_takes_precedence_over_xmp_and_merges_tags() {
        use lopdf::dictionary;

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 200.into(), 300.into()],
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let xmp = br#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:dc="http://purl.org/dc/elements/1.1/"
      xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
      xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <dc:creator><rdf:Seq><rdf:li>XMP Author</rdf:li></rdf:Seq></dc:creator>
      <pdf:Keywords>info-tag, XmpOnly</pdf:Keywords>
      <dc:subject><rdf:Bag><rdf:li>SubjectXmp</rdf:li></rdf:Bag></dc:subject>
      <xmp:CreateDate>2021-02-03T00:00:00Z</xmp:CreateDate>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>"#;
        let mut xmp_stream = Stream::new(
            dictionary! {
                "Type" => "Metadata",
                "Subtype" => "XML",
            },
            xmp.to_vec(),
        );
        xmp_stream.compress().unwrap();
        let xmp_id = doc.add_object(xmp_stream);

        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
            "Metadata" => xmp_id,
        });
        let info_id = doc.add_object(dictionary! {
            "Author" => lopdf::text_string("Info Author"),
            "Keywords" => lopdf::text_string("Info-Tag"),
            "CreationDate" => lopdf::text_string("D:18990101000000Z"),
        });
        doc.trailer.set("Root", catalog_id);
        doc.trailer.set("Info", info_id);

        let meta = read_pdf_metadata(&doc);
        assert_eq!(meta.author, "Info Author");
        // CreationDate 1899 超出范围，回退到 XMP 的 2021
        assert_eq!(meta.year, Some(2021));
        // Info 与 XMP 标签取并集，且大小写不敏感去重保留首次出现写法
        assert_eq!(
            meta.tags,
            vec![
                "Info-Tag".to_string(),
                "XmpOnly".to_string(),
                "SubjectXmp".to_string(),
            ]
        );
    }

    #[test]
    fn epub_image_only_without_cover_falls_back_to_first_page_ref() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="images/1.jpg" media-type="image/jpeg"/>
    <item id="p2" href="images/2.jpg" media-type="image/jpeg"/>
  </manifest>
  <spine><itemref idref="p1"/><itemref idref="p2"/></spine>
</package>"#;
        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/images/1.jpg", b"jpg"),
            ("OEBPS/images/2.jpg", b"jpg"),
        ]);
        let scan = inspect_document(&path);
        let raw = path.to_string_lossy();
        assert_eq!(scan.epub_mode.as_deref(), Some("images"));
        assert_eq!(scan.cover_path, Some(epub_page_ref(&raw, 0)));
    }

    #[test]
    fn epub_oversized_entry_is_rejected_not_truncated() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>"#;

        // 1. 精确边界：正好等于单条上限时允许，多 1 字节必须判为 epub-invalid（不静默截断）
        let body_1024 = format!(
            "<html><body><p>{}</p></body></html>",
            "a".repeat(1024 - "<html><body><p></p></body></html>".len())
        );
        assert_eq!(body_1024.len(), 1024);
        let (_dir_ok, path_ok) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/p1.xhtml", body_1024.as_bytes()),
        ]);
        let ok_scan = inspect_epub_with_budget(&path_ok, EpubReadBudget::new(1024, 65536));
        assert_eq!(ok_scan.issue, None);
        assert_eq!(ok_scan.epub_mode.as_deref(), Some("reflowable"));

        let over_scan = inspect_epub_with_budget(&path_ok, EpubReadBudget::new(1023, 65536));
        assert_eq!(over_scan.issue.as_deref(), Some("epub-invalid"));
        assert_eq!(over_scan.page_count, 0);

        // 2. 真实默认上限：超过 MAX_EPUB_TEXT_BYTES（16 MiB）的高压缩条目被拒绝
        let mut bomb = Vec::with_capacity(MAX_EPUB_TEXT_BYTES as usize + 1);
        bomb.extend_from_slice(b"<html><body><p>");
        bomb.resize(MAX_EPUB_TEXT_BYTES as usize + 1, b'x');
        let (_dir_bomb, path_bomb) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/p1.xhtml", &bomb),
        ]);
        let bomb_scan = inspect_document(&path_bomb);
        assert_eq!(bomb_scan.issue.as_deref(), Some("epub-invalid"));
        assert_eq!(bomb_scan.page_count, 0);
    }

    #[test]
    fn epub_repeated_spine_entry_is_decompressed_once() {
        let mut spine_refs = String::new();
        for _ in 0..10 {
            spine_refs.push_str("<itemref idref=\"p1\"/>");
        }
        let opf = format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>{spine_refs}</spine>
</package>"#
        );
        // 2048 字节页面重复挂入 spine 10 次；若不按路径去重，10 次解压将消耗 > 20 KiB，远超 4 KiB 总预算。
        let padding = " ".repeat(2048 - "<html><body><img src=\"1.png\"/></body></html>".len());
        let page = format!("<html><body><img src=\"1.png\"/>{padding}</body></html>");
        assert_eq!(page.len(), 2048);

        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/p1.xhtml", page.as_bytes()),
        ]);

        // 总预算 4096：够读 container + opf + 一次 p1.xhtml（共约 2.8 KiB），但绝不够读两次 p1.xhtml（> 4.8 KiB）
        let scan = inspect_epub_with_budget(&path, EpubReadBudget::new(4096, 4096));
        let raw = path.to_string_lossy();
        assert_eq!(scan.issue, None);
        assert_eq!(scan.epub_mode.as_deref(), Some("images"));
        assert_eq!(scan.page_count, 10);
        assert_eq!(scan.page_refs.len(), 10);
        assert_eq!(scan.page_refs[0], epub_page_ref(&raw, 0));
        assert_eq!(scan.page_refs[9], epub_page_ref(&raw, 9));
    }

    #[test]
    fn epub_aggregate_decompressed_budget_rejects_oversized_archive() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
    <item id="c3" href="c3.xhtml" media-type="application/xhtml+xml"/>
    <item id="c4" href="c4.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/><itemref idref="c4"/>
  </spine>
</package>"#;
        let chapter = format!("<html><body><p>{}</p></body></html>", "a".repeat(600));
        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/c1.xhtml", chapter.as_bytes()),
            ("OEBPS/c2.xhtml", chapter.as_bytes()),
            ("OEBPS/c3.xhtml", chapter.as_bytes()),
            ("OEBPS/c4.xhtml", chapter.as_bytes()),
        ]);

        // 单条都小于 1024，但 4 条 + container/opf 合计超过 2200 → 触发总量上限
        let rejected = inspect_epub_with_budget(&path, EpubReadBudget::new(1024, 2200));
        assert_eq!(rejected.issue.as_deref(), Some("epub-invalid"));
        assert_eq!(rejected.page_count, 0);

        // 放宽总预算后同一文件可正常扫描
        let accepted = inspect_epub_with_budget(&path, EpubReadBudget::new(1024, 16384));
        assert_eq!(accepted.issue, None);
        assert_eq!(accepted.page_count, 4);
    }

    #[test]
    fn epub_truncated_encryption_xml_fails_closed_as_drm() {
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>"#;

        for truncated in [
            // 在 EncryptedData 内部截断（内容加密未闭合）
            br#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>"#
                .as_slice(),
            // 即使算法看似字体混淆，XML 未闭合也必须 fail-closed
            br#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>"#
                .as_slice(),
            // 根元素未闭合（EOF 时 depth != 0）
            br#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">"#.as_slice(),
        ] {
            let (_dir, path) = write_test_epub(&[
                ("mimetype", b"application/epub+zip"),
                ("META-INF/container.xml", CONTAINER),
                ("META-INF/encryption.xml", truncated),
                ("OEBPS/content.opf", opf),
                (
                    "OEBPS/p1.xhtml",
                    b"<html><body><img src=\"1.png\"/></body></html>",
                ),
            ]);
            let scan = inspect_document(&path);
            assert_eq!(scan.issue.as_deref(), Some("epub-drm"));
            assert_eq!(scan.page_count, 0);
            assert!(scan.page_refs.is_empty());
        }
    }

    #[test]
    fn html_helpers_stay_linear_on_unclosed_blocks_and_ampersand_runs() {
        use std::time::{Duration, Instant};

        // 40,000 个未闭合 <head>：若为 O(n²) 在 debug 下会耗时数秒，线性实现仅需几毫秒
        let mut unclosed_heads = "<head>".repeat(40_000);
        unclosed_heads.push_str("<p>ok</p>");
        let start_blocks = Instant::now();
        let text = visible_text(&unclosed_heads);
        let blocks_elapsed = start_blocks.elapsed();
        assert_eq!(text, "ok");
        assert!(
            blocks_elapsed < Duration::from_secs(1),
            "strip_html_blocks took {blocks_elapsed:?}, expected linear time"
        );

        // 100,000 个连续 `&` 末尾带 `;` 以及混合实体：若为 O(n²) 会严重退化
        let mut amp_flood = "&".repeat(100_000);
        amp_flood.push(';');
        let start_amps = Instant::now();
        let decoded_flood = decode_html_entities(&amp_flood);
        let amps_elapsed = start_amps.elapsed();
        assert_eq!(decoded_flood, amp_flood);
        assert!(
            amps_elapsed < Duration::from_secs(1),
            "decode_html_entities took {amps_elapsed:?}, expected linear time"
        );

        let mixed = format!("{}&amp;&lt;ok&gt;&unknown; &&amp;", "&a ".repeat(50_000));
        let start_mixed = Instant::now();
        let decoded_mixed = decode_html_entities(&mixed);
        let mixed_elapsed = start_mixed.elapsed();
        assert!(decoded_mixed.ends_with("&<ok>&unknown; &&"));
        assert!(
            mixed_elapsed < Duration::from_secs(1),
            "decode_html_entities(mixed) took {mixed_elapsed:?}, expected linear time"
        );
    }

    #[test]
    fn document_cache_reuses_arc_and_parses_unchanged_file_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="p1" href="images/1.jpg" media-type="image/jpeg"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>"#;
        let (_dir, path) = write_test_epub(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/images/1.jpg", b"jpg"),
        ]);

        // 进程级缓存：同一未改动文件返回同一个 Arc 实例
        let first_global = inspect_document_arc(&path);
        let second_global = inspect_document_arc(&path);
        assert!(Arc::ptr_eq(&first_global, &second_global));
        assert_eq!(first_global.page_count, 1);

        // 独立缓存 + 计数器：重复扫描未改动文件仅解析一次
        let cache = Mutex::new(DocumentScanCache::new(16));
        let parses = AtomicUsize::new(0);
        let run = || {
            inspect_document_with_cache(&path, &cache, |p, kind| {
                parses.fetch_add(1, Ordering::SeqCst);
                parse_document(p, kind)
            })
        };
        let a = run();
        let b = run();
        let c = run();
        assert_eq!(parses.load(Ordering::SeqCst), 1);
        assert!(Arc::ptr_eq(&a, &b));
        assert!(Arc::ptr_eq(&b, &c));
    }

    #[test]
    fn document_cache_invalidates_when_size_or_mtime_changes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::Duration;

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("doc.pdf");
        fs::write(&path, b"v1").unwrap();

        let cache = Mutex::new(DocumentScanCache::new(16));
        let parses = AtomicUsize::new(0);
        let run = || {
            inspect_document_with_cache(&path, &cache, |p, kind| {
                let count = parses.fetch_add(1, Ordering::SeqCst) + 1;
                DocumentScan {
                    kind: kind.to_string(),
                    page_count: count,
                    page_refs: vec![p.to_string_lossy().into_owned()],
                    cover_path: None,
                    epub_mode: None,
                    issue: None,
                    metadata: empty_volume_metadata(),
                }
            })
        };

        let first = run();
        assert_eq!(first.page_count, 1);
        assert_eq!(parses.load(Ordering::SeqCst), 1);

        // 修改文件大小 → 缓存失效并重解析
        fs::write(&path, b"version-2-longer").unwrap();
        let second = run();
        assert_eq!(second.page_count, 2);
        assert_eq!(parses.load(Ordering::SeqCst), 2);
        assert!(!Arc::ptr_eq(&first, &second));

        // 保持大小不变，仅更新 mtime → 缓存同样失效
        let next_mtime = fs::metadata(&path).unwrap().modified().unwrap() + Duration::from_secs(5);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(next_mtime)
            .unwrap();
        let third = run();
        assert_eq!(third.page_count, 3);
        assert_eq!(parses.load(Ordering::SeqCst), 3);
        assert!(!Arc::ptr_eq(&second, &third));

        // 同一路径改写后覆盖旧缓存项，不残留旧版本条目
        assert_eq!(cache.lock().unwrap().len(), 1);
    }

    #[test]
    fn document_cache_is_bounded_and_evicts_lru() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let dir = TempDir::new().unwrap();
        let path_a = dir.path().join("a.pdf");
        let path_b = dir.path().join("b.pdf");
        let path_c = dir.path().join("c.pdf");
        fs::write(&path_a, b"a").unwrap();
        fs::write(&path_b, b"bb").unwrap();
        fs::write(&path_c, b"ccc").unwrap();

        let cache = Mutex::new(DocumentScanCache::new(2));
        let parses = AtomicUsize::new(0);
        let run = |p: &Path| {
            inspect_document_with_cache(p, &cache, |path, kind| {
                let n = parses.fetch_add(1, Ordering::SeqCst) + 1;
                DocumentScan {
                    kind: kind.to_string(),
                    page_count: n,
                    page_refs: vec![path.to_string_lossy().into_owned()],
                    cover_path: None,
                    epub_mode: None,
                    issue: None,
                    metadata: empty_volume_metadata(),
                }
            })
        };

        let a1 = run(&path_a);
        let _b1 = run(&path_b);
        assert_eq!(parses.load(Ordering::SeqCst), 2);
        assert_eq!(cache.lock().unwrap().len(), 2);

        // 命中 a 使 b 成为最久未使用项
        let a2 = run(&path_a);
        assert!(Arc::ptr_eq(&a1, &a2));
        assert_eq!(parses.load(Ordering::SeqCst), 2);

        // 插入 c 时容量仍受限于 2，应淘汰 b 而保留 a 与 c
        let c1 = run(&path_c);
        assert_eq!(parses.load(Ordering::SeqCst), 3);
        assert_eq!(cache.lock().unwrap().len(), 2);

        assert!(Arc::ptr_eq(&a1, &run(&path_a)));
        assert!(Arc::ptr_eq(&c1, &run(&path_c)));
        assert_eq!(parses.load(Ordering::SeqCst), 3);

        // b 已被淘汰，再次访问会触发重新解析并维持容量上限 2
        let _b2 = run(&path_b);
        assert_eq!(parses.load(Ordering::SeqCst), 4);
        assert_eq!(cache.lock().unwrap().len(), 2);
    }
}
