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
use rusqlite::{Connection, params};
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
fn add_watched_folder_rejects_non_directory() {
    let root = TempDir::new().expect("temp root");
    let service = LibraryService::new(open_temp_library(root.path()));
    let emit_count = Arc::new(AtomicUsize::new(0));
    let emit_cb = Arc::clone(&emit_count);
    service.set_on_change(move |_| {
        emit_cb.fetch_add(1, Ordering::SeqCst);
    });

    // 不存在的路径应返回错误且不落库、不推送
    let missing = root.path().join("does-not-exist");
    let err = service
        .add_watched_folder(missing)
        .expect_err("missing path must be rejected");
    assert!(!err.is_empty());

    // 普通文件应返回错误且不落库、不推送
    let file = root.path().join("plain-file.txt");
    fs::write(&file, b"hello").unwrap();
    let err = service
        .add_watched_folder(file)
        .expect_err("regular file path must be rejected");
    assert!(!err.is_empty());

    let snapshot = service.snapshot().expect("snapshot after rejected adds");
    assert!(snapshot.watched_folders.is_empty());
    assert!(snapshot.comics.is_empty());
    assert_eq!(emit_count.load(Ordering::SeqCst), 0);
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
fn scan_queue_coalesces_bursts() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let vol_a = make_comic_dir(&library_root.join("SeriesA"), "Vol 1", &["001.webp"]);
    let vol_b = make_comic_dir(&library_root.join("SeriesB"), "Vol 1", &["001.webp"]);
    let vol_c = make_comic_dir(&library_root.join("SeriesC"), "Vol 1", &["001.webp"]);

    let service = Arc::new(LibraryService::new(open_temp_library(root.path())));
    service
        .add_watched_folder(library_root)
        .expect("add library root");

    // 1. 连续入队多个 ScanPaths：在前一个任务阻塞时全部排入队列，释放后应合并为一次执行、一次推送
    let (entered_tx, entered_rx) = mpsc::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let release_rx = Arc::new(Mutex::new(release_rx));
    let gate_hit = Arc::new(AtomicUsize::new(0));
    let emitted = Arc::new(Mutex::new(Vec::<LibrarySnapshot>::new()));

    {
        let entered_tx = entered_tx.clone();
        let release_rx = Arc::clone(&release_rx);
        let gate_hit = Arc::clone(&gate_hit);
        let emitted = Arc::clone(&emitted);
        service.set_on_change(move |snapshot| {
            emitted.lock().unwrap().push(snapshot);
            if gate_hit.fetch_add(1, Ordering::SeqCst) == 0 {
                let _ = entered_tx.send(());
                let _ = release_rx.lock().unwrap().recv();
            }
        });
    }

    fs::write(vol_a.join("002.webp"), b"img").unwrap();
    let blocker = {
        let s = Arc::clone(&service);
        let p = vol_a.clone();
        thread::spawn(move || s.scan_paths(vec![p]))
    };
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("first scan should enter on_change gate");

    fs::write(vol_b.join("002.webp"), b"img").unwrap();
    fs::write(vol_c.join("002.webp"), b"img").unwrap();

    let burst_barrier = Arc::new(Barrier::new(3));
    let burst_threads: Vec<_> = [
        vec![vol_b.clone()],
        vec![vol_c.clone()],
        vec![vol_b.clone(), vol_c.clone()],
    ]
    .into_iter()
    .map(|dirs| {
        let s = Arc::clone(&service);
        let b = Arc::clone(&burst_barrier);
        thread::spawn(move || {
            b.wait();
            s.scan_paths(dirs)
        })
    })
    .collect();

    // 等三个并发调用全部完成 mpsc::Sender::send 入队后再放行第一个任务
    thread::sleep(Duration::from_millis(80));
    release_tx.send(()).unwrap();

    blocker.join().unwrap().expect("blocker scan ok");
    for handle in burst_threads {
        handle.join().unwrap().expect("coalesced scan_paths ok");
    }

    {
        let events = emitted.lock().unwrap();
        assert_eq!(
            events.len(),
            2,
            "expected 1 emission for blocker + 1 merged emission for 3 queued ScanPaths, got {}",
            events.len()
        );
        let merged = &events[1];
        assert_eq!(
            merged
                .comics
                .iter()
                .find(|c| c.folder_path == path_str(&vol_b))
                .unwrap()
                .page_count,
            2
        );
        assert_eq!(
            merged
                .comics
                .iter()
                .find(|c| c.folder_path == path_str(&vol_c))
                .unwrap()
                .page_count,
            2
        );
    }

    // 2. 连续入队多个 RefreshAll：应折叠为一次全量扫描与一次推送
    let (r_entered_tx, r_entered_rx) = mpsc::channel::<()>();
    let (r_release_tx, r_release_rx) = mpsc::channel::<()>();
    let r_release_rx = Arc::new(Mutex::new(r_release_rx));
    let r_gate_hit = Arc::new(AtomicUsize::new(0));
    let refresh_emits = Arc::new(AtomicUsize::new(0));

    {
        let r_release_rx = Arc::clone(&r_release_rx);
        let r_gate_hit = Arc::clone(&r_gate_hit);
        let refresh_emits = Arc::clone(&refresh_emits);
        service.set_on_change(move |_| {
            refresh_emits.fetch_add(1, Ordering::SeqCst);
            if r_gate_hit.fetch_add(1, Ordering::SeqCst) == 0 {
                let _ = r_entered_tx.send(());
                let _ = r_release_rx.lock().unwrap().recv();
            }
        });
    }

    let refresh_blocker = {
        let s = Arc::clone(&service);
        let p = vol_a.clone();
        thread::spawn(move || s.scan_paths(vec![p]))
    };
    r_entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("refresh blocker should enter gate");

    let refresh_barrier = Arc::new(Barrier::new(3));
    let refresh_threads: Vec<_> = (0..3)
        .map(|_| {
            let s = Arc::clone(&service);
            let b = Arc::clone(&refresh_barrier);
            thread::spawn(move || {
                b.wait();
                s.refresh_all()
            })
        })
        .collect();

    thread::sleep(Duration::from_millis(80));
    r_release_tx.send(()).unwrap();

    refresh_blocker.join().unwrap().expect("refresh blocker ok");
    for handle in refresh_threads {
        handle.join().unwrap().expect("collapsed refresh_all ok");
    }

    assert_eq!(
        refresh_emits.load(Ordering::SeqCst),
        2,
        "expected 1 emission for blocker + 1 collapsed emission for 3 queued RefreshAll"
    );
}

