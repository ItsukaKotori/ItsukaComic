//! 目录级书库文件监听器，替代 Electron 版 chokidar 的逐文件监听。
//!
//! 设计要点：
//! - 仅在监控根目录上注册递归监听（macOS 走 FSEvents），绝不枚举文件或为每个文件打开句柄；
//! - 使用 `notify_debouncer_full::new_debouncer_opt` 搭配 `RecommendedWatcher` 与 `NoCache`：
//!   避免 `FileIdMap` 在 `watch()` 时同步遍历 5,000 系列 / 30,000 文件并在内存中常驻整棵路径索引；
//! - 在独立工作线程上完成：
//!   1. 路径过滤（跳过相对根路径含点前缀组件、跳过超过 `MAX_DEPTH = 12` 级的路径）；
//!   2. 写入稳定轮询（`STABILITY_THRESHOLD = 300 ms`、`STABILITY_POLL_INTERVAL = 100 ms`），
//!      避免扫描尚未写完的大文件；
//!   3. 尾沿防抖（`DEBOUNCE_DELAY = 500 ms`），把同一窗口内的变更合并去重后按目录一次回调；
//! - 所有异常写入 `stderr`，失败的根目录绝不 panic，且不阻塞其余有效根目录。

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

use notify::event::{CreateKind, ModifyKind, RemoveKind};
use notify::{EventKind, PathOp, RecommendedWatcher};
use notify_debouncer_full::{
    Config as DebouncerConfig, DebounceEventResult, DebouncedEvent, Debouncer, NoCache,
    new_debouncer_opt,
};

use crate::paths::resolve_path;

/// 尾沿防抖窗口：同一批变更合并等待 500 ms 后触发一次回调。
pub const DEBOUNCE_DELAY: Duration = Duration::from_millis(500);
/// 写入稳定阈值：文件大小与修改时间连续 300 ms 不变才视作写入完成。
pub const STABILITY_THRESHOLD: Duration = Duration::from_millis(300);
/// 写入稳定轮询周期：每 100 ms 复查一次正在写入的文件。
pub const STABILITY_POLL_INTERVAL: Duration = Duration::from_millis(100);
/// 最大监听深度：相对监控根超过 12 级路径组件的事件丢弃（对应 chokidar `depth: 12`）。
pub const MAX_DEPTH: usize = 12;

/// 底层 `notify-debouncer-full` 的短窗聚合参数，只用于折叠同一路径上的高频原生事件；
/// 真正的 300 ms 写入稳定与 500 ms 尾沿防抖在工作线程中统一管理，避免不同文件跨 tick 被拆成多次回调。
const RAW_DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(50);
const RAW_DEBOUNCE_TICK_RATE: Duration = Duration::from_millis(25);

type ChangeCallback = Arc<Mutex<Box<dyn Fn(Vec<PathBuf>) + Send + 'static>>>;

/// 目录级文件监听器。
pub struct WatcherService {
    on_change: ChangeCallback,
    active: Mutex<Option<ActiveWatch>>,
}

struct ActiveWatch {
    stopped: Arc<AtomicBool>,
    tx: mpsc::Sender<WorkerMsg>,
    debouncer: Option<Debouncer<RecommendedWatcher, NoCache>>,
    worker: Option<JoinHandle<()>>,
}

impl ActiveWatch {
    fn stop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        let _ = self.tx.send(WorkerMsg::Stop);
        if let Some(debouncer) = self.debouncer.take() {
            debouncer.stop();
        }
        if let Some(worker) = self.worker.take()
            && thread::current().id() != worker.thread().id()
        {
            let _ = worker.join();
        }
    }
}

impl Drop for ActiveWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

enum WorkerMsg {
    Events(Vec<DebouncedEvent>),
    Stop,
}

#[derive(Debug, Clone)]
struct WatchedRoot {
    requested: PathBuf,
    resolved: PathBuf,
    canonical: Option<PathBuf>,
}

