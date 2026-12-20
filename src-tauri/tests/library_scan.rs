//! 书库全量扫描、增量重扫、事务性 `apply_scan` 与监控目录管理集成测试。

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use itsuka_comic_lib::library::{
    add_watched_folder, apply_scan, get_snapshot, has_cover, has_page, open_library,
    remove_watched_folder,
};
use itsuka_comic_lib::scanner::{
    ScannedComic, encode_uri_component, epub_cover_ref, epub_page_ref, pdf_page_ref, rescan_dirs,
    scan_watched_root,
};
use rusqlite::{Connection, params};
use serde_json::Value;
use tempfile::TempDir;

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn fixture_scan_root() -> PathBuf {
    workspace_root().join("tests/fixtures/scan")
}

fn open_temp_library(dir: &Path) -> Connection {
    open_library(&common::library_path(dir), &common::legacy_json_path(dir))
        .expect("open fresh library")
}

fn write_file(path: &Path, content: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(path, content).expect("write test file");
}

fn make_comic_dir(parent: &Path, name: &str, files: &[&str]) -> PathBuf {
    let dir = parent.join(name);
    fs::create_dir_all(&dir).expect("create comic dir");
    for file in files {
        write_file(&dir.join(file), b"x");
    }
    dir
}

fn path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn normalize_ref(value: &str, root: &str, encoded_root: &str) -> String {
    value
        .replace(root, "<fixture>")
        .replace(encoded_root, "<fixture>")
}

fn normalize_comics(comics: &[ScannedComic], fixture_root: &Path) -> Value {
    let root = path_str(fixture_root);
    let encoded_root = encode_uri_component(&root);
    let mut items: Vec<Value> = comics
        .iter()
        .map(|comic| {
            let mut value = serde_json::to_value(comic).expect("serialize ScannedComic");
            let obj = value.as_object_mut().expect("object");
            for key in ["folderPath", "seriesPath"] {
                if let Some(s) = obj.get(key).and_then(Value::as_str) {
                    obj.insert(
                        key.to_string(),
                        Value::String(normalize_ref(s, &root, &encoded_root)),
                    );
                }
            }
            if let Some(s) = obj.get("coverPath").and_then(Value::as_str) {
                obj.insert(
                    "coverPath".to_string(),
                    Value::String(normalize_ref(s, &root, &encoded_root)),
                );
            }
            if let Some(arr) = obj.get_mut("imagePaths").and_then(Value::as_array_mut) {
                for entry in arr.iter_mut() {
                    if let Some(s) = entry.as_str() {
                        *entry = Value::String(normalize_ref(s, &root, &encoded_root));
                    }
                }
            }
            value
        })
        .collect();

    items.sort_by(|a, b| {
        let left = a["folderPath"].as_str().unwrap_or("");
        let right = b["folderPath"].as_str().unwrap_or("");
        left.encode_utf16().cmp(right.encode_utf16())
    });
    Value::Array(items)
}

