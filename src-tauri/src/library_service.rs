//! 书库服务：统一持有数据库连接、目录级文件监听器与串行扫描队列。
//!
//! 并发不变量：
//! - 扫描与监控目录变更都在单一后台工作线程上严格串行执行，避免交错落库；
//! - 磁盘扫描期间绝不持有数据库互斥锁：先扫盘、再在短事务内 `apply_scan`，
//!   提交成功并释放锁后再触发变更回调（`library:changed`）；
//! - 监听器回调只向扫描队列非阻塞入队，避免与 `WatcherService::watch/stop` 产生锁顺序死锁。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread::{self, JoinHandle};

use rusqlite::Connection;
use rusqlite::OptionalExtension;

use crate::backup::{self, RestoreBackupResult};
use crate::library::comic_info::error_message as comic_info_error_message;
use crate::library::comic_info_import::{
    ComicInfoImportReport, ComicInfoImportResultStatus, volume_import_error, write_import_file,
};
use crate::library::{
    ComicInfoWritePreview, ComicInfoWriteReport, ComicInfoWriteRequest, ComicInfoWriteStatus,
    LibrarySnapshot, VolumeRenameReport, add_watched_folder as db_add_watched_folder, apply_scan,
    apply_volume_renames, get_setting, get_snapshot, preview_volume_write,
    remove_watched_folder as db_remove_watched_folder, set_setting,
};
use crate::paths::resolve_path;
use crate::scanner::comic_info_xml::write_comic_info_file;
use crate::scanner::{ScannedComic, rescan_dirs, scan_comic_folder, scan_watched_root};
use crate::watcher::WatcherService;

type ChangeListener = Arc<dyn Fn(LibrarySnapshot) + Send + Sync>;
type ReplySender = mpsc::SyncSender<Result<(), String>>;
type RenameReplySender = mpsc::SyncSender<Result<VolumeRenameReport, String>>;
type WriteComicInfoReplySender = mpsc::SyncSender<Result<ComicInfoWriteReport, String>>;
type ImportComicInfoReplySender = mpsc::SyncSender<Result<ComicInfoImportReport, String>>;
type RestoreBackupReplySender = mpsc::SyncSender<Result<RestoreBackupResult, String>>;

enum ScanJob {
    AddWatchedFolder {
        path: PathBuf,
        reply: ReplySender,
    },
    RemoveWatchedFolder {
        path: PathBuf,
        reply: ReplySender,
    },
    RefreshAll {
        rewatch: bool,
        reply: Option<ReplySender>,
    },
    ScanPaths {
        dirs: Vec<PathBuf>,
        reply: Option<ReplySender>,
    },
    SyncWatcher {
        reply: ReplySender,
    },
    RenameVolumes {
        series_path: String,
        reply: RenameReplySender,
    },
    WriteComicInfo {
        requests: Vec<ComicInfoWriteRequest>,
        reply: WriteComicInfoReplySender,
    },
    RestoreBackup {
        data_dir: PathBuf,
        backup_path: String,
        preferences: std::collections::BTreeMap<String, String>,
        app_version: String,
        reply: RestoreBackupReplySender,
    },
    ImportComicInfo {
        folder_path: String,
        xml: String,
        reply: ImportComicInfoReplySender,
    },
    #[cfg(test)]
    Custom(Box<dyn FnOnce() + Send + 'static>),
    Shutdown,
}

struct LibraryCore {
    db: Mutex<Connection>,
    on_change: Mutex<Option<ChangeListener>>,
}

impl LibraryCore {
    fn new(conn: Connection) -> Self {
        Self {
            db: Mutex::new(conn),
            on_change: Mutex::new(None),
        }
    }

    /// 取数据库连接锁；若前一次调用 panic 导致锁中毒，则先回滚未提交事务再恢复连接。
    fn lock_db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|poisoned| {
            eprintln!("library database mutex was poisoned; recovering connection");
            let conn = poisoned.into_inner();
            if !conn.is_autocommit()
                && let Err(error) = conn.execute_batch("ROLLBACK")
            {
                eprintln!("failed to roll back open transaction after mutex poison: {error}");
            }
            conn
        })
    }

    fn watched_folders(&self) -> Result<Vec<PathBuf>, String> {
        let conn = self.lock_db();
        read_watched_folders(&conn)
    }

    fn snapshot(&self) -> Result<LibrarySnapshot, String> {
        let conn = self.lock_db();
        get_snapshot(&conn).map_err(|error| error.to_string())
    }

    pub(crate) fn emit_change(&self, snapshot: LibrarySnapshot) {
        let listener = self
            .on_change
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(listener) = listener {
            listener(snapshot);
        }
    }
}

/// 书库应用服务：管理 SQLite 连接、目录监听与串行扫描队列。
pub struct LibraryService {
    core: Arc<LibraryCore>,
    watcher: Arc<WatcherService>,
    queue_tx: mpsc::Sender<ScanJob>,
    worker: Mutex<Option<JoinHandle<()>>>,
    shutting_down: Arc<AtomicBool>,
}