impl WatchedRoot {
    fn new(root: PathBuf) -> Self {
        let resolved = resolve_path(&root.to_string_lossy());
        let canonical = fs::canonicalize(&root).ok();
        Self {
            requested: root,
            resolved,
            canonical,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileSignature {
    len: u64,
    modified: Option<SystemTime>,
}

impl FileSignature {
    fn from_metadata(meta: &fs::Metadata) -> Self {
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
        }
    }
}

#[derive(Debug, Clone)]
struct StabilizingFile {
    dir: PathBuf,
    sig: FileSignature,
    stable_since: Instant,
    next_poll: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum EventTarget {
    ImmediateDir(PathBuf),
    StabilizeFile {
        file_path: PathBuf,
        dir: PathBuf,
        sig: FileSignature,
        reset_on_same_sig: bool,
    },
}

struct Pipeline {
    roots: Vec<WatchedRoot>,
    stabilizing: HashMap<PathBuf, StabilizingFile>,
    pending_dirs: BTreeSet<PathBuf>,
    debounce_deadline: Option<Instant>,
    debounce_delay: Duration,
    stability_threshold: Duration,
    stability_poll_interval: Duration,
}

impl Pipeline {
    fn new(
        roots: Vec<WatchedRoot>,
        debounce_delay: Duration,
        stability_threshold: Duration,
        stability_poll_interval: Duration,
    ) -> Self {
        Self {
            roots,
            stabilizing: HashMap::new(),
            pending_dirs: BTreeSet::new(),
            debounce_deadline: None,
            debounce_delay,
            stability_threshold,
            stability_poll_interval,
        }
    }

    fn ingest_events(&mut self, events: Vec<DebouncedEvent>, now: Instant) {
        for debounced in events {
            let event = &debounced.event;
            if event.need_rescan() {
                self.enqueue_rescan_roots(&event.paths, now);
                continue;
            }
            if matches!(event.kind, EventKind::Access(_) | EventKind::Other) {
                continue;
            }

            for raw_path in &event.paths {
                let Some(matched) = match_event_path(raw_path, &self.roots) else {
                    continue;
                };
                if has_dot_component(&matched.relative)
                    || relative_depth(&matched.relative) > MAX_DEPTH
                {
                    continue;
                }

                // 目录/文件删除事件需要同时撤销挂起中的写入稳定项。
                match event.kind {
                    EventKind::Remove(RemoveKind::Folder) => {
                        self.stabilizing
                            .retain(|path, _| !path.starts_with(&matched.path));
                    }
                    EventKind::Remove(_) => {
                        self.stabilizing.remove(&matched.path);
                    }
                    _ => {}
                }

                let meta = match event.kind {
                    EventKind::Create(CreateKind::Folder) | EventKind::Remove(_) => None,
                    _ => fs::symlink_metadata(&matched.path).ok(),
                };
                let target = classify_event_target(
                    &event.kind,
                    &matched.path,
                    &matched.root.requested,
                    meta.as_ref(),
                );
                match target {
                    EventTarget::ImmediateDir(dir) => {
                        if matches!(
                            event.kind,
                            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Any
                        ) && meta.is_none()
                        {
                            self.stabilizing.remove(&matched.path);
                        }
                        if is_dir_create_or_rename(&event.kind, meta.as_ref())
                            && let Some(parent_series) =
                                parent_series_within_root(&dir, &matched.root.requested)
                        {
                            self.enqueue_dir(parent_series, now);
                        }
                        self.enqueue_dir(dir, now);
                    }
                    EventTarget::StabilizeFile {
                        file_path,
                        dir,
                        sig,
                        reset_on_same_sig,
                    } => {
                        self.track_file(file_path, dir, sig, reset_on_same_sig, now);
                    }
                }
            }
        }
    }

    fn enqueue_rescan_roots(&mut self, paths: &[PathBuf], now: Instant) {
        let mut matched_any = false;
        if !paths.is_empty() {
            for rescan_path in paths {
                for root in &self.roots {
                    let covers = root.requested.starts_with(rescan_path)
                        || root.resolved.starts_with(rescan_path)
                        || root
                            .canonical
                            .as_ref()
                            .is_some_and(|canon| canon.starts_with(rescan_path))
                        || rescan_path.starts_with(&root.requested)
                        || rescan_path.starts_with(&root.resolved)
                        || root
                            .canonical
                            .as_ref()
                            .is_some_and(|canon| rescan_path.starts_with(canon));
                    if covers {
                        self.pending_dirs.insert(root.requested.clone());
                        matched_any = true;
                    }
                }
            }
        }
        if !matched_any {
            for root in &self.roots {
                self.pending_dirs.insert(root.requested.clone());
            }
        }
        if !self.pending_dirs.is_empty() {
            self.debounce_deadline = Some(now + self.debounce_delay);
        }
    }

    fn enqueue_dir(&mut self, dir: PathBuf, now: Instant) {
        self.pending_dirs.insert(dir);
        self.debounce_deadline = Some(now + self.debounce_delay);
    }

    fn track_file(
        &mut self,
        file_path: PathBuf,
        dir: PathBuf,
        sig: FileSignature,
        reset_on_same_sig: bool,
        now: Instant,
    ) {
        match self.stabilizing.get_mut(&file_path) {
            Some(entry) => {
                entry.dir = dir;
                if entry.sig != sig || reset_on_same_sig {
                    entry.sig = sig;
                    entry.stable_since = now;
                    entry.next_poll = now + self.stability_poll_interval;
                }
            }
            None => {
                self.stabilizing.insert(
                    file_path,
                    StabilizingFile {
                        dir,
                        sig,
                        stable_since: now,
                        next_poll: now + self.stability_poll_interval,
                    },
                );
            }
        }
    }

    fn poll_stabilizing(&mut self, now: Instant) {
        let due_paths: Vec<PathBuf> = self
            .stabilizing
            .iter()
            .filter(|(_, entry)| entry.next_poll <= now)
            .map(|(path, _)| path.clone())
            .collect();

        for path in due_paths {
            let Some(mut entry) = self.stabilizing.remove(&path) else {
                continue;
            };
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => {
                    let current = FileSignature::from_metadata(&meta);
                    if current == entry.sig {
                        if now.saturating_duration_since(entry.stable_since)
                            >= self.stability_threshold
                        {
                            self.enqueue_dir(entry.dir, now);
                        } else {
                            entry.next_poll = now + self.stability_poll_interval;
                            self.stabilizing.insert(path, entry);
                        }
                    } else {
                        entry.sig = current;
                        entry.stable_since = now;
                        entry.next_poll = now + self.stability_poll_interval;
                        self.stabilizing.insert(path, entry);
                    }
                }
                Ok(meta) if meta.is_dir() => {
                    self.enqueue_dir(path, now);
                }
                _ => {
                    // 文件已消失或变为非普通文件：直接通知其父目录重扫。
                    self.enqueue_dir(entry.dir, now);
                }
            }
        }
    }

    fn take_ready_dirs(&mut self, now: Instant) -> Option<Vec<PathBuf>> {
        let deadline = self.debounce_deadline?;
        if now < deadline {
            return None;
        }

        let active_dirs: HashSet<&Path> = self
            .stabilizing
            .values()
            .map(|entry| entry.dir.as_path())
            .collect();

        let mut ready = Vec::new();
        let mut deferred = BTreeSet::new();
        for dir in std::mem::take(&mut self.pending_dirs) {
            if active_dirs.contains(dir.as_path()) {
                deferred.insert(dir);
            } else {
                ready.push(dir);
            }
        }
        self.pending_dirs = deferred;
        // 留下的目录会在对应文件写入稳定完成时重新设定防抖截止时间，避免空转轮询。
        self.debounce_deadline = None;

        (!ready.is_empty()).then_some(ready)
    }

    fn next_wakeup(&self) -> Option<Instant> {
        let next_poll = self.stabilizing.values().map(|entry| entry.next_poll).min();
        match (next_poll, self.debounce_deadline) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }
}

struct MatchedPath<'a> {
    root: &'a WatchedRoot,
    relative: PathBuf,
    path: PathBuf,
}

fn join_non_empty(base: &Path, relative: &Path) -> PathBuf {
    if relative.as_os_str().is_empty() {
        base.to_path_buf()
    } else {
        base.join(relative)
    }
}

fn match_event_path<'a>(path: &Path, roots: &'a [WatchedRoot]) -> Option<MatchedPath<'a>> {
    let mut best: Option<(usize, MatchedPath<'a>)> = None;
    for root in roots {
        let relative = path
            .strip_prefix(&root.requested)
            .ok()
            .or_else(|| path.strip_prefix(&root.resolved).ok())
            .or_else(|| {
                root.canonical
                    .as_deref()
                    .and_then(|canon| path.strip_prefix(canon).ok())
            });
        let Some(relative) = relative else {
            continue;
        };
        let depth = relative_depth(relative);
        let replace = best
            .as_ref()
            .is_none_or(|(best_depth, _)| depth < *best_depth);
        if replace {
            let normalized = join_non_empty(&root.requested, relative);
            best = Some((
                depth,
                MatchedPath {
                    root,
                    relative: relative.to_path_buf(),
                    path: normalized,
                },
            ));
        }
    }
    best.map(|(_, matched)| matched)
}