#[test]
fn full_scan_populates_series_and_volumes() {
    let db_dir = TempDir::new().unwrap();
    let mut conn = open_temp_library(db_dir.path());
    let fixture = fixture_scan_root();

    add_watched_folder(&conn, &fixture).unwrap();
    let scanned = scan_watched_root(&fixture);
    assert_eq!(scanned.len(), 11);

    apply_scan(&mut conn, &scanned, std::slice::from_ref(&fixture)).unwrap();

    let snapshot = get_snapshot(&conn).unwrap();
    assert_eq!(snapshot.watched_folders, vec![path_str(&fixture)]);
    assert_eq!(snapshot.comics.len(), 11);
    assert_eq!(snapshot.series.len(), 3);

    let series_a_path = path_str(&fixture.join("系列A"));
    let series_b_path = path_str(&fixture.join("系列B"));
    let single_series_path = path_str(&fixture);

    let series_a = snapshot
        .series
        .iter()
        .find(|s| s.meta.series_path == series_a_path)
        .expect("系列A");
    assert_eq!(series_a.volumes.len(), 8);
    assert_eq!(
        series_a
            .volumes
            .iter()
            .map(|v| v.title.as_str())
            .collect::<Vec<_>>(),
        vec![
            "第1卷", "第2卷", "第3卷", "第4卷", "第5卷", "第6卷", "第7卷", "第8卷"
        ]
    );
    // 系列A 自动聚合：最小年份 2019（第5卷），首卷作者 漫画作者A（第1卷）
    assert_eq!(series_a.meta.year, Some(2019));
    assert_eq!(series_a.meta.author, "漫画作者A");
    assert!(!series_a.meta.tags.is_empty());

    // 验证各卷页数与问题标记
    let vol_by_title = |title: &str| {
        series_a
            .volumes
            .iter()
            .find(|v| v.title == title)
            .expect(title)
    };
    assert_eq!(vol_by_title("第1卷").page_count, 2);
    assert_eq!(vol_by_title("第2卷").page_count, 2);
    assert_eq!(vol_by_title("第2卷").kind, "pdf");
    assert_eq!(vol_by_title("第3卷").page_count, 2);
    assert_eq!(vol_by_title("第3卷").epub_mode.as_deref(), Some("images"));
    assert_eq!(vol_by_title("第4卷").page_count, 2);
    assert_eq!(vol_by_title("第4卷").epub_mode.as_deref(), Some("fixed"));
    assert_eq!(vol_by_title("第5卷").page_count, 3);
    assert_eq!(
        vol_by_title("第5卷").epub_mode.as_deref(),
        Some("reflowable")
    );
    assert_eq!(vol_by_title("第6卷").issue.as_deref(), Some("pdf-password"));
    assert_eq!(vol_by_title("第6卷").page_count, 0);
    assert_eq!(vol_by_title("第7卷").issue.as_deref(), Some("epub-drm"));
    assert_eq!(vol_by_title("第7卷").page_count, 0);
    assert_eq!(vol_by_title("第8卷").page_count, 2);

    // 系列B：自然排序第2卷在第10卷前
    let series_b = snapshot
        .series
        .iter()
        .find(|s| s.meta.series_path == series_b_path)
        .expect("系列B");
    assert_eq!(
        series_b
            .volumes
            .iter()
            .map(|v| v.title.as_str())
            .collect::<Vec<_>>(),
        vec!["第2卷", "第10卷"]
    );
    assert_eq!(series_b.volumes[0].page_count, 1);
    assert_eq!(series_b.volumes[1].page_count, 1);

    // 单卷系列：归属监控根
    let single = snapshot
        .series
        .iter()
        .find(|s| s.meta.series_path == single_series_path)
        .expect("单卷系列");
    assert_eq!(single.volumes.len(), 1);
    assert_eq!(single.volumes[0].title, "单卷系列");
    assert_eq!(single.volumes[0].page_count, 2);

    // has_page / has_cover 实时查库
    let img_page = path_str(&fixture.join("系列A/第1卷/001.webp"));
    let pdf_ref = pdf_page_ref(&path_str(&fixture.join("系列A/第2卷.pdf")), 1);
    let epub_cover = vol_by_title("第4卷").cover_path.as_deref().unwrap();
    assert!(has_page(&conn, &img_page));
    assert!(has_cover(&conn, &img_page));
    assert!(has_page(&conn, &pdf_ref));
    assert!(has_cover(&conn, epub_cover));
    assert!(!has_page(&conn, "/nonexistent/page.webp"));
    assert!(!has_cover(&conn, "/nonexistent/cover.webp"));
}

