//! `open_library` / `init_schema`:v11 建库、v7→v8→v9→v10→v11、损坏文件隔离、新版本拒开、pragma。

mod common;

use itsuka_comic_lib::library::{LibraryError, SCHEMA_VERSION, open_library};
use rusqlite::{Connection, params};
use std::fs;
use std::path::Path;
use tempfile::TempDir;

fn open(root: &Path) -> Connection {
    open_library(&common::library_path(root), &common::legacy_json_path(root))
        .expect("open the library")
}

fn pragma_string(conn: &Connection, name: &str) -> String {
    conn.pragma_query_value(None, name, |row| row.get(0))
        .unwrap()
}

fn pragma_int(conn: &Connection, name: &str) -> i64 {
    conn.pragma_query_value(None, name, |row| row.get(0))
        .unwrap()
}

/// 查询的第一列,按字符串读出。
fn first_column(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> Vec<String> {
    conn.prepare(sql)
        .unwrap()
        .query_map(params, |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<String>, _>>()
        .unwrap()
}

/// 用户自建的表和索引;`sqlite_*` 是 SQLite 自己的内部对象。
fn schema_names(conn: &Connection, kind: &str) -> Vec<String> {
    first_column(
        conn,
        "SELECT name FROM sqlite_master
         WHERE type = ?1 AND name NOT LIKE 'sqlite_%'
         ORDER BY name",
        [kind],
    )
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    schema_names(conn, "table").iter().any(|name| name == table)
}

fn entries(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn fresh_database_creates_v11_schema() {
    let root = TempDir::new().unwrap();
    // 父目录还不存在:open_library 负责建出来
    let data_dir = root.path().join("data");

    assert_eq!(SCHEMA_VERSION, 11);
    let conn = open(&data_dir);

    assert!(common::library_path(&data_dir).is_file());
    assert_eq!(pragma_int(&conn, "user_version"), 11);
    assert!(table_exists(&conn, "settings"));
    assert!(table_exists(&conn, "reading_sessions"));
    assert!(table_exists(&conn, "epub_annotations"));
    assert!(table_exists(&conn, "tag_meta"));
    assert!(table_exists(&conn, "watched_folders"));
    assert_eq!(
        schema_names(&conn, "table"),
        [
            "bookmarks",
            "comic_pages",
            "comic_tags",
            "comics",
            "epub_annotations",
            "hidden_pages",
            "reading_sessions",
            "series",
            "series_tags",
            "settings",
            "tag_meta",
            "tags",
            "watched_folders",
        ]
    );
    assert_eq!(
        schema_names(&conn, "index"),
        [
            "idx_bookmarks_locator",
            "idx_bookmarks_page",
            "idx_bookmarks_volume",
            "idx_comic_pages_path",
            "idx_comic_tags_tag",
            "idx_comics_series",
            "idx_epub_annotations_volume",
            "idx_hidden_pages_page",
            "idx_reading_sessions_started",
            "idx_series_folder",
            "idx_series_identity",
            "idx_series_tags_tag",
        ]
    );
}

#[test]
fn v7_database_gains_settings_and_keeps_data() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let v7 = common::build_v7_database(&path);
        assert!(!table_exists(&v7, "settings"));
        v7.execute(
            "INSERT INTO series (series_path, title) VALUES (?1, ?2)",
            params!["/lib/系列A", "系列A"],
        )
        .unwrap();
        v7.execute(
            "INSERT INTO comics (folder_path, series_path, title, added_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                "/lib/系列A/第1卷",
                "/lib/系列A",
                "第1卷",
                "2026-12-06T00:00:00.000Z"
            ],
        )
        .unwrap();
        assert_eq!(pragma_int(&v7, "user_version"), 7);
    }

    let conn = open(root.path());

    assert!(table_exists(&conn, "settings"));
    assert!(table_exists(&conn, "reading_sessions"));
    assert!(table_exists(&conn, "epub_annotations"));
    assert_eq!(pragma_int(&conn, "user_version"), 11);
    let comic = conn
        .query_row(
            "SELECT series_path, title FROM comics WHERE folder_path = ?1",
            ["/lib/系列A/第1卷"],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .unwrap();
    assert_eq!(comic, ("/lib/系列A".to_owned(), "第1卷".to_owned()));
    let titles = first_column(
        &conn,
        "SELECT title FROM series WHERE series_path = ?1",
        ["/lib/系列A"],
    );
    assert_eq!(titles, ["系列A"]);

    // 已是 v11 的库再打开一次是空操作
    drop(conn);
    let conn = open(root.path());
    assert_eq!(pragma_int(&conn, "user_version"), 11);
    let folder_paths = first_column(&conn, "SELECT folder_path FROM comics", []);
    assert_eq!(folder_paths, ["/lib/系列A/第1卷"]);
}

#[test]
fn v8_database_gains_reading_sessions_and_keeps_data() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let v8 = common::build_v8_database(&path);
        assert!(table_exists(&v8, "settings"));
        assert!(!table_exists(&v8, "reading_sessions"));
        v8.execute(
            "INSERT INTO settings (key, value) VALUES ('itsuka.library-view', 'flat')",
            [],
        )
        .unwrap();
        v8.execute(
            "INSERT INTO series (series_path, title) VALUES (?1, ?2)",
            params!["/lib/系列A", "系列A"],
        )
        .unwrap();
        v8.execute(
            "INSERT INTO comics (folder_path, series_path, title, added_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                "/lib/系列A/第1卷",
                "/lib/系列A",
                "第1卷",
                "2026-12-06T00:00:00.000Z"
            ],
        )
        .unwrap();
        assert_eq!(pragma_int(&v8, "user_version"), 8);
    }

    let conn = open(root.path());

    assert!(table_exists(&conn, "reading_sessions"));
    assert!(table_exists(&conn, "epub_annotations"));
    assert_eq!(pragma_int(&conn, "user_version"), 11);
    let view = first_column(
        &conn,
        "SELECT value FROM settings WHERE key = 'itsuka.library-view'",
        [],
    );
    assert_eq!(view, ["flat"]);
    let comics: i64 = conn
        .query_row("SELECT count(*) FROM comics", [], |row| row.get(0))
        .unwrap();
    assert_eq!(comics, 1);
    let sessions: i64 = conn
        .query_row("SELECT count(*) FROM reading_sessions", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(sessions, 0);
}

