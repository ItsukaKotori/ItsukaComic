//! 图片卷扫描与目录列举，对应 `src/main/scannerService.ts` 的图片卷部分。

use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::library::collation::compare_paths;
use crate::library::natural_sort::natural_compare;
use crate::paths::resolve_path;
use crate::scanner::document::inspect_document;
use crate::scanner::metadata::{ComicInfo, VolumeMetadata, apply_folder_year, read_comic_info};

pub const SUPPORTED_EXTENSIONS: &[&str] = &[".webp", ".jpg", ".jpeg", ".png", ".gif"];
pub const SUPPORTED_DOCUMENT_EXTENSIONS: &[&str] = &[".pdf", ".epub"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedComic {
    pub folder_path: PathBuf,
    pub series_path: PathBuf,
    pub title: String,
    pub image_paths: Vec<PathBuf>,
    pub page_count: usize,
    pub kind: String,
    pub epub_mode: Option<String>,
    pub cover_path: Option<String>,
    pub issue: Option<String>,
    pub metadata: VolumeMetadata,
    pub comic_title: Option<String>,
    pub comic_series: Option<String>,
    #[serde(rename = "number")]
    pub comic_number: Option<String>,
    #[serde(rename = "count")]
    pub comic_count: Option<String>,
    #[serde(rename = "volume")]
    pub comic_volume: Option<String>,
}

#[derive(Debug, Default)]
pub(crate) struct DirListing {
    pub(crate) images: Vec<PathBuf>,
    pub(crate) documents: Vec<PathBuf>,
    pub(crate) subdirs: Vec<PathBuf>,
}

pub fn is_supported_image_file(path: &Path) -> bool {
    has_supported_extension(path, SUPPORTED_EXTENSIONS)
}

pub fn is_supported_document_file(path: &Path) -> bool {
    has_supported_extension(path, SUPPORTED_DOCUMENT_EXTENSIONS)
}

/// 目录是否直接含有至少一张支持图片。
pub fn has_supported_images(dir: &Path) -> bool {
    !list_dir(dir).images.is_empty()
}

/// 递归扫描整个监控根目录，发现所有图片卷与 PDF/EPUB 文档卷。
/// 跳过隐藏文件/目录与符号链接，目录不存在或不可读时返回空列表。
pub fn scan_watched_root(root: &Path) -> Vec<ScannedComic> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let mut listing = list_dir(&dir);
        listing
            .documents
            .sort_by(|a, b| compare_paths(&a.to_string_lossy(), &b.to_string_lossy()));
        listing
            .subdirs
            .sort_by(|a, b| compare_paths(&a.to_string_lossy(), &b.to_string_lossy()));

        if !listing.images.is_empty() {
            out.push(comic_for_dir(&dir, listing.images, &[root]));
        }
        for document in listing.documents {
            out.push(doc_comic_for_file(&document));
        }
        stack.extend(listing.subdirs);
    }
    out
}

/// 增量重扫变更路径及其位于监控根范围内的祖先目录，按路径去重并排序访问。
/// 对应 `scannerService.ts` 的 `rescanDirs`。
pub fn rescan_dirs(dirs: &[PathBuf], watched_roots: &[PathBuf]) -> Vec<ScannedComic> {
    let roots: Vec<PathBuf> = watched_roots
        .iter()
        .map(|root| resolve_path(&root.to_string_lossy()))
        .collect();
    if roots.is_empty() {
        return Vec::new();
    }

    let mut to_visit: HashSet<PathBuf> = HashSet::new();
    for dir in dirs {
        let mut cur = resolve_path(&dir.to_string_lossy());
        // 向上收集祖先，但只在监控根范围内
        while roots.iter().any(|root| is_inside_or_equal(&cur, root)) {
            to_visit.insert(cur.clone());
            let parent = parent_dir(&cur);
            if parent == cur {
                break;
            }
            cur = parent;
        }
    }

    let mut sorted_dirs: Vec<PathBuf> = to_visit.into_iter().collect();
    sorted_dirs.sort_by(|a, b| {
        a.to_string_lossy()
            .encode_utf16()
            .cmp(b.to_string_lossy().encode_utf16())
    });

    let watched_root_refs: Vec<&Path> = watched_roots.iter().map(PathBuf::as_path).collect();
    let mut out = Vec::new();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    for dir in sorted_dirs {
        if !dir.exists() {
            continue;
        }
        let mut listing = list_dir(&dir);
        listing
            .documents
            .sort_by(|a, b| compare_paths(&a.to_string_lossy(), &b.to_string_lossy()));
        if !listing.images.is_empty() {
            let comic = comic_for_dir(&dir, listing.images, &watched_root_refs);
            if seen.insert(comic.folder_path.clone()) {
                out.push(comic);
            }
        }
        for document in listing.documents {
            if seen.insert(document.clone()) {
                out.push(doc_comic_for_file(&document));
            }
        }
    }
    out
}

