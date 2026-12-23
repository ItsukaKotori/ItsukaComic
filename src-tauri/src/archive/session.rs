use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use serde::Serialize;

use crate::archive::package::{
    ARCHIVE_LIMITS, ArchiveFailureReason, ArchiveLimits, ArchiveListing, ArchivePageError,
    materialize_page, open_archive_listing,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchivePageFailure {
    SessionFull,
    PageTooLarge,
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSessionInfo {
    pub id: String,
    pub archive_path: PathBuf,
    pub display_name: String,
    pub page_count: usize,
    pub size: u64,
    pub mtime_ms: u64,
    pub temp_dir: PathBuf,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

enum PageState {
    Idle,
    Pending,
    Ready(PathBuf),
    Failed(ArchivePageFailure),
}

struct PageSlot {
    state: Mutex<PageState>,
    ready: Condvar,
}

impl PageSlot {
    fn new() -> Self {
        Self {
            state: Mutex::new(PageState::Idle),
            ready: Condvar::new(),
        }
    }
}

struct Session {
    info: ArchiveSessionInfo,
    listing: ArchiveListing,
    limits: ArchiveLimits,
    slots: Mutex<HashMap<usize, Arc<PageSlot>>>,
    failures: Mutex<HashMap<usize, ArchivePageFailure>>,
    total_bytes: Mutex<u64>,
    active_reads: Mutex<usize>,
    read_slot_freed: Condvar,
    closed: AtomicBool,
    last_page_index: AtomicUsize,
}

impl Session {
    fn record_failure(&self, page: usize, failure: ArchivePageFailure) {
        lock(&self.failures).insert(page, failure);
    }

    fn clear_failure(&self, page: usize) {
        lock(&self.failures).remove(&page);
    }

    fn acquire_read_slot(&self) -> ReadSlot<'_> {
        let max_reads = self.limits.max_concurrent_reads.max(1);
        let mut active = lock(&self.active_reads);
        while *active >= max_reads {
            active = self
                .read_slot_freed
                .wait(active)
                .unwrap_or_else(|poison| poison.into_inner());
        }
        *active += 1;
        ReadSlot { session: self }
    }
}

struct ReadSlot<'a> {
    session: &'a Session,
}

impl Drop for ReadSlot<'_> {
    fn drop(&mut self) {
        let mut active = lock(&self.session.active_reads);
        *active = active.saturating_sub(1);
        drop(active);
        self.session.read_slot_freed.notify_one();
    }
}

pub struct ArchiveSessionManager {
    temp_root: PathBuf,
    limits: ArchiveLimits,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl ArchiveSessionManager {
    pub fn new(temp_root: PathBuf) -> Self {
        Self::with_limits(temp_root, ARCHIVE_LIMITS)
    }

    pub fn with_limits(temp_root: PathBuf, limits: ArchiveLimits) -> Self {
        let _ = std::fs::create_dir_all(&temp_root);
        Self {
            temp_root,
            limits,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn session(&self, id: &str) -> Option<Arc<Session>> {
        lock(&self.sessions).get(id).cloned()
    }

    pub fn open(&self, path: &Path) -> Result<ArchiveSessionInfo, ArchiveFailureReason> {
        let listing = open_archive_listing(path, &self.limits)?;
        let id = uuid::Uuid::new_v4().to_string();
        let temp_dir = self
            .temp_root
            .join(std::process::id().to_string())
            .join(&id);
        std::fs::create_dir_all(&temp_dir).map_err(|_| ArchiveFailureReason::Corrupt)?;
        let info = ArchiveSessionInfo {
            id: id.clone(),
            archive_path: listing.archive_path.clone(),
            display_name: listing.display_name.clone(),
            page_count: listing.page_count,
            size: listing.size,
            mtime_ms: listing.mtime_ms,
            temp_dir,
        };
        let session = Arc::new(Session {
            info: info.clone(),
            listing,
            limits: self.limits,
            slots: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            total_bytes: Mutex::new(0),
            active_reads: Mutex::new(0),
            read_slot_freed: Condvar::new(),
            closed: AtomicBool::new(false),
            last_page_index: AtomicUsize::new(0),
        });
        lock(&self.sessions).insert(id, session);
        Ok(info)
    }

    pub fn info(&self, session_id: &str) -> Option<ArchiveSessionInfo> {
        self.session(session_id).map(|session| session.info.clone())
    }

    pub fn page_path(&self, session_id: &str, page: usize) -> Result<PathBuf, ArchivePageFailure> {
        let session = self
            .session(session_id)
            .ok_or(ArchivePageFailure::Unavailable)?;
        if page >= session.info.page_count {
            return Err(ArchivePageFailure::Unavailable);
        }
        let slot = {
            let mut slots = lock(&session.slots);
            slots
                .entry(page)
                .or_insert_with(|| Arc::new(PageSlot::new()))
                .clone()
        };

        let mut state = lock(&slot.state);
        loop {
            match &*state {
                PageState::Ready(path) => return Ok(path.clone()),
                PageState::Failed(failure) => return Err(*failure),
                PageState::Pending => {
                    state = slot
                        .ready
                        .wait(state)
                        .unwrap_or_else(|poison| poison.into_inner());
                }
                PageState::Idle => {
                    *state = PageState::Pending;
                    break;
                }
            }
        }
        drop(state);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            self.extract_page(&session, page)
        }))
        .unwrap_or(Err(ArchivePageFailure::Unavailable));
        let succeeded = result.is_ok();
        let mut state = lock(&slot.state);
        match &result {
            Ok(path) => *state = PageState::Ready(path.clone()),
            Err(failure) => *state = PageState::Failed(*failure),
        }
        drop(state);
        slot.ready.notify_all();

        // 与 Electron 一样：失败页不缓存，下一次请求重新尝试。已经拿到旧
        // slot 的等待者仍会看到本次失败，不会无限等待。
        if !succeeded {
            let mut slots = lock(&session.slots);
            if slots
                .get(&page)
                .is_some_and(|existing| Arc::ptr_eq(existing, &slot))
            {
                slots.remove(&page);
            }
        }
        result
    }