fn has_dot_component(relative: &Path) -> bool {
    relative.components().any(|component| match component {
        Component::Normal(name) => name.to_string_lossy().starts_with('.'),
        _ => false,
    })
}

fn relative_depth(relative: &Path) -> usize {
    relative
        .components()
        .filter(|component| matches!(component, Component::Normal(_)))
        .count()
}

fn parent_or_root(path: &Path, root: &Path) -> PathBuf {
    if path == root {
        return root.to_path_buf();
    }
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => root.to_path_buf(),
    }
}

fn is_dir_create_or_rename(kind: &EventKind, meta: Option<&fs::Metadata>) -> bool {
    match kind {
        EventKind::Create(CreateKind::Folder) => true,
        EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_)) => {
            meta.is_some_and(fs::Metadata::is_dir)
        }
        _ => false,
    }
}

/// 目录创建/重命名命中监控根内的卷目录时返回其直接父系列目录，供增量扫描把旧路径标缺失；
/// 绝不上升到监控根目录本身。
fn parent_series_within_root(dir: &Path, root: &Path) -> Option<PathBuf> {
    if dir == root {
        return None;
    }
    let parent = dir.parent()?;
    if parent == root || parent.as_os_str().is_empty() || !parent.starts_with(root) {
        return None;
    }
    Some(parent.to_path_buf())
}