#[test]
fn watcher_callback_scans_parent() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series = library_root.join("OldSeries");
    let vol1 = make_comic_dir(&series, "Vol 1", &["001.webp"]);
    make_comic_dir(&series, "Vol 2", &["001.webp"]);
    let unrelated_vol = make_comic_dir(
        &library_root.join("UnrelatedSeries"),
        "Vol 1",
        &["001.webp"],
    );

    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root.clone())
        .expect("add library root");

    // 静默移除无关系列的图片，确认对 Vol 1 的局部 scan_paths 不会向上爬到监控根去 stat 整库
    fs::remove_file(unrelated_vol.join("001.webp")).unwrap();

    // 1. 模拟文件变更的父目录事件：新增页被重扫进所属系列，且不影响无关系列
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
    let unrelated = after_page
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&unrelated_vol))
        .expect("UnrelatedSeries Vol 1");
    assert!(
        !unrelated.is_missing,
        "incremental scan_paths must scope affected_directories to changed dirs without climbing to watched root"
    );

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
    assert_eq!(after_rename.series.len(), 2);
    assert!(
        !after_rename
            .series
            .iter()
            .any(|s| s.meta.series_path == path_str(&series)),
        "old series path must be remapped"
    );
    let remapped = after_rename
        .series
        .iter()
        .find(|s| s.meta.series_path == path_str(&renamed_series))
        .expect("remapped series");
    assert_eq!(remapped.meta.custom_title.as_deref(), Some("保留系列名"));
    assert_eq!(remapped.volumes.len(), 2);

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

    // 3. 删除 Vol 2 后模拟目录事件，仅 Vol 2 标缺失，Vol 1 与无关系列不受影响
    fs::remove_dir_all(&renamed_vol2).unwrap();
    service
        .scan_paths(vec![renamed_vol2.clone()])
        .expect("scan deleted volume dir");

    let after_delete = service.snapshot().expect("snapshot after vol2 delete");
    assert_eq!(after_delete.comics.len(), 3);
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
    assert!(
        !after_delete
            .comics
            .iter()
            .find(|c| c.folder_path == path_str(&unrelated_vol))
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

#[test]
fn volume_rename_is_single_row_and_missing_old() {
    let root = TempDir::new().expect("temp root");
    let library_root = root.path().join("library");
    let series = library_root.join("SeriesLive");
    let vol1 = make_comic_dir(&series, "Vol 1", &["001.webp", "002.webp"]);
    // 等待 fseventsd 刷完初始目录创建日志
    thread::sleep(Duration::from_millis(200));

    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root.clone())
        .expect("add watched folder");

    let vol1_str = path_str(&vol1);
    let hidden_ref = path_str(&vol1.join("002.webp"));
    {
        let conn = service.lock();
        conn.execute(
            "UPDATE series SET custom_title = '系列保留名' WHERE series_path = ?1",
            [path_str(&series)],
        )
        .unwrap();
        conn.execute(
            "UPDATE comics
             SET custom_title = '第一卷手填名', author = '手填作者',
                 last_page_index = 1, progress = 0.5,
                 last_read_at = '2026-12-01T00:00:00.000Z'
             WHERE folder_path = ?1",
            [&vol1_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
             VALUES (?1, 1, NULL, '关键页', '2026-12-01T00:00:00.000Z')",
            [&vol1_str],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
             VALUES (?1, ?2, '2026-12-01T01:00:00.000Z')",
            params![&vol1_str, &hidden_ref],
        )
        .unwrap();
    }

    let (tx, rx) = mpsc::channel::<LibrarySnapshot>();
    service.set_on_change(move |snapshot| {
        let _ = tx.send(snapshot);
    });

    // 通过真实文件系统把 Vol 1 重命名为 Vol 1b，等待监听器回调完成增量扫描
    let vol1b = series.join("Vol 1b");
    let vol1b_str = path_str(&vol1b);
    fs::rename(&vol1, &vol1b).unwrap();

    let updated = wait_for_snapshot(&rx, Duration::from_secs(6), |snap| {
        snap.comics
            .iter()
            .any(|c| c.folder_path == vol1b_str && !c.is_missing)
            && snap
                .comics
                .iter()
                .any(|c| c.folder_path == vol1_str && c.is_missing)
    })
    .expect("live watcher should record Vol 1b and mark old Vol 1 missing");

    // 等一次队列栅栏，确认无后续重复扫描产生重复卷
    service
        .scan_paths(vec![root.path().join("outside-fence")])
        .unwrap();
    let final_snap = service.snapshot().expect("final snapshot");
    assert_eq!(updated.series.len(), 1);
    assert_eq!(final_snap.series.len(), 1);
    assert_eq!(
        final_snap.series[0].meta.custom_title.as_deref(),
        Some("系列保留名")
    );

    // 新路径 Vol 1b 恰好一条活跃记录，无重复卷
    let new_rows: Vec<_> = final_snap
        .comics
        .iter()
        .filter(|c| c.folder_path == vol1b_str)
        .collect();
    assert_eq!(new_rows.len(), 1, "expected exactly one row for Vol 1b");
    assert!(!new_rows[0].is_missing);
    assert_eq!(new_rows[0].title, "Vol 1b");
    assert_eq!(new_rows[0].series_path, path_str(&series));
    assert_eq!(new_rows[0].page_count, 2);

    let active_count = final_snap.comics.iter().filter(|c| !c.is_missing).count();
    assert_eq!(active_count, 1, "expected no duplicate active volume");
    assert_eq!(final_snap.comics.len(), 2);

    // 旧路径 Vol 1 标缺失且阅读进度、手填数据、书签、隐藏页完好
    let old_row = final_snap
        .comics
        .iter()
        .find(|c| c.folder_path == vol1_str)
        .expect("old Vol 1 preserved as missing");
    assert!(old_row.is_missing);
    assert_eq!(old_row.custom_title.as_deref(), Some("第一卷手填名"));
    assert_eq!(old_row.author, "手填作者");
    // Plan 3: snapshot 折算隐藏页可见值。
    assert_eq!(old_row.last_page_index, 0);
    assert!((old_row.progress - 0.5).abs() < f64::EPSILON);
    assert_eq!(
        old_row.last_read_at.as_deref(),
        Some("2026-12-01T00:00:00.000Z")
    );

    {
        let conn = service.lock();
        let bookmark_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bookmarks WHERE volume_path = ?1",
                [&vol1_str],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bookmark_count, 1);
        let hidden_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = ?1",
                [&vol1_str],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hidden_count, 1);
    }
}