    pub fn active_reads(&self, session_id: &str) -> usize {
        self.session(session_id)
            .map(|session| *lock(&session.active_reads))
            .unwrap_or(0)
    }

    fn extract_page(&self, session: &Session, page: usize) -> Result<PathBuf, ArchivePageFailure> {
        let entry = session
            .listing
            .entries
            .get(page)
            .ok_or(ArchivePageFailure::Unavailable)?;
        if entry.size > session.limits.max_page_bytes {
            session.record_failure(page, ArchivePageFailure::PageTooLarge);
            return Err(ArchivePageFailure::PageTooLarge);
        }
        {
            let total_bytes = *lock(&session.total_bytes);
            if total_bytes.saturating_add(entry.size) > session.limits.max_session_bytes {
                session.record_failure(page, ArchivePageFailure::SessionFull);
                return Err(ArchivePageFailure::SessionFull);
            }
        }

        let _slot_guard = session.acquire_read_slot();
        if session.closed.load(Ordering::Acquire) {
            return Err(ArchivePageFailure::Unavailable);
        }
        match materialize_page(
            &session.listing,
            page,
            &session.info.temp_dir,
            &session.limits,
        ) {
            Ok((path, bytes)) => {
                if session.closed.load(Ordering::Acquire) {
                    // close() 与提取并发时，别把临时目录重新建回来。
                    let _ = std::fs::remove_file(&path);
                    let _ = std::fs::remove_dir_all(&session.info.temp_dir);
                    return Err(ArchivePageFailure::Unavailable);
                }
                let mut total_bytes = lock(&session.total_bytes);
                if total_bytes.saturating_add(bytes) > session.limits.max_session_bytes {
                    drop(total_bytes);
                    let _ = std::fs::remove_file(&path);
                    session.record_failure(page, ArchivePageFailure::SessionFull);
                    return Err(ArchivePageFailure::SessionFull);
                }
                *total_bytes += bytes;
                drop(total_bytes);
                session.clear_failure(page);
                Ok(path)
            }
            Err(ArchivePageError::TooLarge) => {
                session.record_failure(page, ArchivePageFailure::PageTooLarge);
                Err(ArchivePageFailure::PageTooLarge)
            }
            Err(ArchivePageError::Unavailable) => {
                session.record_failure(page, ArchivePageFailure::Unavailable);
                Err(ArchivePageFailure::Unavailable)
            }
        }
    }

    pub fn page_path_for_ref(&self, page_ref: &str) -> Result<PathBuf, ArchivePageFailure> {
        let (session_id, page) =
            parse_archive_page_ref(page_ref).ok_or(ArchivePageFailure::Unavailable)?;
        self.page_path(session_id, page)
    }

    pub fn page_failure(&self, page_ref: &str) -> Option<ArchivePageFailure> {
        let (session_id, page) = parse_archive_page_ref(page_ref)?;
        let session = self.session(session_id)?;
        if page >= session.info.page_count {
            return None;
        }
        lock(&session.failures).get(&page).copied()
    }

    pub fn save_progress(&self, session_id: &str, page: usize) {
        let Some(session) = self.session(session_id) else {
            return;
        };
        let max_page = session.info.page_count.saturating_sub(1);
        session
            .last_page_index
            .store(page.min(max_page), Ordering::Relaxed);
    }

    pub fn last_page_index(&self, session_id: &str) -> usize {
        self.session(session_id)
            .map(|session| session.last_page_index.load(Ordering::Relaxed))
            .unwrap_or(0)
    }

    pub fn close(&self, session_id: &str) {
        let session = lock(&self.sessions).remove(session_id);
        if let Some(session) = session {
            session.closed.store(true, Ordering::Release);
            let _ = std::fs::remove_dir_all(&session.info.temp_dir);
        }
    }

    pub fn close_all(&self) {
        let sessions: Vec<(String, Arc<Session>)> = lock(&self.sessions).drain().collect();
        for (_, session) in sessions {
            session.closed.store(true, Ordering::Release);
            let _ = std::fs::remove_dir_all(&session.info.temp_dir);
        }
    }
}

impl Drop for ArchiveSessionManager {
    fn drop(&mut self) {
        self.close_all();
    }
}

fn parse_archive_page_ref(page_ref: &str) -> Option<(&str, usize)> {
    let body = page_ref.strip_prefix("archive:")?;
    let (session_id, raw_page) = body.rsplit_once('#')?;
    if session_id.is_empty() || session_id.contains('#') {
        return None;
    }
    let page: usize = raw_page.parse().ok()?;
    Some((session_id, page))
}