fn classify_event_target(
    kind: &EventKind,
    path: &Path,
    root: &Path,
    meta: Option<&fs::Metadata>,
) -> EventTarget {
    match kind {
        EventKind::Create(CreateKind::Folder) | EventKind::Remove(RemoveKind::Folder) => {
            EventTarget::ImmediateDir(path.to_path_buf())
        }
        EventKind::Remove(_) => EventTarget::ImmediateDir(parent_or_root(path, root)),
        _ => match meta {
            Some(meta) if meta.is_dir() => EventTarget::ImmediateDir(path.to_path_buf()),
            Some(meta) if meta.is_file() => EventTarget::StabilizeFile {
                file_path: path.to_path_buf(),
                dir: parent_or_root(path, root),
                sig: FileSignature::from_metadata(meta),
                reset_on_same_sig: matches!(
                    kind,
                    EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Any)
                ),
            },
            _ => EventTarget::ImmediateDir(parent_or_root(path, root)),
        },
    }
}

fn dedup_valid_directory_roots(roots: &[PathBuf]) -> Vec<WatchedRoot> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for root in roots {
        let normalized_key = resolve_path(&root.to_string_lossy());
        if !seen.insert(normalized_key) {
            continue;
        }
        match fs::metadata(root) {
            Ok(meta) if meta.is_dir() => {
                out.push(WatchedRoot::new(root.clone()));
            }
            Ok(_) => {
                eprintln!(
                    "watcher skipping non-directory root {}: directory watches only",
                    root.display()
                );
            }
            Err(error) => {
                eprintln!("watcher failed to watch {}: {error}", root.display());
            }
        }
    }
    out
}

