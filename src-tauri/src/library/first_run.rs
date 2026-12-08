//! 首次启动:把 Electron 的 localStorage 偏好搬进 `settings`。
//!
//! 只跑一次。`migration.local-storage` 标记存在时什么都不做;标记由迁移本身写下:
//! 源目录不存在 → `skipped`(这台机器没跑过 Electron,永久跳过);
//! 源目录在但这次读不了 → 不写标记,下次启动重试。

use std::path::Path;

use rusqlite::Connection;

use super::local_storage::{MARKER_KEY, migrate_and_record};
use super::settings::get_setting;

/// localStorage 迁移的结局。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalStorageMigration {
    /// 跑完了,导入了这么多条。
    Done(usize),

    /// 这次跳过:库不存在(已标记 `skipped`),或暂时读不了(下次重试)。
    Skipped,

    /// 之前已经跑过。
    AlreadyDone,
}

/// 首次启动的报告。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FirstRunReport {
    pub local_storage: LocalStorageMigration,
}

/// 跑首次启动的一次性迁移;幂等,标记已在时直接返回 [`LocalStorageMigration::AlreadyDone`]。
pub fn run_first_run(conn: &Connection, data_dir: &Path) -> FirstRunReport {
    if get_setting(conn, MARKER_KEY).ok().flatten().is_some() {
        return FirstRunReport {
            local_storage: LocalStorageMigration::AlreadyDone,
        };
    }
    let local_storage = match migrate_and_record(conn, data_dir) {
        Some(count) => LocalStorageMigration::Done(count),
        None => LocalStorageMigration::Skipped,
    };
    FirstRunReport { local_storage }
}
