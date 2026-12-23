mod common;

use rusqlite::{Connection, params};
use tempfile::TempDir;

use itsuka_comic_lib::library::{
    EpubAnnotationInput, TagMutationResult, batch_add_tags, batch_remove_tags, batch_set_hidden,
    batch_set_read, delete_annotation, delete_tag, get_annotations, get_snapshot, get_tag_overview,
    merge_tags, open_library, rename_tag, save_annotation, set_tag_color,
};

fn database() -> (TempDir, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = common::library_path(dir.path());
    drop(common::build_v7_database(&path));
    let conn = open_library(&path, &common::legacy_json_path(dir.path())).expect("open library");
    (dir, conn)
}

fn add_series(conn: &Connection, path: &str, title: &str) {
    conn.execute(
        "INSERT INTO series(series_path, title, author, author_auto, tags_manual, series_id, last_seen_at)
         VALUES (?1, ?2, '', '', 0, ?3, '2026-01-01T00:00:00.000Z')",
        params![path, title, format!("series-{path}")],
    )
    .expect("insert series");
}

fn add_volume(conn: &Connection, folder: &str, series: &str, title: &str, kind: &str) {
    conn.execute(
        "INSERT INTO comics(folder_path, series_path, title, author, kind, epub_mode, page_count,
                            last_page_index, progress, is_finished, added_at, sort_order)
         VALUES (?1, ?2, ?3, '', ?4, CASE WHEN ?4 = 'epub' THEN 'reflowable' END, 3, 1, 0.5, 0,
                 '2026-01-01T00:00:00.000Z', 0)",
        params![folder, series, title, kind],
    )
    .expect("insert volume");
}

fn add_tag(conn: &Connection, series: &str, source: &str, name: &str) {
    conn.execute(
        "INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING",
        params![name],
    )
    .unwrap();
    let id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .unwrap();
    conn.execute(
        "INSERT OR IGNORE INTO series_tags(series_path, tag_id, source) VALUES (?1, ?2, ?3)",
        params![series, id, source],
    )
    .unwrap();
}

fn add_comic_tag(conn: &Connection, volume: &str, name: &str) {
    conn.execute(
        "INSERT INTO tags(name) VALUES (?1) ON CONFLICT(name) DO NOTHING",
        params![name],
    )
    .unwrap();
    let id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .unwrap();
    conn.execute(
        "INSERT OR IGNORE INTO comic_tags(volume_path, tag_id) VALUES (?1, ?2)",
        params![volume, id],
    )
    .unwrap();
}

fn ok_tags(result: TagMutationResult) -> Vec<String> {
    match result {
        TagMutationResult::Ok(value) => {
            assert!(value.ok);
            value.tags.into_iter().map(|tag| tag.name).collect()
        }
        TagMutationResult::Err(value) => panic!("expected ok, got {}", value.reason),
    }
}

fn err_reason(result: TagMutationResult) -> String {
    match result {
        TagMutationResult::Err(value) => {
            assert!(!value.ok);
            value.reason
        }
        TagMutationResult::Ok(_) => panic!("expected error"),
    }
}

