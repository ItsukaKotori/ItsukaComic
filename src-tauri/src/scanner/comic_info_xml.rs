//! ComicInfo.xml 写入：保留未知内容，只改已知字段。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde::{Deserialize, Serialize};

use super::metadata::{normalize_year_str, parse_comic_info_xml};

/// 单次写入的字段补丁。
///
/// - `None`：保持不变；
/// - `Some("")` / `Some(vec![])`：删除该元素；
/// - `Some(文本)` / `Some(数组)`：设为该值。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoPatch {
    pub title: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
    pub count: Option<String>,
    pub volume: Option<String>,
    pub writer: Option<String>,
    pub penciller: Option<String>,
    pub publisher: Option<String>,
    pub year: Option<String>,
    pub summary: Option<String>,
    pub genres: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub language: Option<String>,
    pub status: Option<String>,
    pub format: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ComicInfoWriteError {
    InvalidValue,
    InvalidYear,
    InvalidCharacter,
    MalformedXml,
    UnsupportedEncoding,
    TooLarge,
    VolumeMissing,
    NotImageVolume,
    WriteFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ComicInfoWriteStatus {
    Write,
    Unchanged,
    Error,
}

/// 补丁里的一个字段：`text = None` 表示删除元素。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComicInfoPatchEntry {
    pub tag: &'static str,
    pub text: Option<String>,
}

/// 写入结果：`created` 表示新建了文件，`changed` 表示内容有变化。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoWriteOutcome {
    pub created: bool,
    pub changed: bool,
}

const MAX_XML_BYTES: usize = 256 * 1024;

fn invalid_character(value: &str) -> bool {
    value
        .chars()
        .any(|c| c < ' ' && c != '\t' && c != '\n' && c != '\r')
}

fn join_list(values: &[String]) -> String {
    let mut seen = std::collections::HashSet::new();
    let mut parts = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            parts.push(trimmed.to_string());
        }
    }
    parts.join(", ")
}

impl ComicInfoPatch {
    pub fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.series.is_none()
            && self.number.is_none()
            && self.count.is_none()
            && self.volume.is_none()
            && self.writer.is_none()
            && self.penciller.is_none()
            && self.publisher.is_none()
            && self.year.is_none()
            && self.summary.is_none()
            && self.genres.is_none()
            && self.tags.is_none()
            && self.language.is_none()
            && self.status.is_none()
            && self.format.is_none()
    }

    pub fn validate(&self) -> Result<(), ComicInfoWriteError> {
        let texts = [
            self.title.as_deref(),
            self.series.as_deref(),
            self.number.as_deref(),
            self.count.as_deref(),
            self.volume.as_deref(),
            self.writer.as_deref(),
            self.penciller.as_deref(),
            self.publisher.as_deref(),
            self.year.as_deref(),
            self.summary.as_deref(),
            self.language.as_deref(),
            self.status.as_deref(),
            self.format.as_deref(),
        ];
        for text in texts.into_iter().flatten() {
            if invalid_character(text) {
                return Err(ComicInfoWriteError::InvalidCharacter);
            }
        }
        for list in [self.genres.as_deref(), self.tags.as_deref()]
            .into_iter()
            .flatten()
        {
            for value in list {
                if invalid_character(value) {
                    return Err(ComicInfoWriteError::InvalidCharacter);
                }
            }
        }
        if let Some(year) = self
            .year
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            && normalize_year_str(year).is_none()
        {
            return Err(ComicInfoWriteError::InvalidYear);
        }
        Ok(())
    }

    /// 按固定字段顺序展开补丁；`text = None` 表示删除。
    pub fn entries(&self) -> Vec<ComicInfoPatchEntry> {
        let text = |value: &Option<String>| {
            value.as_ref().map(|value| {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            })
        };
        let list = |value: &Option<Vec<String>>| {
            value.as_ref().map(|values| {
                let joined = join_list(values);
                if joined.is_empty() {
                    None
                } else {
                    Some(joined)
                }
            })
        };
        let mut entries = Vec::new();
        let mut push = |tag: &'static str, text: Option<Option<String>>| {
            if let Some(text) = text {
                entries.push(ComicInfoPatchEntry { tag, text });
            }
        };
        let raw = |value: &Option<String>| {
            value.as_ref().map(|value| {
                if value.trim().is_empty() {
                    None
                } else {
                    Some(value.clone())
                }
            })
        };
        push("Title", text(&self.title));
        push("Series", text(&self.series));
        push("Number", text(&self.number));
        push("Count", text(&self.count));
        push("Volume", text(&self.volume));
        push("Writer", text(&self.writer));
        push("Penciller", text(&self.penciller));
        push("Publisher", text(&self.publisher));
        push("Year", text(&self.year));
        push("Summary", raw(&self.summary));
        push("Genre", list(&self.genres));
        push("Tags", list(&self.tags));
        push("LanguageISO", text(&self.language));
        push("Status", text(&self.status));
        push("Format", text(&self.format));
        entries
    }
}

