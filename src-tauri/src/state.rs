//! Tauri 共享状态:一条书库连接。
//!
//! 所有命令都是同步的,锁只在单条命令内持有,不会跨 `await`。

use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;

/// 命令共享的书库连接。
pub struct AppState {
    pub db: Mutex<Connection>,
}

impl AppState {
    pub fn new(db: Connection) -> Self {
        Self { db: Mutex::new(db) }
    }

    /// 取连接锁。锁中毒说明之前某条命令 panic 过;仍然交出连接,
    /// 让后续读取尽量继续,而不是让整个书架永久失效。
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        self.db
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