#[test]
fn same_disk_rename_keeps_manual_data() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let old_series = library_root.join("OldSeries");
    let old_vol1 = make_comic_dir(&old_series, "Vol 1", &["1.webp", "2.webp", "3.webp"]);
    let old_vol2 = make_comic_dir(&old_series, "Vol 2", &["1.webp", "2.webp"]);
    let old_pdf = old_series.join("Book.pdf");
    fs::copy(fixture_scan_root().join("系列A/第2卷.pdf"), &old_pdf).unwrap();

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let initial = scan_watched_root(&library_root);
    apply_scan(&mut conn, &initial, std::slice::from_ref(&library_root)).unwrap();

    let old_series_str = path_str(&old_series);
    let old_vol1_str = path_str(&old_vol1);
    let old_vol2_str = path_str(&old_vol2);
    let old_pdf_str = path_str(&old_pdf);

    let (before_series_id, before_folder_id): (String, String) = conn
        .query_row(
            "SELECT series_id, folder_id FROM series WHERE series_path = ?1",
            [&old_series_str],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(!before_series_id.is_empty());
    assert!(before_folder_id.contains(':'));

    // 写入手填系列元数据与标签
    conn.execute(
        "UPDATE series
         SET custom_title = '海境物语', author = '手填作者', year = 1999,
             status = 'completed', tags_manual = 1
         WHERE series_path = ?1",
        [&old_series_str],
    )
    .unwrap();
    conn.execute("INSERT OR IGNORE INTO tags(name) VALUES ('手填标签')", [])
        .unwrap();
    let manual_tag_id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = '手填标签'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    conn.execute(
        "INSERT INTO series_tags(series_path, tag_id, source) VALUES (?1, ?2, 'manual')",
        params![&old_series_str, manual_tag_id],
    )
    .unwrap();

    // 写入卷手填信息、阅读进度、自定义封面、自定义顺序、书签与隐藏页
    let old_custom_cover = path_str(&old_vol1.join("2.webp"));
    let old_hidden_page = path_str(&old_vol1.join("3.webp"));
    conn.execute(
        "UPDATE comics
         SET custom_title = '第一卷', author = '卷作者', cover_path = ?1,
             last_page_index = 1, progress = 0.5,
             last_read_at = '2026-12-01T00:00:00.000Z', sort_order = 2
         WHERE folder_path = ?2",
        params![&old_custom_cover, &old_vol1_str],
    )
    .unwrap();
    conn.execute(
        "UPDATE comics SET sort_order = 0 WHERE folder_path = ?1",
        [&old_vol2_str],
    )
    .unwrap();
    conn.execute(
        "UPDATE comics SET last_page_index = 1, progress = 0.75, sort_order = 1
         WHERE folder_path = ?1",
        [&old_pdf_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, 1, NULL, '关键页', '2026-12-01T00:00:00.000Z')",
        [&old_vol1_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, 1, NULL, NULL, '2026-12-01T00:00:00.000Z')",
        [&old_pdf_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-12-01T01:00:00.000Z')",
        params![&old_vol1_str, &old_hidden_page],
    )
    .unwrap();

    // 同盘重命名系列目录并重扫父目录
    let new_series = library_root.join("RenamedSeries");
    fs::rename(&old_series, &new_series).unwrap();
    let new_vol1 = new_series.join("Vol 1");
    let new_vol2 = new_series.join("Vol 2");
    let new_pdf = new_series.join("Book.pdf");

    let rescanned = scan_watched_root(&library_root);
    apply_scan(&mut conn, &rescanned, std::slice::from_ref(&library_root)).unwrap();

    let new_series_str = path_str(&new_series);
    let new_vol1_str = path_str(&new_vol1);
    let new_pdf_str = path_str(&new_pdf);

    let snapshot = get_snapshot(&conn).unwrap();
    assert_eq!(snapshot.series.len(), 1);
    assert_eq!(snapshot.comics.len(), 3);

    let series = &snapshot.series[0];
    assert_eq!(series.meta.series_path, new_series_str);
    assert_eq!(series.meta.title, "RenamedSeries");
    assert_eq!(series.meta.custom_title.as_deref(), Some("海境物语"));
    assert_eq!(series.meta.author, "手填作者");
    assert_eq!(series.meta.year, Some(1999));
    assert_eq!(series.meta.status.as_deref(), Some("completed"));
    assert_eq!(series.meta.tags, vec!["手填标签"]);

    // 自定义卷顺序保留：Vol 2 -> Book -> Vol 1
    assert_eq!(
        series
            .volumes
            .iter()
            .map(|v| v.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Vol 2", "Book", "Vol 1"]
    );

    // series_id 保持不变且旧系列行已迁移
    let after_series_id: String = conn
        .query_row(
            "SELECT series_id FROM series WHERE series_path = ?1",
            [&new_series_str],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(after_series_id, before_series_id);
    let old_series_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM series WHERE series_path = ?1",
            [&old_series_str],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(old_series_count, 0);

    // 卷手动字段、进度、自定义封面保留
    let vol1 = series
        .volumes
        .iter()
        .find(|v| v.folder_path == new_vol1_str)
        .expect("new Vol 1");
    assert_eq!(vol1.custom_title.as_deref(), Some("第一卷"));
    assert_eq!(vol1.author, "卷作者");
    assert_eq!(vol1.last_page_index, 1);
    assert!((vol1.progress - 0.5).abs() < f64::EPSILON);
    assert_eq!(
        vol1.last_read_at.as_deref(),
        Some("2026-12-01T00:00:00.000Z")
    );
    assert!(!vol1.is_missing);
    let new_custom_cover = path_str(&new_vol1.join("2.webp"));
    assert_eq!(vol1.cover_path.as_deref(), Some(new_custom_cover.as_str()));

    // 书签迁移到新路径
    let vol1_bookmarks: Vec<(i64, Option<String>)> = {
        let mut stmt = conn
            .prepare("SELECT page_index, label FROM bookmarks WHERE volume_path = ?1")
            .unwrap();
        stmt.query_map([&new_vol1_str], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(vol1_bookmarks, vec![(1, Some("关键页".to_string()))]);

    let pdf_bookmarks: Vec<i64> = {
        let mut stmt = conn
            .prepare("SELECT page_index FROM bookmarks WHERE volume_path = ?1")
            .unwrap();
        stmt.query_map([&new_pdf_str], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(pdf_bookmarks, vec![1]);

    // 隐藏页跟随迁移并重写 page_ref
    let new_hidden_page = path_str(&new_vol1.join("3.webp"));
    let hidden_rows: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare("SELECT page_ref, hidden_at FROM hidden_pages WHERE volume_path = ?1")
            .unwrap();
        stmt.query_map([&new_vol1_str], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(
        hidden_rows,
        vec![(new_hidden_page, "2026-12-01T01:00:00.000Z".to_string())]
    );

    // has_page / has_cover 已切换到新路径且旧路径失效
    assert!(has_page(&conn, &path_str(&new_vol1.join("1.webp"))));
    assert!(has_cover(&conn, &new_custom_cover));
    assert!(has_page(&conn, &pdf_page_ref(&new_pdf_str, 0)));
    assert!(has_page(&conn, &path_str(&new_vol2.join("1.webp"))));
    assert!(!has_page(&conn, &path_str(&old_vol1.join("1.webp"))));
    assert!(!has_cover(&conn, &old_custom_cover));
    assert!(!has_page(&conn, &pdf_page_ref(&old_pdf_str, 0)));
}

#[test]
fn rescan_keeps_manual_metadata() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    let vol1 = make_comic_dir(&series, "Vol 1", &["1.webp"]);
    write_file(
        &vol1.join("ComicInfo.xml"),
        br#"<ComicInfo><Year>2020</Year><Writer>Auto A</Writer><Genre>Fantasy</Genre></ComicInfo>"#,
    );

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let initial = scan_watched_root(&library_root);
    apply_scan(&mut conn, &initial, std::slice::from_ref(&library_root)).unwrap();

    let series_str = path_str(&series);
    let vol1_str = path_str(&vol1);

    let before = get_snapshot(&conn).unwrap();
    assert_eq!(before.series[0].meta.year, Some(2020));
    assert_eq!(before.series[0].meta.author, "Auto A");
    assert_eq!(before.series[0].meta.tags, vec!["Fantasy"]);

    // 写入手填元数据（系列 + 卷）
    conn.execute(
        "UPDATE series
         SET custom_title = '手填标题', author = '手填作者', year = 1995,
             status = 'ongoing', tags_manual = 1
         WHERE series_path = ?1",
        [&series_str],
    )
    .unwrap();
    conn.execute("INSERT OR IGNORE INTO tags(name) VALUES ('手填标签')", [])
        .unwrap();
    let manual_tag_id: i64 = conn
        .query_row(
            "SELECT id FROM tags WHERE name = '手填标签'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    conn.execute(
        "INSERT INTO series_tags(series_path, tag_id, source) VALUES (?1, ?2, 'manual')",
        params![&series_str, manual_tag_id],
    )
    .unwrap();
    conn.execute(
        "UPDATE comics SET custom_title = '手填卷名', author = '手填卷作者' WHERE folder_path = ?1",
        [&vol1_str],
    )
    .unwrap();

    // 修改盘上的 ComicInfo.xml，产出不同的自动元数据
    write_file(
        &vol1.join("ComicInfo.xml"),
        br#"<ComicInfo><Year>2024</Year><Writer>Auto B</Writer><Genre>SciFi, Drama</Genre></ComicInfo>"#,
    );

    let rescanned = rescan_dirs(&[vol1.join("1.webp")], std::slice::from_ref(&library_root));
    apply_scan(&mut conn, &rescanned, std::slice::from_ref(&vol1)).unwrap();

    // 手填值完全保留
    let snapshot = get_snapshot(&conn).unwrap();
    let s = &snapshot.series[0];
    assert_eq!(s.meta.custom_title.as_deref(), Some("手填标题"));
    assert_eq!(s.meta.author, "手填作者");
    assert_eq!(s.meta.year, Some(1995));
    assert_eq!(s.meta.status.as_deref(), Some("ongoing"));
    assert_eq!(s.meta.tags, vec!["手填标签"]);
    assert_eq!(s.volumes[0].custom_title.as_deref(), Some("手填卷名"));
    assert_eq!(s.volumes[0].author, "手填卷作者");

    // 自动列已按新扫描结果刷新（卷的 author_auto 是 Auto B，系列 author_auto 优先采用卷手填作者）
    let (vol_year_auto, vol_author_auto): (Option<i64>, String) = conn
        .query_row(
            "SELECT year_auto, author_auto FROM comics WHERE folder_path = ?1",
            [&vol1_str],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(vol_year_auto, Some(2024));
    assert_eq!(vol_author_auto, "Auto B");

    let (series_year_auto, series_author_auto): (Option<i64>, String) = conn
        .query_row(
            "SELECT year_auto, author_auto FROM series WHERE series_path = ?1",
            [&series_str],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(series_year_auto, Some(2024));
    assert_eq!(series_author_auto, "手填卷作者");

    let auto_tags: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT t.name
                 FROM series_tags st
                 JOIN tags t ON t.id = st.tag_id
                 WHERE st.series_path = ?1 AND st.source = 'auto'
                 ORDER BY t.name COLLATE NOCASE",
            )
            .unwrap();
        stmt.query_map([&series_str], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(auto_tags, vec!["Drama", "SciFi"]);
}

#[test]
fn remove_folder_respects_other_roots() {
    let root = TempDir::new().unwrap();
    let outer = root.path().join("library");
    let series_a = outer.join("SeriesA");
    let series_b = outer.join("SeriesB");
    let vol_a = make_comic_dir(&series_a, "Vol 1", &["1.webp"]);
    let vol_b = make_comic_dir(&series_b, "Vol 1", &["1.webp"]);

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &outer).unwrap();
    add_watched_folder(&conn, &series_a).unwrap();

    let scanned = scan_watched_root(&outer);
    apply_scan(&mut conn, &scanned, std::slice::from_ref(&outer)).unwrap();
    assert_eq!(get_snapshot(&conn).unwrap().comics.len(), 2);

    // 移除外层根：SeriesA 仍被 series_a 根覆盖，必须保留；SeriesB 应被清理
    let removed = remove_watched_folder(&mut conn, &outer).unwrap();
    assert_eq!(removed, 1);

    let snapshot = get_snapshot(&conn).unwrap();
    assert_eq!(snapshot.watched_folders, vec![path_str(&series_a)]);
    assert_eq!(snapshot.comics.len(), 1);
    assert_eq!(snapshot.comics[0].folder_path, path_str(&vol_a));
    assert_eq!(snapshot.series.len(), 1);
    assert_eq!(snapshot.series[0].meta.series_path, path_str(&series_a));

    // SeriesB 的系列行也已删除
    let series_b_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM series WHERE series_path = ?1",
            [path_str(&series_b)],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(series_b_rows, 0);

    // has_page / has_cover 反映删除结果
    assert!(has_page(&conn, &path_str(&vol_a.join("1.webp"))));
    assert!(!has_page(&conn, &path_str(&vol_b.join("1.webp"))));

    // 反向重叠：同时监控 outer 和 series_a，移除内层 series_a 时所有卷仍受 outer 覆盖
    add_watched_folder(&conn, &outer).unwrap();
    let removed_inner = remove_watched_folder(&mut conn, &series_a).unwrap();
    assert_eq!(removed_inner, 0);
    assert_eq!(get_snapshot(&conn).unwrap().comics.len(), 1);
}

#[test]
fn missing_volume_is_marked_not_deleted() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    let vol1 = make_comic_dir(&series, "Vol 1", &["1.webp", "2.webp"]);
    let vol2 = make_comic_dir(&series, "Vol 2", &["1.webp"]);

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let initial = scan_watched_root(&library_root);
    apply_scan(&mut conn, &initial, std::slice::from_ref(&library_root)).unwrap();

    let series_str = path_str(&series);
    let vol1_str = path_str(&vol1);
    let vol2_str = path_str(&vol2);
    let custom_cover = path_str(&vol1.join("2.webp"));

    conn.execute(
        "UPDATE series SET custom_title = '保留系列', tags_manual = 1 WHERE series_path = ?1",
        [&series_str],
    )
    .unwrap();
    conn.execute(
        "UPDATE comics
         SET custom_title = '珍藏卷', author = '作者甲', cover_path = ?1,
             last_page_index = 1, progress = 0.8, is_finished = 1
         WHERE folder_path = ?2",
        params![&custom_cover, &vol1_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, 1, NULL, NULL, '2026-12-01T00:00:00.000Z')",
        [&vol1_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-12-01T00:00:00.000Z')",
        params![&vol1_str, &custom_cover],
    )
    .unwrap();

    // 删除 Vol 1 下的全部图片并重扫
    fs::remove_file(vol1.join("1.webp")).unwrap();
    fs::remove_file(vol1.join("2.webp")).unwrap();
    let rescanned = scan_watched_root(&library_root);
    apply_scan(&mut conn, &rescanned, std::slice::from_ref(&library_root)).unwrap();

    let snapshot = get_snapshot(&conn).unwrap();
    assert_eq!(snapshot.comics.len(), 2);
    let v1 = snapshot
        .comics
        .iter()
        .find(|c| c.folder_path == vol1_str)
        .expect("Vol 1 should remain");
    let v2 = snapshot
        .comics
        .iter()
        .find(|c| c.folder_path == vol2_str)
        .expect("Vol 2 should remain");

    assert!(v1.is_missing);
    assert!(!v2.is_missing);
    assert_eq!(v1.custom_title.as_deref(), Some("珍藏卷"));
    assert_eq!(v1.author, "作者甲");
    // Plan 3: snapshot 折算隐藏页可见值。
    assert_eq!(v1.last_page_index, 0);
    assert!((v1.progress - 0.8).abs() < f64::EPSILON);
    assert!(v1.is_finished);
    // 自定义封面页被隐藏时，快照回退到第一张可见页。
    assert_eq!(
        v1.cover_path.as_deref(),
        Some(path_str(&vol1.join("1.webp")).as_str())
    );

    // 书签、隐藏页与系列元数据完好
    let bookmark_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM bookmarks WHERE volume_path = ?1",
            [&vol1_str],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bookmark_count, 1);
    let hidden_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = ?1",
            [&vol1_str],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(hidden_count, 1);
    assert_eq!(
        snapshot.series[0].meta.custom_title.as_deref(),
        Some("保留系列")
    );

    // 恢复文件后重扫应清除 is_missing
    write_file(&vol1.join("1.webp"), b"x");
    write_file(&vol1.join("2.webp"), b"x");
    let recovered = scan_watched_root(&library_root);
    apply_scan(&mut conn, &recovered, std::slice::from_ref(&library_root)).unwrap();
    let v1_after = get_snapshot(&conn)
        .unwrap()
        .comics
        .into_iter()
        .find(|c| c.folder_path == vol1_str)
        .unwrap();
    assert!(!v1_after.is_missing);
    assert_eq!(v1_after.custom_title.as_deref(), Some("珍藏卷"));
}

#[test]
fn add_watch_folder_is_idempotent() {
    let root = TempDir::new().unwrap();
    let conn = open_temp_library(root.path());
    let first = root.path().join("first");
    let second = root.path().join("second");

    add_watched_folder(&conn, &first).unwrap();
    add_watched_folder(&conn, &first).unwrap();
    add_watched_folder(&conn, &second).unwrap();
    add_watched_folder(&conn, &first).unwrap();

    let snapshot = get_snapshot(&conn).unwrap();
    assert_eq!(
        snapshot.watched_folders,
        vec![path_str(&first), path_str(&second)]
    );
}

#[test]
fn scanner_matches_electron_golden() {
    let fixture = fixture_scan_root();
    let golden_dir = workspace_root().join("tests/golden");

    let full_actual = normalize_comics(&scan_watched_root(&fixture), &fixture);
    let full_expected: Value = serde_json::from_str(
        &fs::read_to_string(golden_dir.join("scanner-full.json")).expect("read scanner-full.json"),
    )
    .expect("parse scanner-full.json");
    assert_eq!(full_actual, full_expected);

    let rescan_targets = vec![
        fixture.join("系列A/第1卷/001.webp"),
        fixture.join("系列A/第2卷.pdf"),
        fixture.join("单卷系列/001.webp"),
        fixture.join("系列B/不存在/001.webp"),
    ];
    let rescan_actual = normalize_comics(
        &rescan_dirs(&rescan_targets, std::slice::from_ref(&fixture)),
        &fixture,
    );
    let rescan_expected: Value = serde_json::from_str(
        &fs::read_to_string(golden_dir.join("scanner-rescan.json"))
            .expect("read scanner-rescan.json"),
    )
    .expect("parse scanner-rescan.json");
    assert_eq!(rescan_actual, rescan_expected);
}

#[test]
fn unopenable_document_rescan_preserves_existing_data_and_recovers() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    fs::create_dir_all(&series).unwrap();

    let pdf_fixture = fs::read(fixture_scan_root().join("系列A/第2卷.pdf")).unwrap();
    let epub_fixture = fs::read(fixture_scan_root().join("系列A/第3卷.epub")).unwrap();
    let pdf_path = series.join("Vol1.pdf");
    let epub_path = series.join("Vol2.epub");
    fs::write(&pdf_path, &pdf_fixture).unwrap();
    fs::write(&epub_path, &epub_fixture).unwrap();

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let initial = scan_watched_root(&library_root);
    apply_scan(&mut conn, &initial, std::slice::from_ref(&library_root)).unwrap();

    let pdf_str = path_str(&pdf_path);
    let epub_str = path_str(&epub_path);
    let pdf_page0 = pdf_page_ref(&pdf_str, 0);
    let pdf_page1 = pdf_page_ref(&pdf_str, 1);
    let epub_page0 = epub_page_ref(&epub_str, 0);
    let epub_page1 = epub_page_ref(&epub_str, 1);
    let epub_cover = epub_cover_ref(&epub_str);

    // 写入自定义封面、阅读进度、完结状态、书签与隐藏页
    conn.execute(
        "UPDATE comics
         SET cover_path = ?1, last_page_index = 1, progress = 0.5,
             is_finished = 0, last_read_at = '2026-12-01T00:00:00.000Z'
         WHERE folder_path = ?2",
        params![&pdf_page1, &pdf_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, 1, NULL, 'PDF书签', '2026-12-01T00:00:00.000Z')",
        [&pdf_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-12-01T01:00:00.000Z')",
        params![&pdf_str, &pdf_page0],
    )
    .unwrap();

    conn.execute(
        "UPDATE comics
         SET last_page_index = 1, progress = 1.0,
             is_finished = 1, last_read_at = '2026-12-02T00:00:00.000Z'
         WHERE folder_path = ?1",
        [&epub_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
         VALUES (?1, 0, NULL, 'EPUB书签', '2026-12-02T00:00:00.000Z')",
        [&epub_str],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO hidden_pages(volume_path, page_ref, hidden_at)
         VALUES (?1, ?2, '2026-12-02T01:00:00.000Z')",
        params![&epub_str, &epub_page1],
    )
    .unwrap();

    // 临时让两份文档变得不可解析，并同时放入一份首次出现即损坏的文档
    let first_time_broken = series.join("Vol3.pdf");
    fs::write(&pdf_path, b"temporarily unreadable pdf").unwrap();
    fs::write(&epub_path, b"temporarily unreadable epub").unwrap();
    fs::write(&first_time_broken, b"broken from day one").unwrap();

    let broken_scan = scan_watched_root(&library_root);
    apply_scan(&mut conn, &broken_scan, std::slice::from_ref(&library_root)).unwrap();

    let snap_broken = get_snapshot(&conn).unwrap();
    let pdf_vol = snap_broken
        .comics
        .iter()
        .find(|c| c.folder_path == pdf_str)
        .expect("PDF volume preserved");
    assert_eq!(pdf_vol.issue.as_deref(), Some("pdf-invalid"));
    assert!(!pdf_vol.is_missing);
    // Plan 3: snapshot 折算隐藏页可见值（该卷有 1 个隐藏页）。
    assert_eq!(pdf_vol.page_count, 1);
    assert_eq!(pdf_vol.cover_path.as_deref(), Some(pdf_page1.as_str()));
    assert_eq!(pdf_vol.last_page_index, 0);
    assert!((pdf_vol.progress - 0.5).abs() < f64::EPSILON);
    assert!(!pdf_vol.is_finished);
    assert_eq!(
        pdf_vol.last_read_at.as_deref(),
        Some("2026-12-01T00:00:00.000Z")
    );
    assert!(has_page(&conn, &pdf_page0));
    assert!(has_page(&conn, &pdf_page1));

    let epub_vol = snap_broken
        .comics
        .iter()
        .find(|c| c.folder_path == epub_str)
        .expect("EPUB volume preserved");
    assert_eq!(epub_vol.issue.as_deref(), Some("epub-invalid"));
    assert!(!epub_vol.is_missing);
    // Plan 3: snapshot 折算隐藏页可见值（该卷有 1 个隐藏页）。
    assert_eq!(epub_vol.page_count, 1);
    assert_eq!(epub_vol.epub_mode.as_deref(), Some("images"));
    assert_eq!(epub_vol.cover_path.as_deref(), Some(epub_cover.as_str()));
    assert_eq!(epub_vol.last_page_index, 0);
    assert!((epub_vol.progress - 1.0).abs() < f64::EPSILON);
    assert!(epub_vol.is_finished);
    assert_eq!(
        epub_vol.last_read_at.as_deref(),
        Some("2026-12-02T00:00:00.000Z")
    );
    assert!(has_page(&conn, &epub_page0));
    assert!(has_page(&conn, &epub_page1));

    // 隐藏页、书签与已有自动元数据均未丢失
    for volume_path in [&pdf_str, &epub_str] {
        let hidden_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = ?1",
                [volume_path],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hidden_count, 1, "hidden page must not be pruned");
        let bookmark_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bookmarks WHERE volume_path = ?1",
                [volume_path],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bookmark_count, 1, "bookmarks must survive");
    }
    assert_eq!(snap_broken.series[0].meta.year, Some(2020));
    assert_eq!(snap_broken.series[0].meta.author, "PDF信息作者");

    // 首次出现就无法打开的文档仍按 page_count = 0 插入
    let broken_new = snap_broken
        .comics
        .iter()
        .find(|c| c.folder_path == path_str(&first_time_broken))
        .expect("first-time broken pdf inserted");
    assert_eq!(broken_new.page_count, 0);
    assert_eq!(broken_new.cover_path, None);
    assert_eq!(broken_new.issue.as_deref(), Some("pdf-invalid"));

    // 恢复文件后重扫：issue 清除，原有页/封面/隐藏页/进度/书签保持完整
    fs::write(&pdf_path, &pdf_fixture).unwrap();
    fs::write(&epub_path, &epub_fixture).unwrap();
    let restored_scan = scan_watched_root(&library_root);
    apply_scan(
        &mut conn,
        &restored_scan,
        std::slice::from_ref(&library_root),
    )
    .unwrap();

    let snap_restored = get_snapshot(&conn).unwrap();
    let pdf_after = snap_restored
        .comics
        .iter()
        .find(|c| c.folder_path == pdf_str)
        .unwrap();
    assert_eq!(pdf_after.issue, None);
    // 隐藏页在恢复后仍然隐藏；快照按可见值折算。
    assert_eq!(pdf_after.page_count, 1);
    assert_eq!(pdf_after.cover_path.as_deref(), Some(pdf_page1.as_str()));
    assert_eq!(pdf_after.last_page_index, 0);
    assert!((pdf_after.progress - 0.5).abs() < f64::EPSILON);
    assert_eq!(
        pdf_after.last_read_at.as_deref(),
        Some("2026-12-01T00:00:00.000Z")
    );

    let epub_after = snap_restored
        .comics
        .iter()
        .find(|c| c.folder_path == epub_str)
        .unwrap();
    assert_eq!(epub_after.issue, None);
    // 隐藏页仍隐藏；快照按可见值折算。
    assert_eq!(epub_after.page_count, 1);
    assert_eq!(epub_after.epub_mode.as_deref(), Some("images"));
    assert_eq!(epub_after.cover_path.as_deref(), Some(epub_cover.as_str()));
    assert_eq!(epub_after.last_page_index, 0);
    assert!((epub_after.progress - 1.0).abs() < f64::EPSILON);
    assert!(epub_after.is_finished);

    for volume_path in [&pdf_str, &epub_str] {
        let hidden_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM hidden_pages WHERE volume_path = ?1",
                [volume_path],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hidden_count, 1);
        let bookmark_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bookmarks WHERE volume_path = ?1",
                [volume_path],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bookmark_count, 1);
    }
}

#[test]
fn comic_info_volume_fields_round_trip_and_clear() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    let folder = make_comic_dir(&series, "Vol 1", &["001.webp"]);
    write_file(
        &folder.join("ComicInfo.xml"),
        r#"<ComicInfo>
          <Title>卷第1.5</Title>
          <Series>Series</Series>
          <Number>1.5</Number>
          <Count>4</Count>
          <Volume>2</Volume>
        </ComicInfo>"#
            .as_bytes(),
    );

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let first = scan_watched_root(&library_root);
    apply_scan(&mut conn, &first, std::slice::from_ref(&library_root)).unwrap();

    let snapshot = get_snapshot(&conn).unwrap();
    let volume = &snapshot.comics[0];
    assert_eq!(volume.comic_title.as_deref(), Some("卷第1.5"));
    assert_eq!(volume.comic_series.as_deref(), Some("Series"));
    assert_eq!(volume.number.as_deref(), Some("1.5"));
    assert_eq!(volume.count.as_deref(), Some("4"));
    assert_eq!(volume.volume.as_deref(), Some("2"));
    assert_eq!(snapshot.series[0].volumes[0].number.as_deref(), Some("1.5"));

    // 文件删除后重扫必须把 5 列全部置空
    fs::remove_file(folder.join("ComicInfo.xml")).unwrap();
    let second = scan_watched_root(&library_root);
    apply_scan(&mut conn, &second, std::slice::from_ref(&library_root)).unwrap();
    let snapshot = get_snapshot(&conn).unwrap();
    let volume = &snapshot.comics[0];
    assert!(volume.comic_title.is_none());
    assert!(volume.comic_series.is_none());
    assert!(volume.number.is_none());
    assert!(volume.count.is_none());
    assert!(volume.volume.is_none());
}

#[test]
fn pdf_and_epub_never_store_comic_info_volume_fields() {
    let root = TempDir::new().unwrap();
    let fixture = fixture_scan_root();
    let library_root = root.path().join("library");
    fs::create_dir_all(library_root.join("Series")).unwrap();
    fs::copy(
        fixture.join("系列A/第2卷.pdf"),
        library_root.join("Series/a.pdf"),
    )
    .unwrap();

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let scanned = scan_watched_root(&library_root);
    apply_scan(&mut conn, &scanned, std::slice::from_ref(&library_root)).unwrap();

    let snapshot = get_snapshot(&conn).unwrap();
    let volume = snapshot
        .comics
        .iter()
        .find(|comic| comic.kind == "pdf")
        .unwrap();
    assert!(volume.comic_title.is_none());
    assert!(volume.comic_series.is_none());
    assert!(volume.number.is_none());
    assert!(volume.count.is_none());
    assert!(volume.volume.is_none());
}

#[test]
fn new_volumes_sort_by_comic_info_number_and_keep_existing_order() {
    let root = TempDir::new().unwrap();
    let library_root = root.path().join("library");
    let series = library_root.join("Series");
    let empty = make_comic_dir(&series, "Empty", &["001.webp"]);
    fs::write(
        empty.join("ComicInfo.xml"),
        "<ComicInfo><Title>无卷号</Title></ComicInfo>",
    )
    .unwrap();
    for (name, tag, value) in [
        ("Ten", "Number", "10"),
        ("Two", "Number", "2"),
        ("Half", "Number", "1.5"),
        ("One", "Number", "1"),
        ("Extra", "Number", "Extra"),
        ("Special", "Number", "番外"),
    ] {
        let dir = make_comic_dir(&series, name, &["001.webp"]);
        fs::write(
            dir.join("ComicInfo.xml"),
            format!("<ComicInfo><{tag}>{value}</{tag}></ComicInfo>"),
        )
        .unwrap();
    }

    let mut conn = open_temp_library(root.path());
    add_watched_folder(&conn, &library_root).unwrap();
    let scanned = scan_watched_root(&library_root);
    apply_scan(&mut conn, &scanned, std::slice::from_ref(&library_root)).unwrap();
    let snapshot = get_snapshot(&conn).unwrap();
    let titles: Vec<&str> = snapshot.series[0]
        .volumes
        .iter()
        .map(|volume| volume.title.as_str())
        .collect();
    assert_eq!(
        titles,
        ["One", "Half", "Two", "Ten", "Extra", "Special", "Empty"]
    );

    // 手动改序后再刷新已有卷：不得重排
    let ordered: Vec<String> = snapshot.series[0]
        .volumes
        .iter()
        .map(|volume| volume.folder_path.clone())
        .collect();
    let mut manual = ordered.clone();
    manual.reverse();
    itsuka_comic_lib::library::metadata::reorder_volumes(
        &mut conn,
        &snapshot.series[0].meta.series_path,
        &manual,
    )
    .unwrap();
    let scanned = scan_watched_root(&library_root);
    apply_scan(&mut conn, &scanned, std::slice::from_ref(&library_root)).unwrap();
    let after = get_snapshot(&conn).unwrap();
    assert_eq!(
        after.series[0]
            .volumes
            .iter()
            .map(|volume| volume.folder_path.as_str())
            .collect::<Vec<_>>(),
        manual.iter().map(String::as_str).collect::<Vec<_>>()
    );
}
