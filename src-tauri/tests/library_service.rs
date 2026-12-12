//! `LibraryService` 集成测试：监控目录增删、全量刷新、串行扫描队列、目录级变更重扫与监听联动。

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use itsuka_comic_lib::library::{LibrarySnapshot, open_library};
use itsuka_comic_lib::library_service::{LibraryService, seed_fixture_root};
use rusqlite::Connection;
use tempfile::TempDir;

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn fixture_scan_root() -> PathBuf {
    workspace_root().join("tests/fixtures/scan")
}

fn open_temp_library(dir: &Path) -> Connection {
    open_library(&common::library_path(dir), &common::legacy_json_path(dir))
        .expect("open fresh library")
}

fn path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn make_comic_dir(parent: &Path, name: &str, files: &[&str]) -> PathBuf {
    let dir = parent.join(name);
    fs::create_dir_all(&dir).expect("create comic dir");
    for file in files {
        fs::write(dir.join(file), b"img").expect("write test image");
    }
    dir
}

fn wait_for_snapshot(
    rx: &mpsc::Receiver<LibrarySnapshot>,
    timeout: Duration,
    predicate: impl Fn(&LibrarySnapshot) -> bool,
) -> Option<LibrarySnapshot> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match rx.recv_timeout(remaining) {
            Ok(snapshot) if predicate(&snapshot) => return Some(snapshot),
            Ok(_) => continue,
            Err(_) => return None,
        }
    }
}

#[test]
fn add_and_remove_watched_folder() {
    let db_dir = TempDir::new().expect("temp db dir");
    let service = LibraryService::new(open_temp_library(db_dir.path()));
    let emitted = Arc::new(Mutex::new(Vec::<LibrarySnapshot>::new()));
    let emitted_cb = Arc::clone(&emitted);
    service.set_on_change(move |snapshot| {
        emitted_cb.lock().unwrap().push(snapshot);
    });

    let fixture = fixture_scan_root();
    service
        .add_watched_folder(fixture.clone())
        .expect("add fixture root");

    let snapshot = service.snapshot().expect("snapshot after add");
    assert_eq!(snapshot.watched_folders, vec![path_str(&fixture)]);
    assert_eq!(snapshot.series.len(), 3);
    assert_eq!(snapshot.comics.len(), 11);

    {
        let events = emitted.lock().unwrap();
        assert_eq!(
            events.len(),
            1,
            "add_watched_folder emits once after commit"
        );
        assert_eq!(events[0].series.len(), 3);
        assert_eq!(events[0].comics.len(), 11);
    }

    service
        .remove_watched_folder(fixture)
        .expect("remove fixture root");

    let after_remove = service.snapshot().expect("snapshot after remove");
    assert!(after_remove.watched_folders.is_empty());
    assert!(after_remove.series.is_empty());
    assert!(after_remove.comics.is_empty());

    {
        let events = emitted.lock().unwrap();
        assert_eq!(
            events.len(),
            2,
            "remove_watched_folder emits once after commit"
        );
        assert!(events[1].watched_folders.is_empty());
        assert!(events[1].comics.is_empty());
    }
}

#[test]
fn refresh_all_rebuilds_missing_volumes() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    let vol1 = make_comic_dir(&series, "Vol 1", &["001.webp", "002.webp"]);
    let vol2 = make_comic_dir(&series, "Vol 2", &["001.webp"]);

    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root)
        .expect("add library root");

    let initial = service.snapshot().expect("initial snapshot");
    assert_eq!(initial.comics.len(), 2);
    assert!(initial.comics.iter().all(|c| !c.is_missing));

    // 删除 Vol 1 全部文件并刷新，只标记 Vol 1 缺失而不删除
    fs::remove_file(vol1.join("001.webp")).unwrap();
    fs::remove_file(vol1.join("002.webp")).unwrap();
    service.refresh_all().expect("refresh after delete");

    let after_delete = service.snapshot().expect("snapshot after delete");
    assert_eq!(after_delete.comics.len(), 2);
    let v1 = after_delete
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&vol1))
        .expect("Vol 1 preserved");
    let v2 = after_delete
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&vol2))
        .expect("Vol 2 preserved");
    assert!(v1.is_missing);
    assert!(!v2.is_missing);

    // 恢复文件再刷新应清除 isMissing
    fs::write(vol1.join("001.webp"), b"restored").unwrap();
    service.refresh_all().expect("refresh after restore");
    let recovered = service.snapshot().expect("snapshot after restore");
    let v1_after = recovered
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&vol1))
        .expect("Vol 1 recovered");
    assert!(!v1_after.is_missing);
    assert_eq!(v1_after.page_count, 1);
}