/// 把补丁应用到 XML 文本。
///
/// - `existing = None`：新建文档；
/// - `Ok(None)`：补丁为空，或结果与原文件完全相同，无需写入。
pub fn patch_comic_info_xml(
    existing: Option<&str>,
    patch: &ComicInfoPatch,
) -> Result<Option<String>, ComicInfoWriteError> {
    if patch.is_empty() {
        return Ok(None);
    }
    patch.validate()?;
    let entries = patch.entries();

    let Some(xml) = existing else {
        let Some(rendered) = new_document(&entries) else {
            return Ok(None);
        };
        ensure_size(&rendered)?;
        ensure_parses(&rendered)?;
        return Ok(Some(rendered));
    };

    let mut document = parse_document(xml)?;
    let root_index = find_root(&document)?;
    let root = match &mut document[root_index] {
        Node::Element(element) => element,
        Node::Text(_) | Node::Raw(_) => return Err(ComicInfoWriteError::MalformedXml),
    };

    let changed = apply_entries(root, &entries)?;
    if !changed {
        return Ok(None);
    }
    let rendered = render(&document);
    if rendered == xml {
        return Ok(None);
    }
    ensure_size(&rendered)?;
    ensure_parses(&rendered)?;
    Ok(Some(rendered))
}

fn ensure_size(xml: &str) -> Result<(), ComicInfoWriteError> {
    if xml.len() > MAX_XML_BYTES {
        return Err(ComicInfoWriteError::TooLarge);
    }
    Ok(())
}

fn ensure_parses(xml: &str) -> Result<(), ComicInfoWriteError> {
    parse_comic_info_xml(xml)
        .map(|_| ())
        .ok_or(ComicInfoWriteError::MalformedXml)
}

/// 校验现有 XML 是否可安全改写（结构、根元素、编码声明）。
pub fn check_comic_info_xml(xml: &str) -> Result<(), ComicInfoWriteError> {
    let document = parse_document(xml)?;
    find_root(&document).map(|_| ())
}

fn new_document(entries: &[ComicInfoPatchEntry]) -> Option<String> {
    let mut fields = String::new();
    for entry in entries {
        let Some(text) = entry.text.as_deref() else {
            continue;
        };
        fields.push_str("  <");
        fields.push_str(entry.tag);
        fields.push('>');
        fields.push_str(&escape(text));
        fields.push_str("</");
        fields.push_str(entry.tag);
        fields.push_str(">\n");
    }
    if fields.is_empty() {
        return None;
    }
    Some(format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<ComicInfo>\n{fields}</ComicInfo>\n"
    ))
}

#[derive(Debug, Clone)]
enum Node {
    Element(Element),
    Text(String),
    Raw(String),
}

#[derive(Debug, Clone)]
struct Element {
    name: String,
    open: String,
    close: Option<String>,
    children: Vec<Node>,
}

fn parse_document(xml: &str) -> Result<Vec<Node>, ComicInfoWriteError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_comments = true;

    let mut stack: Vec<Element> = Vec::new();
    let mut top: Vec<Node> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let name = event.name().as_ref().to_string();
                stack.push(Element {
                    name,
                    open: format!("<{}>", event.as_ref()),
                    close: None,
                    children: Vec::new(),
                });
            }
            Ok(Event::Empty(event)) => {
                let name = event.name().as_ref().to_string();
                let element = Element {
                    name,
                    open: format!("<{}/>", event.as_ref()),
                    close: None,
                    children: Vec::new(),
                };
                push_node(&mut stack, &mut top, Node::Element(element));
            }
            Ok(Event::End(event)) => {
                let mut element = stack.pop().ok_or(ComicInfoWriteError::MalformedXml)?;
                element.close = Some(format!("</{}>", event.as_ref()));
                push_node(&mut stack, &mut top, Node::Element(element));
            }
            Ok(Event::Text(event)) => {
                push_node(&mut stack, &mut top, Node::Text(event.as_ref().to_string()));
            }
            Ok(Event::CData(event)) => {
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("<![CDATA[{}]]>", event.as_ref())),
                );
            }
            Ok(Event::Comment(event)) => {
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("<!--{}-->", event.as_ref())),
                );
            }
            Ok(Event::PI(event)) => {
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("<?{}?>", event.as_ref())),
                );
            }
            Ok(Event::Decl(event)) => {
                if let Some(encoding) = event.encoding() {
                    let encoding = encoding.map_err(|_| ComicInfoWriteError::MalformedXml)?;
                    if !encoding.eq_ignore_ascii_case("utf-8")
                        && !encoding.eq_ignore_ascii_case("utf8")
                    {
                        return Err(ComicInfoWriteError::UnsupportedEncoding);
                    }
                }
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("<?{}?>", event.as_ref())),
                );
            }
            Ok(Event::DocType(event)) => {
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("<!DOCTYPE {}>", event.as_ref())),
                );
            }
            Ok(Event::GeneralRef(event)) => {
                push_node(
                    &mut stack,
                    &mut top,
                    Node::Raw(format!("&{};", event.as_ref())),
                );
            }
            Ok(Event::Eof) => break,
            Err(_) => return Err(ComicInfoWriteError::MalformedXml),
        }
    }

    if !stack.is_empty() {
        return Err(ComicInfoWriteError::MalformedXml);
    }
    Ok(top)
}

