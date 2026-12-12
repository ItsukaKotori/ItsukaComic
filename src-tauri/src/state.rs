//! Tauri 共享状态：持有 [`LibraryService`]，统一管理数据库连接、监听与串行扫描队列。

use std::sync::MutexGuard;

use rusqlite::Connection;

use crate::archive::session::ArchiveSessionManager;
use crate::asset_cache::AssetCache;
use crate::library_service::LibraryService;

/// 命令共享的应用状态。
pub struct AppState {
    pub library: LibraryService,
    pub assets: AssetCache,
    pub archive: ArchiveSessionManager,
}

fn default_archive_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("itsuka-archive")
}

impl AppState {
    pub fn new(db: Connection) -> Self {
        Self::with_cache(db, std::env::temp_dir().join("itsuka-asset-cache"))
    }

    pub fn with_cache(db: Connection, cache_dir: std::path::PathBuf) -> Self {
        Self {
            library: LibraryService::new(db),
            assets: AssetCache::new(cache_dir),
            archive: ArchiveSessionManager::new(default_archive_dir()),
        }
    }

    pub fn with_library(library: LibraryService) -> Self {
        Self {
            library,
            assets: AssetCache::new(std::env::temp_dir().join("itsuka-asset-cache")),
            archive: ArchiveSessionManager::new(default_archive_dir()),
        }
    }

    /// 委托给 `LibraryService::lock`，保持锁中毒自动回滚语义。
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        self.library.lock()
    }
}

#[cfg(test)]
mod tests {
    use std::panic::{AssertUnwindSafe, catch_unwind};

    use rusqlite::Connection;

    use super::AppState;

    #[test]
    fn poisoned_mutex_rolls_back_open_transaction() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE items (value TEXT NOT NULL);")
            .unwrap();
        let state = AppState::new(conn);

        let panicked = catch_unwind(AssertUnwindSafe(|| {
            let conn = state.lock();
            conn.execute_batch("BEGIN IMMEDIATE").unwrap();
            conn.execute("INSERT INTO items (value) VALUES ('uncommitted')", [])
                .unwrap();
            panic!("simulated panic mid-transaction");
        }));
        assert!(panicked.is_err());

        let conn = state.lock();
        assert!(
            conn.is_autocommit(),
            "open transaction must be rolled back on mutex recovery"
        );
        let count: i64 = conn
            .query_row("SELECT count(*) FROM items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0, "uncommitted row must be rolled back");

        conn.execute_batch("BEGIN IMMEDIATE; INSERT INTO items (value) VALUES ('ok'); COMMIT;")
            .unwrap();
        let count: i64 = conn
            .query_row("SELECT count(*) FROM items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }
}
