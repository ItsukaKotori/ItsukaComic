//! v1–v11 的迁移链,以及 v0 的旧 JSON 导入。
//!
//! 前半部分(Task 6)直接在 `BEGIN IMMEDIATE` 事务里调用 v1–v4 的单步函数,逐步单独验证;
//! 后半部分(Task 7)经 `open_library` 端到端走完整条链路。期望值来自 `src/main/libraryStore.ts`
//! 的 `initSchema`、`groupExistingComics`、`assignInitialSortOrder`、`migrateBookmarks`、
//! `migrateV5`、`migrateV6`、`migrateV7`、`backupBeforeV6/V7`、`importLegacy`,
//! 以及 `tests/libraryStore.test.ts` 里的同名场景。

mod common;

use itsuka_comic_lib::library::{
    SCHEMA_VERSION, assign_initial_sort_order, create_schema, group_existing_comics,
    import_legacy_json, migrate_v1_to_v2, migrate_v2_to_v3, migrate_v3_to_v4, migrate_v4_to_v5,
    migrate_v5_to_v6, migrate_v6_to_v7, migrate_v7_to_v8, migrate_v8_to_v9, migrate_v9_to_v10,
    migrate_v10_to_v11, open_library,
};
use rusqlite::types::Value;
use rusqlite::{Connection, params};
use std::fs;
use std::path::Path;
use tempfile::TempDir;

/// 在 `BEGIN IMMEDIATE` 里执行一步迁移并提交,与 `initSchema` 的调用方式一致。
fn run_migration(conn: &Connection, step: fn(&Connection) -> rusqlite::Result<()>) {
    conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    step(conn).unwrap();
    conn.execute_batch("COMMIT").unwrap();
}

/// 在事务里执行一步会失败的迁移,返回它的错误;事务随后回滚。
fn migration_error(
    conn: &Connection,
    step: fn(&Connection) -> rusqlite::Result<()>,
) -> rusqlite::Error {
    conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    let error = step(conn).unwrap_err();
    conn.execute_batch("ROLLBACK").unwrap();
    error
}

/// 经 `open_library` 打开根目录下的书库;旧 JSON 路径与 `LibraryStore` 构造函数的默认值一致。
fn open(root: &TempDir) -> Connection {
    open_library(
        &common::library_path(root.path()),
        &common::legacy_json_path(root.path()),
    )
    .expect("open the library")
}

fn user_version(conn: &Connection) -> i64 {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap()
}

fn open_v1(root: &TempDir) -> Connection {
    common::build_v1_database(&common::library_path(root.path()))
}

fn open_v2(root: &TempDir) -> Connection {
    common::build_v2_database(&common::library_path(root.path()))
}

fn open_v3(root: &TempDir) -> Connection {
    common::build_v3_database(&common::library_path(root.path()))
}

/// v1 的卷:`importLegacy` 写入的那几列。
fn insert_v1_comic(conn: &Connection, folder_path: &str, title: &str) {
    conn.execute(
        "INSERT INTO comics (folder_path, title, added_at)
         VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
        params![folder_path, title],
    )
    .unwrap();
}

fn insert_watched(conn: &Connection, path: &str) {
    conn.execute("INSERT INTO watched_folders (path) VALUES (?1)", [path])
        .unwrap();
}

/// v2 / v3 的卷,已经带系列路径。
fn insert_v2_comic(conn: &Connection, folder_path: &str, series_path: &str, title: &str) {
    conn.execute(
        "INSERT INTO comics (folder_path, series_path, title, added_at)
         VALUES (?1, ?2, ?3, '2026-01-01T00:00:00.000Z')",
        params![folder_path, series_path, title],
    )
    .unwrap();
}

/// 查询的每一行、每一列,统一转成文本;NULL 记作 `<NULL>`。
fn rows(conn: &Connection, sql: &str) -> Vec<Vec<String>> {
    let mut select = conn.prepare(sql).unwrap();
    let column_count = select.column_count();
    select
        .query_map([], |row| {
            (0..column_count)
                .map(|column| {
                    Ok(match row.get::<_, Value>(column)? {
                        Value::Null => "<NULL>".to_owned(),
                        Value::Integer(value) => value.to_string(),
                        Value::Real(value) => value.to_string(),
                        Value::Text(value) => value,
                        Value::Blob(_) => "<BLOB>".to_owned(),
                    })
                })
                .collect::<Result<Vec<String>, _>>()
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

/// `SELECT folder_path, series_path FROM comics ORDER BY rowid`
fn comic_series_paths(conn: &Connection) -> Vec<Vec<String>> {
    rows(
        conn,
        "SELECT folder_path, series_path FROM comics ORDER BY rowid",
    )
}

/// `SELECT folder_path, sort_order FROM comics ORDER BY rowid`
fn sort_orders(conn: &Connection) -> Vec<Vec<String>> {
    rows(
        conn,
        "SELECT folder_path, sort_order FROM comics ORDER BY rowid",
    )
}

/// `SELECT * FROM series ORDER BY rowid`
fn series_rows(conn: &Connection) -> Vec<Vec<String>> {
    rows(conn, "SELECT * FROM series ORDER BY rowid")
}

/// 与 `getSnapshot` 一样按 rowid 取监控目录。
fn watched_folders(conn: &Connection) -> Vec<Vec<String>> {
    rows(conn, "SELECT path FROM watched_folders ORDER BY rowid")
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |_| Ok(()),
    )
    .is_ok()
}

fn index_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

/// `PRAGMA table_info` 的每一行:`cid | name | type | notnull | dflt_value | pk`
fn table_columns(conn: &Connection, table: &str) -> Vec<Vec<String>> {
    rows(conn, &format!("PRAGMA table_info({table})"))
}

fn column_names(conn: &Connection, table: &str) -> Vec<String> {
    table_columns(conn, table)
        .into_iter()
        .map(|row| row[1].clone())
        .collect()
}

/// `PRAGMA foreign_key_list` 的每一行:`id | seq | table | from | to | on_update | on_delete | match`
fn foreign_keys(conn: &Connection, table: &str) -> Vec<Vec<String>> {
    rows(conn, &format!("PRAGMA foreign_key_list({table})"))
}

/// `new Date().toISOString()` 的格式:`YYYY-MM-DDTHH:mm:ss.sssZ`。
fn is_iso_8601_utc(value: &str) -> bool {
    let bytes = value.as_bytes();
    let digits =
        |range: std::ops::Range<usize>| bytes[range].iter().all(|byte| byte.is_ascii_digit());
    bytes.len() == 24
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
        && bytes[16] == b':'
        && bytes[19] == b'.'
        && bytes[23] == b'Z'
        && digits(0..4)
        && digits(5..7)
        && digits(8..10)
        && digits(11..13)
        && digits(14..16)
        && digits(17..19)
        && digits(20..23)
}

/// v11 库里用户自建的表;`sqlite_*` 是 SQLite 自己的内部对象。
const V11_TABLES: [&str; 13] = [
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
];

/// v11 库里用户自建的索引。
const V11_INDEXES: [&str; 12] = [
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
];

/// `sqlite_master` 里用户自建的表或索引名,按名字排序,便于与 `V11_TABLES` / `V11_INDEXES` 比较。
fn schema_objects(conn: &Connection, kind: &str) -> Vec<String> {
    let mut names: Vec<String> = rows(
        conn,
        &format!(
            "SELECT name FROM sqlite_master
             WHERE type = '{kind}' AND name NOT LIKE 'sqlite_%'"
        ),
    )
    .into_iter()
    .map(|row| row[0].clone())
    .collect();
    names.sort();
    names
}

/// 目录里以 `prefix` 开头的条目名,排序后返回。
fn entries_starting_with(root: &TempDir, prefix: &str) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(prefix))
        .collect();
    names.sort();
    names
}

