//! v1–v4 的迁移函数,直接在 `BEGIN IMMEDIATE` 事务里调用。
//!
//! 完整的 v1→v8 链路要等 Task 7 把 v5–v7 接进 `init_schema`,那时再经 `open_library`
//! 端到端测试;这里逐步单独验证。期望值来自 `src/main/libraryStore.ts` 的 `initSchema`、
//! `groupExistingComics`、`assignInitialSortOrder`、`migrateBookmarks`,
//! 以及 `tests/libraryStore.test.ts` 里的同名场景。

mod common;

use itsuka_comic_lib::library::{
    assign_initial_sort_order, create_schema, group_existing_comics, migrate_v1_to_v2,
    migrate_v2_to_v3, migrate_v3_to_v4,
};
use rusqlite::types::Value;
use rusqlite::{Connection, params};
use tempfile::TempDir;

/// 在 `BEGIN IMMEDIATE` 里执行一步迁移并提交,与 `initSchema` 的调用方式一致。
fn run_migration(conn: &Connection, step: fn(&Connection) -> rusqlite::Result<()>) {
    conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    step(conn).unwrap();
    conn.execute_batch("COMMIT").unwrap();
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