/// 只扫描一个目录的直接图片；用于“重新定位”选择的新文件夹或独立卷目录。
pub fn scan_comic_folder(dir: &Path) -> Option<ScannedComic> {
    let listing = list_dir(dir);
    if listing.images.is_empty() {
        return None;
    }
    Some(comic_for_dir(dir, listing.images, &[dir]))
}

/// 扫描一个系列目录的直接子卷：图片文件夹与 PDF/EPUB 文件。
/// 不递归进入卷内部，也不把系列目录自身的散图当成卷。
pub fn scan_series_folder(dir: &Path) -> Vec<ScannedComic> {
    let mut listing = list_dir(dir);
    listing
        .subdirs
        .sort_by(|a, b| compare_paths(&a.to_string_lossy(), &b.to_string_lossy()));
    listing
        .documents
        .sort_by(|a, b| compare_paths(&a.to_string_lossy(), &b.to_string_lossy()));

    let mut out = Vec::new();
    for subdir in listing.subdirs {
        let sub = list_dir(&subdir);
        if !sub.images.is_empty() {
            out.push(comic_for_dir(&subdir, sub.images, &[dir]));
        }
    }
    for document in listing.documents {
        out.push(doc_comic_for_file(&document));
    }
    out
}

/// 扫描一个卷路径：文档文件或图片目录。
pub fn scan_volume_path(path: &Path) -> Option<ScannedComic> {
    if is_supported_document_file(path) {
        if !path.exists() {
            return None;
        }
        return Some(doc_comic_for_file(path));
    }
    scan_comic_folder(path)
}

/// 缺失判定：文档文件存在，或目录仍直接含图片。
/// 与 Electron 的 `statSync` 一致，跟随顶层符号链接。
pub fn has_supported_volume_source(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if meta.is_file() {
        return is_supported_document_file(path);
    }
    if meta.is_dir() {
        return has_supported_images(path);
    }
    false
}

/// 列举目录直接子项：跳过点前缀隐藏项与符号链接（`DirEntry::file_type` 不跟随符号链接，
/// 对应 Electron 的 `lstatSync`，避免符号链接环）。
pub(crate) fn list_dir(dir: &Path) -> DirListing {
    let Ok(entries) = fs::read_dir(dir) else {
        return DirListing::default();
    };
    let mut listing = DirListing::default();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let full = entry.path();
        if file_type.is_dir() {
            listing.subdirs.push(full);
        } else if file_type.is_file() {
            let name_path = Path::new(&name);
            if is_supported_image_file(name_path) {
                listing.images.push(full);
            } else if is_supported_document_file(name_path) {
                listing.documents.push(full);
            }
        }
    }
    listing
}

pub(crate) fn comic_for_dir(
    dir: &Path,
    mut images: Vec<PathBuf>,
    watched_roots: &[&Path],
) -> ScannedComic {
    images.sort_by(|a, b| {
        let name_a = path_basename(a);
        let name_b = path_basename(b);
        natural_compare(&name_a, &name_b).then_with(|| {
            a.to_string_lossy()
                .encode_utf16()
                .cmp(b.to_string_lossy().encode_utf16())
        })
    });

    let title = path_basename(dir);
    let comic_info: Option<ComicInfo> = read_comic_info(dir);
    let metadata = apply_folder_year(
        comic_info
            .as_ref()
            .map(|info| info.metadata.clone())
            .unwrap_or_default(),
        &title,
    );
    let cover_path = images
        .first()
        .map(|path| path.to_string_lossy().into_owned());
    let page_count = images.len();

    ScannedComic {
        folder_path: dir.to_path_buf(),
        series_path: series_path_for_dir(dir, watched_roots),
        title,
        image_paths: images,
        page_count,
        kind: "images".to_string(),
        epub_mode: None,
        cover_path,
        issue: None,
        metadata,
        comic_title: comic_info.as_ref().and_then(|info| info.title.clone()),
        comic_series: comic_info.as_ref().and_then(|info| info.series.clone()),
        comic_number: comic_info.as_ref().and_then(|info| info.number.clone()),
        comic_count: comic_info.as_ref().and_then(|info| info.count.clone()),
        comic_volume: comic_info.as_ref().and_then(|info| info.volume.clone()),
    }
}