#[test]
fn quarantines_corrupt_database_and_reopens() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    fs::write(&path, "not a sqlite file").unwrap();
    // 检查点截断后崩溃留下的旁车文件:0 字节的 WAL 和 shm。
    // (头部无效的 WAL 会在坏连接关闭时被 SQLite 自己删掉,到不了隔离这一步。)
    fs::write(root.path().join("library.sqlite-wal"), b"").unwrap();
    fs::write(root.path().join("library.sqlite-shm"), [0u8; 32 * 1024]).unwrap();

    let conn = open(root.path());

    let names = entries(root.path());
    let quarantined: Vec<(&str, &str)> = names
        .iter()
        .filter_map(|name| name.split_once(".corrupt-"))
        .collect();
    let mut bases: Vec<&str> = quarantined.iter().map(|(base, _)| *base).collect();
    bases.sort_unstable();
    assert_eq!(
        bases,
        ["library.sqlite", "library.sqlite-shm", "library.sqlite-wal"]
    );
    let stamps: Vec<&str> = quarantined.iter().map(|(_, stamp)| *stamp).collect();
    assert!(
        stamps
            .iter()
            .all(|stamp| !stamp.is_empty() && stamp.bytes().all(|byte| byte.is_ascii_digit())),
        "quarantine names are <name>.corrupt-<millis>: {stamps:?}"
    );
    assert!(
        stamps.windows(2).all(|pair| pair[0] == pair[1]),
        "one stamp for the whole set: {stamps:?}"
    );
    // 损坏的内容原样保留,只是改了名
    let corrupt = fs::read(
        root.path()
            .join(format!("library.sqlite.corrupt-{}", stamps[0])),
    )
    .unwrap();
    assert_eq!(corrupt, b"not a sqlite file");

    // 新库是一个真正可用的空库
    assert!(fs::read(&path).unwrap().starts_with(b"SQLite format 3\0"));
    assert_eq!(pragma_int(&conn, "user_version"), 11);
    assert!(table_exists(&conn, "watched_folders"));
    conn.execute("INSERT INTO watched_folders (path) VALUES ('/lib')", [])
        .unwrap();
    assert_eq!(pragma_string(&conn, "journal_mode"), "wal");
}