fn push_node(stack: &mut [Element], top: &mut Vec<Node>, node: Node) {
    match stack.last_mut() {
        Some(parent) => parent.children.push(node),
        None => top.push(node),
    }
}

fn find_root(document: &[Node]) -> Result<usize, ComicInfoWriteError> {
    let mut root = None;
    for (index, node) in document.iter().enumerate() {
        match node {
            Node::Element(element) => {
                if root.is_some() || !element.name.eq_ignore_ascii_case("ComicInfo") {
                    return Err(ComicInfoWriteError::MalformedXml);
                }
                root = Some(index);
            }
            Node::Text(text) => {
                if !text.trim().is_empty() {
                    return Err(ComicInfoWriteError::MalformedXml);
                }
            }
            Node::Raw(_) => {}
        }
    }
    root.ok_or(ComicInfoWriteError::MalformedXml)
}

fn render(nodes: &[Node]) -> String {
    let mut out = String::new();
    for node in nodes {
        match node {
            Node::Element(element) => {
                out.push_str(&element.open);
                if let Some(close) = &element.close {
                    out.push_str(&render(&element.children));
                    out.push_str(close);
                }
            }
            Node::Text(text) | Node::Raw(text) => out.push_str(text),
        }
    }
    out
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
    out
}

fn text_of(element: &Element) -> Option<String> {
    let mut text = String::new();
    for child in &element.children {
        match child {
            Node::Text(value) => text.push_str(value),
            Node::Raw(value) if value.starts_with("<![CDATA[") && value.ends_with("]]>") => {
                text.push_str(&value[9..value.len() - 3]);
            }
            Node::Raw(value) if value.starts_with('&') && value.ends_with(';') => {
                text.push_str(value);
            }
            Node::Raw(_) | Node::Element(_) => return None,
        }
    }
    quick_xml::escape::unescape(&text)
        .ok()
        .map(|value| value.into_owned())
}

fn is_whitespace_text(node: &Node) -> bool {
    matches!(node, Node::Text(text) if text.trim().is_empty())
}

fn apply_entries(
    root: &mut Element,
    entries: &[ComicInfoPatchEntry],
) -> Result<bool, ComicInfoWriteError> {
    let mut changed = false;
    for entry in entries {
        let matches: Vec<usize> = root
            .children
            .iter()
            .enumerate()
            .filter(|(_, node)| {
                matches!(node, Node::Element(element) if element.name.eq_ignore_ascii_case(entry.tag))
            })
            .map(|(index, _)| index)
            .collect();

        match entry.text.as_deref() {
            Some(text) => {
                let same = matches.len() == 1
                    && matches.first().is_some_and(|&index| {
                        matches!(&root.children[index], Node::Element(element) if text_of(element).as_deref() == Some(text))
                    });
                if same {
                    continue;
                }
                let replacement = Node::Element(Element {
                    name: entry.tag.to_string(),
                    open: format!("<{}>", entry.tag),
                    close: Some(format!("</{}>", entry.tag)),
                    children: vec![Node::Text(escape(text))],
                });
                match matches.first() {
                    Some(&first) => {
                        root.children[first] = replacement;
                        for &index in matches.iter().skip(1).rev() {
                            remove_with_leading_whitespace(&mut root.children, index);
                        }
                    }
                    None => insert_field(root, replacement),
                }
                changed = true;
            }
            None => {
                if matches.is_empty() {
                    continue;
                }
                for &index in matches.iter().rev() {
                    remove_with_leading_whitespace(&mut root.children, index);
                }
                changed = true;
            }
        }
    }
    Ok(changed)
}

fn remove_with_leading_whitespace(children: &mut Vec<Node>, index: usize) {
    let index = index.min(children.len().saturating_sub(1));
    if index > 0 && is_whitespace_text(&children[index - 1]) {
        children.remove(index);
        children.remove(index - 1);
    } else {
        children.remove(index);
    }
}