#[test]
fn scan_queue_is_serial() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series_a = library_root.join("SeriesA");
    let series_b = library_root.join("SeriesB");
    let vol_a = make_comic_dir(&series_a, "Vol 1", &["001.webp"]);
    let vol_b = make_comic_dir(&series_b, "Vol 1", &["001.webp"]);

    let service = Arc::new(LibraryService::new(open_temp_library(root.path())));
    service
        .add_watched_folder(library_root.clone())
        .expect("add library root");

    let active = Arc::new(AtomicUsize::new(0));
    let max_active = Arc::new(AtomicUsize::new(0));
    let emit_count = Arc::new(AtomicUsize::new(0));
    let snapshots = Arc::new(Mutex::new(Vec::<LibrarySnapshot>::new()));

    let active_cb = Arc::clone(&active);
    let max_active_cb = Arc::clone(&max_active);
    let emit_count_cb = Arc::clone(&emit_count);
    let snapshots_cb = Arc::clone(&snapshots);
    service.set_on_change(move |snapshot| {
        let now_active = active_cb.fetch_add(1, Ordering::SeqCst) + 1;
        max_active_cb.fetch_max(now_active, Ordering::SeqCst);
        // 拉长回调执行窗口，若队列并发执行会立刻暴露重叠
        thread::sleep(Duration::from_millis(40));
        snapshots_cb.lock().unwrap().push(snapshot);
        emit_count_cb.fetch_add(1, Ordering::SeqCst);
        active_cb.fetch_sub(1, Ordering::SeqCst);
    });

    // 新增两张页后再并发入队两个重叠扫描
    fs::write(vol_a.join("002.webp"), b"img").unwrap();
    fs::write(vol_b.join("002.webp"), b"img").unwrap();

    let barrier = Arc::new(Barrier::new(2));
    let s1 = Arc::clone(&service);
    let b1 = Arc::clone(&barrier);
    let t1 = thread::spawn(move || {
        b1.wait();
        s1.refresh_all()
    });

    let s2 = Arc::clone(&service);
    let b2 = Arc::clone(&barrier);
    let vol_b_path = vol_b.clone();
    let t2 = thread::spawn(move || {
        b2.wait();
        s2.scan_paths(vec![vol_b_path])
    });

    t1.join().expect("thread 1").expect("refresh_all ok");
    t2.join().expect("thread 2").expect("scan_paths ok");

    assert_eq!(
        max_active.load(Ordering::SeqCst),
        1,
        "overlapping scans must execute serially without interleaving"
    );
    assert_eq!(emit_count.load(Ordering::SeqCst), 2);

    let final_snap = service.snapshot().expect("final snapshot");
    assert_eq!(final_snap.series.len(), 2);
    assert_eq!(final_snap.comics.len(), 2);
    for comic in &final_snap.comics {
        assert_eq!(comic.page_count, 2);
        assert!(!comic.is_missing);
    }
    let last_emitted = snapshots.lock().unwrap().pop().expect("emitted snapshot");
    assert_eq!(last_emitted.comics.len(), final_snap.comics.len());
    assert!(last_emitted.comics.iter().all(|c| c.page_count == 2));
}

#[test]
fn watcher_callback_scans_parent() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series = library_root.join("OldSeries");
    let vol1 = make_comic_dir(&series, "Vol 1", &["001.webp"]);
    make_comic_dir(&series, "Vol 2", &["001.webp"]);

    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root.clone())
        .expect("add library root");

    // 1. 模拟文件变更的父目录事件：新增页被重扫进所属系列
    fs::write(vol1.join("002.webp"), b"img").unwrap();
    service
        .scan_paths(vec![vol1.clone()])
        .expect("scan changed volume dir");

    let after_page = service.snapshot().expect("snapshot after page add");
    let v1 = after_page
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&vol1))
        .expect("Vol 1");
    assert_eq!(v1.page_count, 2);

    // 写入手填元数据与阅读进度，验证同盘重命名目录级单路径事件也能递归发现子卷并保留手填数据
    {
        let conn = service.lock();
        conn.execute(
            "UPDATE series SET custom_title = '保留系列名' WHERE series_path = ?1",
            [path_str(&series)],
        )
        .unwrap();
        conn.execute(
            "UPDATE comics SET last_page_index = 1, progress = 1.0 WHERE folder_path = ?1",
            [path_str(&vol1)],
        )
        .unwrap();
    }

    // 2. 同盘重命名系列目录；模拟 FSEvents 仅上报新目录一条路径
    let renamed_series = library_root.join("RenamedSeries");
    fs::rename(&series, &renamed_series).unwrap();
    service
        .scan_paths(vec![renamed_series.clone()])
        .expect("scan renamed series dir recursively");

    let after_rename = service.snapshot().expect("snapshot after rename");
    assert_eq!(after_rename.series.len(), 1);
    assert_eq!(
        after_rename.series[0].meta.series_path,
        path_str(&renamed_series)
    );
    assert_eq!(
        after_rename.series[0].meta.custom_title.as_deref(),
        Some("保留系列名")
    );
    assert_eq!(after_rename.series[0].volumes.len(), 2);

    let renamed_vol1 = renamed_series.join("Vol 1");
    let renamed_vol2 = renamed_series.join("Vol 2");
    let v1_renamed = after_rename
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&renamed_vol1))
        .expect("remapped Vol 1");
    assert!(!v1_renamed.is_missing);
    assert_eq!(v1_renamed.page_count, 2);
    assert_eq!(v1_renamed.last_page_index, 1);

    let v2_renamed = after_rename
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&renamed_vol2))
        .expect("remapped Vol 2");
    assert!(!v2_renamed.is_missing);

    // 3. 删除 Vol 2 后模拟目录事件，仅 Vol 2 标缺失，Vol 1 完好
    fs::remove_dir_all(&renamed_vol2).unwrap();
    service
        .scan_paths(vec![renamed_vol2.clone()])
        .expect("scan deleted volume dir");

    let after_delete = service.snapshot().expect("snapshot after vol2 delete");
    assert_eq!(after_delete.comics.len(), 2);
    assert!(
        after_delete
            .comics
            .iter()
            .find(|c| c.folder_path == path_str(&renamed_vol2))
            .unwrap()
            .is_missing
    );
    assert!(
        !after_delete
            .comics
            .iter()
            .find(|c| c.folder_path == path_str(&renamed_vol1))
            .unwrap()
            .is_missing
    );
}