fn effective(conn: &Connection, series: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT t.name FROM series_tags st
             JOIN tags t ON t.id = st.tag_id
             JOIN series s ON s.series_path = st.series_path
             WHERE st.series_path = ?1
               AND st.source = CASE WHEN s.tags_manual = 1 THEN 'manual' ELSE 'auto' END
             ORDER BY t.name",
        )
        .unwrap();
    stmt.query_map(params![series], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn annotations_upsert_by_cfi_and_delete() {
    let (_dir, conn) = database();
    add_series(&conn, "/lib/A", "A");
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", "epub");

    assert_eq!(
        save_annotation(
            &conn,
            "/lib/missing",
            &EpubAnnotationInput {
                cfi: "epubcfi(/6/4)".into(),
                excerpt: "text".into(),
                note: None,
                color: None,
            },
        )
        .unwrap_err()
        .to_string(),
        "unknown-volume"
    );
    assert_eq!(
        save_annotation(
            &conn,
            "/lib/A/V1",
            &EpubAnnotationInput {
                cfi: "epubcfi(/6/4)".into(),
                excerpt: "  ".into(),
                note: None,
                color: None,
            },
        )
        .unwrap_err()
        .to_string(),
        "empty-excerpt"
    );
    assert_eq!(
        save_annotation(
            &conn,
            "/lib/A/V1",
            &EpubAnnotationInput {
                cfi: "epubcfi(/6/4)".into(),
                excerpt: "text".into(),
                note: None,
                color: Some("url(javascript:)".into()),
            },
        )
        .unwrap_err()
        .to_string(),
        "invalid-color"
    );

    let first = save_annotation(
        &conn,
        "/lib/A/V1",
        &EpubAnnotationInput {
            cfi: " epubcfi(/6/4) ".into(),
            excerpt: "  Hello   world  ".into(),
            note: Some("  note  ".into()),
            color: Some("#9F4F48".into()),
        },
    )
    .unwrap();
    assert_eq!(first.cfi, "epubcfi(/6/4)");
    assert_eq!(first.excerpt, "Hello   world");
    assert_eq!(first.note.as_deref(), Some("note"));
    assert_eq!(first.color, "#9F4F48");

    let updated = save_annotation(
        &conn,
        "/lib/A/V1",
        &EpubAnnotationInput {
            cfi: "epubcfi(/6/4)".into(),
            excerpt: "Changed".into(),
            note: Some("".into()),
            color: None,
        },
    )
    .unwrap();
    assert_eq!(updated.id, first.id);
    assert_eq!(updated.created_at, first.created_at);
    assert_eq!(updated.note, None);
    assert_eq!(updated.color, "#E9C46A");
    assert_eq!(
        get_annotations(&conn, "/lib/A/V1").unwrap(),
        vec![updated.clone()]
    );

    let second = save_annotation(
        &conn,
        "/lib/A/V1",
        &EpubAnnotationInput {
            cfi: "epubcfi(/6/8)".into(),
            excerpt: "Second".into(),
            note: None,
            color: Some("#3E6C8E".into()),
        },
    )
    .unwrap();
    assert_eq!(get_annotations(&conn, "/lib/A/V1").unwrap().len(), 2);

    assert!(delete_annotation(&conn, updated.id).unwrap());
    assert!(!delete_annotation(&conn, updated.id).unwrap());
    assert_eq!(get_annotations(&conn, "/lib/A/V1").unwrap(), vec![second]);

    // 卷删除时级联清理批注
    conn.execute("DELETE FROM comics WHERE folder_path = '/lib/A/V1'", [])
        .unwrap();
    assert!(get_annotations(&conn, "/lib/A/V1").unwrap().is_empty());
}

#[test]
fn tag_overview_colors_rename_merge_delete() {
    let (_dir, conn) = database();
    add_series(&conn, "/lib/A", "A");
    add_series(&conn, "/lib/B", "B");
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", "images");
    add_volume(&conn, "/lib/A/V2", "/lib/A", "V2", "images");
    add_volume(&conn, "/lib/B/V1", "/lib/B", "V1", "images");
    add_tag(&conn, "/lib/A", "auto", "AutoOnly");
    add_tag(&conn, "/lib/A", "manual", "Ghost");
    add_tag(&conn, "/lib/B", "auto", "Ghost");
    add_tag(&conn, "/lib/B", "auto", "Target");
    add_comic_tag(&conn, "/lib/A/V1", "Comic");
    add_comic_tag(&conn, "/lib/A/V2", "Comic");
    add_comic_tag(&conn, "/lib/B/V1", "Comic");

    let overview = get_tag_overview(&conn).unwrap();
    let counts: Vec<(&str, i64, i64)> = overview
        .iter()
        .map(|tag| (tag.name.as_str(), tag.series_count, tag.volume_count))
        .collect();
    // A 的 tags_manual=0，只统计来源为 auto 的有效标签；Ghost 在 A 是 manual，不计入
    assert_eq!(
        counts,
        vec![
            ("AutoOnly", 1, 0),
            ("Comic", 0, 3),
            ("Ghost", 1, 0),
            ("Target", 1, 0)
        ]
    );

    let mut conn = conn;
    assert_eq!(
        err_reason(set_tag_color(&mut conn, "Missing", Some("#4E6B54")).unwrap()),
        "not-found"
    );
    assert_eq!(
        err_reason(set_tag_color(&mut conn, "Comic", Some("bad color")).unwrap()),
        "invalid-color"
    );
    let tags = ok_tags(set_tag_color(&mut conn, "comic", Some("#4E6B54")).unwrap());
    assert_eq!(tags, vec!["AutoOnly", "Comic", "Ghost", "Target"]);
    let overview = get_tag_overview(&conn).unwrap();
    assert_eq!(
        overview
            .iter()
            .find(|tag| tag.name == "Comic")
            .unwrap()
            .color
            .as_deref(),
        Some("#4E6B54")
    );
    // 清除颜色
    ok_tags(set_tag_color(&mut conn, "Comic", None).unwrap());
    assert!(
        get_tag_overview(&conn)
            .unwrap()
            .iter()
            .all(|tag| tag.color.is_none())
    );

    // 仅大小写变化的重命名允许；与已有标签重名返回 duplicate
    assert_eq!(
        err_reason(rename_tag(&mut conn, "Target", "AutoOnly").unwrap()),
        "duplicate"
    );
    assert_eq!(
        err_reason(rename_tag(&mut conn, "Target", "  ").unwrap()),
        "invalid-name"
    );
    assert_eq!(
        err_reason(rename_tag(&mut conn, "Missing", "New").unwrap()),
        "not-found"
    );
    ok_tags(set_tag_color(&mut conn, "Target", Some("#3E6C8E")).unwrap());
    ok_tags(rename_tag(&mut conn, "target", "Target2").unwrap());
    let overview = get_tag_overview(&conn).unwrap();
    let renamed = overview.iter().find(|tag| tag.name == "Target2").unwrap();
    assert_eq!(renamed.color.as_deref(), Some("#3E6C8E"));

    // 合并：AutoOnly -> Target2，合并标签、卷标签与颜色
    add_comic_tag(&conn, "/lib/A/V1", "AutoOnly");
    let merged = ok_tags(merge_tags(&mut conn, "autoonly", "Target2").unwrap());
    assert!(!merged.iter().any(|tag| tag == "AutoOnly"));
    let overview = get_tag_overview(&conn).unwrap();
    let target2 = overview.iter().find(|tag| tag.name == "Target2").unwrap();
    // AutoOnly 在 A 是 auto、Target 在 B 是 auto，合并后两个系列都生效
    assert_eq!(target2.series_count, 2);
    assert_eq!(target2.volume_count, 1);
    assert_eq!(target2.color.as_deref(), Some("#3E6C8E"));

    // 删除标签会清理系列/卷关联与 meta
    ok_tags(set_tag_color(&mut conn, "Comic", Some("#9F4F48")).unwrap());
    let deleted = ok_tags(delete_tag(&mut conn, "Comic").unwrap());
    assert!(!deleted.iter().any(|tag| tag == "Comic"));
    // 只剩合并得到的 Target2 关联，Comic 的卷标签已清理
    assert_eq!(
        conn.query_row(
            "SELECT t.name FROM comic_tags ct JOIN tags t ON t.id = ct.tag_id",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap(),
        "Target2"
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM comic_tags", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM tag_meta WHERE name = 'Comic'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        err_reason(delete_tag(&mut conn, "Comic").unwrap()),
        "not-found"
    );
}

#[test]
fn batch_tags_pin_effective_tags_and_track_affected_series() {
    let (_dir, mut conn) = database();
    add_series(&conn, "/lib/A", "A");
    add_series(&conn, "/lib/B", "B");
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", "images");
    add_volume(&conn, "/lib/A/V2", "/lib/A", "V2", "images");
    add_volume(&conn, "/lib/B/V1", "/lib/B", "V1", "epub");
    add_tag(&conn, "/lib/A", "auto", "Auto");
    add_tag(&conn, "/lib/A", "auto", "Old");
    add_tag(&conn, "/lib/B", "auto", "Keep");
    add_tag(&conn, "/lib/B", "auto", "Old");

    let report = batch_add_tags(
        &mut conn,
        &[
            "/lib/A/V1".into(),
            "/lib/A/V2".into(),
            "/lib/B/V1".into(),
            "/lib/gone".into(),
        ],
        &["New".into(), "  new  ".into()],
    )
    .unwrap();
    assert_eq!(report.matched_volumes, 3);
    assert_eq!(report.affected_series, 2);
    // 原先的自动标签保留，并全部转为手动标签；重复的标签名规范化去重
    assert_eq!(effective(&conn, "/lib/A"), vec!["Auto", "New", "Old"]);
    assert_eq!(effective(&conn, "/lib/B"), vec!["Keep", "New", "Old"]);
    let manual: i64 = conn
        .query_row(
            "SELECT SUM(tags_manual) FROM series WHERE series_path IN ('/lib/A', '/lib/B')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(manual, 2);

    let report = batch_remove_tags(
        &mut conn,
        &["/lib/A/V1".into(), "/lib/B/V1".into()],
        &["old".into(), "Missing".into()],
    )
    .unwrap();
    assert_eq!(report.matched_volumes, 2);
    assert_eq!(report.affected_series, 2);
    assert_eq!(effective(&conn, "/lib/A"), vec!["Auto", "New"]);
    assert_eq!(effective(&conn, "/lib/B"), vec!["Keep", "New"]);

    // 无可移除项时不更新系列计数
    let report = batch_remove_tags(&mut conn, &["/lib/A/V1".into()], &["Missing".into()]).unwrap();
    assert_eq!(report.matched_volumes, 1);
    assert_eq!(report.affected_series, 0);
    assert_eq!(
        batch_add_tags(&mut conn, &[], &["X".into()])
            .unwrap()
            .matched_volumes,
        0
    );
}

#[test]
fn batch_read_and_hidden_update_rows_and_snapshot() {
    let (_dir, mut conn) = database();
    add_series(&conn, "/lib/A", "A");
    add_volume(&conn, "/lib/A/V1", "/lib/A", "V1", "images");
    add_volume(&conn, "/lib/A/V2", "/lib/A", "V2", "images");
    conn.execute(
        "UPDATE comics SET locator = 'epubcfi(/6/4)' WHERE folder_path = '/lib/A/V1'",
        [],
    )
    .unwrap();

    let updated = batch_set_read(
        &mut conn,
        &["/lib/A/V1".into(), "/lib/A/V2".into(), "/lib/gone".into()],
        true,
    )
    .unwrap();
    assert_eq!(updated, 2);
    let (progress, finished, last_page, last_read, locator): (
        f64,
        i64,
        i64,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT progress, is_finished, last_page_index, last_read_at, locator
             FROM comics WHERE folder_path = '/lib/A/V1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(progress, 1.0);
    assert_eq!(finished, 1);
    assert_eq!(last_page, 2);
    assert!(last_read.is_some());
    assert_eq!(locator.as_deref(), Some("epubcfi(/6/4)"));

    let updated = batch_set_read(&mut conn, &["/lib/A/V1".into()], false).unwrap();
    assert_eq!(updated, 1);
    let (progress, finished, last_page, last_read, locator): (
        f64,
        i64,
        i64,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT progress, is_finished, last_page_index, last_read_at, locator
             FROM comics WHERE folder_path = '/lib/A/V1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(progress, 0.0);
    assert_eq!(finished, 0);
    assert_eq!(last_page, 0);
    assert_eq!(last_read, None);
    assert_eq!(locator, None);

    assert_eq!(
        batch_set_hidden(&mut conn, &["/lib/A/V1".into(), "/lib/gone".into()], true).unwrap(),
        1
    );
    let snapshot = get_snapshot(&conn).unwrap();
    let volumes: Vec<(String, bool)> = snapshot
        .series
        .iter()
        .flat_map(|series| series.volumes.iter())
        .map(|volume| (volume.folder_path.clone(), volume.hidden_at.is_some()))
        .collect();
    assert!(volumes.contains(&("/lib/A/V1".to_string(), true)));
    assert!(volumes.contains(&("/lib/A/V2".to_string(), false)));
    // 隐藏不改阅读状态
    assert_eq!(snapshot.series[0].volumes[0].progress, 0.0);

    assert_eq!(
        batch_set_hidden(&mut conn, &["/lib/A/V1".into()], false).unwrap(),
        1
    );
    let snapshot = get_snapshot(&conn).unwrap();
    assert!(
        snapshot
            .series
            .iter()
            .flat_map(|series| series.volumes.iter())
            .all(|volume| volume.hidden_at.is_none())
    );
    assert_eq!(batch_set_hidden(&mut conn, &[], true).unwrap(), 0);
}