fn insert_field(root: &mut Element, node: Node) {
    if root.close.is_none() {
        // 自闭合根元素：保留开标签里的属性，展开后按两空格缩进插入。
        let inner = root
            .open
            .trim_end_matches('>')
            .trim_end_matches('/')
            .trim_end();
        root.open = format!("{inner}>");
        root.close = Some(format!("</{}>", root.name));
        root.children = vec![
            Node::Text("\n  ".to_string()),
            node,
            Node::Text("\n".to_string()),
        ];
        return;
    }

    let indent = child_indent(root);
    let newline = child_newline(root);
    let insert_at = match root.children.last() {
        Some(Node::Text(text)) if text.trim().is_empty() => root.children.len() - 1,
        _ => root.children.len(),
    };
    let mut inserted = Vec::new();
    if let Some(indent) = indent {
        inserted.push(Node::Text(format!("{newline}{indent}")));
    }
    inserted.push(node);
    for (offset, node) in inserted.into_iter().enumerate() {
        root.children.insert(insert_at + offset, node);
    }
}

fn child_indent(root: &Element) -> Option<String> {
    let first_element = root
        .children
        .iter()
        .position(|node| matches!(node, Node::Element(_)))?;
    let leading = root.children[..first_element]
        .iter()
        .rev()
        .find_map(|node| match node {
            Node::Text(text) => Some(text.as_str()),
            _ => None,
        })?;
    let after_newline = leading.rsplit('\n').next()?;
    leading.contains('\n').then(|| after_newline.to_string())
}

/// 单卷编辑表单：文件里的原始值（不做规范化/回退）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoForm {
    /// 文件存在且可解析。
    pub present: bool,
    /// 文件存在但不可编辑的原因。
    pub error: Option<ComicInfoWriteError>,
    pub title: String,
    pub series: String,
    pub number: String,
    pub count: String,
    pub volume: String,
    pub writer: String,
    pub penciller: String,
    pub publisher: String,
    pub year: String,
    pub summary: String,
    pub genre: String,
    pub tags: String,
    pub language: String,
    pub status: String,
    pub format: String,
}

/// 读取卷目录下 ComicInfo.xml 的原始字段值，供编辑表单使用。
pub fn read_comic_info_form(dir: &Path) -> ComicInfoForm {
    let mut form = ComicInfoForm::default();
    let Some(path) = find_comic_info_file(dir) else {
        return form;
    };
    if let Err(error) = oversized(&path) {
        form.error = Some(error);
        return form;
    }
    let Ok(bytes) = fs::read(path) else {
        form.error = Some(ComicInfoWriteError::WriteFailed);
        return form;
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let Ok(text) = std::str::from_utf8(body) else {
        form.error = Some(ComicInfoWriteError::UnsupportedEncoding);
        return form;
    };
    let document = match parse_document(text) {
        Ok(document) => document,
        Err(error) => {
            form.error = Some(error);
            return form;
        }
    };
    let root_index = match find_root(&document) {
        Ok(index) => index,
        Err(error) => {
            form.error = Some(error);
            return form;
        }
    };
    let Node::Element(root) = &document[root_index] else {
        form.error = Some(ComicInfoWriteError::MalformedXml);
        return form;
    };

    let values = |tag: &str| -> Vec<String> {
        root.children
            .iter()
            .filter_map(|node| match node {
                Node::Element(element) if element.name.eq_ignore_ascii_case(tag) => {
                    text_of(element)
                }
                _ => None,
            })
            .collect()
    };
    let first = |tag: &str| values(tag).into_iter().next().unwrap_or_default();
    let joined = |tag: &str| values(tag).join(", ");

    form.present = true;
    form.title = first("Title").trim().to_string();
    form.series = first("Series").trim().to_string();
    form.number = first("Number").trim().to_string();
    form.count = first("Count").trim().to_string();
    form.volume = first("Volume").trim().to_string();
    form.writer = first("Writer").trim().to_string();
    form.penciller = first("Penciller").trim().to_string();
    form.publisher = first("Publisher").trim().to_string();
    form.year = first("Year").trim().to_string();
    form.summary = first("Summary");
    form.genre = joined("Genre").trim().to_string();
    form.tags = joined("Tags").trim().to_string();
    form.language = first("LanguageISO").trim().to_string();
    form.status = first("Status").trim().to_string();
    form.format = first("Format").trim().to_string();
    form
}

/// 现有子元素使用的换行符：CRLF 文件追加字段时保持 CRLF。
fn child_newline(root: &Element) -> &'static str {
    let whitespace = root.children.iter().find_map(|node| match node {
        Node::Text(text) if text.contains('\n') => Some(text.as_str()),
        _ => None,
    });
    match whitespace {
        Some(text) if text.contains("\r\n") => "\r\n",
        _ => "\n",
    }
}