impl LibraryService {
    /// 创建书库服务并启动串行扫描工作线程。
    ///
    /// 构造函数不主动查表，以兼容尚未建表或只含测试表的内存连接；
    /// 正式启动后调用 [`LibraryService::start_watching`] 开启对已有监控根目录的监听。
    pub fn new(conn: Connection) -> Self {
        let core = Arc::new(LibraryCore::new(conn));
        let shutting_down = Arc::new(AtomicBool::new(false));
        let (queue_tx, queue_rx) = mpsc::channel::<ScanJob>();

        let watcher_tx = queue_tx.clone();
        let watcher_shutting_down = Arc::clone(&shutting_down);
        let watcher = Arc::new(WatcherService::new(move |dirs| {
            if watcher_shutting_down.load(Ordering::Acquire) || dirs.is_empty() {
                return;
            }
            let _ = watcher_tx.send(ScanJob::ScanPaths { dirs, reply: None });
        }));

        let worker_core = Arc::clone(&core);
        let worker_watcher = Arc::clone(&watcher);
        let worker_shutting_down = Arc::clone(&shutting_down);
        let worker = thread::Builder::new()
            .name("itsuka-library-scan".to_string())
            .spawn(move || {
                run_scan_worker(queue_rx, worker_core, worker_watcher, worker_shutting_down);
            })
            .expect("spawn library scan worker thread");

        Self {
            core,
            watcher,
            queue_tx,
            worker: Mutex::new(Some(worker)),
            shutting_down,
        }
    }

    /// 注册书库变更回调（例如向前端发送 `library:changed` 事件）；每次提交成功后触发。
    pub fn set_on_change(&self, listener: impl Fn(LibrarySnapshot) + Send + Sync + 'static) {
        let mut slot = self
            .core
            .on_change
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(Arc::new(listener));
    }

    /// 取底层数据库连接锁，供 `AppState` 及后续命令复用毒锁恢复语义。
    pub(crate) fn emit_change(&self, snapshot: LibrarySnapshot) {
        self.core.emit_change(snapshot);
    }

    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        self.core.lock_db()
    }

    /// 读取完整书架快照。
    pub fn snapshot(&self) -> Result<LibrarySnapshot, String> {
        self.core.snapshot()
    }

    /// 读取一项持久化设置。
    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.core.lock_db();
        get_setting(&conn, key).map_err(|error| error.to_string())
    }

    /// 写入或删除一项持久化设置。
    pub fn set_setting(&self, key: &str, value: Option<&str>) -> Result<(), String> {
        let conn = self.core.lock_db();
        set_setting(&conn, key, value).map_err(|error| error.to_string())
    }

    /// 按当前数据库中的 `watched_folders` 同步并启动目录监听器。
    pub fn start_watching(&self) -> Result<(), String> {
        self.submit_job(|reply| ScanJob::SyncWatcher { reply })
    }

    /// 插入监控根目录、更新目录监听、扫描该目录落库，并在提交后推送变更快照。
    pub fn add_watched_folder(&self, path: PathBuf) -> Result<(), String> {
        self.submit_job(|reply| ScanJob::AddWatchedFolder { path, reply })
    }

    /// 移除监控根目录、清理仅归属该根的卷与空系列、重绑剩余监听根，并在提交后推送变更快照。
    pub fn remove_watched_folder(&self, path: PathBuf) -> Result<(), String> {
        self.submit_job(|reply| ScanJob::RemoveWatchedFolder { path, reply })
    }

    /// 依次串行扫描所有已监控根目录并提交，完成后推送一次变更快照。
    pub fn refresh_all(&self) -> Result<(), String> {
        self.submit_job(|reply| ScanJob::RefreshAll {
            rewatch: false,
            reply: Some(reply),
        })
    }

    /// 在扫描工作线程上按 ComicInfo 重命名卷目录，避免 watcher 重扫读到半改名状态。
    pub fn rename_volumes(&self, series_path: String) -> Result<VolumeRenameReport, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("library service is shutting down".to_string());
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.queue_tx
            .send(ScanJob::RenameVolumes {
                series_path,
                reply: reply_tx,
            })
            .map_err(|_| "library scan worker stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "library scan worker stopped".to_string())?
    }

    /// 在扫描工作线程上写入 ComicInfo.xml 并刷新受影响卷的自动元数据，
    /// 与目录监听触发的重扫串行，避免读到半写入状态。
    pub fn write_comic_info(
        &self,
        requests: Vec<ComicInfoWriteRequest>,
    ) -> Result<ComicInfoWriteReport, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("library service is shutting down".to_string());
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.queue_tx
            .send(ScanJob::WriteComicInfo {
                requests,
                reply: reply_tx,
            })
            .map_err(|_| "library scan worker stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "library scan worker stopped".to_string())?
    }

    /// 在扫描工作线程上整份创建/替换 ComicInfo.xml；成功后刷新自动元数据与卷级字段并推送快照。
    pub fn import_comic_info(
        &self,
        folder_path: String,
        xml: String,
    ) -> Result<ComicInfoImportReport, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("library service is shutting down".to_string());
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.queue_tx
            .send(ScanJob::ImportComicInfo {
                folder_path,
                xml,
                reply: reply_tx,
            })
            .map_err(|_| "library scan worker stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "library scan worker stopped".to_string())?
    }

    /// 在扫描工作线程上恢复备份：校验 → 安全备份 → 停监听 → 换库 → 重启监听 → 推送快照。
    pub fn restore_backup(
        &self,
        data_dir: PathBuf,
        backup_path: String,
        preferences: std::collections::BTreeMap<String, String>,
        app_version: String,
    ) -> Result<RestoreBackupResult, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("library service is shutting down".to_string());
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.queue_tx
            .send(ScanJob::RestoreBackup {
                data_dir,
                backup_path,
                preferences,
                app_version,
                reply: reply_tx,
            })
            .map_err(|_| "library scan worker stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "library scan worker stopped".to_string())?
    }

    /// 窗口重新聚焦时的兜底刷新：非阻塞入队一次可折叠的后台全量刷新，并重新注册当前监控根目录以重试此前失败的根。
    pub fn refresh_on_focus(&self) {
        if self.shutting_down.load(Ordering::Acquire) {
            return;
        }
        let _ = self.queue_tx.send(ScanJob::RefreshAll {
            rewatch: true,
            reply: None,
        });
    }

    /// 对变更目录执行祖先感知增量重扫（并在目录为监控根或含子目录时递归扫描），
    /// 提交后推送变更快照。
    pub fn scan_paths(&self, dirs: Vec<PathBuf>) -> Result<(), String> {
        if dirs.is_empty() {
            return Ok(());
        }
        self.submit_job(|reply| ScanJob::ScanPaths {
            dirs,
            reply: Some(reply),
        })
    }

    fn submit_job(&self, make_job: impl FnOnce(ReplySender) -> ScanJob) -> Result<(), String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("library service is shutting down".to_string());
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.queue_tx
            .send(make_job(reply_tx))
            .map_err(|_| "library scan worker stopped".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "library scan worker terminated unexpectedly".to_string())?
    }
}