#[test]
fn watcher_end_to_end_triggers_scan_and_emits_change() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series = library_root.join("SeriesLive");
    let vol1 = make_comic_dir(&series, "Vol 1", &["001.webp"]);
    // 等待 fseventsd 刷完初始目录创建日志
    thread::sleep(Duration::from_millis(200));

    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root.clone())
        .expect("add watched folder");

    {
        let conn = service.lock();
        conn.execute(
            "UPDATE series SET custom_title = '实时监听保留名' WHERE series_path = ?1",
            [path_str(&series)],
        )
        .unwrap();
    }

    let (tx, rx) = mpsc::channel::<LibrarySnapshot>();
    service.set_on_change(move |snapshot| {
        let _ = tx.send(snapshot);
    });

    // 新增文件 -> watcher 自动回调 scan_paths 并推送 library:changed
    fs::write(vol1.join("002.webp"), b"img2").unwrap();
    let updated = wait_for_snapshot(&rx, Duration::from_secs(6), |snap| {
        snap.comics
            .iter()
            .any(|c| c.folder_path == path_str(&vol1) && c.page_count == 2)
    })
    .expect("watcher should rescan added page and emit library:changed");
    assert_eq!(updated.comics.len(), 1);

    // 同盘重命名系列目录 -> watcher 触发递归重扫并保留手填标题
    let renamed = library_root.join("SeriesRenamedLive");
    fs::rename(&series, &renamed).unwrap();
    let remapped = wait_for_snapshot(&rx, Duration::from_secs(6), |snap| {
        snap.series
            .iter()
            .any(|s| s.meta.series_path == path_str(&renamed))
    })
    .expect("watcher should remap renamed series and emit library:changed");
    assert_eq!(remapped.series.len(), 1);
    assert_eq!(
        remapped.series[0].meta.custom_title.as_deref(),
        Some("实时监听保留名")
    );
    assert_eq!(remapped.series[0].volumes.len(), 1);
    assert_eq!(remapped.series[0].volumes[0].page_count, 2);
}

#[test]
fn seed_fixture_root_adds_once_when_absent() {
    let db_dir = TempDir::new().expect("temp db dir");
    let service = LibraryService::new(open_temp_library(db_dir.path()));
    let emit_count = Arc::new(AtomicUsize::new(0));
    let emit_cb = Arc::clone(&emit_count);
    service.set_on_change(move |_| {
        emit_cb.fetch_add(1, Ordering::SeqCst);
    });

    assert!(!seed_fixture_root(&service, None).unwrap());
    assert!(!seed_fixture_root(&service, Some("   ")).unwrap());
    assert_eq!(emit_count.load(Ordering::SeqCst), 0);

    let fixture = path_str(&fixture_scan_root());
    assert!(seed_fixture_root(&service, Some(&fixture)).unwrap());
    assert_eq!(emit_count.load(Ordering::SeqCst), 1);
    assert_eq!(service.snapshot().unwrap().series.len(), 3);

    // 第二次启动已存在该目录时不再重复添加或扫描
    assert!(!seed_fixture_root(&service, Some(&fixture)).unwrap());
    assert_eq!(emit_count.load(Ordering::SeqCst), 1);
}