pub(crate) fn doc_comic_for_file(file_path: &Path) -> ScannedComic {
    let scan = inspect_document(file_path);
    ScannedComic {
        folder_path: file_path.to_path_buf(),
        series_path: parent_dir(file_path),
        title: document_title(file_path),
        image_paths: scan.page_refs.into_iter().map(PathBuf::from).collect(),
        page_count: scan.page_count,
        kind: scan.kind,
        epub_mode: scan.epub_mode,
        cover_path: scan.cover_path,
        issue: scan.issue,
        metadata: scan.metadata,
        comic_title: None,
        comic_series: None,
        comic_number: None,
        comic_count: None,
        comic_volume: None,
    }
}

fn document_title(file_path: &Path) -> String {
    file_path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| path_basename(file_path))
}

fn has_supported_extension(path: &Path, extensions: &[&str]) -> bool {
    let Some(name) = path.file_name() else {
        return false;
    };
    let lower = name.to_string_lossy().to_lowercase();
    extensions.iter().any(|ext| lower.ends_with(ext))
}

fn is_inside_or_equal(path: &Path, root: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}

fn series_path_for_dir(dir: &Path, watched_roots: &[&Path]) -> PathBuf {
    let target = resolve_path(&dir.to_string_lossy());
    let is_watched_root = watched_roots
        .iter()
        .any(|root| resolve_path(&root.to_string_lossy()) == target);
    if is_watched_root {
        dir.to_path_buf()
    } else {
        parent_dir(dir)
    }
}

fn parent_dir(dir: &Path) -> PathBuf {
    match dir.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        Some(_) => PathBuf::from("."),
        None => dir.to_path_buf(),
    }
}

