//! 阅读时长命令：上报一段活跃阅读、读取统计。

use tauri::State;

use crate::library::{ReadingSessionInput, ReadingStats, reading_stats, record_session};
use crate::state::AppState;

pub fn record_reading_time_for(
    state: &AppState,
    volume_path: &str,
    started_at: &str,
    ended_at: &str,
    seconds: i64,
) -> Result<(), String> {
    let conn = state.lock();
    record_session(
        &conn,
        volume_path,
        &ReadingSessionInput {
            started_at: started_at.to_string(),
            ended_at: ended_at.to_string(),
            seconds,
        },
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn record_reading_time(
    state: State<'_, AppState>,
    volume_path: String,
    started_at: String,
    ended_at: String,
    seconds: i64,
) -> Result<(), String> {
    record_reading_time_for(state.inner(), &volume_path, &started_at, &ended_at, seconds)
}

#[tauri::command(async)]
pub fn get_reading_stats(
    state: State<'_, AppState>,
    since: String,
) -> Result<ReadingStats, String> {
    let conn = state.lock();
    reading_stats(&conn, &since).map_err(|error| error.to_string())
}
