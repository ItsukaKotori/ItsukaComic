//! 阅读时长记录：阅读器按活跃时段上报，逐会话落 `reading_sessions`。
//!
//! 卷被移除后历史时长仍要计入统计，所以表上不设外键；写入时用数据库里的
//! `series_path`，不信任前端传来的系列路径。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::error::LibraryError;
use crate::clock::parse_iso_millis;

/// 单次上报允许的最大秒数（24 小时）。
pub const MAX_SESSION_SECONDS: i64 = 24 * 60 * 60;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingSessionInput {
    pub started_at: String,
    pub ended_at: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingSession {
    pub volume_path: String,
    pub series_path: String,
    pub started_at: String,
    pub ended_at: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingStats {
    /// 全部历史累计秒数。
    pub total_seconds: i64,
    /// `started_at >= since` 的会话，新的在前。
    pub sessions: Vec<ReadingSession>,
}

fn invalid(code: &str) -> LibraryError {
    LibraryError::InvalidInput(code.to_string())
}

/// 记录一段活跃阅读；卷必须已在书库里。
pub fn record_session(
    conn: &Connection,
    volume_path: &str,
    input: &ReadingSessionInput,
) -> Result<ReadingSession, LibraryError> {
    if input.seconds <= 0 || input.seconds > MAX_SESSION_SECONDS {
        return Err(invalid("invalid-seconds"));
    }
    let Some(started) = parse_iso_millis(&input.started_at) else {
        return Err(invalid("invalid-timestamp"));
    };
    let Some(ended) = parse_iso_millis(&input.ended_at) else {
        return Err(invalid("invalid-timestamp"));
    };
    if ended < started {
        return Err(invalid("invalid-range"));
    }
    let series_path: Option<String> = conn
        .query_row(
            "SELECT series_path FROM comics WHERE folder_path = ?1",
            [volume_path],
            |row| row.get(0),
        )
        .optional()?;
    let Some(series_path) = series_path else {
        return Err(invalid("unknown-volume"));
    };

    conn.execute(
        "INSERT INTO reading_sessions(volume_path, series_path, started_at, ended_at, seconds)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            volume_path,
            series_path,
            input.started_at,
            input.ended_at,
            input.seconds
        ],
    )?;
    Ok(ReadingSession {
        volume_path: volume_path.to_string(),
        series_path,
        started_at: input.started_at.clone(),
        ended_at: input.ended_at.clone(),
        seconds: input.seconds,
    })
}

/// 全部历史累计秒数。
pub fn total_seconds(conn: &Connection) -> Result<i64, LibraryError> {
    // `total()` 恒为浮点；用 SUM + COALESCE 保持整数并在空表时得到 0。
    let total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(seconds), 0) FROM reading_sessions",
        [],
        |row| row.get(0),
    )?;
    Ok(total)
}

/// `started_at >= since` 的会话，新的在前。
pub fn sessions_since(conn: &Connection, since: &str) -> Result<Vec<ReadingSession>, LibraryError> {
    let mut statement = conn.prepare(
        "SELECT volume_path, series_path, started_at, ended_at, seconds
         FROM reading_sessions
         WHERE started_at >= ?1
         ORDER BY started_at DESC, id DESC",
    )?;
    let rows = statement.query_map([since], |row| {
        Ok(ReadingSession {
            volume_path: row.get(0)?,
            series_path: row.get(1)?,
            started_at: row.get(2)?,
            ended_at: row.get(3)?,
            seconds: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// 设置面板用的统计：累计秒数 + 某个时间点之后的会话。
pub fn reading_stats(conn: &Connection, since: &str) -> Result<ReadingStats, LibraryError> {
    Ok(ReadingStats {
        total_seconds: total_seconds(conn)?,
        sessions: sessions_since(conn, since)?,
    })
}