#[test]
fn quarantines_database_with_valid_header_and_corrupt_schema_page() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        // 用默认 DELETE 日志模式落盘,保证 schema 页完整留在主文件里
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE probe (id INTEGER PRIMARY KEY);")
            .unwrap();
    }

    // 保留合法的 100 字节 SQLite 文件头,破坏第 1 页(sqlite_master)的 B-tree 页头与内容
    let mut bytes = fs::read(&path).unwrap();
    assert!(bytes.starts_with(b"SQLite format 3\0"));
    assert!(bytes.len() >= 4096);
    bytes[100..].fill(0xff);
    fs::write(&path, &bytes).unwrap();

    // 确认只看文件头的 PRAGMA schema_version 查不出这种损坏,而读 sqlite_master 会报 DatabaseCorrupt
    {
        let probe = Connection::open(&path).unwrap();
        let _: i64 = probe
            .pragma_query_value(None, "schema_version", |row| row.get(0))
            .unwrap();
        let error = probe
            .query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))
            .unwrap_err();
        assert!(
            matches!(
                error,
                rusqlite::Error::SqliteFailure(code, _)
                    if code.code == rusqlite::ffi::ErrorCode::DatabaseCorrupt
            ),
            "expected DatabaseCorrupt from sqlite_master probe, got {error:?}"
        );
    }

    let conn = open(root.path());

    let names = entries(root.path());
    let quarantined: Vec<&String> = names
        .iter()
        .filter(|name| name.starts_with("library.sqlite.corrupt-"))
        .collect();
    assert_eq!(
        quarantined.len(),
        1,
        "expected exactly one quarantined database file: {names:?}"
    );
    assert_eq!(
        fs::read(root.path().join(quarantined[0])).unwrap(),
        bytes,
        "corrupt database bytes must be preserved in quarantine"
    );

    assert_eq!(pragma_int(&conn, "user_version"), 11);
    assert!(table_exists(&conn, "settings"));
    assert!(table_exists(&conn, "watched_folders"));
    conn.execute("INSERT INTO watched_folders (path) VALUES ('/lib')", [])
        .unwrap();
}

#[test]
fn rejects_newer_schema_without_touching_data() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        // 模拟更新版本写出的库:没有我们认识的 settings 表
        let conn = open(root.path());
        conn.execute_batch("DROP TABLE settings").unwrap();
        conn.pragma_update(None, "user_version", 12).unwrap();
        conn.execute("INSERT INTO watched_folders (path) VALUES ('/marker')", [])
            .unwrap();
    }

    let error = open_library(&path, &common::legacy_json_path(root.path())).unwrap_err();

    assert!(matches!(error, LibraryError::UnsupportedVersion(12)));
    assert_eq!(
        error.to_string(),
        "unsupported database version 12：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开"
    );

    let check = Connection::open(&path).unwrap();
    assert_eq!(pragma_int(&check, "user_version"), 12);
    assert!(!table_exists(&check, "settings"));
    let folders = first_column(&check, "SELECT path FROM watched_folders", []);
    assert_eq!(folders, ["/marker"]);
    drop(check);
    assert!(
        !entries(root.path())
            .iter()
            .any(|name| name.contains("corrupt")),
        "a newer database must not be quarantined"
    );
}

#[test]
fn sets_required_pragmas() {
    let root = TempDir::new().unwrap();
    let conn = open(root.path());

    assert_eq!(pragma_string(&conn, "journal_mode"), "wal");
    assert_eq!(pragma_int(&conn, "foreign_keys"), 1);
    assert_eq!(pragma_int(&conn, "busy_timeout"), 5000);

    // 外键是真的在约束,而不只是 pragma 的读数
    let error = conn
        .execute(
            "INSERT INTO comic_pages (folder_path, page_index, path)
             VALUES ('/missing', 0, '001.webp')",
            [],
        )
        .unwrap_err();
    assert!(
        matches!(
            error,
            rusqlite::Error::SqliteFailure(code, _)
                if code.code == rusqlite::ffi::ErrorCode::ConstraintViolation
        ) && error.to_string().contains("FOREIGN KEY"),
        "expected a foreign key violation, got {error:?}"
    );
    // 级联删除同样只在 foreign_keys = ON 时生效
    conn.execute(
        "INSERT INTO comics (folder_path, title, added_at) VALUES ('/lib/vol', 'vol', 'now')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comic_pages (folder_path, page_index, path)
         VALUES ('/lib/vol', 0, '001.webp')",
        [],
    )
    .unwrap();
    conn.execute("DELETE FROM comics WHERE folder_path = '/lib/vol'", [])
        .unwrap();
    let pages: i64 = conn
        .query_row("SELECT count(*) FROM comic_pages", [], |row| row.get(0))
        .unwrap();
    assert_eq!(pages, 0);
}