impl Drop for LibraryService {
    fn drop(&mut self) {
        self.shutting_down.store(true, Ordering::Release);
        self.watcher.stop();
        let _ = self.queue_tx.send(ScanJob::Shutdown);
        if let Some(worker) = self
            .worker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
            && thread::current().id() != worker.thread().id()
        {
            let _ = worker.join();
        }
        self.watcher.stop();
    }
}

/// 开发/冒烟辅助：当 `ITSUKA_FIXTURE_ROOT` 非空白且尚未加入监控时，添加并扫描一次。
/// 返回是否实际新增了该根目录。
pub fn seed_fixture_root(
    service: &LibraryService,
    fixture_env: Option<&str>,
) -> Result<bool, String> {
    let Some(trimmed) = fixture_env.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(false);
    };
    let path = resolve_path(trimmed);
    let snapshot = service.snapshot()?;
    let already_watched = snapshot
        .watched_folders
        .iter()
        .any(|existing| existing == trimmed || resolve_path(existing) == path);
    if already_watched {
        return Ok(false);
    }
    service.add_watched_folder(path)?;
    Ok(true)
}

fn run_scan_worker(
    rx: mpsc::Receiver<ScanJob>,
    core: Arc<LibraryCore>,
    watcher: Arc<WatcherService>,
    shutting_down: Arc<AtomicBool>,
) {
    let mut pending: Option<ScanJob> = None;
    while let Some(job) = pending.take().or_else(|| rx.recv().ok()) {
        if shutting_down.load(Ordering::Acquire) {
            respond_shutdown(job);
            break;
        }
        match job {
            ScanJob::AddWatchedFolder { path, reply } => {
                let result = handle_add_watched_folder(&core, &watcher, &shutting_down, path);
                let _ = reply.send(result);
            }
            ScanJob::RemoveWatchedFolder { path, reply } => {
                let result = handle_remove_watched_folder(&core, &watcher, &shutting_down, path);
                let _ = reply.send(result);
            }
            ScanJob::RefreshAll { rewatch, reply } => {
                let mut should_rewatch = rewatch;
                let mut replies = Vec::new();
                let mut has_background_trigger = false;
                match reply {
                    Some(tx) => replies.push(tx),
                    None => has_background_trigger = true,
                }
                let mut shutdown_seen = false;
                while let Ok(next) = rx.try_recv() {
                    match next {
                        ScanJob::RefreshAll { rewatch, reply } => {
                            should_rewatch |= rewatch;
                            match reply {
                                Some(tx) => replies.push(tx),
                                None => has_background_trigger = true,
                            }
                        }
                        ScanJob::Shutdown => {
                            shutdown_seen = true;
                            break;
                        }
                        other => {
                            pending = Some(other);
                            break;
                        }
                    }
                }
                if shutdown_seen || shutting_down.load(Ordering::Acquire) {
                    send_all(replies, Err("library service is shutting down".to_string()));
                    break;
                }
                let result = handle_refresh_all(&core, &watcher, &shutting_down, should_rewatch);
                if let Err(ref error) = result
                    && has_background_trigger
                {
                    eprintln!("background refresh_all failed: {error}");
                }
                send_all(replies, result);
            }
            ScanJob::ScanPaths { dirs, reply } => {
                let mut merged_dirs = Vec::new();
                let mut seen = HashSet::new();
                merge_unique_dirs(&mut merged_dirs, &mut seen, dirs);
                let mut replies = Vec::new();
                let mut has_background_trigger = false;
                match reply {
                    Some(tx) => replies.push(tx),
                    None => has_background_trigger = true,
                }
                let mut shutdown_seen = false;
                while let Ok(next) = rx.try_recv() {
                    match next {
                        ScanJob::ScanPaths { dirs, reply } => {
                            merge_unique_dirs(&mut merged_dirs, &mut seen, dirs);
                            match reply {
                                Some(tx) => replies.push(tx),
                                None => has_background_trigger = true,
                            }
                        }
                        ScanJob::Shutdown => {
                            shutdown_seen = true;
                            break;
                        }
                        other => {
                            pending = Some(other);
                            break;
                        }
                    }
                }
                if shutdown_seen || shutting_down.load(Ordering::Acquire) {
                    send_all(replies, Err("library service is shutting down".to_string()));
                    break;
                }
                let result = handle_scan_paths(&core, &merged_dirs);
                if let Err(ref error) = result
                    && has_background_trigger
                {
                    eprintln!("watcher scan_paths failed: {error}");
                }
                send_all(replies, result);
            }
            ScanJob::SyncWatcher { reply } => {
                let result = handle_sync_watcher(&core, &watcher, &shutting_down);
                let _ = reply.send(result);
            }
            ScanJob::RenameVolumes { series_path, reply } => {
                let result = handle_rename_volumes(&core, &series_path);
                let _ = reply.send(result);
            }
            ScanJob::WriteComicInfo { requests, reply } => {
                let result = handle_write_comic_info(&core, requests);
                let _ = reply.send(result);
            }
            ScanJob::ImportComicInfo {
                folder_path,
                xml,
                reply,
            } => {
                let result = handle_import_comic_info(&core, &folder_path, &xml);
                let _ = reply.send(result);
            }
            ScanJob::RestoreBackup {
                data_dir,
                backup_path,
                preferences,
                app_version,
                reply,
            } => {
                let result = handle_restore_backup(
                    &core,
                    &watcher,
                    &data_dir,
                    &backup_path,
                    &preferences,
                    &app_version,
                );
                let _ = reply.send(result);
            }
            #[cfg(test)]
            ScanJob::Custom(task) => task(),
            ScanJob::Shutdown => break,
        }
    }
}