/// `library.json.migrated-1234` 里 `<millis>` 的那一截:非空,而且全是数字。
fn millis_stamp<'a>(name: &'a str, prefix: &str) -> &'a str {
    let stamp = name
        .strip_prefix(prefix)
        .expect("the name starts with the prefix");
    assert!(
        !stamp.is_empty() && stamp.bytes().all(|byte| byte.is_ascii_digit()),
        "{name} should end in <millis>"
    );
    stamp
}

/// 一个真正的 SQLite 文件(文件头对得上、`integrity_check` 通过),返回它的 `PRAGMA user_version`。
/// 空文件在 SQLite 眼里也是合法的空库,所以文件头必须单独看。
fn sqlite_user_version(path: &Path) -> i64 {
    let bytes = fs::read(path).unwrap();
    assert!(
        bytes.starts_with(b"SQLite format 3\0"),
        "{} is not a SQLite file ({} bytes)",
        path.display(),
        bytes.len()
    );
    let conn = Connection::open(path).unwrap();
    let integrity: String = conn
        .pragma_query_value(None, "integrity_check", |row| row.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
    user_version(&conn)
}

/// 与 `randomUUID()` 同格式:带连字符的小写 v4 UUID。
fn assert_is_v4_uuid(value: &str) {
    let parsed = uuid::Uuid::parse_str(value).unwrap_or_else(|error| panic!("{value:?}: {error}"));
    assert_eq!(parsed.get_version_num(), 4, "{value}");
    assert_eq!(parsed.to_string(), value);
}

fn is_constraint_violation(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(code, _) if code.code == rusqlite::ErrorCode::ConstraintViolation
    )
}

/// 给 `folder_path` 插 `count` 页 `1.webp`、`2.webp`……
fn insert_pages(conn: &Connection, folder_path: &str, count: usize) {
    for index in 0..count {
        conn.execute(
            "INSERT INTO comic_pages (folder_path, page_index, path) VALUES (?1, ?2, ?3)",
            params![
                folder_path,
                index as i64,
                format!("{folder_path}/{}.webp", index + 1)
            ],
        )
        .unwrap();
    }
}

