//! 目录级文件监听器的行为与描述符预算集成测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use itsuka_comic_lib::watcher::WatcherService;
use tempfile::TempDir;

const FD_CHILD_ENV: &str = "ITSUKA_WATCHER_FD_TEST_CHILD";
const FD_ROOT_ENV: &str = "ITSUKA_WATCHER_FD_TEST_ROOT";

/// 按 `tools/gen-fixtures.mjs` 的目录拓扑生成 `series_count` 个系列 × 4 卷
///（2 个图片卷各 2 页 + 1 个 PDF + 1 个 EPUB，共 6 文件 / 3 目录每系列）。
fn build_large_library_tree(library_root: &Path, series_count: usize) {
    fs::create_dir_all(library_root).expect("create library root");
    for index in 1..=series_count {
        let series_dir = library_root.join(format!("系列{index:04}"));
        let vol1 = series_dir.join("第1卷");
        let vol4 = series_dir.join("第4卷");
        fs::create_dir_all(&vol1).expect("create vol1 dir");
        fs::create_dir(&vol4).expect("create vol4 dir");

        fs::write(vol1.join("001.webp"), b"x").expect("write vol1 page 1");
        fs::write(vol1.join("002.webp"), b"x").expect("write vol1 page 2");
        fs::write(series_dir.join("第2卷.pdf"), b"x").expect("write vol2 pdf");
        fs::write(series_dir.join("第3卷.epub"), b"x").expect("write vol3 epub");
        fs::write(vol4.join("001.webp"), b"x").expect("write vol4 page 1");
        fs::write(vol4.join("002.webp"), b"x").expect("write vol4 page 2");
    }
}

fn count_open_fds() -> usize {
    let fd_dir = if Path::new("/dev/fd").exists() {
        Path::new("/dev/fd")
    } else {
        Path::new("/proc/self/fd")
    };
    fs::read_dir(fd_dir)
        .expect("read open fd directory")
        .filter_map(Result::ok)
        .count()
}

/// 等待 macOS `fseventsd` 刷完测试夹具目录的创建日志，避免建目录的旧事件跨过 `watch()` 起始点。
fn settle_pre_watch_events() {
    std::thread::sleep(Duration::from_millis(200));
}

#[test]
fn debounces_bursts_into_one_callback() {
    let tmp = TempDir::new().expect("create temp dir");
    let vol_dir = tmp.path().join("SeriesA").join("Vol1");
    fs::create_dir_all(&vol_dir).expect("create vol dir");
    settle_pre_watch_events();

    let (tx, rx) = mpsc::channel::<(Vec<PathBuf>, Instant)>();
    let watcher = WatcherService::new(move |dirs| {
        let _ = tx.send((dirs, Instant::now()));
    });
    watcher.watch(&[tmp.path().to_path_buf()]);

    let burst_start = Instant::now();
    for index in 1..=5 {
        fs::write(vol_dir.join(format!("{index:03}.webp")), b"page").expect("write page");
    }

    let (dirs, fired_at) = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("expected one debounced callback");
    let elapsed = fired_at.saturating_duration_since(burst_start);

    assert!(
        elapsed >= Duration::from_millis(500),
        "callback fired before 500 ms debounce window: {elapsed:?}"
    );
    assert_eq!(dirs, vec![vol_dir]);

    assert!(
        rx.recv_timeout(Duration::from_millis(1200)).is_err(),
        "expected 5-file burst to coalesce into a single callback"
    );

    watcher.stop();
}

