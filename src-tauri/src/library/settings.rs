//! `settings` 表:键值配置。
//!
//! v8 新增。Electron 把阅读偏好放在 localStorage,迁移后(Tauri 侧)写这张表;
//! 键名沿用 localStorage 的键。

use rusqlite::{Connection, OptionalExtension, params};
use thiserror::Error;

/// 键的字节数上限(UTF-8 编码后的长度,兼容 URI 编码后的每卷长路径键)。
const MAX_KEY_BYTES: usize = 4096;

/// 读写设置时的错误。
#[derive(Debug, Error)]
pub enum SettingsError {
    /// 键为空、超过 4096 字节,或含有控制字符。
    #[error("invalid setting key {0:?}")]
    InvalidKey(String),

    #[error("{0}")]
    Sqlite(#[from] rusqlite::Error),
}

/// 读一个设置;键不存在时返回 `None`。
pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, SettingsError> {
    validate_key(key)?;
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(Into::into)
}

/// 写一个设置;`None` 表示删除。写入是 upsert,删除不存在的键不算错误。
pub fn set_setting(conn: &Connection, key: &str, value: Option<&str>) -> Result<(), SettingsError> {
    validate_key(key)?;
    match value {
        Some(value) => {
            conn.execute(
                "INSERT INTO settings(key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        None => {
            conn.execute("DELETE FROM settings WHERE key = ?1", [key])?;
        }
    }
    Ok(())
}

/// 校验一个设置键:1..=4096 字节,且不含控制字符。
pub fn validate_key(key: &str) -> Result<(), SettingsError> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES || key.chars().any(char::is_control) {
        return Err(SettingsError::InvalidKey(key.to_string()));
    }
    Ok(())
}