fn send_all(replies: Vec<ReplySender>, result: Result<(), String>) {
    for tx in replies {
        let _ = tx.send(result.clone());
    }
}

fn merge_unique_dirs(target: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, dirs: Vec<PathBuf>) {
    for dir in dirs {
        let key = resolve_path(&dir.to_string_lossy());
        if seen.insert(key) {
            target.push(dir);
        }
    }
}

fn respond_shutdown(job: ScanJob) {
    let err = Err("library service is shutting down".to_string());
    match job {
        ScanJob::AddWatchedFolder { reply, .. }
        | ScanJob::RemoveWatchedFolder { reply, .. }
        | ScanJob::SyncWatcher { reply } => {
            let _ = reply.send(err);
        }
        ScanJob::RenameVolumes { reply, .. } => {
            let _ = reply.send(Err("library service is shutting down".to_string()));
        }
        ScanJob::WriteComicInfo { reply, .. } => {
            let _ = reply.send(Err("library service is shutting down".to_string()));
        }
        ScanJob::ImportComicInfo { reply, .. } => {
            let _ = reply.send(Err("library service is shutting down".to_string()));
        }
        ScanJob::RestoreBackup { reply, .. } => {
            let _ = reply.send(Err("library service is shutting down".to_string()));
        }
        ScanJob::RefreshAll {
            reply: Some(reply), ..
        }
        | ScanJob::ScanPaths {
            reply: Some(reply), ..
        } => {
            let _ = reply.send(err);
        }
        ScanJob::RefreshAll { reply: None, .. }
        | ScanJob::ScanPaths { reply: None, .. }
        | ScanJob::Shutdown => {}
        #[cfg(test)]
        ScanJob::Custom(_) => {}
    }
}

fn handle_rename_volumes(
    core: &LibraryCore,
    series_path: &str,
) -> Result<VolumeRenameReport, String> {
    let mut conn = core.lock_db();
    let report = apply_volume_renames(&mut conn, series_path).map_err(|error| error.to_string())?;
    let snapshot = get_snapshot(&conn);
    drop(conn);
    match snapshot {
        Ok(snapshot) if !report.renamed.is_empty() => core.emit_change(snapshot),
        Ok(_) => {}
        Err(error) => eprintln!("failed to snapshot after volume rename: {error}"),
    }
    Ok(report)
}

