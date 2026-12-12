mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    ComicMetadata, SeriesMetadataUpdate, get_series_metadata, open_library, reorder_volumes,
    update_comic, update_series,
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

#[allow(clippy::too_many_arguments)]
fn add_series(
    conn: &Connection,
    path: &str,
    title: &str,
    custom: Option<&str>,
    author: &str,
    year: Option<i64>,
    year_auto: Option<i64>,
    status: Option<&str>,
    author_auto: &str,
    tags_manual: i64,
) {
    conn.execute(
        "INSERT INTO series(series_path, title, custom_title, author, year, year_auto, status,
                            author_auto, tags_manual, series_id, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            path,
            title,
            custom,
            author,
            year,
            year_auto,
            status,
            author_auto,
            tags_manual,
            format!("series-{path}"),
            "2026-01-01T00:00:00.000Z"
        ],
    )
    .expect("insert series");
}

fn add_volume(conn: &Connection, folder: &str, series: &str, title: &str, sort: i64) {
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order,
                            year_auto, author_auto)
         VALUES (?1, ?2, ?3, '', 'images', 2, 0, 0, 0, ?4, ?5, 2020, 'Auto')",
        params![folder, series, title, "2026-01-01T00:00:00.000Z", sort],
    )
    .expect("insert volume");
}

fn add_comic_tag(conn: &Connection, volume: &str, name: &str) {
    conn.execute(
        "INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING",
        params![name],
    )
    .expect("insert tag");
    let id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .expect("tag id");
    conn.execute(
        "INSERT OR IGNORE INTO comic_tags(volume_path, tag_id) VALUES (?1, ?2)",
        params![volume, id],
    )
    .expect("comic tag");
}

fn add_tag(conn: &Connection, series: &str, source: &str, name: &str) {
    conn.execute(
        "INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING",
        params![name],
    )
    .expect("insert tag");
    let id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .expect("tag id");
    conn.execute(
        "INSERT OR IGNORE INTO series_tags(series_path, tag_id, source) VALUES (?1, ?2, ?3)",
        params![series, id, source],
    )
    .expect("series tag");
}

#[test]
fn get_series_metadata_reports_manual_and_auto() {
    let (_dir, conn) = database();
    add_series(
        &conn,
        "/lib/A",
        "A",
        Some("Custom A"),
        "Manual",
        Some(2020),
        Some(2010),
        Some("completed"),
        "Auto",
        1,
    );
    add_tag(&conn, "/lib/A", "manual", "ManualTag");
    add_tag(&conn, "/lib/A", "auto", "AutoTag");

    let detail = get_series_metadata(&conn, "/lib/A")
        .expect("ok")
        .expect("present");
    assert_eq!(detail.custom_title.as_deref(), Some("Custom A"));
    assert_eq!(detail.author, "Manual");
    assert_eq!(detail.year, Some(2020));
    assert_eq!(detail.status.as_deref(), Some("completed"));
    assert!(detail.tags_manual);
    assert_eq!(detail.tags, vec!["ManualTag"]);
    assert_eq!(detail.auto_year, Some(2010));
    assert_eq!(detail.auto_author, "Auto");
    assert_eq!(detail.auto_tags, vec!["AutoTag"]);
}

#[test]
fn update_series_handles_missing_vs_null_fields() {
    let (_dir, mut conn) = database();
    add_series(
        &conn,
        "/lib/A",
        "A",
        Some("Old"),
        "Old",
        Some(2020),
        None,
        Some("ongoing"),
        "",
        0,
    );

    // Missing fields stay unchanged.
    update_series(
        &mut conn,
        "/lib/A",
        &SeriesMetadataUpdate {
            author: Some("New".into()),
            ..Default::default()
        },
    )
    .expect("update");
    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert_eq!(detail.custom_title.as_deref(), Some("Old"));
    assert_eq!(detail.year, Some(2020));
    assert_eq!(detail.status.as_deref(), Some("ongoing"));

    // Explicit null clears.
    update_series(
        &mut conn,
        "/lib/A",
        &SeriesMetadataUpdate {
            custom_title: Some(None),
            year: Some(None),
            status: Some(None),
            ..Default::default()
        },
    )
    .expect("update");
    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert_eq!(detail.custom_title, None);
    assert_eq!(detail.year, None);
    assert_eq!(detail.status, None);
    assert_eq!(detail.author, "New");
}

#[test]
fn update_series_rejects_out_of_range_year_and_status() {
    let (_dir, mut conn) = database();
    add_series(
        &conn,
        "/lib/A",
        "A",
        None,
        "",
        Some(2020),
        None,
        Some("ongoing"),
        "",
        0,
    );

    update_series(
        &mut conn,
        "/lib/A",
        &SeriesMetadataUpdate {
            year: Some(Some(1800)),
            status: Some(Some("paused".into())),
            ..Default::default()
        },
    )
    .expect("update");

    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert_eq!(detail.year, Some(2020));
    assert_eq!(detail.status.as_deref(), Some("ongoing"));
}