fn run_worker(
    rx: mpsc::Receiver<WorkerMsg>,
    roots: Vec<WatchedRoot>,
    stopped: Arc<AtomicBool>,
    on_change: ChangeCallback,
) {
    let mut pipeline = Pipeline::new(
        roots,
        DEBOUNCE_DELAY,
        STABILITY_THRESHOLD,
        STABILITY_POLL_INTERVAL,
    );

    loop {
        if stopped.load(Ordering::Acquire) {
            break;
        }

        let msg = match pipeline.next_wakeup() {
            None => match rx.recv() {
                Ok(msg) => Some(msg),
                Err(_) => break,
            },
            Some(deadline) => {
                let wait = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(wait) {
                    Ok(msg) => Some(msg),
                    Err(mpsc::RecvTimeoutError::Timeout) => None,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        };

        let now = Instant::now();
        if let Some(first) = msg {
            match first {
                WorkerMsg::Stop => break,
                WorkerMsg::Events(events) => pipeline.ingest_events(events, now),
            }
            while let Ok(next) = rx.try_recv() {
                match next {
                    WorkerMsg::Stop => return,
                    WorkerMsg::Events(events) => pipeline.ingest_events(events, Instant::now()),
                }
            }
        }

        if stopped.load(Ordering::Acquire) {
            break;
        }

        let now = Instant::now();
        pipeline.poll_stabilizing(now);
        if let Some(dirs) = pipeline.take_ready_dirs(now) {
            if stopped.load(Ordering::Acquire) {
                break;
            }
            let callback = on_change
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if stopped.load(Ordering::Acquire) {
                break;
            }
            callback(dirs);
        }
    }
}

impl WatcherService {
    /// 创建一个尚未启动监听的服务；后续通过 [`WatcherService::watch`] 绑定根目录。
    pub fn new(on_change: impl Fn(Vec<PathBuf>) + Send + 'static) -> Self {
        Self {
            on_change: Arc::new(Mutex::new(Box::new(on_change))),
            active: Mutex::new(None),
        }
    }

    /// 替换为对 `roots` 的递归目录监听。
    ///
    /// 先停止旧监听；`roots` 为空或全部无效时保持停止状态。任何单根失败仅向 `stderr`
    /// 输出错误，绝不 panic，且继续监听剩余有效目录。
    pub fn watch(&self, roots: &[PathBuf]) {
        let mut active_guard = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(mut previous) = active_guard.take() {
            previous.stop();
        }

        if roots.is_empty() {
            return;
        }

        let watched_roots = dedup_valid_directory_roots(roots);
        if watched_roots.is_empty() {
            return;
        }

        let stopped = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<WorkerMsg>();

        let worker_roots = watched_roots.clone();
        let worker_stopped = Arc::clone(&stopped);
        let worker_callback = Arc::clone(&self.on_change);
        let worker = match thread::Builder::new()
            .name("itsuka-watcher-worker".to_string())
            .spawn(move || run_worker(rx, worker_roots, worker_stopped, worker_callback))
        {
            Ok(handle) => handle,
            Err(error) => {
                eprintln!("watcher failed to spawn worker thread: {error}");
                return;
            }
        };

        let cb_tx = tx.clone();
        let cb_stopped = Arc::clone(&stopped);
        let debouncer_config = DebouncerConfig::default()
            .with_timeout(RAW_DEBOUNCE_TIMEOUT)
            .with_tick_rate(RAW_DEBOUNCE_TICK_RATE);

        let mut debouncer = match new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
            debouncer_config,
            move |result: DebounceEventResult| match result {
                Ok(events) => {
                    if !cb_stopped.load(Ordering::Acquire) && !events.is_empty() {
                        let _ = cb_tx.send(WorkerMsg::Events(events));
                    }
                }
                Err(errors) => {
                    for error in errors {
                        eprintln!("watcher error: {error}");
                    }
                }
            },
            NoCache,
        ) {
            Ok(debouncer) => debouncer,
            Err(error) => {
                eprintln!("watcher failed to initialize: {error}");
                stopped.store(true, Ordering::Release);
                let _ = tx.send(WorkerMsg::Stop);
                let _ = worker.join();
                return;
            }
        };

        // 使用 `update_paths` 批量注册递归目录根（macOS FSEvents 仅重建一次事件流）；
        // 遇到单个根失败时记录到 stderr 并继续注册剩余目录。
        let mut ops: Vec<PathOp> = watched_roots
            .iter()
            .map(|root| PathOp::watch_recursive(&root.requested))
            .collect();
        while !ops.is_empty() {
            match debouncer.update_paths(ops) {
                Ok(()) => break,
                Err(error) => {
                    if let Some(origin) = &error.origin {
                        eprintln!(
                            "watcher failed to watch {}: {}",
                            origin.as_path().display(),
                            error.source
                        );
                    } else {
                        eprintln!("watcher failed to update watched paths: {}", error.source);
                    }
                    ops = error.remaining;
                }
            }
        }

        let has_watches = debouncer
            .watched_paths()
            .map(|paths| !paths.is_empty())
            .unwrap_or(false);
        if !has_watches {
            stopped.store(true, Ordering::Release);
            let _ = tx.send(WorkerMsg::Stop);
            debouncer.stop();
            let _ = worker.join();
            return;
        }

        *active_guard = Some(ActiveWatch {
            stopped,
            tx,
            debouncer: Some(debouncer),
            worker: Some(worker),
        });
    }

    /// 停止监听并等待后台线程结束；返回后不会再触发任何回调。
    pub fn stop(&self) {
        let mut active_guard = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(mut active) = active_guard.take() {
            active.stop();
        }
    }
}

impl Drop for WatcherService {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::Event;
    use notify::event::{DataChange, MetadataKind, RenameMode};
    use tempfile::TempDir;

    fn assert_send_sync<T: Send + Sync>() {}

    #[test]
    fn watcher_service_is_send_and_sync() {
        assert_send_sync::<WatcherService>();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_uses_fsevents_backend_not_kqueue() {
        use notify::{Watcher, WatcherKind};
        assert_eq!(RecommendedWatcher::kind(), WatcherKind::Fsevent);
    }

    #[test]
    fn filters_dot_prefixed_components_relative_to_root_only() {
        // 根目录本身位于 `.tmpXXXXXX` 或 `.local` 下时，合法子路径不能被误杀。
        let root = WatchedRoot {
            requested: PathBuf::from("/var/folders/x/.local/.tmpAbCdEf"),
            resolved: PathBuf::from("/var/folders/x/.local/.tmpAbCdEf"),
            canonical: Some(PathBuf::from("/private/var/folders/x/.local/.tmpAbCdEf")),
        };
        let roots = [root];

        let visible = match_event_path(
            Path::new("/private/var/folders/x/.local/.tmpAbCdEf/Series/Vol.1/001.webp"),
            &roots,
        )
        .expect("visible path matches via canonical prefix");
        assert_eq!(
            visible.path,
            PathBuf::from("/var/folders/x/.local/.tmpAbCdEf/Series/Vol.1/001.webp")
        );
        assert!(!has_dot_component(&visible.relative));

        for hidden in [
            "/var/folders/x/.local/.tmpAbCdEf/.hidden",
            "/var/folders/x/.local/.tmpAbCdEf/Series/.DS_Store",
            "/var/folders/x/.local/.tmpAbCdEf/.git/objects/abc",
        ] {
            let matched = match_event_path(Path::new(hidden), &roots).expect("matches root");
            assert!(
                has_dot_component(&matched.relative),
                "expected dot component in {hidden}"
            );
        }
    }

    #[test]
    fn enforces_depth_12_limit_and_prefers_closest_nested_root() {
        let outer = WatchedRoot {
            requested: PathBuf::from("/lib"),
            resolved: PathBuf::from("/lib"),
            canonical: None,
        };
        let roots = [outer.clone()];

        let depth_12 = PathBuf::from("/lib/a1/a2/a3/a4/a5/a6/a7/a8/a9/a10/a11/file.webp");
        let matched_12 = match_event_path(&depth_12, &roots).expect("matches outer");
        assert_eq!(relative_depth(&matched_12.relative), 12);
        assert!(relative_depth(&matched_12.relative) <= MAX_DEPTH);

        let depth_13 = PathBuf::from("/lib/a1/a2/a3/a4/a5/a6/a7/a8/a9/a10/a11/a12/file.webp");
        let matched_13 = match_event_path(&depth_13, &roots).expect("matches outer");
        assert_eq!(relative_depth(&matched_13.relative), 13);
        assert!(relative_depth(&matched_13.relative) > MAX_DEPTH);

        // 存在嵌套子根时按最近根计算深度。
        let nested = WatchedRoot {
            requested: PathBuf::from("/lib/a1/a2"),
            resolved: PathBuf::from("/lib/a1/a2"),
            canonical: None,
        };
        let both = [outer, nested];
        let matched_nested = match_event_path(&depth_13, &both).expect("matches nested");
        assert_eq!(matched_nested.root.requested, PathBuf::from("/lib/a1/a2"));
        assert_eq!(relative_depth(&matched_nested.relative), 11);
    }

    #[test]
    fn maps_file_events_to_parent_and_dir_events_to_self() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        let series = root.join("Series");
        fs::create_dir_all(&series).unwrap();
        let file = series.join("001.webp");
        fs::write(&file, b"abc").unwrap();

        let file_meta = fs::symlink_metadata(&file).unwrap();
        let dir_meta = fs::symlink_metadata(&series).unwrap();

        // 普通文件创建 -> 写入稳定追踪，目标目录为父目录。
        assert!(matches!(
            classify_event_target(
                &EventKind::Create(CreateKind::File),
                &file,
                root,
                Some(&file_meta),
            ),
            EventTarget::StabilizeFile { ref dir, .. } if dir == &series
        ));

        // 根目录直接子文件删除 -> 映射回监控根本身，绝不越界到根之上。
        let top_file = root.join("cover.webp");
        assert_eq!(
            classify_event_target(&EventKind::Remove(RemoveKind::File), &top_file, root, None),
            EventTarget::ImmediateDir(root.to_path_buf())
        );

        // 监控根自身事件 -> 保持在根本身。
        assert_eq!(
            classify_event_target(&EventKind::Remove(RemoveKind::Any), root, root, None),
            EventTarget::ImmediateDir(root.to_path_buf())
        );

        // 目录创建/删除/改名命中现存目录 -> 直接回报目录自身。
        assert_eq!(
            classify_event_target(&EventKind::Create(CreateKind::Folder), &series, root, None),
            EventTarget::ImmediateDir(series.clone())
        );
        assert_eq!(
            classify_event_target(&EventKind::Remove(RemoveKind::Folder), &series, root, None),
            EventTarget::ImmediateDir(series.clone())
        );
        assert_eq!(
            classify_event_target(
                &EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
                &series,
                root,
                Some(&dir_meta),
            ),
            EventTarget::ImmediateDir(series)
        );
    }

    #[test]
    fn pipeline_waits_for_write_stability_and_debounces_trailing_edge() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().to_path_buf();
        let vol = root.join("Vol1");
        fs::create_dir_all(&vol).unwrap();
        let pdf = vol.join("book.pdf");
        fs::write(&pdf, b"part1").unwrap();

        let mut pipeline = Pipeline::new(
            vec![WatchedRoot::new(root.clone())],
            DEBOUNCE_DELAY,
            STABILITY_THRESHOLD,
            STABILITY_POLL_INTERVAL,
        );

        let t0 = Instant::now();
        pipeline.ingest_events(
            vec![DebouncedEvent::new(
                Event::new(EventKind::Create(CreateKind::File)).add_path(pdf.clone()),
                t0,
            )],
            t0,
        );
        assert!(
            pipeline
                .take_ready_dirs(t0 + Duration::from_millis(600))
                .is_none()
        );

        // 100 ms 时文件仍在增长：稳定计时必须重置。
        fs::write(&pdf, b"part1-part2").unwrap();
        let t1 = t0 + Duration::from_millis(100);
        pipeline.poll_stabilizing(t1);
        assert!(pipeline.pending_dirs.is_empty());

        // 200 ms、300 ms 均未满 300 ms 稳定阈值。
        pipeline.poll_stabilizing(t1 + Duration::from_millis(100));
        pipeline.poll_stabilizing(t1 + Duration::from_millis(200));
        assert!(pipeline.pending_dirs.is_empty());

        // 满 300 ms 稳定阈值后进入 500 ms 防抖窗口。
        let t_stable = t1 + Duration::from_millis(300);
        pipeline.poll_stabilizing(t_stable);
        assert!(pipeline.stabilizing.is_empty());
        assert!(
            pipeline
                .take_ready_dirs(t_stable + Duration::from_millis(499))
                .is_none()
        );

        // 到达 500 ms 尾沿时一次性产出父目录。
        let ready = pipeline
            .take_ready_dirs(t_stable + Duration::from_millis(500))
            .expect("expected ready dirs after debounce");
        assert_eq!(ready, vec![vol]);
    }

    #[test]
    fn pipeline_holds_dir_while_child_file_is_stabilizing() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().to_path_buf();
        let vol = root.join("Vol1");
        fs::create_dir_all(&vol).unwrap();
        let file = vol.join("001.webp");
        fs::write(&file, b"chunk").unwrap();

        let mut pipeline = Pipeline::new(
            vec![WatchedRoot::new(root)],
            DEBOUNCE_DELAY,
            STABILITY_THRESHOLD,
            STABILITY_POLL_INTERVAL,
        );

        let t0 = Instant::now();
        // 目录元数据变更与文件写入同时到达，文件持续增长超过 500 ms。
        pipeline.ingest_events(
            vec![
                DebouncedEvent::new(
                    Event::new(EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)))
                        .add_path(vol.clone()),
                    t0,
                ),
                DebouncedEvent::new(
                    Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content)))
                        .add_path(file.clone()),
                    t0,
                ),
            ],
            t0,
        );

        // 500 ms 到了但文件还在写入稳定期：不得提前把半成品目录发出去。
        assert!(
            pipeline
                .take_ready_dirs(t0 + Duration::from_millis(500))
                .is_none()
        );

        // 文件稳定后重新走完 500 ms 尾沿，一次性发出。
        let t_stable = t0 + Duration::from_millis(300);
        pipeline.poll_stabilizing(t_stable);
        let ready = pipeline
            .take_ready_dirs(t_stable + Duration::from_millis(500))
            .expect("dir fires once child file is stable");
        assert_eq!(ready, vec![vol]);
    }

    #[test]
    fn failed_root_never_panics_and_valid_sibling_still_watches() {
        let tmp = TempDir::new().unwrap();
        let missing = tmp.path().join("does-not-exist");
        let valid = tmp.path().join("valid");
        fs::create_dir_all(&valid).unwrap();
        thread::sleep(Duration::from_millis(200));

        let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
        let watcher = WatcherService::new(move |dirs| {
            let _ = tx.send(dirs);
        });

        // 全部失败的根不 panic。
        watcher.watch(std::slice::from_ref(&missing));

        // 混合无效根与有效根时，有效根依然能收到事件。
        watcher.watch(&[missing, valid.clone()]);
        fs::write(valid.join("001.webp"), b"ok").unwrap();

        let dirs = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("valid sibling root must still deliver events");
        assert_eq!(dirs, vec![valid]);
        watcher.stop();
    }

    #[test]
    fn real_fs_drops_events_deeper_than_depth_12() {
        let tmp = TempDir::new().unwrap();
        let mut deep_11 = tmp.path().to_path_buf();
        for level in 1..=11 {
            deep_11 = deep_11.join(format!("d{level}"));
        }
        let deep_12 = deep_11.join("d12");
        fs::create_dir_all(&deep_12).unwrap();
        // 等待 macOS fseventsd 刷完监听前的目录创建日志，避免历史事件跨过 since 边界。
        thread::sleep(Duration::from_millis(200));

        let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
        let watcher = WatcherService::new(move |dirs| {
            let _ = tx.send(dirs);
        });
        watcher.watch(&[tmp.path().to_path_buf()]);

        // 深度 13（12 层目录 + 文件）必须被忽略。
        fs::write(deep_12.join("too_deep.webp"), b"x").unwrap();
        if let Ok(unexpected) = rx.recv_timeout(Duration::from_millis(1200)) {
            panic!("depth 13 file event must be dropped, but got: {unexpected:?}");
        }

        // 深度 12（11 层目录 + 文件）必须正常触发。
        fs::write(deep_11.join("at_limit.webp"), b"x").unwrap();
        let dirs = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("depth 12 file event must trigger callback");
        assert_eq!(dirs, vec![deep_11]);
        watcher.stop();
    }

    #[test]
    fn rewatch_switches_roots_and_empty_slice_stops() {
        let tmp = TempDir::new().unwrap();
        let root_a = tmp.path().join("A");
        let root_b = tmp.path().join("B");
        fs::create_dir_all(&root_a).unwrap();
        fs::create_dir_all(&root_b).unwrap();
        thread::sleep(Duration::from_millis(200));

        let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
        let watcher = WatcherService::new(move |dirs| {
            let _ = tx.send(dirs);
        });

        watcher.watch(std::slice::from_ref(&root_a));
        watcher.watch(std::slice::from_ref(&root_b));

        // 切换到 B 后，A 的变更不再触发，B 的变更正常触发。
        fs::write(root_a.join("ignored.webp"), b"a").unwrap();
        fs::write(root_b.join("seen.webp"), b"b").unwrap();
        let dirs = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("expected callback for new root B");
        assert_eq!(dirs, vec![root_b.clone()]);
        assert!(rx.recv_timeout(Duration::from_millis(1000)).is_err());

        // watch(&[]) 等价于停止监听。
        watcher.watch(&[]);
        fs::write(root_b.join("after_empty.webp"), b"c").unwrap();
        assert!(rx.recv_timeout(Duration::from_millis(1200)).is_err());
    }

    #[test]
    fn pipeline_dir_create_and_rename_include_parent_series_but_never_root() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().to_path_buf();
        let series = root.join("Series");
        let vol1b = series.join("Vol 1b");
        let vol2 = series.join("Vol 2");
        let top_series = root.join("RenamedSeries");
        fs::create_dir_all(&vol1b).unwrap();
        fs::create_dir_all(&vol2).unwrap();
        fs::create_dir_all(&top_series).unwrap();

        let mut pipeline = Pipeline::new(
            vec![WatchedRoot::new(root.clone())],
            DEBOUNCE_DELAY,
            STABILITY_THRESHOLD,
            STABILITY_POLL_INTERVAL,
        );
        let t0 = Instant::now();

        // 模拟旧路径 Vol 1 事件被折叠，仅收到新卷目录 Vol 1b 的重命名事件
        pipeline.ingest_events(
            vec![DebouncedEvent::new(
                Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::To)))
                    .add_path(vol1b.clone()),
                t0,
            )],
            t0,
        );
        let ready_rename = pipeline
            .take_ready_dirs(t0 + DEBOUNCE_DELAY)
            .expect("renamed volume dir should flush");
        assert_eq!(ready_rename, vec![series.clone(), vol1b]);

        // 新建卷目录事件也仅包含其直接父系列，不包含监控根
        let t1 = t0 + Duration::from_secs(1);
        pipeline.ingest_events(
            vec![DebouncedEvent::new(
                Event::new(EventKind::Create(CreateKind::Folder)).add_path(vol2.clone()),
                t1,
            )],
            t1,
        );
        let ready_create = pipeline
            .take_ready_dirs(t1 + DEBOUNCE_DELAY)
            .expect("created volume dir should flush");
        assert_eq!(ready_create, vec![series, vol2]);

        // 监控根直接子目录（系列本身）重命名时，绝不把监控根本身加入 affected_directories
        let t2 = t1 + Duration::from_secs(1);
        pipeline.ingest_events(
            vec![DebouncedEvent::new(
                Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::To)))
                    .add_path(top_series.clone()),
                t2,
            )],
            t2,
        );
        let ready_series = pipeline
            .take_ready_dirs(t2 + DEBOUNCE_DELAY)
            .expect("renamed top series should flush");
        assert_eq!(ready_series, vec![top_series]);
    }
}