fn path_basename(path: &Path) -> String {
    if let Some(name) = path.file_name() {
        return name.to_string_lossy().into_owned();
    }
    match path.components().next_back() {
        Some(Component::CurDir) => ".".to_string(),
        Some(Component::ParentDir) => "..".to_string(),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use tempfile::TempDir;

    #[test]
    fn skips_symlinks_and_nested_subfolders() {
        let root = TempDir::new().unwrap();
        let series = root.path().join("Series");
        let vol1 = series.join("Vol 1");
        let nested = vol1.join("Nested");
        let hidden_dir = series.join(".hidden");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(&hidden_dir).unwrap();
        fs::create_dir_all(series.join("Empty")).unwrap();

        fs::write(series.join("loose.webp"), "x").unwrap();
        fs::write(vol1.join("2.webp"), "x").unwrap();
        fs::write(vol1.join("10.webp"), "x").unwrap();
        fs::write(nested.join("1.webp"), "x").unwrap();
        fs::write(hidden_dir.join("1.webp"), "x").unwrap();

        // 指向根目录的符号链接环和图片符号链接都必须跳过
        symlink(root.path(), vol1.join("loop")).unwrap();
        symlink(vol1.join("2.webp"), vol1.join("1.webp")).unwrap();
        symlink(&vol1, series.join("VolLink")).unwrap();

        let comics = scan_series_folder(&series);
        assert_eq!(comics.len(), 1);
        assert_eq!(comics[0].folder_path, vol1);
        assert_eq!(comics[0].series_path, series);
        assert_eq!(
            comics[0].image_paths,
            vec![vol1.join("2.webp"), vol1.join("10.webp")]
        );
    }

    #[test]
    fn has_supported_volume_source_handles_docs_and_images() {
        let root = TempDir::new().unwrap();
        let pdf = root.path().join("a.pdf");
        let txt = root.path().join("a.txt");
        let img_dir = root.path().join("Comic");
        fs::create_dir_all(&img_dir).unwrap();
        fs::write(&pdf, "pdf").unwrap();
        fs::write(&txt, "txt").unwrap();
        fs::write(img_dir.join("1.webp"), "x").unwrap();

        assert!(has_supported_volume_source(&pdf));
        assert!(has_supported_volume_source(&img_dir));
        assert!(!has_supported_volume_source(&txt));
        fs::remove_file(&pdf).unwrap();
        assert!(!has_supported_volume_source(&pdf));
    }

    #[test]
    fn parent_dir_and_basename_match_node_path_edge_cases() {
        assert_eq!(parent_dir(Path::new("/a/b/c")), PathBuf::from("/a/b"));
        assert_eq!(parent_dir(Path::new("/a")), PathBuf::from("/"));
        assert_eq!(parent_dir(Path::new("/")), PathBuf::from("/"));
        assert_eq!(parent_dir(Path::new("foo")), PathBuf::from("."));

        assert_eq!(path_basename(Path::new("/a/b/")), "b");
        assert_eq!(path_basename(Path::new("/")), "");
        assert_eq!(path_basename(Path::new(".")), ".");
        assert_eq!(path_basename(Path::new("..")), "..");
    }

    #[test]
    fn scan_watched_root_handles_nested_root_and_missing_dirs() {
        let root = TempDir::new().unwrap();
        let author = root.path().join("Author");
        let series = author.join("Series");
        fs::create_dir_all(&series).unwrap();
        fs::write(author.join("cover.jpg"), "x").unwrap();
        fs::write(series.join("01.webp"), "x").unwrap();

        let comics = scan_watched_root(root.path());
        assert_eq!(comics.len(), 2);
        let author_comic = comics.iter().find(|c| c.folder_path == author).unwrap();
        let series_comic = comics.iter().find(|c| c.folder_path == series).unwrap();
        assert_eq!(author_comic.series_path, root.path());
        assert_eq!(series_comic.series_path, author);

        // 监控根本身直接含图片时是单卷系列
        let direct = TempDir::new().unwrap();
        fs::write(direct.path().join("1.webp"), "x").unwrap();
        let direct_comics = scan_watched_root(direct.path());
        assert_eq!(direct_comics.len(), 1);
        assert_eq!(direct_comics[0].folder_path, direct.path());
        assert_eq!(direct_comics[0].series_path, direct.path());

        // 不存在目录返回空数组
        assert!(scan_watched_root(Path::new("/nonexistent-itsuka-xyz")).is_empty());
    }

    #[test]
    fn rescan_dirs_collects_ancestors_within_roots_and_dedups() {
        let parent = TempDir::new().unwrap();
        let root = parent.path().join("Comics");
        let comic = root.join("Comic");
        let sub = comic.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(parent.path().join("stray.webp"), "x").unwrap();
        fs::write(comic.join("1.webp"), "x").unwrap();
        fs::write(sub.join("2.webp"), "x").unwrap();

        // 空监控根返回空
        assert!(rescan_dirs(&[sub.join("2.webp")], &[]).is_empty());

        // 向上收集祖先但绝不越过监控根（不扫 parent/stray.webp）
        let results = rescan_dirs(
            &[sub.join("2.webp"), sub.join("other.webp")],
            std::slice::from_ref(&root),
        );
        assert_eq!(results.len(), 2);
        let c = results
            .iter()
            .find(|item| item.folder_path == comic)
            .unwrap();
        let s = results.iter().find(|item| item.folder_path == sub).unwrap();
        assert_eq!(c.series_path, root);
        assert_eq!(s.series_path, comic);

        // 监控根直接含图片时 seriesPath 为根本身
        let single = TempDir::new().unwrap();
        fs::write(single.path().join("1.webp"), "x").unwrap();
        let single_res = rescan_dirs(
            &[single.path().to_path_buf()],
            &[single.path().to_path_buf()],
        );
        assert_eq!(single_res.len(), 1);
        assert_eq!(single_res[0].series_path, single.path());
    }
}