#[test]
fn focus_triggers_background_refresh() {
    let root = TempDir::new().expect("temp root");
    let valid_root = root.path().join("valid");
    let delayed_root = root.path().join("delayed");
    let valid_vol = make_comic_dir(&valid_root.join("SeriesA"), "Vol 1", &["001.webp"]);
    thread::sleep(Duration::from_millis(200));

    let service = Arc::new(LibraryService::new(open_temp_library(root.path())));
    service
        .add_watched_folder(valid_root.clone())
        .expect("add valid root");

    // 模拟上次启动时配置过但当前尚未挂载/不存在的根目录：start_watching 失败并记录日志，不 panic
    {
        let conn = service.lock();
        conn.execute(
            "INSERT INTO watched_folders(path) VALUES (?1)",
            [path_str(&delayed_root)],
        )
        .unwrap();
    }
    service
        .start_watching()
        .expect("start watching with failed root");

    // 现在让先前失败的根目录出现（此时尚未被监听，不会产生异步 watcher 干扰事件）
    let delayed_vol = make_comic_dir(&delayed_root.join("SeriesB"), "Vol 1", &["001.webp"]);
    // 等待 fseventsd 刷完 delayed_root 创建日志，避免历史事件干扰后续聚焦重监听
    thread::sleep(Duration::from_millis(200));

    // 用首轮扫描回调闸门暂停工作线程，连续触发 3 次窗口聚焦刷新，验证折叠为一次执行与推送
    let (entered_tx, entered_rx) = mpsc::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let release_rx = Arc::new(Mutex::new(release_rx));
    let gate_hit = Arc::new(AtomicUsize::new(0));
    let emit_count = Arc::new(AtomicUsize::new(0));
    let (snap_tx, snap_rx) = mpsc::channel::<LibrarySnapshot>();

    {
        let release_rx = Arc::clone(&release_rx);
        let gate_hit = Arc::clone(&gate_hit);
        let emit_count = Arc::clone(&emit_count);
        service.set_on_change(move |snapshot| {
            emit_count.fetch_add(1, Ordering::SeqCst);
            let _ = snap_tx.send(snapshot);
            if gate_hit.fetch_add(1, Ordering::SeqCst) == 0 {
                let _ = entered_tx.send(());
                let _ = release_rx.lock().unwrap().recv();
            }
        });
    }

    let blocker = {
        let s = Arc::clone(&service);
        let p = valid_vol.clone();
        thread::spawn(move || s.scan_paths(vec![p]))
    };
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("blocker should enter on_change gate");

    // 连续触发 3 次聚焦刷新，必须全部非阻塞入队并折叠成一次 RefreshAll
    service.refresh_on_focus();
    service.refresh_on_focus();
    service.refresh_on_focus();

    release_tx.send(()).unwrap();
    blocker.join().unwrap().expect("blocker scan ok");

    // FIFO 队列栅栏：路径在监控根外，不发事件、不动监听器，返回即代表前面所有聚焦任务已执行完毕
    service
        .scan_paths(vec![root.path().join("outside-fence")])
        .unwrap();

    assert_eq!(
        emit_count.load(Ordering::SeqCst),
        2,
        "expected 1 emission for blocker + 1 coalesced emission for 3 focus refreshes"
    );

    let after_focus = service.snapshot().expect("snapshot after focus");
    assert_eq!(after_focus.comics.len(), 2);
    assert_eq!(
        after_focus
            .comics
            .iter()
            .find(|c| c.folder_path == path_str(&valid_vol))
            .unwrap()
            .page_count,
        1
    );
    assert_eq!(
        after_focus
            .comics
            .iter()
            .find(|c| c.folder_path == path_str(&delayed_vol))
            .unwrap()
            .page_count,
        1
    );

    // 验证先前失败的 delayed_root 已在聚焦时重新注册监听：写新文件可自动触发实时重扫
    fs::write(delayed_vol.join("002.webp"), b"live").unwrap();
    let watched = wait_for_snapshot(&snap_rx, Duration::from_secs(6), |snap| {
        snap.comics
            .iter()
            .any(|c| c.folder_path == path_str(&delayed_vol) && c.page_count == 2)
    })
    .expect("failed root should be re-watched on focus and deliver live events");
    assert_eq!(watched.comics.len(), 2);
}