#[test]
fn manual_tags_survive_auto_recompute() {
    let (_dir, conn) = database();
    add_series(&conn, "/lib/A", "A", None, "", None, None, None, "", 1);
    add_tag(&conn, "/lib/A", "manual", "ManualTag");
    add_volume(&conn, "/lib/A/Vol 1", "/lib/A", "Vol 1", 0);
    add_comic_tag(&conn, "/lib/A/Vol 1", "AutoTag");

    itsuka_comic_lib::library::recompute_series_auto(&conn, "/lib/A").expect("recompute");
    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert!(detail.tags_manual);
    assert_eq!(detail.tags, vec!["ManualTag"]);
    assert_eq!(detail.auto_tags, vec!["AutoTag"]);
}

#[test]
fn tags_mode_switch_replaces_manual_tags() {
    let (_dir, mut conn) = database();
    add_series(&conn, "/lib/A", "A", None, "", None, None, None, "", 0);
    add_tag(&conn, "/lib/A", "manual", "OldManual");

    update_series(
        &mut conn,
        "/lib/A",
        &SeriesMetadataUpdate {
            tags_mode: Some("manual".into()),
            tags: Some(vec![" New ".into(), "new".into(), "Other".into()]),
            ..Default::default()
        },
    )
    .expect("manual");
    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert!(detail.tags_manual);
    assert_eq!(detail.tags, vec!["New", "Other"]);

    update_series(
        &mut conn,
        "/lib/A",
        &SeriesMetadataUpdate {
            tags_mode: Some("auto".into()),
            ..Default::default()
        },
    )
    .expect("auto");
    let detail = get_series_metadata(&conn, "/lib/A").unwrap().unwrap();
    assert!(!detail.tags_manual);
    assert!(detail.tags.is_empty());
}

#[test]
fn update_comic_trims_and_clears_custom_title() {
    let (_dir, conn) = database();
    add_volume(&conn, "/lib/A/Vol 1", "/lib/A", "Vol 1", 0);

    update_comic(
        &conn,
        "/lib/A/Vol 1",
        &ComicMetadata {
            custom_title: Some("  Custom  ".into()),
            author: "  Author  ".into(),
        },
    )
    .expect("update");
    let (custom, author): (Option<String>, String) = conn
        .query_row(
            "SELECT custom_title, author FROM comics WHERE folder_path = '/lib/A/Vol 1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(custom.as_deref(), Some("Custom"));
    assert_eq!(author, "Author");

    update_comic(
        &conn,
        "/lib/A/Vol 1",
        &ComicMetadata {
            custom_title: Some("   ".into()),
            author: String::new(),
        },
    )
    .expect("clear");
    let (custom, author): (Option<String>, String) = conn
        .query_row(
            "SELECT custom_title, author FROM comics WHERE folder_path = '/lib/A/Vol 1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(custom, None);
    assert_eq!(author, "");
}

#[test]
fn reorder_volumes_accepts_exact_set_and_rejects_partial_or_duplicates() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", 0);
    add_volume(&conn, "/lib/A/V2", "/lib/A", "V2", 1);
    add_volume(&conn, "/lib/A/V3", "/lib/A", "V3", 2);
    let ordered = vec![
        "/lib/A/V3".to_string(),
        "/lib/A/V1".to_string(),
        "/lib/A/V2".to_string(),
    ];

    assert!(reorder_volumes(&mut conn, "/lib/A", &ordered).expect("reorder"));
    let sort: Vec<i64> = conn
        .prepare("SELECT sort_order FROM comics WHERE series_path = '/lib/A' ORDER BY folder_path")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    assert_eq!(sort, vec![1, 2, 0]);

    assert!(!reorder_volumes(&mut conn, "/lib/A", &ordered[..2]).expect("partial"));
    let duplicate = vec![
        "/lib/A/V1".to_string(),
        "/lib/A/V1".to_string(),
        "/lib/A/V2".to_string(),
    ];
    assert!(!reorder_volumes(&mut conn, "/lib/A", &duplicate).expect("duplicate"));
    let unknown = vec![
        "/lib/A/V1".to_string(),
        "/lib/A/V2".to_string(),
        "/lib/A/V9".to_string(),
    ];
    assert!(!reorder_volumes(&mut conn, "/lib/A", &unknown).expect("unknown"));
}

#[test]
fn reorder_volumes_updates_sort_order() {
    let (_dir, mut conn) = database();
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", 0);
    add_volume(&conn, "/lib/A/V2", "/lib/A", "V2", 1);
    let ordered = vec!["/lib/A/V2".to_string(), "/lib/A/V1".to_string()];
    assert!(reorder_volumes(&mut conn, "/lib/A", &ordered).expect("reorder"));
    let sort: Vec<i64> = conn
        .prepare("SELECT sort_order FROM comics WHERE series_path = '/lib/A' ORDER BY folder_path")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    assert_eq!(sort, vec![1, 0]);
}
