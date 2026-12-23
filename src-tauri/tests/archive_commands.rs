use std::io::Write;
use std::path::Path;

use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use itsuka_comic_lib::archive::recent::{RecentArchive, RecentArchivesStore};
use itsuka_comic_lib::archive::session::ArchiveSessionManager;
use itsuka_comic_lib::commands::archive::{
    OpenArchiveResponse, open_archive_path_with, save_archive_progress_with,
};
use itsuka_comic_lib::protocol::{ComicRequest, parse_comic_request};

fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let file = std::fs::File::create(path).unwrap();
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, data) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let image: image::ImageBuffer<image::Rgba<u8>, Vec<u8>> =
        image::ImageBuffer::from_pixel(width, height, image::Rgba([9, 8, 7, 255]));
    let mut bytes = Vec::new();
    image
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
    bytes
}

struct Fixture {
    dir: TempDir,
    archives: ArchiveSessionManager,
    recent: RecentArchivesStore,
}

fn fixture() -> Fixture {
    let dir = TempDir::new().unwrap();
    let archives = ArchiveSessionManager::new(dir.path().join("sessions"));
    let recent = RecentArchivesStore::new(dir.path().join("recent-archives.json"));
    Fixture {
        dir,
        archives,
        recent,
    }
}

fn open(fixture: &Fixture, archive: &Path) -> OpenArchiveResponse {
    open_archive_path_with(
        &fixture.archives,
        &fixture.recent,
        &archive.to_string_lossy(),
    )
}

fn detail(response: OpenArchiveResponse) -> Box<itsuka_comic_lib::library::OpenComicResult> {
    match response {
        OpenArchiveResponse::Success { ok, detail } => {
            assert!(ok);
            detail
        }
        OpenArchiveResponse::Failure { reason, .. } => panic!("unexpected failure: {reason:?}"),
    }
}

fn reason(response: OpenArchiveResponse) -> String {
    match response {
        OpenArchiveResponse::Failure { reason, .. } => format!("{reason:?}"),
        OpenArchiveResponse::Success { .. } => panic!("unexpected success"),
    }
}

#[test]
fn open_archive_path_returns_detail() {
    let fixture = fixture();
    let archive = fixture.dir.path().join("我的漫画.cbz");
    make_zip(&archive, &[("10.png", &png(2, 2)), ("2.png", &png(3, 3))]);

    let detail = detail(open(&fixture, &archive));
    assert_eq!(detail.kind, "archive");
    assert_eq!(detail.reader, "pages");
    assert_eq!(detail.page_count, 2);
    assert_eq!(detail.title, "我的漫画");
    assert_eq!(detail.series_title, "临时查看");
    assert_eq!(detail.volume_title, "我的漫画.cbz");
    assert_eq!(detail.temporary, Some(true));
    assert!(
        detail
            .archive_path
            .as_deref()
            .unwrap()
            .ends_with("我的漫画.cbz")
    );
    let session_id = detail.session_id.clone().unwrap();
    assert_eq!(
        detail.image_paths,
        vec![
            format!("archive:{session_id}#0"),
            format!("archive:{session_id}#1")
        ]
    );
    assert_eq!(detail.last_page_index, 0);
    assert_eq!(detail.progress, 0.0);
    assert!(fixture.archives.info(&session_id).is_some());
}

#[test]
fn open_archive_path_classifies_failures() {
    let fixture = fixture();
    let root = fixture.dir.path();

    std::fs::write(root.join("a.txt"), b"x").unwrap();
    assert_eq!(reason(open(&fixture, &root.join("a.txt"))), "Unsupported");
    std::fs::write(root.join("bad.cbr"), b"x").unwrap();
    assert_eq!(reason(open(&fixture, &root.join("bad.cbr"))), "NotZip");
    assert_eq!(reason(open(&fixture, Path::new("relative.cbz"))), "Missing");
    assert_eq!(reason(open(&fixture, &root.join("missing.cbz"))), "Missing");

    std::fs::write(root.join("bad.zip"), b"not a zip").unwrap();
    assert_eq!(reason(open(&fixture, &root.join("bad.zip"))), "NotZip");

    let empty = root.join("empty.zip");
    make_zip(&empty, &[("readme.txt", b"x")]);
    assert_eq!(reason(open(&fixture, &empty)), "NoImages");

    let epub = root.join("book.zip");
    make_zip(&epub, &[("mimetype", b"application/epub+zip")]);
    assert_eq!(reason(open(&fixture, &epub)), "Epub");

    assert!(fixture.recent.list().is_empty());
}

