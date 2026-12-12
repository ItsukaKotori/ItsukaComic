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

    /// 取连接锁。锁中毒说明之前某条命令 panic 过;记日志,若连接停在未提交的事务里则先
    /// 回滚,再交出连接,让后续读取尽量继续,而不是让整个书架永久失效或被残留事务污染。
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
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