/// v4 的卷、它的页和第 2 页的书签;与 `tests/libraryStore.test.ts` 的 `makeV4Db` 同一份数据。
/// v4 起才能用:书签表是 v3 → v4 建的。
fn insert_v4_volume(conn: &Connection) {
    insert_watched(conn, "/comics");
    conn.execute(
        "INSERT INTO series (series_path, title) VALUES ('/comics/SeriesA', 'SeriesA')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO comics (folder_path, series_path, title, cover_path, page_count, added_at)
         VALUES ('/comics/SeriesA/Vol1', '/comics/SeriesA', 'Vol1',
                 '/comics/SeriesA/Vol1/1.webp', 3, '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();
    insert_pages(conn, "/comics/SeriesA/Vol1", 3);
    conn.execute(
        "INSERT INTO bookmarks (volume_path, page_index, created_at)
         VALUES ('/comics/SeriesA/Vol1', 2, '2026-01-02T00:00:00.000Z')",
        [],
    )
    .unwrap();
}

#[test]
fn v1_groups_volumes_into_series() {
    let root = TempDir::new().unwrap();
    let conn = open_v1(&root);
    insert_watched(&conn, "/lib/系列A/第1卷");
    insert_v1_comic(&conn, "/lib/系列A/第1卷", "第1卷");
    insert_v1_comic(&conn, "/lib/系列A/第2卷", "第2卷");
    assert!(!table_exists(&conn, "series"));
    assert!(!column_names(&conn, "comics").contains(&"series_path".to_owned()));

    run_migration(&conn, migrate_v1_to_v2);

    // 两卷都归到父目录
    assert_eq!(
        comic_series_paths(&conn),
        [
            ["/lib/系列A/第1卷", "/lib/系列A"],
            ["/lib/系列A/第2卷", "/lib/系列A"]
        ]
    );
    // 恰好一个系列:标题是系列目录名;多卷不带卷的自定义标题和作者
    assert_eq!(series_rows(&conn), [["/lib/系列A", "系列A", "<NULL>", ""]]);
    // 卷级监控目录换成系列目录
    assert_eq!(watched_folders(&conn), [["/lib/系列A"]]);
    // v2 的结构:`series_path` 列、四列的 series 表、系列索引
    assert!(column_names(&conn, "comics").contains(&"series_path".to_owned()));
    assert_eq!(
        column_names(&conn, "series"),
        ["series_path", "title", "custom_title", "author"]
    );
    assert!(index_exists(&conn, "idx_comics_series"));
}

#[test]
fn v1_single_volume_under_watched_root_stays_own_series() {
    let root = TempDir::new().unwrap();
    let conn = open_v1(&root);
    insert_watched(&conn, "/lib/单卷");
    conn.execute(
        "INSERT INTO comics (folder_path, title, custom_title, author, added_at)
         VALUES ('/lib/单卷', '第1卷', '单卷名', '作者甲', '2026-01-01T00:00:00.000Z')",
        [],
    )
    .unwrap();

    run_migration(&conn, migrate_v1_to_v2);

    assert_eq!(comic_series_paths(&conn), [["/lib/单卷", "/lib/单卷"]]);
    // 单卷系列:标题是目录名,自定义标题和作者沿用这一卷
    assert_eq!(
        series_rows(&conn),
        [["/lib/单卷", "单卷", "单卷名", "作者甲"]]
    );
    // 单卷不动监控目录
    assert_eq!(watched_folders(&conn), [["/lib/单卷"]]);
}

/// `tests/libraryStore.test.ts`:"does not add the series parent when an existing
/// root already covers it"。
#[test]
fn v1_keeps_watched_root_that_covers_the_series_parent() {
    let root = TempDir::new().unwrap();
    let conn = open_v1(&root);
    insert_watched(&conn, "/comics");
    insert_v1_comic(&conn, "/comics/SeriesA/Vol1", "Vol1");
    insert_v1_comic(&conn, "/comics/SeriesA/Vol2", "Vol2");

    run_migration(&conn, migrate_v1_to_v2);

    assert_eq!(
        comic_series_paths(&conn),
        [
            ["/comics/SeriesA/Vol1", "/comics/SeriesA"],
            ["/comics/SeriesA/Vol2", "/comics/SeriesA"]
        ]
    );
    // /comics 已经盖住 /comics/SeriesA,不再追加系列目录
    assert_eq!(watched_folders(&conn), [["/comics"]]);
    assert_eq!(
        series_rows(&conn),
        [["/comics/SeriesA", "SeriesA", "<NULL>", ""]]
    );
}

/// v0 的路径(Task 7):`createSchema` 之后 series 表已有身份列,
/// `groupExistingComics` 要给系列写 `series_id` 和 `last_seen_at`。
#[test]
fn fresh_schema_grouping_writes_series_identity_and_seen_at() {
    let root = TempDir::new().unwrap();
    let conn = Connection::open(common::library_path(root.path())).unwrap();
    conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    create_schema(&conn).unwrap();
    // `importLegacy` 写入的卷没有 series_path(默认 '');旧版 JSON 的监控目录同样是卷目录
    for path in ["/lib/系列A/第1卷", "/lib/系列A/第2卷"] {
        insert_watched(&conn, path);
        insert_v1_comic(&conn, path, path.rsplit('/').next().unwrap());
    }
    group_existing_comics(&conn).unwrap();
    assign_initial_sort_order(&conn).unwrap();
    conn.execute_batch("COMMIT").unwrap();

    // 多卷系列:标题是系列目录名,不带卷的自定义标题和作者
    assert_eq!(
        rows(
            &conn,
            "SELECT series_path, title, custom_title, author FROM series"
        ),
        [["/lib/系列A", "系列A", "<NULL>", ""]]
    );
    // v4 UUID,带连字符的小写文本:与 `randomUUID()` 同格式;
    // 时间戳与 `new Date().toISOString()` 同格式
    let (series_id, last_seen_at): (String, String) = conn
        .query_row(
            "SELECT series_id, last_seen_at FROM series WHERE series_path = '/lib/系列A'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let parsed = uuid::Uuid::parse_str(&series_id).unwrap();
    assert_eq!(parsed.get_version_num(), 4);
    assert_eq!(parsed.to_string(), series_id);
    assert!(is_iso_8601_utc(&last_seen_at), "{last_seen_at}");
    assert_eq!(watched_folders(&conn), [["/lib/系列A"]]);
    assert_eq!(
        sort_orders(&conn),
        [["/lib/系列A/第1卷", "0"], ["/lib/系列A/第2卷", "1"]]
    );
}

#[test]
fn v2_adds_sort_order_naturally() {
    let root = TempDir::new().unwrap();
    let conn = open_v2(&root);
    // 先插第10卷:顺序必须来自排序,而不是 rowid
    insert_v2_comic(&conn, "/lib/系列A/第10卷", "/lib/系列A", "第10卷");
    insert_v2_comic(&conn, "/lib/系列A/第1卷", "/lib/系列A", "第1卷");
    insert_v2_comic(&conn, "/lib/系列A/第2卷", "/lib/系列A", "第2卷");
    // 另一个系列:序号从 0 重新开始
    insert_v2_comic(&conn, "/lib/系列B/第2卷", "/lib/系列B", "第2卷");
    insert_v2_comic(&conn, "/lib/系列B/第1卷", "/lib/系列B", "第1卷");
    conn.execute(
        "INSERT INTO series (series_path, title, custom_title, author)
         VALUES ('/lib/系列A', '系列A', '自定义系列', '作者甲')",
        [],
    )
    .unwrap();
    assert!(!column_names(&conn, "comics").contains(&"sort_order".to_owned()));

    run_migration(&conn, migrate_v2_to_v3);

    assert_eq!(
        sort_orders(&conn),
        [
            ["/lib/系列A/第10卷", "2"],
            ["/lib/系列A/第1卷", "0"],
            ["/lib/系列A/第2卷", "1"],
            ["/lib/系列B/第2卷", "1"],
            ["/lib/系列B/第1卷", "0"],
        ]
    );
    // 新列追加在末尾:NOT NULL,默认 0
    assert_eq!(
        table_columns(&conn, "comics").pop(),
        Some(vec![
            "13".to_owned(),
            "sort_order".to_owned(),
            "INTEGER".to_owned(),
            "1".to_owned(),
            "0".to_owned(),
            "0".to_owned()
        ])
    );
    // 系列元数据原样保留
    assert_eq!(
        series_rows(&conn),
        [["/lib/系列A", "系列A", "自定义系列", "作者甲"]]
    );
}

#[test]
fn v2_equal_titles_fall_back_to_folder_path() {
    let root = TempDir::new().unwrap();
    let conn = open_v2(&root);
    // 标题只差大小写,自然序打平;b 先插入,rowid 更小
    insert_v2_comic(&conn, "/lib/系列A/b", "/lib/系列A", "vol 1");
    insert_v2_comic(&conn, "/lib/系列A/a", "/lib/系列A", "Vol 1");

    run_migration(&conn, migrate_v2_to_v3);

    assert_eq!(
        sort_orders(&conn),
        [["/lib/系列A/b", "1"], ["/lib/系列A/a", "0"]]
    );
}

#[test]
fn v3_adds_bookmarks_table() {
    let root = TempDir::new().unwrap();
    let conn = open_v3(&root);
    assert!(!table_exists(&conn, "bookmarks"));

    run_migration(&conn, migrate_v3_to_v4);

    assert!(table_exists(&conn, "bookmarks"));
    assert_eq!(
        table_columns(&conn, "bookmarks"),
        [
            ["0", "volume_path", "TEXT", "1", "<NULL>", "1"],
            ["1", "page_index", "INTEGER", "1", "<NULL>", "2"],
            ["2", "created_at", "TEXT", "1", "<NULL>", "0"]
        ]
    );
    assert_eq!(
        foreign_keys(&conn, "bookmarks"),
        [[
            "0",
            "0",
            "comics",
            "volume_path",
            "folder_path",
            "CASCADE",
            "CASCADE",
            "NONE"
        ]]
    );
    // 迁移后的表是空的
    assert_eq!(rows(&conn, "SELECT count(*) FROM bookmarks"), [["0"]]);
    // 主键 (volume_path, page_index):同一页只能有一个书签
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    insert_v2_comic(&conn, "/lib/系列A/第1卷", "/lib/系列A", "第1卷");
    let insert = "INSERT INTO bookmarks (volume_path, page_index, created_at)
                  VALUES ('/lib/系列A/第1卷', 3, '2026-01-02T00:00:00.000Z')";
    conn.execute(insert, []).unwrap();
    let duplicate = conn.execute(insert, []);
    assert!(matches!(
        duplicate,
        Err(rusqlite::Error::SqliteFailure(code, _))
            if code.code == rusqlite::ErrorCode::ConstraintViolation
    ));
    // `CREATE TABLE IF NOT EXISTS`:重复执行无害
    run_migration(&conn, migrate_v3_to_v4);
    assert_eq!(
        rows(&conn, "SELECT volume_path, page_index FROM bookmarks"),
        [["/lib/系列A/第1卷", "3"]]
    );
}

#[test]
fn v3_to_v4_preserves_comic_pages() {
    let root = TempDir::new().unwrap();
    let conn = open_v3(&root);
    // 与 `LibraryStore` 一样开着外键
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    insert_watched(&conn, "/lib/系列A");
    conn.execute(
        "INSERT INTO series (series_path, title) VALUES ('/lib/系列A', '系列A')",
        [],
    )
    .unwrap();
    insert_v2_comic(&conn, "/lib/系列A/第1卷", "/lib/系列A", "第1卷");
    conn.execute(
        "UPDATE comics SET page_count = 2, sort_order = 1, progress = 0.5
         WHERE folder_path = '/lib/系列A/第1卷'",
        [],
    )
    .unwrap();
    for (index, file) in ["001.webp", "002.webp"].into_iter().enumerate() {
        conn.execute(
            "INSERT INTO comic_pages (folder_path, page_index, path)
             VALUES ('/lib/系列A/第1卷', ?1, ?2)",
            params![index as i64, format!("/lib/系列A/第1卷/{file}")],
        )
        .unwrap();
    }

    run_migration(&conn, migrate_v3_to_v4);

    assert_eq!(
        rows(
            &conn,
            "SELECT folder_path, series_path, title, page_count, sort_order
             FROM comics"
        ),
        [["/lib/系列A/第1卷", "/lib/系列A", "第1卷", "2", "1"]]
    );
    assert_eq!(
        rows(
            &conn,
            "SELECT page_index, path FROM comic_pages ORDER BY page_index"
        ),
        [
            ["0", "/lib/系列A/第1卷/001.webp"],
            ["1", "/lib/系列A/第1卷/002.webp"]
        ]
    );
}

// ---- Task 7:v5–v7、备份、旧 JSON 导入与完整链路,都经 `open_library` 端到端 ----

/// `tests/libraryStore.test.ts`:"v4 migration rebuilds bookmarks and keeps page indexes"。
#[test]
fn v4_to_v5_preserves_bookmarks_and_adds_columns() {
    let root = TempDir::new().unwrap();
    {
        let v4 = common::build_v4_database(&common::library_path(root.path()));
        insert_v4_volume(&v4);
        assert!(!column_names(&v4, "comics").contains(&"kind".to_owned()));
        assert!(!column_names(&v4, "bookmarks").contains(&"id".to_owned()));
    }

    let conn = open(&root);

    // 新列:已有的卷都是图片卷,没有续读定位和期号
    assert_eq!(
        rows(&conn, "SELECT kind, epub_mode, locator, issue FROM comics"),
        [["images", "<NULL>", "<NULL>", "<NULL>"]]
    );
    for column in [
        "kind",
        "epub_mode",
        "locator",
        "issue",
        "year_auto",
        "author_auto",
    ] {
        assert!(
            column_names(&conn, "comics").contains(&column.to_owned()),
            "{column}"
        );
    }
    // 书签表整表重建:自增 id,加上定位和标签;旧的页书签原样搬过来
    assert_eq!(
        column_names(&conn, "bookmarks"),
        [
            "id",
            "volume_path",
            "page_index",
            "locator",
            "label",
            "created_at"
        ]
    );
    assert_eq!(
        rows(
            &conn,
            "SELECT id, volume_path, page_index, locator, label, created_at FROM bookmarks"
        ),
        [[
            "1",
            "/comics/SeriesA/Vol1",
            "2",
            "<NULL>",
            "<NULL>",
            "2026-01-02T00:00:00.000Z"
        ]]
    );
    // 卷、页、系列都还在
    assert_eq!(
        rows(
            &conn,
            "SELECT page_index, path FROM comic_pages ORDER BY page_index"
        ),
        [
            ["0", "/comics/SeriesA/Vol1/1.webp"],
            ["1", "/comics/SeriesA/Vol1/2.webp"],
            ["2", "/comics/SeriesA/Vol1/3.webp"]
        ]
    );
    assert_eq!(
        rows(
            &conn,
            "SELECT folder_path, title, cover_path, page_count FROM comics"
        ),
        [[
            "/comics/SeriesA/Vol1",
            "Vol1",
            "/comics/SeriesA/Vol1/1.webp",
            "3"
        ]]
    );
    // 页书签仍然唯一;同一页另加一个带定位的书签是允许的,定位本身也唯一
    let page_bookmark = "INSERT INTO bookmarks (volume_path, page_index, created_at)
                          VALUES ('/comics/SeriesA/Vol1', 2, '2026-01-03T00:00:00.000Z')";
    assert!(is_constraint_violation(
        &conn.execute(page_bookmark, []).unwrap_err()
    ));
    conn.execute(
        "INSERT INTO bookmarks (volume_path, page_index, locator, label, created_at)
         VALUES ('/comics/SeriesA/Vol1', 2, 'epubcfi(/6/4)', '第一章', '2026-01-03T00:00:00.000Z')",
        [],
    )
    .unwrap();
    let duplicate_locator =
        "INSERT INTO bookmarks (volume_path, page_index, locator, label, created_at)
                               VALUES ('/comics/SeriesA/Vol1', 1, 'epubcfi(/6/4)', '第二章',
                                       '2026-01-03T00:00:00.000Z')";
    assert!(is_constraint_violation(
        &conn.execute(duplicate_locator, []).unwrap_err()
    ));
    // 链路继续往上跑:v6 给系列分了身份,v7 的隐藏页、v8 的 settings、v9 的阅读记录都在
    let series_id: String = conn
        .query_row(
            "SELECT series_id FROM series WHERE series_path = '/comics/SeriesA'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_is_v4_uuid(&series_id);
    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert_eq!(schema_objects(&conn, "table"), V11_TABLES);
    assert_eq!(schema_objects(&conn, "index"), V11_INDEXES);
}

/// `tests/libraryStore.test.ts`:"migrates a v5 database and preserves existing data"。
#[test]
fn v5_to_v6_assigns_series_ids_and_tags() {
    let root = TempDir::new().unwrap();
    {
        let v5 = common::build_v5_database(&common::library_path(root.path()));
        insert_watched(&v5, "/comics");
        v5.execute(
            "INSERT INTO series (series_path, title, custom_title, author)
             VALUES ('/comics/SeriesA', 'SeriesA', '自定义系列', '作者甲')",
            [],
        )
        .unwrap();
        v5.execute(
            "INSERT INTO series (series_path, title) VALUES ('/comics/SeriesB', 'SeriesB')",
            [],
        )
        .unwrap();
        v5.execute(
            "INSERT INTO comics (
               folder_path, series_path, title, custom_title, author, kind, locator, cover_path,
               page_count, last_page_index, progress, last_read_at, is_finished, added_at, sort_order
             ) VALUES (
               '/comics/SeriesA/Vol1', '/comics/SeriesA', 'Vol1', '第一卷', '卷作者', 'epub',
               'epubcfi(/6/4)', '/comics/SeriesA/Vol1/1.webp', 3, 1, 0.5,
               '2026-02-01T00:00:00.000Z', 0, '2026-01-01T00:00:00.000Z', 0
             )",
            [],
        )
        .unwrap();
        insert_pages(&v5, "/comics/SeriesA/Vol1", 3);
        assert!(!column_names(&v5, "series").contains(&"series_id".to_owned()));
        assert!(!column_names(&v5, "comics").contains(&"author_auto".to_owned()));
        assert!(!table_exists(&v5, "tags"));
    }

    let conn = open(&root);

    // 系列元数据原样保留;新列除身份外都取默认值
    assert_eq!(
        rows(
            &conn,
            "SELECT series_path, custom_title, author, folder_id, year, year_auto, status,
                    author_auto, tags_manual
             FROM series ORDER BY series_path"
        ),
        [
            [
                "/comics/SeriesA",
                "自定义系列",
                "作者甲",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                "",
                "0"
            ],
            [
                "/comics/SeriesB",
                "<NULL>",
                "",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                "",
                "0"
            ]
        ]
    );
    // 每个系列分到自己的 series_id 与 `randomUUID()` 同格式;整批共用一个时间戳
    let identities: Vec<(String, String)> = conn
        .prepare("SELECT series_id, last_seen_at FROM series ORDER BY series_path")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(identities.len(), 2);
    for (series_id, last_seen_at) in &identities {
        assert_is_v4_uuid(series_id);
        assert!(is_iso_8601_utc(last_seen_at), "{last_seen_at}");
    }
    assert_ne!(identities[0].0, identities[1].0);
    assert_eq!(identities[0].1, identities[1].1);
    // 卷:元数据原样,新列取默认值
    assert_eq!(
        rows(
            &conn,
            "SELECT folder_path, title, custom_title, author, kind, locator, page_count,
                    last_page_index, progress, last_read_at, is_finished, sort_order, year_auto,
                    author_auto
             FROM comics"
        ),
        [[
            "/comics/SeriesA/Vol1",
            "Vol1",
            "第一卷",
            "卷作者",
            "epub",
            "epubcfi(/6/4)",
            "3",
            "1",
            "0.5",
            "2026-02-01T00:00:00.000Z",
            "0",
            "0",
            "<NULL>",
            ""
        ]]
    );
    assert_eq!(rows(&conn, "SELECT count(*) FROM comic_pages"), [["3"]]);
    // 标签表与索引;迁移后的表是空的
    assert_eq!(column_names(&conn, "tags"), ["id", "name"]);
    assert_eq!(
        column_names(&conn, "series_tags"),
        ["series_path", "tag_id", "source"]
    );
    assert_eq!(column_names(&conn, "comic_tags"), ["volume_path", "tag_id"]);
    for index in [
        "idx_series_identity",
        "idx_series_folder",
        "idx_series_tags_tag",
        "idx_comic_tags_tag",
    ] {
        assert!(index_exists(&conn, index), "{index}");
    }
    for table in ["tags", "series_tags", "comic_tags", "hidden_pages"] {
        assert_eq!(
            rows(&conn, &format!("SELECT count(*) FROM {table}")),
            [["0"]],
            "{table}"
        );
    }
    // 建出来的约束是真的:series_id 唯一,标签名不区分大小写,来源列有 CHECK
    let share_id = "UPDATE series SET series_id = (
                      SELECT series_id FROM series WHERE series_path = '/comics/SeriesA')
                    WHERE series_path = '/comics/SeriesB'";
    assert!(is_constraint_violation(
        &conn.execute(share_id, []).unwrap_err()
    ));
    conn.execute("INSERT INTO tags (name) VALUES ('Fantasy')", [])
        .unwrap();
    assert!(is_constraint_violation(
        &conn
            .execute("INSERT INTO tags (name) VALUES ('FANTASY')", [])
            .unwrap_err()
    ));
    conn.execute(
        "INSERT INTO series_tags (series_path, tag_id, source)
         VALUES ('/comics/SeriesA', 1, 'manual')",
        [],
    )
    .unwrap();
    assert!(is_constraint_violation(
        &conn
            .execute(
                "INSERT INTO series_tags (series_path, tag_id, source)
                 VALUES ('/comics/SeriesB', 1, 'other')",
                [],
            )
            .unwrap_err()
    ));
    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert_eq!(schema_objects(&conn, "table"), V11_TABLES);
    assert_eq!(schema_objects(&conn, "index"), V11_INDEXES);
}

/// `tests/libraryStore.test.ts`:"migrates a v6 database to v7, keeps rows and recreates
/// hidden_pages"。
#[test]
fn v6_to_v7_creates_hidden_pages() {
    let root = TempDir::new().unwrap();
    {
        let v6 = common::build_v6_database(&common::library_path(root.path()));
        insert_watched(&v6, "/comics");
        v6.execute(
            "INSERT INTO series (series_path, title, series_id)
             VALUES ('/comics/SeriesA', 'SeriesA', '11111111-2222-4333-8444-555555555555')",
            [],
        )
        .unwrap();
        insert_v2_comic(&v6, "/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1");
        insert_pages(&v6, "/comics/SeriesA/Vol1", 2);
        assert!(!table_exists(&v6, "hidden_pages"));
        assert!(!index_exists(&v6, "idx_hidden_pages_page"));
    }

    let conn = open(&root);

    assert!(table_exists(&conn, "hidden_pages"));
    assert!(index_exists(&conn, "idx_hidden_pages_page"));
    assert_eq!(
        column_names(&conn, "hidden_pages"),
        ["volume_path", "page_ref", "hidden_at"]
    );
    assert_eq!(
        foreign_keys(&conn, "hidden_pages"),
        [[
            "0",
            "0",
            "comics",
            "volume_path",
            "folder_path",
            "CASCADE",
            "CASCADE",
            "NONE"
        ]]
    );
    assert_eq!(rows(&conn, "SELECT count(*) FROM hidden_pages"), [["0"]]);
    // 已有的行都在;这一步不碰系列身份
    assert_eq!(
        rows(&conn, "SELECT series_id FROM series"),
        [["11111111-2222-4333-8444-555555555555"]]
    );
    assert_eq!(rows(&conn, "SELECT count(*) FROM comic_pages"), [["2"]]);
    // 外键是真的开着:隐藏页随卷级联删除
    conn.execute(
        "INSERT INTO hidden_pages (volume_path, page_ref, hidden_at)
         VALUES ('/comics/SeriesA/Vol1', '/comics/SeriesA/Vol1/1.webp', '2026-01-02T00:00:00.000Z')",
        [],
    )
    .unwrap();
    assert_eq!(rows(&conn, "SELECT count(*) FROM hidden_pages"), [["1"]]);
    conn.execute(
        "DELETE FROM comics WHERE folder_path = '/comics/SeriesA/Vol1'",
        [],
    )
    .unwrap();
    assert_eq!(rows(&conn, "SELECT count(*) FROM hidden_pages"), [["0"]]);
    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert!(table_exists(&conn, "settings"));
    assert_eq!(schema_objects(&conn, "table"), V11_TABLES);
    assert_eq!(schema_objects(&conn, "index"), V11_INDEXES);
}

/// `backupBeforeV6`:备份必须在事务之前做,并且先 checkpoint,否则 WAL 里的行进不了备份。
#[test]
fn v5_backup_is_written_before_migration() {
    let root = TempDir::new().unwrap();
    // 保持 v5 连接打开:它写的行还留在 WAL 里,主文件里没有
    let v5 = common::build_v5_database(&common::library_path(root.path()));
    insert_watched(&v5, "/comics");
    insert_v2_comic(&v5, "/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1");
    assert!(root.path().join("library.sqlite-wal").is_file());
    assert!(!root.path().join("library.sqlite.v5.bak").exists());

    let conn = open(&root);

    let backup = root.path().join("library.sqlite.v5.bak");
    // 是迁移之前的那个 v5 库:版本号、结构、WAL 里的行都对得上
    assert_eq!(sqlite_user_version(&backup), 5);
    let backup = Connection::open(&backup).unwrap();
    assert!(!column_names(&backup, "series").contains(&"series_id".to_owned()));
    assert!(!table_exists(&backup, "tags"));
    assert_eq!(
        rows(
            &backup,
            "SELECT folder_path, series_path, title FROM comics"
        ),
        [["/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1"]]
    );
    assert_eq!(watched_folders(&backup), [["/comics"]]);
    // 正库已经升到 v9
    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert_eq!(
        rows(&conn, "SELECT folder_path FROM comics"),
        [["/comics/SeriesA/Vol1"]]
    );
}

/// `tests/libraryStore.test.ts`:"合法数据正常读回"、"旧库记录缺少自定义书名/作者时补默认值"、
/// "迁移成功后旧 JSON 改名备份,已有数据库不重复导入"。
#[test]
fn legacy_json_imports_and_is_renamed() {
    let root = TempDir::new().unwrap();
    let legacy = common::legacy_json_path(root.path());
    let json = legacy_file(
        r#"["/lib"]"#,
        r#"[
          {
            "folderPath": "/lib/单卷A",
            "title": "A",
            "customTitle": "自定义A",
            "author": "作者甲",
            "coverPath": "/lib/单卷A/2.webp",
            "imagePaths": ["/lib/单卷A/1.webp", "/lib/单卷A/2.webp"],
            "pageCount": 2,
            "lastPageIndex": 1,
            "progress": 0.5,
            "lastReadAt": "2026-01-02T00:00:00.000Z",
            "isFinished": false,
            "isMissing": false,
            "addedAt": "2026-01-01T00:00:00.000Z"
          },
          {
            "folderPath": "/lib/单卷B",
            "title": "B",
            "coverPath": null,
            "imagePaths": [],
            "pageCount": 0,
            "lastPageIndex": 0,
            "progress": 0,
            "lastReadAt": null,
            "isFinished": true,
            "isMissing": true,
            "addedAt": "2026-01-03T00:00:00.000Z"
          }
        ]"#,
    );
    fs::write(&legacy, &json).unwrap();

    let conn = open(&root);

    // 卷:逐列照搬;page_count 取 imagePaths 的长度,自定义书名/作者缺省补默认值
    assert_eq!(
        rows(
            &conn,
            "SELECT folder_path, series_path, title, custom_title, author, cover_path, page_count,
                    last_page_index, progress, last_read_at, is_finished, is_missing, added_at,
                    sort_order, kind
             FROM comics ORDER BY rowid"
        ),
        [
            [
                "/lib/单卷A",
                "/lib",
                "A",
                "自定义A",
                "作者甲",
                "/lib/单卷A/2.webp",
                "2",
                "1",
                "0.5",
                "2026-01-02T00:00:00.000Z",
                "0",
                "0",
                "2026-01-01T00:00:00.000Z",
                "0",
                "images"
            ],
            [
                "/lib/单卷B",
                "/lib",
                "B",
                "<NULL>",
                "",
                "<NULL>",
                "0",
                "0",
                "0",
                "<NULL>",
                "1",
                "1",
                "2026-01-03T00:00:00.000Z",
                "1",
                "images"
            ]
        ]
    );
    assert_eq!(
        rows(
            &conn,
            "SELECT folder_path, page_index, path FROM comic_pages ORDER BY rowid"
        ),
        [
            ["/lib/单卷A", "0", "/lib/单卷A/1.webp"],
            ["/lib/单卷A", "1", "/lib/单卷A/2.webp"]
        ]
    );
    // 监控目录照搬;导入之后同样归成系列、分系列身份、排卷序
    assert_eq!(watched_folders(&conn), [["/lib"]]);
    assert_eq!(
        rows(
            &conn,
            "SELECT series_path, title, custom_title, author FROM series"
        ),
        [["/lib", "lib", "<NULL>", ""]]
    );
    let series_id: String = conn
        .query_row("SELECT series_id FROM series", [], |row| row.get(0))
        .unwrap();
    assert_is_v4_uuid(&series_id);
    // 旧 JSON 改名备份,内容原样;原名下不再有文件
    assert!(!legacy.exists());
    let migrated = entries_starting_with(&root, "library.json.migrated-");
    assert_eq!(migrated.len(), 1, "{migrated:?}");
    millis_stamp(&migrated[0], "library.json.migrated-");
    assert_eq!(
        fs::read(root.path().join(&migrated[0])).unwrap(),
        json.as_bytes()
    );
    assert!(
        !import_legacy_json(&conn, &legacy).unwrap(),
        "nothing is left at the legacy path"
    );
    assert_eq!(user_version(&conn), SCHEMA_VERSION);

    // 已有的库不会重复导入:再放一个内容不同的 library.json,原样留着,库也不变
    drop(conn);
    fs::write(&legacy, legacy_file(r#"["/elsewhere"]"#, r#"[]"#)).unwrap();
    let conn = open(&root);
    assert_eq!(
        rows(&conn, "SELECT folder_path FROM comics ORDER BY rowid"),
        [["/lib/单卷A"], ["/lib/单卷B"]]
    );
    assert_eq!(watched_folders(&conn), [["/lib"]]);
    assert!(legacy.exists());
    assert_eq!(
        entries_starting_with(&root, "library.json.migrated-"),
        migrated
    );
}

/// `tests/libraryStore.test.ts`:"损坏文件被移为 .corrupt-* 并空库启动"、"结构无效的记录视为损坏并
/// 空库启动"。导入对坏文件是关闭的:整个文件先校验,一个字段不对就一行都不写;文件被改名隔离,
/// 库以空库启动,而不是报错把用户挡在门外(`importLegacy` 的 `renameCorrupt` 路径)。
#[test]
fn malformed_legacy_json_fails_closed() {
    let cases: [(&str, String); 20] = [
        ("syntax error", "{not json".to_owned()),
        ("empty file", String::new()),
        ("not an object", "[1, 2]".to_owned()),
        (
            "version is not 1",
            legacy_file("[]", "[]").replace("\"version\":1", "\"version\":2"),
        ),
        (
            "version is a string",
            r#"{"version":"1","watchedFolders":[],"comics":[]}"#.to_owned(),
        ),
        ("watched folder is not a string", legacy_file("[123]", "[]")),
        (
            "watchedFolders is missing",
            r#"{"version":1,"comics":[]}"#.to_owned(),
        ),
        ("comics is not an array", legacy_file("[]", "{}")),
        ("empty comic record", legacy_file(WATCHED, "[{}]")),
        ("null comic record", legacy_file(WATCHED, "[null]")),
        (
            "imagePaths is a string",
            legacy_file(
                WATCHED,
                &format!(
                    "[{}]",
                    record("\"imagePaths\":[]", ",\"imagePaths\":\"nope\"")
                ),
            ),
        ),
        (
            "imagePaths has a number",
            legacy_file(
                WATCHED,
                &format!("[{}]", record("\"imagePaths\":[]", ",\"imagePaths\":[1]")),
            ),
        ),
        (
            "customTitle is a number",
            legacy_file(
                WATCHED,
                &format!("[{}]", record("", ",\"customTitle\":123")),
            ),
        ),
        (
            "author is an object",
            legacy_file(WATCHED, &format!("[{}]", record("", ",\"author\":{}"))),
        ),
        // `author` 允许缺失或字符串,null 不是合法值(`customTitle` 才是三态)
        (
            "author is null",
            legacy_file(WATCHED, &format!("[{}]", record("", ",\"author\":null"))),
        ),
        (
            "coverPath is missing",
            legacy_file(WATCHED, &format!("[{}]", record("\"coverPath\":null", ""))),
        ),
        (
            "pageCount is fractional",
            legacy_file(
                WATCHED,
                &format!("[{}]", record("\"pageCount\":0", ",\"pageCount\":1.5")),
            ),
        ),
        (
            "lastPageIndex is negative",
            legacy_file(
                WATCHED,
                &format!(
                    "[{}]",
                    record("\"lastPageIndex\":0", ",\"lastPageIndex\":-1")
                ),
            ),
        ),
        (
            "isFinished is a number",
            legacy_file(
                WATCHED,
                &format!("[{}]", record("\"isFinished\":false", ",\"isFinished\":0")),
            ),
        ),
        // 第一条记录合法也不行:监控目录和第一卷都不能漏进去
        (
            "second comic record is invalid",
            legacy_file(WATCHED, &format!("[{}, {{}}]", record("", ""))),
        ),
    ];

    for (name, json) in cases {
        let root = TempDir::new().unwrap();
        let legacy = common::legacy_json_path(root.path());
        fs::write(&legacy, &json).unwrap();

        // 不是启动错误:库照常打开,只是什么都没导入
        let conn = open(&root);

        assert_eq!(user_version(&conn), SCHEMA_VERSION, "{name}");
        for table in ["comics", "comic_pages", "series", "watched_folders"] {
            assert_eq!(
                rows(&conn, &format!("SELECT count(*) FROM {table}")),
                [["0"]],
                "{name}: {table}"
            );
        }
        // 文件被改名隔离,内容原样保留;也没有被当成成功导入
        assert!(!legacy.exists(), "{name}");
        let corrupt = entries_starting_with(&root, "library.json.corrupt-");
        assert_eq!(corrupt.len(), 1, "{name}: {corrupt:?}");
        millis_stamp(&corrupt[0], "library.json.corrupt-");
        assert_eq!(
            fs::read(root.path().join(&corrupt[0])).unwrap(),
            json.as_bytes(),
            "{name}"
        );
        assert!(
            entries_starting_with(&root, "library.json.migrated-").is_empty(),
            "{name}"
        );
    }
}

#[test]
fn v9_to_v10_adds_comic_info_columns_and_backs_up() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let v9 = common::build_v9_database(&path);
        insert_watched(&v9, "/comics");
        insert_v2_comic(&v9, "/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1");
    }

    let conn = open(&root);

    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    let columns = column_names(&conn, "comics");
    for column in [
        "comic_title",
        "comic_series",
        "comic_number",
        "comic_count",
        "comic_volume",
    ] {
        assert!(
            columns.contains(&column.to_string()),
            "missing column {column}: {columns:?}"
        );
    }
    assert_eq!(
        rows(
            &conn,
            "SELECT comic_title, comic_series, comic_number, comic_count, comic_volume FROM comics"
        ),
        [["<NULL>", "<NULL>", "<NULL>", "<NULL>", "<NULL>"]]
    );
    assert_eq!(
        rows(&conn, "SELECT folder_path, title FROM comics"),
        [["/comics/SeriesA/Vol1", "Vol1"]]
    );
    let backup = root.path().join("library.sqlite.v9.bak");
    assert_eq!(sqlite_user_version(&backup), 9);
    let backup_conn = Connection::open(&backup).unwrap();
    assert!(!column_names(&backup_conn, "comics").contains(&"comic_title".to_string()));
}

#[test]
fn v10_to_v11_adds_hidden_at_annotations_tags_and_backs_up() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let v10 = common::build_v10_database(&path);
        insert_watched(&v10, "/comics");
        insert_v2_comic(&v10, "/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1");
    }

    let conn = open(&root);

    assert_eq!(user_version(&conn), 11);
    let columns = column_names(&conn, "comics");
    assert!(columns.contains(&"hidden_at".to_owned()));
    assert_eq!(
        rows(&conn, "SELECT comic_title, hidden_at FROM comics"),
        [["<NULL>", "<NULL>"]]
    );
    assert_eq!(
        column_names(&conn, "epub_annotations"),
        [
            "id",
            "volume_path",
            "cfi",
            "excerpt",
            "note",
            "color",
            "created_at",
            "updated_at"
        ]
    );
    assert_eq!(
        column_names(&conn, "tag_meta"),
        ["name", "color", "updated_at"]
    );
    assert_eq!(
        foreign_keys(&conn, "hidden_pages"),
        [[
            "0",
            "0",
            "comics",
            "volume_path",
            "folder_path",
            "CASCADE",
            "CASCADE",
            "NONE"
        ]]
    );
    // 外键开着:批注随卷级联删除,同一卷同一 CFI 只能有一条
    conn.execute(
        "INSERT INTO epub_annotations (volume_path, cfi, excerpt, note, color, created_at, updated_at)
         VALUES ('/comics/SeriesA/Vol1', 'epubcfi(/6/4)', '摘录', '笔记', '#E9C46A',
                 '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
        [],
    )
    .unwrap();
    let duplicate = conn.execute(
        "INSERT INTO epub_annotations (volume_path, cfi, excerpt, color, created_at, updated_at)
         VALUES ('/comics/SeriesA/Vol1', 'epubcfi(/6/4)', '重复', '#E9C46A',
                 '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
        [],
    );
    assert!(is_constraint_violation(&duplicate.unwrap_err()));
    conn.execute(
        "INSERT INTO tag_meta (name, color, updated_at)
         VALUES ('奇幻', '#4E6B54', '2026-01-02T00:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "DELETE FROM comics WHERE folder_path = '/comics/SeriesA/Vol1'",
        [],
    )
    .unwrap();
    assert_eq!(
        rows(&conn, "SELECT count(*) FROM epub_annotations"),
        [["0"]]
    );
    assert_eq!(rows(&conn, "SELECT count(*) FROM tag_meta"), [["1"]]);

    let backup = root.path().join("library.sqlite.v10.bak");
    assert_eq!(sqlite_user_version(&backup), 10);
    let backup_conn = Connection::open(&backup).unwrap();
    assert!(!column_names(&backup_conn, "comics").contains(&"hidden_at".to_owned()));
    assert!(!table_exists(&backup_conn, "epub_annotations"));
    assert!(!table_exists(&backup_conn, "tag_meta"));
}

#[test]
fn fresh_schema_includes_comic_info_columns() {
    let conn = Connection::open_in_memory().unwrap();
    create_schema(&conn).unwrap();
    let columns = column_names(&conn, "comics");
    for column in [
        "comic_title",
        "comic_series",
        "comic_number",
        "comic_count",
        "comic_volume",
        "hidden_at",
    ] {
        assert!(
            columns.contains(&column.to_string()),
            "missing column {column}: {columns:?}"
        );
    }
    assert!(table_exists(&conn, "epub_annotations"));
    assert!(table_exists(&conn, "tag_meta"));
    assert_eq!(schema_objects(&conn, "table"), V11_TABLES);
    assert_eq!(schema_objects(&conn, "index"), V11_INDEXES);
}

/// 每个入口版本经 `open_library` 都升到同一套 v11 结构,行不丢,迁移前各留一份
/// `library.sqlite.v5.bak` / `.v6.bak` / `.v7.bak` / `.v8.bak` / `.v9.bak` / `.v10.bak`。`series_id` 只在 v5 → v6 这一步分配:
/// v1–v5 的系列在这一路里拿到它,v6 起的库早已带着自己的 `series_id`(v6 → v11 不碰系列身份)。
#[test]
fn every_old_version_chains_to_the_v11_schema() {
    for version in 1..SCHEMA_VERSION {
        let root = TempDir::new().unwrap();
        {
            let old = common::build_version_database(&common::library_path(root.path()), version);
            insert_watched(&old, "/comics/SeriesA");
            if version == 1 {
                insert_v1_comic(&old, "/comics/SeriesA/Vol1", "Vol1");
            } else {
                insert_v2_comic(&old, "/comics/SeriesA/Vol1", "/comics/SeriesA", "Vol1");
                let own_id = if version >= 6 {
                    ", '22222222-2222-4222-8222-222222222222'"
                } else {
                    ""
                };
                let id_column = if version >= 6 { ", series_id" } else { "" };
                old.execute(
                    &format!(
                        "INSERT INTO series (series_path, title{id_column})
                         VALUES ('/comics/SeriesA', 'SeriesA'{own_id})"
                    ),
                    [],
                )
                .unwrap();
            }
        }

        let conn = open(&root);

        assert_eq!(user_version(&conn), SCHEMA_VERSION, "from v{version}");
        assert_eq!(
            schema_objects(&conn, "table"),
            V11_TABLES,
            "from v{version}"
        );
        assert_eq!(
            schema_objects(&conn, "index"),
            V11_INDEXES,
            "from v{version}"
        );
        assert_eq!(
            rows(
                &conn,
                "SELECT folder_path, series_path, title, sort_order, kind FROM comics"
            ),
            [[
                "/comics/SeriesA/Vol1",
                "/comics/SeriesA",
                "Vol1",
                "0",
                "images"
            ]],
            "from v{version}"
        );
        assert_eq!(
            rows(
                &conn,
                "SELECT series_path, title, custom_title, author FROM series"
            ),
            [["/comics/SeriesA", "SeriesA", "<NULL>", ""]],
            "from v{version}"
        );
        assert_eq!(
            watched_folders(&conn),
            [["/comics/SeriesA"]],
            "from v{version}"
        );
        let series_id: String = conn
            .query_row("SELECT series_id FROM series", [], |row| row.get(0))
            .unwrap();
        if version >= 6 {
            assert_eq!(
                series_id, "22222222-2222-4222-8222-222222222222",
                "from v{version}"
            );
        } else {
            assert_is_v4_uuid(&series_id);
        }
        // 迁移前的备份,而且只有这一份。文件名沿用 Electron 的叫法:`backupBeforeV6` 给
        // v1–v5 的库都写 `.v5.bak`(名字是"v6 之前",不是文件实际的版本),v6、v7、v8 各用自己的
        // 版本号;备份文件本身仍是入口版本的那个库
        let backup_name = format!("library.sqlite.v{}.bak", version.max(5));
        let backups: Vec<String> = entries_starting_with(&root, "library.sqlite.")
            .into_iter()
            .filter(|name| name.ends_with(".bak"))
            .collect();
        assert_eq!(backups, [backup_name.as_str()], "from v{version}");
        assert_eq!(
            sqlite_user_version(&root.path().join(&backup_name)),
            version,
            "from v{version}"
        );
    }
}

/// `migrateV6`、`migrateV7` 之前的步骤都是 `ALTER TABLE`,只能跑一次;所以链路必须在
/// 一个事务里跑完,失败了整体回滚,不会留下升了一半的库。`hidden_pages` 的 DDL 全是
/// `IF NOT EXISTS`,重复执行无害。
#[test]
fn only_the_hidden_pages_step_is_repeatable() {
    let root = TempDir::new().unwrap();
    let conn = common::build_v4_database(&common::library_path(root.path()));
    insert_v4_volume(&conn);

    run_migration(&conn, migrate_v4_to_v5);
    let repeated = migration_error(&conn, migrate_v4_to_v5);
    assert!(
        repeated.to_string().contains("duplicate column name"),
        "{repeated}"
    );

    run_migration(&conn, migrate_v5_to_v6);
    let repeated = migration_error(&conn, migrate_v5_to_v6);
    assert!(
        repeated.to_string().contains("duplicate column name"),
        "{repeated}"
    );

    assert!(!table_exists(&conn, "hidden_pages"));
    run_migration(&conn, migrate_v6_to_v7);
    run_migration(&conn, migrate_v6_to_v7);
    assert!(table_exists(&conn, "hidden_pages"));
    // v7 → v8、v8 → v9 同样全是 `IF NOT EXISTS`,可重复执行
    assert!(!table_exists(&conn, "settings"));
    run_migration(&conn, migrate_v7_to_v8);
    run_migration(&conn, migrate_v7_to_v8);
    assert!(table_exists(&conn, "settings"));
    assert!(!table_exists(&conn, "reading_sessions"));
    run_migration(&conn, migrate_v8_to_v9);
    run_migration(&conn, migrate_v8_to_v9);
    assert!(table_exists(&conn, "reading_sessions"));
    // v9 → v10、v10 → v11 的 `ALTER TABLE` 不可重复执行
    assert!(!column_names(&conn, "comics").contains(&"comic_title".to_owned()));
    run_migration(&conn, migrate_v9_to_v10);
    assert!(column_names(&conn, "comics").contains(&"comic_title".to_owned()));
    let repeated = migration_error(&conn, migrate_v9_to_v10);
    assert!(
        repeated.to_string().contains("duplicate column name"),
        "{repeated}"
    );
    assert!(!column_names(&conn, "comics").contains(&"hidden_at".to_owned()));
    assert!(!table_exists(&conn, "epub_annotations"));
    assert!(!table_exists(&conn, "tag_meta"));
    run_migration(&conn, migrate_v10_to_v11);
    assert!(column_names(&conn, "comics").contains(&"hidden_at".to_owned()));
    assert!(table_exists(&conn, "epub_annotations"));
    assert!(index_exists(&conn, "idx_epub_annotations_volume"));
    assert!(table_exists(&conn, "tag_meta"));
    let repeated = migration_error(&conn, migrate_v10_to_v11);
    assert!(
        repeated.to_string().contains("duplicate column name"),
        "{repeated}"
    );
    // 回滚的重复执行没有动到数据
    assert_eq!(
        rows(&conn, "SELECT volume_path, page_index FROM bookmarks"),
        [["/comics/SeriesA/Vol1", "2"]]
    );
}

/// 迁移中途出错:库回到迁移前的样子,版本号不变,报的是底层错误原文。
#[test]
fn failed_migration_rolls_back_everything() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    {
        let v5 = common::build_v5_database(&path);
        insert_v4_volume(&v5);
        // 一个抢先占位的 tags 表:v5 → v6 跑完八条 ALTER TABLE 之后建表时撞上
        v5.execute_batch("CREATE TABLE tags (id INTEGER PRIMARY KEY)")
            .unwrap();
    }

    let error = open_library(&path, &common::legacy_json_path(root.path())).unwrap_err();

    assert!(matches!(
        error,
        itsuka_comic_lib::library::LibraryError::Sqlite(_)
    ));
    assert!(error.to_string().contains("already exists"), "{error}");
    // 备份不受影响,已经在迁移之前写好
    assert_eq!(
        sqlite_user_version(&root.path().join("library.sqlite.v5.bak")),
        5
    );

    let conn = Connection::open(&path).unwrap();
    assert_eq!(user_version(&conn), 5);
    assert_eq!(
        column_names(&conn, "series"),
        ["series_path", "title", "custom_title", "author"]
    );
    assert!(!column_names(&conn, "comics").contains(&"author_auto".to_owned()));
    assert!(!table_exists(&conn, "hidden_pages"));
    assert!(!table_exists(&conn, "settings"));
    // 行与占位的表都原样保留
    assert_eq!(
        rows(&conn, "SELECT volume_path, page_index FROM bookmarks"),
        [["/comics/SeriesA/Vol1", "2"]]
    );
    assert_eq!(rows(&conn, "SELECT count(*) FROM tags"), [["0"]]);
    drop(conn);

    // 没有留下升了一半的状态:挪开障碍再打开,一次走完整条链
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("DROP TABLE tags").unwrap();
    drop(conn);
    let conn = open(&root);
    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert_eq!(
        column_names(&conn, "tags"),
        ["id", "name"],
        "the table is now the migrated one"
    );
    assert_eq!(
        rows(&conn, "SELECT volume_path, page_index FROM bookmarks"),
        [["/comics/SeriesA/Vol1", "2"]]
    );
}

/// 备份是 best-effort:写不出 `.bak` 只记日志,迁移照常进行。
#[test]
fn backup_failure_does_not_block_migration() {
    let root = TempDir::new().unwrap();
    let path = common::library_path(root.path());
    drop(common::build_v5_database(&path));
    // 备份目标被一个同名目录占住,复制必然失败
    fs::create_dir(root.path().join("library.sqlite.v5.bak")).unwrap();

    let conn = open(&root);

    assert_eq!(user_version(&conn), SCHEMA_VERSION);
    assert_eq!(schema_objects(&conn, "table"), V11_TABLES);
}

/// `tests/libraryStore.test.ts` 的 `legacyRecord()`:一条合法的旧卷记录,`watched` 为
/// `["/lib"]` 的整份文件。`remove` 是要从默认字段里拿掉的那一个,`extra` 是追加在末尾的
/// 字段(自带前导逗号),用来造出各种不合法的记录。
const WATCHED: &str = r#"["/lib"]"#;

fn record(remove: &str, extra: &str) -> String {
    let base = "\"folderPath\":\"/r/A\",\"title\":\"A\",\"coverPath\":null,\"imagePaths\":[],\
                \"pageCount\":0,\"lastPageIndex\":0,\"progress\":0,\"lastReadAt\":null,\
                \"isFinished\":false,\"isMissing\":false,\"addedAt\":\"2026-01-01T00:00:00.000Z\"";
    // `remove` 是 `"字段":默认值`;空串表示不删字段(不能拿空模式去 replace,那会删掉所有逗号)
    let fields = if remove.is_empty() {
        base.to_owned()
    } else {
        base.replace(&format!("{remove},"), "")
    };
    format!("{{{fields}{extra}}}")
}

fn legacy_file(watched: &str, comics: &str) -> String {
    format!(r#"{{"version":1,"watchedFolders":{watched},"comics":{comics}}}"#)
}
