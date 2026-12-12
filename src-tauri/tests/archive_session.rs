use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;

use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use itsuka_comic_lib::archive::package::ARCHIVE_LIMITS;
use itsuka_comic_lib::archive::session::{ArchivePageFailure, ArchiveSessionManager};

fn make_zip(path: &Path, pages: usize, data: &[u8]) {
    let file = std::fs::File::create(path).unwrap();
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for index in 0..pages {
        writer
            .start_file(format!("{index:03}.jpg"), options)
            .unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

fn manager(root: &Path) -> ArchiveSessionManager {
    ArchiveSessionManager::new(root.join("temp"))
}

#[test]
fn opens_and_materializes_pages_lazily() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 3, b"hello");
    let manager = manager(dir.path());
    let info = manager.open(&archive).unwrap();
    assert_eq!(info.page_count, 3);
    assert!(std::fs::read_dir(&info.temp_dir).unwrap().next().is_none());
    let page = manager.page_path(&info.id, 1).unwrap();
    assert!(page.is_file());
    assert_eq!(std::fs::read(&page).unwrap(), b"hello");
    let names: Vec<_> = std::fs::read_dir(&info.temp_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(names, vec!["page-1.jpg"]);
}

#[test]
fn shares_in_flight_page_extraction() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 2, &vec![7u8; 512 * 1024]);
    let manager = Arc::new(manager(dir.path()));
    let info = manager.open(&archive).unwrap();

    let mut handles = Vec::new();
    for _ in 0..4 {
        let manager = manager.clone();
        let id = info.id.clone();
        handles.push(thread::spawn(move || manager.page_path(&id, 0)));
    }
    let paths: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap().unwrap())
        .collect();
    assert!(paths.iter().all(|path| path == &paths[0]));
    assert_eq!(std::fs::read_dir(&info.temp_dir).unwrap().count(), 1);
}

#[test]
fn close_removes_temp_pages() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 1, b"hello");
    let manager = manager(dir.path());
    let info = manager.open(&archive).unwrap();
    let page = manager.page_path(&info.id, 0).unwrap();
    assert!(page.exists());
    manager.close(&info.id);
    assert!(!page.exists());
    assert!(manager.page_path(&info.id, 0).is_err());
    assert!(manager.info(&info.id).is_none());
    manager.close(&info.id);
}

#[test]
fn page_failure_reports_missing_and_oversized() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 1, b"0123456789");
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_page_bytes: 4,
        ..ARCHIVE_LIMITS
    };
    let manager = ArchiveSessionManager::with_limits(dir.path().join("temp"), limits);
    let info = manager.open(&archive).unwrap();

    assert_eq!(
        manager.page_path(&info.id, 0),
        Err(ArchivePageFailure::PageTooLarge)
    );
    assert_eq!(
        manager.page_failure(&format!("archive:{}#0", info.id)),
        Some(ArchivePageFailure::PageTooLarge)
    );
    assert_eq!(
        manager.page_failure(&format!("archive:{}#1", info.id)),
        None
    );
    assert_eq!(manager.page_failure("archive:missing#0"), None);
    assert_eq!(manager.page_failure("not-a-ref"), None);
    assert!(std::fs::read_dir(&info.temp_dir).unwrap().next().is_none());
}

#[test]
fn reports_session_full() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 3, b"0123456789");
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_session_bytes: 15,
        ..ARCHIVE_LIMITS
    };
    let manager = ArchiveSessionManager::with_limits(dir.path().join("temp"), limits);
    let info = manager.open(&archive).unwrap();
    assert!(manager.page_path(&info.id, 0).is_ok());
    assert_eq!(
        manager.page_path(&info.id, 1),
        Err(ArchivePageFailure::SessionFull)
    );
    assert_eq!(
        manager.page_failure(&format!("archive:{}#1", info.id)),
        Some(ArchivePageFailure::SessionFull)
    );
    // 已缓存的页仍可读取。
    assert!(manager.page_path(&info.id, 0).is_ok());
}