/// 逐卷写入 ComicInfo.xml，然后按数据库里的 `series_path` 刷新写过的卷：
/// 统一走显式重扫，避免把重新定位过的卷目录当成新的系列根。
fn handle_write_comic_info(
    core: &LibraryCore,
    requests: Vec<ComicInfoWriteRequest>,
) -> Result<ComicInfoWriteReport, String> {
    let mut report = ComicInfoWriteReport {
        written: Vec::new(),
        unchanged: Vec::new(),
        failed: Vec::new(),
    };
    let mut written_dirs: Vec<PathBuf> = Vec::new();
    for request in &requests {
        let preview = {
            let conn = core.lock_db();
            preview_volume_write(&conn, &request.folder_path, &request.patch)
        };
        match preview.status {
            ComicInfoWriteStatus::Error => report.failed.push(preview),
            ComicInfoWriteStatus::Unchanged => report.unchanged.push(preview),
            ComicInfoWriteStatus::Write => {
                let path = Path::new(&request.folder_path);
                match write_comic_info_file(path, &request.patch) {
                    Ok(outcome) if outcome.changed => {
                        written_dirs.push(path.to_path_buf());
                        report.written.push(ComicInfoWritePreview {
                            created: outcome.created,
                            ..preview
                        });
                    }
                    Ok(_) => report.unchanged.push(ComicInfoWritePreview {
                        status: ComicInfoWriteStatus::Unchanged,
                        changes: Vec::new(),
                        ..preview
                    }),
                    Err(error) => report.failed.push(ComicInfoWritePreview {
                        status: ComicInfoWriteStatus::Error,
                        error: Some(error),
                        message: Some(crate::library::comic_info::error_message(error)),
                        ..preview
                    }),
                }
            }
        }
    }

    // 文件已写盘；刷新失败只记日志，不把命令变成失败（重试会得到「无需修改」）。
    if !written_dirs.is_empty()
        && let Err(error) = refresh_written_volumes(core, &written_dirs)
    {
        eprintln!("failed to refresh volumes after ComicInfo write: {error}");
    }
    Ok(report)
}

fn handle_import_comic_info(
    core: &LibraryCore,
    folder_path: &str,
    xml: &str,
) -> Result<ComicInfoImportReport, String> {
    let volume_error = {
        let conn = core.lock_db();
        volume_import_error(&conn, folder_path).map_err(|error| error.to_string())?
    };
    if let Some(error) = volume_error {
        return Ok(ComicInfoImportReport {
            status: ComicInfoImportResultStatus::Error,
            error: Some(error),
            message: Some(comic_info_error_message(error)),
        });
    }
    let path = Path::new(folder_path);
    let status = match write_import_file(path, xml) {
        Ok(status) => status,
        Err(error) => {
            return Ok(ComicInfoImportReport {
                status: ComicInfoImportResultStatus::Error,
                error: Some(error),
                message: Some(comic_info_error_message(error)),
            });
        }
    };
    if status != ComicInfoImportResultStatus::Unchanged {
        if let Err(error) = refresh_written_volumes(core, &[path.to_path_buf()]) {
            eprintln!("failed to refresh volume after ComicInfo import: {error}");
        }
    }
    Ok(ComicInfoImportReport {
        status,
        error: None,
        message: None,
    })
}

