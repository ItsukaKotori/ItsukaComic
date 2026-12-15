//! 阅读时长记录:按会话落库、校验输入、按时段查询。

mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::open_library;
use itsuka_comic_lib::library::reading_log::{
    MAX_SESSION_SECONDS, ReadingSessionInput, record_session, sessions_since, total_seconds,
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = common::library_path(dir.path());
    drop(common::build_v8_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).unwrap();
    (dir, conn)
}

fn add_volume(conn: &Connection, folder: &str, series: &str) {
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order, is_missing)
         VALUES (?1, ?2, 'v1', '', 'images', 2, 0, 0, 0, '2026-01-01T00:00:00.000Z', 0, 0)",
        params![folder, series],
    )
    .unwrap();
}

fn session(started: &str, ended: &str, seconds: i64) -> ReadingSessionInput {
    ReadingSessionInput {
        started_at: started.to_string(),
        ended_at: ended.to_string(),
        seconds,
    }
}

#[test]
fn records_sessions_for_known_volumes() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/A/v1", "/lib/A");
    add_volume(&conn, "/lib/A/v2", "/lib/A");

    let first = record_session(
        &conn,
        "/lib/A/v1",
        &session("2026-12-15T10:00:00.000Z", "2026-12-15T10:05:00.000Z", 300),
    )
    .unwrap();
    assert_eq!(first.series_path, "/lib/A");
    assert_eq!(first.seconds, 300);
    record_session(
        &conn,
        "/lib/A/v2",
        &session("2026-12-15T11:00:00.000Z", "2026-12-15T11:00:30.000Z", 30),
    )
    .unwrap();

    assert_eq!(total_seconds(&conn).unwrap(), 330);

    let all = sessions_since(&conn, "2026-12-15T00:00:00.000Z").unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].volume_path, "/lib/A/v2", "newest first");
    assert_eq!(all[1].volume_path, "/lib/A/v1");

    let later = sessions_since(&conn, "2026-12-15T10:30:00.000Z").unwrap();
    assert_eq!(later.len(), 1);
    assert_eq!(later[0].seconds, 30);
}

#[test]
fn keeps_history_after_the_volume_is_removed() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/A/v1", "/lib/A");
    record_session(
        &conn,
        "/lib/A/v1",
        &session("2026-12-15T10:00:00.000Z", "2026-12-15T10:05:00.000Z", 300),
    )
    .unwrap();
    conn.execute("DELETE FROM comics WHERE folder_path = '/lib/A/v1'", [])
        .unwrap();

    assert_eq!(total_seconds(&conn).unwrap(), 300);
    assert_eq!(
        sessions_since(&conn, "2026-12-15T00:00:00.000Z")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn rejects_unknown_volumes_and_invalid_input() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/A/v1", "/lib/A");

    let error = |started: &str, ended: &str, seconds: i64| {
        record_session(&conn, "/lib/A/v1", &session(started, ended, seconds))
            .unwrap_err()
            .to_string()
    };

    assert_eq!(
        record_session(
            &conn,
            "/lib/missing",
            &session("2026-12-15T10:00:00.000Z", "2026-12-15T10:05:00.000Z", 300)
        )
        .unwrap_err()
        .to_string(),
        "unknown-volume"
    );
    assert_eq!(
        error("2026-12-15T10:00:00.000Z", "2026-12-15T10:05:00.000Z", 0),
        "invalid-seconds"
    );
    assert_eq!(
        error(
            "2026-12-15T10:00:00.000Z",
            "2026-12-15T10:05:00.000Z",
            MAX_SESSION_SECONDS + 1
        ),
        "invalid-seconds"
    );
    assert_eq!(
        error("yesterday", "2026-12-15T10:05:00.000Z", 300),
        "invalid-timestamp"
    );
    assert_eq!(
        error("2026-12-15T10:05:00.000Z", "2026-12-15T10:00:00.000Z", 300),
        "invalid-range"
    );
    assert_eq!(total_seconds(&conn).unwrap(), 0, "nothing was written");
}