#[test]
fn limits_concurrent_reads() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 8, &vec![3u8; 4 * 1024 * 1024]);
    let limits = itsuka_comic_lib::archive::package::ArchiveLimits {
        max_concurrent_reads: 1,
        ..ARCHIVE_LIMITS
    };
    let manager = Arc::new(ArchiveSessionManager::with_limits(
        dir.path().join("temp"),
        limits,
    ));
    let info = manager.open(&archive).unwrap();

    let done = Arc::new(AtomicBool::new(false));
    let max_observed = Arc::new(AtomicUsize::new(0));
    let monitor = {
        let manager = manager.clone();
        let id = info.id.clone();
        let done = done.clone();
        let max_observed = max_observed.clone();
        thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                max_observed.fetch_max(manager.active_reads(&id), Ordering::Relaxed);
                thread::yield_now();
            }
        })
    };

    let mut handles = Vec::new();
    for page in 0..8 {
        let manager = manager.clone();
        let id = info.id.clone();
        handles.push(thread::spawn(move || manager.page_path(&id, page)));
    }
    for handle in handles {
        assert!(handle.join().unwrap().is_ok());
    }
    done.store(true, Ordering::Relaxed);
    monitor.join().unwrap();

    assert_eq!(max_observed.load(Ordering::Relaxed), 1);
    assert_eq!(std::fs::read_dir(&info.temp_dir).unwrap().count(), 8);
}

#[test]
fn opens_a_thousand_page_archive() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("1000.cbz");
    make_zip(&archive, 1000, b"x");
    let manager = manager(dir.path());
    let info = manager.open(&archive).unwrap();
    assert_eq!(info.page_count, 1000);
    let last = manager.page_path(&info.id, 999).unwrap();
    assert!(last.is_file());
    assert_eq!(std::fs::read(&last).unwrap(), b"x");
}

#[test]
fn retries_a_failed_page() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 1, b"hello");
    let manager = manager(dir.path());
    let info = manager.open(&archive).unwrap();
    let bytes = std::fs::read(&archive).unwrap();
    std::fs::remove_file(&archive).unwrap();

    assert_eq!(
        manager.page_path(&info.id, 0),
        Err(ArchivePageFailure::Unavailable)
    );
    assert_eq!(
        manager.page_failure(&format!("archive:{}#0", info.id)),
        Some(ArchivePageFailure::Unavailable)
    );

    std::fs::write(&archive, bytes).unwrap();
    let page = manager.page_path(&info.id, 0).unwrap();
    assert!(page.is_file());
    assert_eq!(
        manager.page_failure(&format!("archive:{}#0", info.id)),
        None
    );
}

#[test]
fn tracks_last_page_within_range() {
    let dir = TempDir::new().unwrap();
    let archive = dir.path().join("a.cbz");
    make_zip(&archive, 3, b"x");
    let manager = manager(dir.path());
    let info = manager.open(&archive).unwrap();
    manager.save_progress(&info.id, 99);
    assert_eq!(manager.last_page_index(&info.id), 2);
    manager.save_progress(&info.id, 1);
    assert_eq!(manager.last_page_index(&info.id), 1);
    manager.save_progress("missing", 1);
    assert_eq!(manager.last_page_index("missing"), 0);
}

#[test]
fn close_all_removes_every_temp_dir() {
    let dir = TempDir::new().unwrap();
    let first = dir.path().join("a.cbz");
    let second = dir.path().join("b.cbz");
    make_zip(&first, 1, b"a");
    make_zip(&second, 1, b"b");
    let manager = manager(dir.path());
    let first_info = manager.open(&first).unwrap();
    let second_info = manager.open(&second).unwrap();
    manager.close_all();
    assert!(!first_info.temp_dir.exists());
    assert!(!second_info.temp_dir.exists());
    assert!(manager.info(&first_info.id).is_none());
    assert!(manager.info(&second_info.id).is_none());
}
