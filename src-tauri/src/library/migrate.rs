//! schema 初始化与逐版本迁移,对应 `libraryStore.ts` 的 `initSchema`。

use std::path::Path;

use rusqlite::Connection;

use super::error::LibraryError;
use super::schema::{SCHEMA_VERSION, SETTINGS_DDL, create_schema};

/// 读 `PRAGMA user_version`。
pub fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// 把书库升到 `SCHEMA_VERSION`:
///
/// 1. 已经是当前版本:什么都不做;
/// 2. 比当前版本新:拒绝打开,不动任何数据;
/// 3. 否则 `BEGIN IMMEDIATE`,跑完迁移链,写 `PRAGMA user_version`,再 `COMMIT`;
///    中途出错就回滚。
pub fn init_schema(conn: &mut Connection, _legacy_json: &Path) -> Result<(), LibraryError> {
    let version = user_version(conn)?;
    if version == SCHEMA_VERSION {
        return Ok(());
    }
    if version > SCHEMA_VERSION {
        return Err(LibraryError::UnsupportedVersion(version));
    }

    conn.execute_batch("BEGIN IMMEDIATE")?;
    match migrate(conn, version) {
        Ok(()) => Ok(()),
        Err(error) => {
            // 回滚失败不能盖住原始错误
            if !conn.is_autocommit() {
                let _ = conn.execute_batch("ROLLBACK");
            }
            Err(error)
        }
    }
}

/// 调用方已经 `BEGIN IMMEDIATE`;成功返回时已经 `COMMIT`。
fn migrate(conn: &mut Connection, version: i64) -> Result<(), LibraryError> {
    match version {
        0 => create_schema(conn)?,
        7 => migrate_v7_to_v8(conn)?,
        // v1–v6 的迁移链还没移植,见
        // docs/superpowers/plans/2026-12-06-tauri-refactor-foundation.md 的 Task 6–7。
        1..=6 => {
            return Err(LibraryError::Migration(
                "migration v1-v6 not implemented yet".to_owned(),
            ));
        }
        // 任何版本都没写出过负的 user_version;真遇到了也不给它盖 v8 的章。
        _ => {
            return Err(LibraryError::Migration(format!(
                "unknown database version {version}"
            )));
        }
    }
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    conn.execute_batch("COMMIT")?;
    Ok(())
}

/// v7 → v8:只新增 `settings` 表。在调用方的事务里执行,可重复执行。
pub fn migrate_v7_to_v8(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(SETTINGS_DDL)
}