fn oversized(path: &Path) -> Result<(), ComicInfoWriteError> {
    let len = fs::metadata(path)
        .map_err(|_| ComicInfoWriteError::WriteFailed)?
        .len();
    if len > MAX_XML_BYTES as u64 {
        return Err(ComicInfoWriteError::TooLarge);
    }
    Ok(())
}

/// 查找卷目录下的 ComicInfo.xml（文件名大小写不敏感）。
pub fn find_comic_info_file(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case("comicinfo.xml")
        {
            return Some(entry.path());
        }
    }
    None
}

/// 读取现有文件并写入补丁；写入是原子替换，失败时原文件不变。
pub fn write_comic_info_file(
    dir: &Path,
    patch: &ComicInfoPatch,
) -> Result<ComicInfoWriteOutcome, ComicInfoWriteError> {
    let existing_path = find_comic_info_file(dir);
    let (existing, bom) = match &existing_path {
        Some(path) => {
            oversized(path)?;
            let bytes = fs::read(path).map_err(|_| ComicInfoWriteError::WriteFailed)?;
            let bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
            let body = if bom { &bytes[3..] } else { &bytes[..] };
            let text =
                std::str::from_utf8(body).map_err(|_| ComicInfoWriteError::UnsupportedEncoding)?;
            (Some(text.to_string()), bom)
        }
        None => (None, false),
    };

    let Some(rendered) = patch_comic_info_xml(existing.as_deref(), patch)? else {
        return Ok(ComicInfoWriteOutcome {
            created: false,
            changed: false,
        });
    };

    let created = existing_path.is_none();
    let target = existing_path.unwrap_or_else(|| dir.join("ComicInfo.xml"));
    let temp = dir.join(format!(".ComicInfo.xml.{}.tmp", uuid::Uuid::new_v4()));
    let mut bytes = Vec::with_capacity(rendered.len() + 3);
    if bom {
        bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    bytes.extend_from_slice(rendered.as_bytes());
    let written = fs::File::create(&temp).and_then(|mut file| {
        file.write_all(&bytes)?;
        file.sync_all()
    });
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(ComicInfoWriteError::WriteFailed);
    }
    if fs::rename(&temp, &target).is_err() {
        let _ = fs::remove_file(&temp);
        return Err(ComicInfoWriteError::WriteFailed);
    }

    Ok(ComicInfoWriteOutcome {
        created,
        changed: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch() -> ComicInfoPatch {
        ComicInfoPatch::default()
    }

    fn apply(existing: &str, patch: &ComicInfoPatch) -> String {
        patch_comic_info_xml(Some(existing), patch)
            .expect("patch")
            .expect("changed")
    }

    #[test]
    fn creates_a_new_document_in_canonical_order() {
        let patch = ComicInfoPatch {
            title: Some("第1话".into()),
            series: Some("系列".into()),
            writer: Some("作者".into()),
            year: Some("2017".into()),
            genres: Some(vec!["恋爱".into(), "喜剧".into()]),
            ..patch()
        };
        let out = patch_comic_info_xml(None, &patch).unwrap().unwrap();
        assert_eq!(
            out,
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<ComicInfo>\n  <Title>第1话</Title>\n  <Series>系列</Series>\n  <Writer>作者</Writer>\n  <Year>2017</Year>\n  <Genre>恋爱, 喜剧</Genre>\n</ComicInfo>\n"
        );
        let parsed = parse_comic_info_xml(&out).expect("parses");
        assert_eq!(parsed.title.as_deref(), Some("第1话"));
        assert_eq!(parsed.metadata.author, "作者");
        assert_eq!(parsed.metadata.year, Some(2017));
        assert_eq!(parsed.genres, vec!["恋爱", "喜剧"]);
    }

    #[test]
    fn replaces_first_occurrence_and_drops_duplicates() {
        let out = apply(
            "<ComicInfo><Writer>A</Writer><Title>T</Title><Writer>B</Writer></ComicInfo>",
            &ComicInfoPatch {
                writer: Some("C".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo><Writer>C</Writer><Title>T</Title></ComicInfo>"
        );
        let parsed = parse_comic_info_xml(&out).expect("parses");
        assert_eq!(parsed.metadata.author, "C");
    }

    #[test]
    fn removes_element_and_duplicates_with_leading_whitespace() {
        let existing = "<ComicInfo>\n  <Title>T</Title>\n  <Tags>a</Tags>\n  <Tags>b</Tags>\n  <Year>2017</Year>\n</ComicInfo>\n";
        let out = apply(
            existing,
            &ComicInfoPatch {
                tags: Some(Vec::new()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo>\n  <Title>T</Title>\n  <Year>2017</Year>\n</ComicInfo>\n"
        );
        let parsed = parse_comic_info_xml(&out).expect("parses");
        assert!(parsed.tags.is_empty());
    }

    #[test]
    fn appends_missing_fields_with_detected_indent() {
        let existing = "<ComicInfo>\n    <Title>T</Title>\n</ComicInfo>";
        let out = apply(
            existing,
            &ComicInfoPatch {
                series: Some("S".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo>\n    <Title>T</Title>\n    <Series>S</Series>\n</ComicInfo>"
        );
    }

    #[test]
    fn single_line_file_stays_single_line() {
        let out = apply(
            "<ComicInfo><Title>T</Title></ComicInfo>",
            &ComicInfoPatch {
                series: Some("S".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo><Title>T</Title><Series>S</Series></ComicInfo>"
        );
    }

    #[test]
    fn preserves_unknown_elements_attributes_comments_and_cdata() {
        let existing = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- top -->\n<ComicInfo>\n  <Title>old</Title>\n  <Custom attr=\"1\">keep</Custom>\n  <Summary><![CDATA[<p>x</p>]]></Summary>\n  <!-- inner -->\n  <Pages>\n    <Page Image=\"0\" />\n  </Pages>\n</ComicInfo>\n";
        let out = apply(
            existing,
            &ComicInfoPatch {
                title: Some("new".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- top -->\n<ComicInfo>\n  <Title>new</Title>\n  <Custom attr=\"1\">keep</Custom>\n  <Summary><![CDATA[<p>x</p>]]></Summary>\n  <!-- inner -->\n  <Pages>\n    <Page Image=\"0\" />\n  </Pages>\n</ComicInfo>\n"
        );
    }

    #[test]
    fn expands_self_closing_root() {
        let out = apply(
            "<ComicInfo/>",
            &ComicInfoPatch {
                title: Some("T".into()),
                ..patch()
            },
        );
        assert_eq!(out, "<ComicInfo>\n  <Title>T</Title>\n</ComicInfo>");
    }

    #[test]
    fn keeps_root_attributes_when_expanding_self_closing_root() {
        let out = apply(
            "<ComicInfo xmlns=\"http://www.w3.org/2001/xmlns\" />",
            &ComicInfoPatch {
                title: Some("T".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo xmlns=\"http://www.w3.org/2001/xmlns\">\n  <Title>T</Title>\n</ComicInfo>"
        );
    }

    #[test]
    fn appends_with_crlf_in_crlf_files() {
        let out = apply(
            "<ComicInfo>\r\n  <Title>T</Title>\r\n</ComicInfo>\r\n",
            &ComicInfoPatch {
                series: Some("S".into()),
                ..patch()
            },
        );
        assert_eq!(
            out,
            "<ComicInfo>\r\n  <Title>T</Title>\r\n  <Series>S</Series>\r\n</ComicInfo>\r\n"
        );
    }

    #[test]
    fn keeps_summary_whitespace_but_treats_blank_as_delete() {
        let out = apply(
            "<ComicInfo><Title>T</Title><Summary>old</Summary></ComicInfo>",
            &ComicInfoPatch {
                summary: Some("  line 1\nline 2  ".into()),
                ..patch()
            },
        );
        assert!(
            out.contains("<Summary>  line 1\nline 2  </Summary>"),
            "{out}"
        );
        let out = apply(
            "<ComicInfo><Title>T</Title><Summary>old</Summary></ComicInfo>",
            &ComicInfoPatch {
                summary: Some("   ".into()),
                ..patch()
            },
        );
        assert_eq!(out, "<ComicInfo><Title>T</Title></ComicInfo>");
    }

    #[test]
    fn removing_first_element_keeps_indentation() {
        let out = apply(
            "<ComicInfo>\n  <Tags>a</Tags>\n  <Title>T</Title>\n</ComicInfo>\n",
            &ComicInfoPatch {
                tags: Some(Vec::new()),
                ..patch()
            },
        );
        assert_eq!(out, "<ComicInfo>\n  <Title>T</Title>\n</ComicInfo>\n");
    }

    #[test]
    fn rejects_oversized_existing_files() {
        let padding = "x".repeat(MAX_XML_BYTES + 1);
        let existing = format!("<ComicInfo><Summary>{padding}</Summary></ComicInfo>");
        assert_eq!(
            patch_comic_info_xml(
                Some(existing.as_str()),
                &ComicInfoPatch {
                    title: Some("T".into()),
                    ..patch()
                }
            ),
            Err(ComicInfoWriteError::TooLarge)
        );
    }

    #[test]
    fn rejects_malformed_xml() {
        for existing in [
            "<ComicInfo><Title>T</Title>",
            "<ComicInfo></ComicInfo><ComicInfo></ComicInfo>",
            "<Other><Title>T</Title></Other>",
            "text<ComicInfo></ComicInfo>",
        ] {
            assert_eq!(
                patch_comic_info_xml(
                    Some(existing),
                    &ComicInfoPatch {
                        title: Some("x".into()),
                        ..patch()
                    }
                ),
                Err(ComicInfoWriteError::MalformedXml),
                "{existing}"
            );
        }
    }

    #[test]
    fn rejects_non_utf8_encoding_declaration() {
        let existing =
            "<?xml version=\"1.0\" encoding=\"Shift_JIS\"?><ComicInfo><Title>T</Title></ComicInfo>";
        assert_eq!(
            patch_comic_info_xml(
                Some(existing),
                &ComicInfoPatch {
                    title: Some("x".into()),
                    ..patch()
                }
            ),
            Err(ComicInfoWriteError::UnsupportedEncoding)
        );
    }

    #[test]
    fn rejects_control_characters() {
        assert_eq!(
            ComicInfoPatch {
                title: Some("a\u{0}b".into()),
                ..patch()
            }
            .validate(),
            Err(ComicInfoWriteError::InvalidCharacter)
        );
        assert_eq!(
            ComicInfoPatch {
                tags: Some(vec!["ok".into(), "bad\u{1}".into()]),
                ..patch()
            }
            .validate(),
            Err(ComicInfoWriteError::InvalidCharacter)
        );
    }

    #[test]
    fn rejects_invalid_year() {
        for year in ["17", "3000", "abc", "20x7"] {
            assert_eq!(
                ComicInfoPatch {
                    year: Some(year.into()),
                    ..patch()
                }
                .validate(),
                Err(ComicInfoWriteError::InvalidYear),
                "{year}"
            );
        }
        assert_eq!(
            ComicInfoPatch {
                year: Some("2017年".into()),
                ..patch()
            }
            .validate(),
            Ok(())
        );
    }

    #[test]
    fn escapes_special_characters() {
        let out = apply(
            "<ComicInfo><Title>T</Title></ComicInfo>",
            &ComicInfoPatch {
                title: Some("A & B <C> \"D\"".into()),
                ..patch()
            },
        );
        assert!(
            out.contains("<Title>A &amp; B &lt;C&gt; \"D\"</Title>"),
            "{out}"
        );
        let parsed = parse_comic_info_xml(&out).expect("parses");
        assert_eq!(parsed.title.as_deref(), Some("A & B <C> \"D\""));
    }

    #[test]
    fn returns_none_when_patch_is_empty_or_unchanged() {
        assert_eq!(patch_comic_info_xml(None, &patch()), Ok(None));
        let existing = "<ComicInfo><Title>T</Title></ComicInfo>";
        assert_eq!(
            patch_comic_info_xml(
                Some(existing),
                &ComicInfoPatch {
                    title: Some("T".into()),
                    ..patch()
                }
            ),
            Ok(None)
        );
    }

    #[test]
    fn joins_genres_and_tags_with_commas_and_dedupes() {
        let patch = ComicInfoPatch {
            genres: Some(vec![
                " 恋爱 ".into(),
                "".into(),
                "喜剧".into(),
                "恋爱".into(),
            ]),
            tags: Some(vec!["Tag".into(), "tag".into()]),
            ..patch()
        };
        let out = patch_comic_info_xml(None, &patch).unwrap().unwrap();
        assert!(out.contains("<Genre>恋爱, 喜剧</Genre>"), "{out}");
        assert!(out.contains("<Tags>Tag</Tags>"), "{out}");
    }

    #[test]
    fn deserializes_null_as_keep_and_empty_as_delete() {
        let patch: ComicInfoPatch =
            serde_json::from_str(r#"{"title":"x","writer":null,"tags":[],"genres":null}"#).unwrap();
        assert_eq!(patch.title.as_deref(), Some("x"));
        assert!(patch.writer.is_none());
        assert_eq!(patch.tags, Some(Vec::new()));
        assert!(patch.genres.is_none());
    }

    #[test]
    fn reads_raw_form_values() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("ComicInfo.xml"),
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<ComicInfo>\n  <Title>  第1话 </Title>\n  <Series>S</Series>\n  <Year>2017</Year>\n  <Writer>A</Writer>\n  <Genre>恋爱, 喜剧</Genre>\n  <Tags>t1, t2</Tags>\n  <Summary>line1\nline2</Summary>\n  <LanguageISO>ja</LanguageISO>\n</ComicInfo>\n",
        )
        .unwrap();
        let form = read_comic_info_form(dir.path());
        assert!(form.present);
        assert!(form.error.is_none());
        assert_eq!(form.title, "第1话");
        assert_eq!(form.series, "S");
        assert_eq!(form.year, "2017");
        assert_eq!(form.writer, "A");
        assert_eq!(form.genre, "恋爱, 喜剧");
        assert_eq!(form.tags, "t1, t2");
        assert_eq!(form.summary, "line1\nline2");
        assert_eq!(form.language, "ja");
        assert_eq!(form.number, "");
    }

    #[test]
    fn form_reports_missing_and_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        let form = read_comic_info_form(dir.path());
        assert!(!form.present);
        assert!(form.error.is_none());

        fs::write(dir.path().join("ComicInfo.xml"), "<ComicInfo>").unwrap();
        let form = read_comic_info_form(dir.path());
        assert!(!form.present);
        assert_eq!(form.error, Some(ComicInfoWriteError::MalformedXml));

        fs::write(
            dir.path().join("ComicInfo.xml"),
            "<?xml version=\"1.0\" encoding=\"Shift_JIS\"?><ComicInfo/>",
        )
        .unwrap();
        let form = read_comic_info_form(dir.path());
        assert_eq!(form.error, Some(ComicInfoWriteError::UnsupportedEncoding));
    }

    #[test]
    fn form_joins_multiple_genre_elements_and_reads_cdata_summary() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("ComicInfo.xml"),
            "<ComicInfo><Genre>a</Genre><Genre>b</Genre><Summary><![CDATA[<p>x</p>]]></Summary></ComicInfo>",
        )
        .unwrap();
        let form = read_comic_info_form(dir.path());
        assert_eq!(form.genre, "a, b");
        assert_eq!(form.summary, "<p>x</p>");
    }

    #[test]
    fn writes_files_and_reuses_existing_lowercase_name() {
        let dir = tempfile::tempdir().unwrap();
        let outcome = write_comic_info_file(
            dir.path(),
            &ComicInfoPatch {
                title: Some("T".into()),
                ..patch()
            },
        )
        .unwrap();
        assert_eq!(
            outcome,
            ComicInfoWriteOutcome {
                created: true,
                changed: true
            }
        );
        let written = fs::read_to_string(dir.path().join("ComicInfo.xml")).unwrap();
        assert!(written.contains("<Title>T</Title>"));

        fs::rename(
            dir.path().join("ComicInfo.xml"),
            dir.path().join("comicinfo.xml"),
        )
        .unwrap();
        write_comic_info_file(
            dir.path(),
            &ComicInfoPatch {
                series: Some("S".into()),
                ..patch()
            },
        )
        .unwrap();
        let comic_info_entries: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.eq_ignore_ascii_case("comicinfo.xml"))
            .collect();
        assert_eq!(comic_info_entries, vec!["comicinfo.xml".to_string()]);
        let written = fs::read_to_string(dir.path().join("comicinfo.xml")).unwrap();
        assert!(written.contains("<Series>S</Series>"));

        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn rejects_real_non_utf8_bytes() {
        let dir = tempfile::tempdir().unwrap();
        // Shift_JIS encoded bytes are not valid UTF-8.
        fs::write(
            dir.path().join("ComicInfo.xml"),
            [
                0x3C, 0x43, 0x6F, 0x6D, 0x69, 0x63, 0x49, 0x6E, 0x66, 0x6F, 0x3E, 0x93, 0xFA, 0x3C,
            ],
        )
        .unwrap();
        assert_eq!(
            write_comic_info_file(
                dir.path(),
                &ComicInfoPatch {
                    title: Some("T".into()),
                    ..patch()
                }
            ),
            Err(ComicInfoWriteError::UnsupportedEncoding)
        );
        assert_eq!(
            read_comic_info_form(dir.path()).error,
            Some(ComicInfoWriteError::UnsupportedEncoding)
        );
    }

    #[test]
    fn keeps_bom_and_leaves_original_on_error() {
        let dir = tempfile::tempdir().unwrap();
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"<ComicInfo><Title>T</Title></ComicInfo>");
        fs::write(dir.path().join("ComicInfo.xml"), &bytes).unwrap();
        write_comic_info_file(
            dir.path(),
            &ComicInfoPatch {
                series: Some("S".into()),
                ..patch()
            },
        )
        .unwrap();
        let written = fs::read(dir.path().join("ComicInfo.xml")).unwrap();
        assert!(written.starts_with(&[0xEF, 0xBB, 0xBF]));

        let broken = b"<ComicInfo><Title>T</Title>";
        fs::write(dir.path().join("ComicInfo.xml"), broken).unwrap();
        assert_eq!(
            write_comic_info_file(
                dir.path(),
                &ComicInfoPatch {
                    series: Some("X".into()),
                    ..patch()
                }
            ),
            Err(ComicInfoWriteError::MalformedXml)
        );
        assert_eq!(
            fs::read(dir.path().join("ComicInfo.xml")).unwrap(),
            broken.to_vec()
        );
    }
}