#[test]
fn import_comic_info_serializes_on_worker_and_refreshes_volume_fields() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let folder = make_comic_dir(
        &library_root.join("Series"),
        "Vol 1",
        &["001.webp", "002.webp"],
    );
    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root)
        .expect("add watched root");
    let emitted = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&emitted);
    service.set_on_change(move |_| {
        count.fetch_add(1, Ordering::SeqCst);
    });

    let xml = "<ComicInfo><Title>番外</Title><Series>作品</Series><Number>1.5</Number><Writer>新作者</Writer><Year>2020</Year><Month>3</Month></ComicInfo>";
    let report = service
        .import_comic_info(path_str(&folder), xml.to_string())
        .expect("import create");
    assert_eq!(
        report.status,
        itsuka_comic_lib::library::ComicInfoImportResultStatus::Created
    );
    assert_eq!(
        fs::read_to_string(folder.join("ComicInfo.xml")).unwrap(),
        xml
    );
    let snapshot = service.snapshot().expect("snapshot after create");
    let volume = snapshot
        .comics
        .iter()
        .find(|v| v.folder_path == path_str(&folder))
        .expect("volume");
    assert_eq!(volume.comic_title.as_deref(), Some("番外"));
    assert_eq!(volume.comic_series.as_deref(), Some("作品"));
    assert_eq!(volume.number.as_deref(), Some("1.5"));
    assert_eq!(volume.volume, None);
    let (author_auto, year_auto): (String, Option<i64>) = service
        .lock()
        .query_row(
            "SELECT author_auto, year_auto FROM comics WHERE folder_path = ?1",
            [path_str(&folder)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(author_auto, "新作者");
    assert_eq!(year_auto, Some(2020));
    assert_eq!(emitted.load(Ordering::SeqCst), 1);

    // 整体替换：旧字段消失，新值写入，并触发刷新与推送
    let replacement =
        "<ComicInfo><Title>后日谈</Title><Number>Extra</Number><Year>2021</Year></ComicInfo>";
    let report = service
        .import_comic_info(path_str(&folder), replacement.to_string())
        .expect("import replace");
    assert_eq!(
        report.status,
        itsuka_comic_lib::library::ComicInfoImportResultStatus::Replaced
    );
    let snapshot = service.snapshot().expect("snapshot after replace");
    let volume = snapshot
        .comics
        .iter()
        .find(|v| v.folder_path == path_str(&folder))
        .expect("volume");
    assert_eq!(volume.comic_title.as_deref(), Some("后日谈"));
    assert_eq!(volume.comic_series, None);
    assert_eq!(volume.number.as_deref(), Some("Extra"));
    assert_eq!(emitted.load(Ordering::SeqCst), 2);

    // 仅换行/BOM 不同 → 不写盘、不推送
    let before = fs::read(folder.join("ComicInfo.xml")).unwrap();
    let same_crlf = replacement.replace("><", ">\r\n<");
    let report = service
        .import_comic_info(path_str(&folder), same_crlf)
        .expect("import unchanged");
    assert_eq!(
        report.status,
        itsuka_comic_lib::library::ComicInfoImportResultStatus::Unchanged
    );
    assert_eq!(fs::read(folder.join("ComicInfo.xml")).unwrap(), before);
    assert_eq!(emitted.load(Ordering::SeqCst), 2);
}

#[test]
fn import_comic_info_rejects_non_image_volume() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    make_comic_dir(&series, "Vol 1", &["001.webp"]);
    fs::create_dir_all(&series).unwrap();
    let pdf = series.join("doc.pdf");
    fs::write(&pdf, b"not-a-real-pdf").unwrap();
    let service = LibraryService::new(open_temp_library(root.path()));
    service
        .add_watched_folder(library_root)
        .expect("add watched root");
    let report = service
        .import_comic_info(
            path_str(&pdf),
            "<ComicInfo><Title>x</Title></ComicInfo>".to_string(),
        )
        .expect("import result");
    assert_eq!(
        report.status,
        itsuka_comic_lib::library::ComicInfoImportResultStatus::Error
    );
    assert_eq!(
        report.error,
        Some(itsuka_comic_lib::scanner::comic_info_xml::ComicInfoWriteError::NotImageVolume)
    );
    assert!(!series.join("ComicInfo.xml").exists());
}