/// 重扫写过的卷：锁内只读系列路径，锁外扫盘，最后一次性合并并推送快照。
fn refresh_written_volumes(core: &LibraryCore, dirs: &[PathBuf]) -> Result<(), String> {
    let targets: Vec<(PathBuf, String)> = {
        let conn = core.lock_db();
        let mut targets = Vec::new();
        for dir in dirs {
            let series_path: Option<String> = conn
                .query_row(
                    "SELECT series_path FROM comics WHERE folder_path = ?1",
                    [dir.to_string_lossy().into_owned()],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if let Some(series_path) = series_path {
                targets.push((dir.clone(), series_path));
            }
        }
        targets
    };

    let mut scanned: Vec<ScannedComic> = Vec::new();
    for (dir, series_path) in targets {
        if let Some(mut comic) = scan_comic_folder(&dir) {
            comic.series_path = PathBuf::from(series_path);
            scanned.push(comic);
        }
    }
    if scanned.is_empty() {
        return Ok(());
    }

    let snapshot = {
        let mut conn = core.lock_db();
        apply_scan(&mut conn, &scanned, &[]).map_err(|error| error.to_string())?;
        get_snapshot(&conn).map_err(|error| error.to_string())?
    };
    core.emit_change(snapshot);
    Ok(())
}

fn handle_restore_backup(
    core: &LibraryCore,
    watcher: &WatcherService,
    data_dir: &Path,
    backup_path: &str,
    preferences: &std::collections::BTreeMap<String, String>,
    app_version: &str,
) -> Result<RestoreBackupResult, String> {
    // 1. 校验并迁移到当前 schema（只动临时目录）。
    let prepared = backup::prepare_restore(data_dir, Path::new(backup_path))
        .map_err(|error| error.to_string())?;
    let backup_entry = backup::entry_for(Path::new(backup_path), &prepared.manifest);

    // 2. 停监听后，在同一把数据库锁内做安全备份并换库，避免扫描/写入交错。
    watcher.stop();
    let (swap_result, safety) = {
        let mut conn = core.lock_db();
        let safety = backup::create_safety_backup_with(&conn, data_dir, app_version, preferences);
        let swap_result = match &safety {
            Ok(safety) => backup::swap_library(&mut conn, data_dir, &prepared, safety)
                .map_err(|error| error.to_string()),
            Err(error) => Err(error.to_string()),
        };
        (swap_result, safety)
    };

    // 3. 换库成功后才替换最近打开记录；无论结果如何都要按当前库重启监听。
    let install_result = if swap_result.is_ok() {
        backup::install_recent_archives(data_dir, &prepared).map_err(|error| error.to_string())
    } else {
        Ok(())
    };
    match core.watched_folders() {
        Ok(roots) => watcher.watch(&roots),
        Err(error) => eprintln!("failed to restart watcher after restore: {error}"),
    }
    if let Ok(snapshot) = core.snapshot() {
        core.emit_change(snapshot);
    }

    swap_result?;
    if let Err(error) = install_result {
        return Err(format!("书库已恢复，但最近临时打开记录未能恢复：{error}"));
    }
    let safety = safety.map_err(|error| error.to_string())?;
    let cache_limit_bytes = {
        let conn = core.lock_db();
        backup::cache_limit_from(&conn)
    };
    Ok(RestoreBackupResult {
        backup: backup_entry,
        safety_backup: safety.entry().cloned(),
        safety_backup_dir: safety.raw_dir(),
        preferences: prepared.preferences.clone(),
        cache_limit_bytes,
    })
}

fn handle_sync_watcher(
    core: &LibraryCore,
    watcher: &WatcherService,
    shutting_down: &AtomicBool,
) -> Result<(), String> {
    let roots = core.watched_folders()?;
    if !shutting_down.load(Ordering::Acquire) {
        watcher.watch(&roots);
    }
    Ok(())
}

fn read_watched_folders(conn: &Connection) -> Result<Vec<PathBuf>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM watched_folders ORDER BY rowid")
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    rows.map(|row| row.map(PathBuf::from))
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

fn handle_add_watched_folder(
    core: &LibraryCore,
    watcher: &WatcherService,
    shutting_down: &AtomicBool,
    path: PathBuf,
) -> Result<(), String> {
    if !fs::metadata(&path).is_ok_and(|meta| meta.is_dir()) {
        return Err(format!("监控路径不是有效文件夹：{}", path.display()));
    }

    let roots = {
        let conn = core.lock_db();
        db_add_watched_folder(&conn, &path).map_err(|error| error.to_string())?;
        read_watched_folders(&conn)?
    };

    if !shutting_down.load(Ordering::Acquire) {
        watcher.watch(&roots);
    }

    // 扫描磁盘时不持有数据库锁。
    let scanned = scan_watched_root(&path);

    let snapshot = {
        let mut conn = core.lock_db();
        apply_scan(&mut conn, &scanned, std::slice::from_ref(&path))
            .map_err(|error| error.to_string())?;
        get_snapshot(&conn).map_err(|error| error.to_string())?
    };

    core.emit_change(snapshot);
    Ok(())
}

fn handle_remove_watched_folder(
    core: &LibraryCore,
    watcher: &WatcherService,
    shutting_down: &AtomicBool,
    path: PathBuf,
) -> Result<(), String> {
    let snapshot = {
        let mut conn = core.lock_db();
        db_remove_watched_folder(&mut conn, &path).map_err(|error| error.to_string())?;
        get_snapshot(&conn).map_err(|error| error.to_string())?
    };

    let remaining: Vec<PathBuf> = snapshot.watched_folders.iter().map(PathBuf::from).collect();
    if !shutting_down.load(Ordering::Acquire) {
        watcher.watch(&remaining);
    }

    core.emit_change(snapshot);
    Ok(())
}

fn handle_refresh_all(
    core: &LibraryCore,
    watcher: &WatcherService,
    shutting_down: &AtomicBool,
    rewatch: bool,
) -> Result<(), String> {
    let roots = core.watched_folders()?;
    if rewatch && !shutting_down.load(Ordering::Acquire) {
        watcher.watch(&roots);
    }
    for root in roots {
        // 每个监控根先脱离 DB 锁完成扫描，再在短事务内合并。
        let scanned = scan_watched_root(&root);
        let mut conn = core.lock_db();
        apply_scan(&mut conn, &scanned, std::slice::from_ref(&root))
            .map_err(|error| error.to_string())?;
    }

    let snapshot = core.snapshot()?;
    core.emit_change(snapshot);
    Ok(())
}

fn handle_scan_paths(core: &LibraryCore, dirs: &[PathBuf]) -> Result<(), String> {
    if dirs.is_empty() {
        return Ok(());
    }
    let watched_roots = core.watched_folders()?;
    let affected_dirs = collect_affected_dirs(dirs, &watched_roots);
    if affected_dirs.is_empty() {
        return Ok(());
    }

    // 先脱离 DB 锁完成增量 + 目录事件递归扫描。
    let scanned = scan_changed_dirs(dirs, &watched_roots);

    let snapshot = {
        let mut conn = core.lock_db();
        apply_scan(&mut conn, &scanned, &affected_dirs).map_err(|error| error.to_string())?;
        get_snapshot(&conn).map_err(|error| error.to_string())?
    };

    core.emit_change(snapshot);
    Ok(())
}

/// 规范化并去重落在监控根范围内的变更目录，供 `apply_scan` 仅检查这些子树下的缺失卷；
/// 绝不向上爬到监控根，避免单次增量事件在持有 DB 锁的事务内 `stat` 整库。
fn collect_affected_dirs(dirs: &[PathBuf], watched_roots: &[PathBuf]) -> Vec<PathBuf> {
    let roots: Vec<PathBuf> = watched_roots
        .iter()
        .map(|root| resolve_path(&root.to_string_lossy()))
        .collect();
    if roots.is_empty() {
        return Vec::new();
    }

    let mut affected: HashSet<PathBuf> = HashSet::new();
    for dir in dirs {
        let resolved = resolve_path(&dir.to_string_lossy());
        if roots.iter().any(|root| is_inside_or_equal(&resolved, root)) {
            affected.insert(resolved);
        }
    }

    let mut out: Vec<PathBuf> = affected.into_iter().collect();
    out.sort();
    out
}

/// 组合 `rescan_dirs`（祖先感知直属图片/文档）与目录事件递归规则：
/// 对落在监控根内且自身是监控根或包含非隐藏子目录的变更路径，追加 `scan_watched_root(dir)`，
/// 按规范化 `folder_path` 去重并保留 `rescan_dirs` 先算出的正确 `series_path`。
fn scan_changed_dirs(dirs: &[PathBuf], watched_roots: &[PathBuf]) -> Vec<ScannedComic> {
    let roots_resolved: Vec<PathBuf> = watched_roots
        .iter()
        .map(|root| resolve_path(&root.to_string_lossy()))
        .collect();
    if roots_resolved.is_empty() {
        return Vec::new();
    }

    let mut out = rescan_dirs(dirs, watched_roots);
    let mut seen: HashSet<PathBuf> = out
        .iter()
        .map(|comic| resolve_path(&comic.folder_path.to_string_lossy()))
        .collect();

    let mut recursive_candidates: Vec<PathBuf> = dirs
        .iter()
        .map(|dir| resolve_path(&dir.to_string_lossy()))
        .filter(|dir| {
            roots_resolved
                .iter()
                .any(|root| is_inside_or_equal(dir, root))
        })
        .filter(|dir| roots_resolved.iter().any(|root| root == dir) || contains_subdirectories(dir))
        .collect();

    // 浅目录优先，避免同一批事件同时含父/子目录时重复递归同一棵子树。
    recursive_candidates.sort_by_key(|dir| dir.components().count());
    let mut scanned_subtrees: Vec<PathBuf> = Vec::new();
    for dir in recursive_candidates {
        if scanned_subtrees
            .iter()
            .any(|ancestor| is_inside_or_equal(&dir, ancestor))
        {
            continue;
        }
        scanned_subtrees.push(dir.clone());
        for comic in scan_watched_root(&dir) {
            let key = resolve_path(&comic.folder_path.to_string_lossy());
            if seen.insert(key) {
                out.push(comic);
            }
        }
    }

    out
}

/// 检查目录是否至少含有一个非点前缀、非符号链接的直接子目录。
fn contains_subdirectories(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_symlink() && file_type.is_dir() {
            return true;
        }
    }
    false
}