#[test]
fn ignores_dot_files() {
    let tmp = TempDir::new().expect("create temp dir");
    let series_dir = tmp.path().join("SeriesA");
    fs::create_dir_all(&series_dir).expect("create series dir");
    settle_pre_watch_events();

    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let watcher = WatcherService::new(move |dirs| {
        let _ = tx.send(dirs);
    });
    watcher.watch(&[tmp.path().to_path_buf()]);

    fs::write(tmp.path().join(".hidden"), b"secret").expect("write .hidden");
    fs::write(series_dir.join(".DS_Store"), b"meta").expect("write .DS_Store");
    let hidden_dir = tmp.path().join(".hidden_dir");
    fs::create_dir_all(&hidden_dir).expect("create .hidden_dir");
    fs::write(hidden_dir.join("001.webp"), b"ignored").expect("write file under .hidden_dir");

    assert!(
        rx.recv_timeout(Duration::from_millis(1200)).is_err(),
        "dot-prefixed files and directories must not trigger callbacks"
    );

    // 确认监听本身仍处于活跃状态：普通文件变更会正常送达。
    fs::write(series_dir.join("001.webp"), b"visible").expect("write visible file");
    let dirs = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("expected callback for regular file");
    assert_eq!(dirs, vec![series_dir]);

    watcher.stop();
}

#[test]
fn stops_cleanly() {
    let tmp = TempDir::new().expect("create temp dir");
    let vol_dir = tmp.path().join("SeriesA").join("Vol1");
    fs::create_dir_all(&vol_dir).expect("create vol dir");
    settle_pre_watch_events();

    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let watcher = WatcherService::new(move |dirs| {
        let _ = tx.send(dirs);
    });
    watcher.watch(&[tmp.path().to_path_buf()]);

    fs::write(vol_dir.join("before_stop.webp"), b"a").expect("write before stop");
    watcher.stop();
    watcher.stop();

    fs::write(vol_dir.join("after_stop.webp"), b"b").expect("write after stop");

    assert!(
        rx.recv_timeout(Duration::from_millis(1200)).is_err(),
        "no callback may fire after stop()"
    );
}

#[test]
fn watcher_uses_directory_watches_only() {
    if std::env::var_os(FD_CHILD_ENV).is_some() {
        let root =
            PathBuf::from(std::env::var_os(FD_ROOT_ENV).expect("child requires root path env"));
        let watcher = WatcherService::new(|_| {});
        watcher.watch(&[root]);
        std::thread::sleep(Duration::from_secs(2));
        let fd_count = count_open_fds();
        println!("\nWATCHER_FD_COUNT={fd_count}");
        assert!(
            fd_count > 0 && fd_count < 128,
            "expected open fd count in (0, 128) while watching 5,000-series tree, got {fd_count}"
        );
        watcher.stop();
        return;
    }

    let tmp = TempDir::new().expect("create temp dir");
    let library_root = tmp.path().join("library");
    build_large_library_tree(&library_root, 5_000);

    let exe = std::env::current_exe().expect("locate current test executable");
    let output = Command::new(exe)
        .args([
            "--exact",
            "watcher_uses_directory_watches_only",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(FD_CHILD_ENV, "1")
        .env(FD_ROOT_ENV, &library_root)
        .output()
        .expect("spawn isolated watcher fd-count child process");

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert!(
        output.status.success(),
        "child watcher fd test failed (status: {:?})\nstdout:\n{stdout}\nstderr:\n{stderr}",
        output.status
    );
    assert!(
        !stderr.contains("EMFILE") && !stderr.contains("Too many open files"),
        "EMFILE reported while watching 5,000-series tree:\n{stderr}"
    );
    assert!(
        stderr.trim().is_empty(),
        "expected empty stderr while watching 5,000-series tree, got:\n{stderr}"
    );

    let fd_count: usize = stdout
        .lines()
        .find_map(|line| line.strip_prefix("WATCHER_FD_COUNT="))
        .and_then(|value| value.parse().ok())
        .unwrap_or_else(|| panic!("missing WATCHER_FD_COUNT in child stdout:\n{stdout}"));
    println!("5,000-series / 20,000-volume watcher open fd count: {fd_count}");
    assert!(
        fd_count < 128,
        "expected fewer than 128 open fds, got {fd_count}"
    );
}