#[test]
fn save_and_close_session() {
    let fixture = fixture();
    let archive = fixture.dir.path().join("a.cbz");
    make_zip(&archive, &[("1.png", &png(2, 2)), ("2.png", &png(2, 2))]);
    let detail = detail(open(&fixture, &archive));
    let session_id = detail.session_id.unwrap();
    let temp_dir = fixture.archives.info(&session_id).unwrap().temp_dir;
    assert!(temp_dir.is_dir());

    save_archive_progress_with(&fixture.archives, &fixture.recent, &session_id, 1);
    let recent = fixture.recent.list();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].last_page_index, 1);
    assert_eq!(recent[0].display_name, "a.cbz");
    assert!(!recent[0].missing);

    fixture.archives.close(&session_id);
    assert!(fixture.archives.info(&session_id).is_none());
    assert!(!temp_dir.exists());
}

#[test]
fn recent_archive_progress_round_trips() {
    let fixture = fixture();
    let archive = fixture.dir.path().join("a.cbz");
    make_zip(
        &archive,
        &[
            ("1.png", &png(2, 2)),
            ("2.png", &png(2, 2)),
            ("3.png", &png(2, 2)),
        ],
    );
    let first = detail(open(&fixture, &archive));
    let first_session = first.session_id.clone().unwrap();
    save_archive_progress_with(&fixture.archives, &fixture.recent, &first_session, 2);
    fixture.recent.flush();
    fixture.archives.close(&first_session);

    let reloaded = RecentArchivesStore::new(fixture.dir.path().join("recent-archives.json"));
    let entries: Vec<RecentArchive> = reloaded.list();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].last_page_index, 2);

    let second = detail(open_archive_path_with(
        &fixture.archives,
        &reloaded,
        &archive.to_string_lossy(),
    ));
    assert_eq!(second.last_page_index, 2);
    assert_eq!(second.progress, 2.0 / 3.0);
    assert_ne!(second.session_id.as_deref(), Some(first_session.as_str()));
}

#[test]
fn comic_url_archive_ref_uses_d() {
    let parsed = parse_comic_request("comic://d/archive%3Aabc-123%231").unwrap();
    assert_eq!(
        parsed,
        ComicRequest::Asset {
            page_ref: "archive:abc-123#1".to_string(),
            tile: None,
            width: None,
        }
    );
    let tile = parse_comic_request("comic://d/archive%3Aabc-123%231?tile=2").unwrap();
    assert!(matches!(tile, ComicRequest::Asset { tile: Some(2), .. }));
    assert!(parse_comic_request("comic://f/archive%3Aabc%230").is_err());
}

#[test]
fn opens_external_archive_via_bsdtar() {
    let fixture = fixture();
    let root = fixture.dir.path();
    let source = root.join("src");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("2.png"), png(2, 2)).unwrap();
    std::fs::write(source.join("1.png"), png(3, 3)).unwrap();
    std::fs::write(source.join("readme.txt"), b"ignored").unwrap();
    let archive = root.join("book.cbt");
    let status = std::process::Command::new("/usr/bin/bsdtar")
        .args(["-cf"])
        .arg(&archive)
        .args(["-C"])
        .arg(&source)
        .args(["1.png", "2.png", "readme.txt"])
        .status()
        .unwrap();
    assert!(status.success());

    let detail = detail(open(&fixture, &archive));
    assert_eq!(detail.kind, "archive");
    assert_eq!(detail.page_count, 2);
    let session_id = detail.session_id.clone().unwrap();
    let first = fixture.archives.page_path(&session_id, 0).unwrap();
    assert_eq!(std::fs::read(&first).unwrap(), png(3, 3));
    let second = fixture.archives.page_path(&session_id, 1).unwrap();
    assert_eq!(std::fs::read(&second).unwrap(), png(2, 2));
}