fn is_inside_or_equal(path: &Path, root: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::create_schema;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;
    use tempfile::TempDir;

    fn assert_send_sync<T: Send + Sync>() {}

    fn memory_library() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        create_schema(&conn).unwrap();
        conn
    }

    #[test]
    fn library_service_is_send_and_sync() {
        assert_send_sync::<LibraryService>();
    }

    #[test]
    fn scan_queue_runs_tasks_strictly_serially_in_fifo_order() {
        let service = LibraryService::new(memory_library());
        let trace = Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let (done_tx, done_rx) = mpsc::channel();

        let t1 = Arc::clone(&trace);
        service
            .queue_tx
            .send(ScanJob::Custom(Box::new(move || {
                t1.lock().unwrap().push("start-1");
                thread::sleep(Duration::from_millis(50));
                t1.lock().unwrap().push("end-1");
            })))
            .unwrap();

        let t2 = Arc::clone(&trace);
        service
            .queue_tx
            .send(ScanJob::Custom(Box::new(move || {
                t2.lock().unwrap().push("start-2");
                t2.lock().unwrap().push("end-2");
                let _ = done_tx.send(());
            })))
            .unwrap();

        done_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("queued tasks should finish");
        assert_eq!(
            *trace.lock().unwrap(),
            vec!["start-1", "end-1", "start-2", "end-2"]
        );
    }

    #[test]
    fn scan_changed_dirs_dedups_and_keeps_watched_root_series_path_for_nested_images() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("library");
        let author = root.join("Author");
        let series = author.join("Series");
        fs::create_dir_all(&series).unwrap();
        fs::write(author.join("cover.jpg"), b"x").unwrap();
        fs::write(series.join("001.webp"), b"x").unwrap();

        let scanned = scan_changed_dirs(std::slice::from_ref(&author), std::slice::from_ref(&root));
        assert_eq!(scanned.len(), 2);

        let author_comic = scanned
            .iter()
            .find(|comic| comic.folder_path == author)
            .expect("author direct images");
        let series_comic = scanned
            .iter()
            .find(|comic| comic.folder_path == series)
            .expect("nested series images");

        // Author 不是监控根，rescan_dirs 应保留其正确归属 series_path == root，
        // 不能被后续 scan_watched_root(&author) 的重复结果覆盖成 author 自身。
        assert_eq!(author_comic.series_path, root);
        assert_eq!(series_comic.series_path, author);
    }

    #[test]
    fn collect_affected_dirs_keeps_only_normalized_changed_dirs_within_roots() {
        let root = PathBuf::from("/lib/comics");
        let vol = root.join("Series").join("Vol 1");
        let vol_dup = PathBuf::from("/lib/comics/Series/./Vol 1/");
        let outside = PathBuf::from("/other/Series");

        let affected = collect_affected_dirs(
            &[vol.clone(), vol_dup, outside],
            std::slice::from_ref(&root),
        );
        // 仅保留去重规范化后的变更目录本身，绝不向上爬到 Series 或监控根。
        assert_eq!(affected, vec![vol]);
    }

    #[test]
    fn coalesced_batch_preserves_subsequent_non_matching_job_in_pending_slot() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("library");
        let vol_a = root.join("SeriesA").join("Vol 1");
        let vol_b = root.join("SeriesB").join("Vol 1");
        fs::create_dir_all(&vol_a).unwrap();
        fs::create_dir_all(&vol_b).unwrap();
        fs::write(vol_a.join("001.webp"), b"x").unwrap();
        fs::write(vol_b.join("001.webp"), b"x").unwrap();

        let service = LibraryService::new(memory_library());
        service.add_watched_folder(root.clone()).unwrap();

        let emit_count = Arc::new(AtomicUsize::new(0));
        let emit_cb = Arc::clone(&emit_count);
        service.set_on_change(move |_| {
            emit_cb.fetch_add(1, Ordering::SeqCst);
        });

        let (gate_tx, gate_rx) = mpsc::channel::<()>();
        let (started_tx, started_rx) = mpsc::channel::<()>();
        service
            .queue_tx
            .send(ScanJob::Custom(Box::new(move || {
                let _ = started_tx.send(());
                let _ = gate_rx.recv();
            })))
            .unwrap();
        started_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("custom gate started");

        fs::write(vol_a.join("002.webp"), b"x").unwrap();
        fs::write(vol_b.join("002.webp"), b"x").unwrap();

        // 在工作线程暂停时顺序排入：ScanPaths(A) + ScanPaths(B) + RefreshAll + RefreshAll + Custom(done)
        let (r1_tx, r1_rx) = mpsc::sync_channel(1);
        let (r2_tx, r2_rx) = mpsc::sync_channel(1);
        let (rf1_tx, rf1_rx) = mpsc::sync_channel(1);
        let (rf2_tx, rf2_rx) = mpsc::sync_channel(1);
        let (done_tx, done_rx) = mpsc::channel();

        service
            .queue_tx
            .send(ScanJob::ScanPaths {
                dirs: vec![vol_a.clone()],
                reply: Some(r1_tx),
            })
            .unwrap();
        service
            .queue_tx
            .send(ScanJob::ScanPaths {
                dirs: vec![vol_b.clone()],
                reply: Some(r2_tx),
            })
            .unwrap();
        service
            .queue_tx
            .send(ScanJob::RefreshAll {
                rewatch: false,
                reply: Some(rf1_tx),
            })
            .unwrap();
        service
            .queue_tx
            .send(ScanJob::RefreshAll {
                rewatch: false,
                reply: Some(rf2_tx),
            })
            .unwrap();
        service
            .queue_tx
            .send(ScanJob::Custom(Box::new(move || {
                let _ = done_tx.send(());
            })))
            .unwrap();

        gate_tx.send(()).unwrap();
        done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("all jobs drained");

        r1_rx.recv().unwrap().unwrap();
        r2_rx.recv().unwrap().unwrap();
        rf1_rx.recv().unwrap().unwrap();
        rf2_rx.recv().unwrap().unwrap();

        // 2 个连续 ScanPaths 合并为 1 次推送 + 2 个连续 RefreshAll 折叠为 1 次推送 = 2 次
        assert_eq!(emit_count.load(Ordering::SeqCst), 2);
        let snap = service.snapshot().unwrap();
        assert!(snap.comics.iter().all(|c| c.page_count == 2));
    }

    #[test]
    fn scan_paths_ignores_paths_outside_watched_roots_without_emitting() {
        let tmp = TempDir::new().unwrap();
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("001.webp"), b"x").unwrap();

        let service = LibraryService::new(memory_library());
        let emitted = Arc::new(AtomicBool::new(false));
        let emitted_cb = Arc::clone(&emitted);
        service.set_on_change(move |_| {
            emitted_cb.store(true, Ordering::SeqCst);
        });

        service.scan_paths(vec![outside]).unwrap();
        assert!(!emitted.load(Ordering::SeqCst));
        assert!(service.snapshot().unwrap().comics.is_empty());
    }
}
