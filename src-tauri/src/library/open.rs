//! 打开书库数据库,对应 `LibraryStore` 的构造函数。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, ErrorCode};

use super::error::LibraryError;
use super::migrate::init_schema;

/// 每个连接都要设的三个 pragma,顺序与 `LibraryStore` 构造函数一致。
const PRAGMAS: &str = "
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
";

/// 打开 `path` 上的书库:建父目录、开库、设 pragma、把 schema 升到当前版本。
///
/// 返回的连接已经可以直接用;任何一步失败都不会留下打开的句柄。
pub fn open_library(path: &Path, legacy_json: &Path) -> Result<Connection, LibraryError> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent)?;
    }
    let mut conn = open_connection(path)?;
    conn.execute_batch(PRAGMAS)?;
    init_schema(&mut conn, legacy_json)?;
    Ok(conn)
}

/// 开库并确认它真的是一个 SQLite 文件;坏文件先隔离,再重新开一个空库。
fn open_connection(path: &Path) -> Result<Connection, LibraryError> {
    let conn = Connection::open(path)?;
    match check_readable(&conn) {
        Ok(()) => Ok(conn),
        Err(error) if is_not_a_database(&error) => {
            // 先放开坏文件的句柄,再改名
            drop(conn);
            quarantine(path);
            let conn = Connection::open(path)?;
            check_readable(&conn)?;
            Ok(conn)
        }
        Err(error) => Err(error.into()),
    }
}

/// SQLite 开库是惰性的,`Connection::open` 并不读文件。
/// 这里读一次 schema 让坏文件当场暴露,而不是拖到后面某条语句才报错。
fn check_readable(conn: &Connection) -> rusqlite::Result<()> {
    conn.query_row("PRAGMA schema_version", [], |_| Ok(()))
}

fn is_not_a_database(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(code, _) if code.code == ErrorCode::NotADatabase
    )
}

/// 把坏文件连同 WAL 旁车文件改名为 `<name>.corrupt-<millis>`,与 `openDatabase` 一致。
/// 文件不存在或无法改名时继续建新库。
///
/// 改名发生在坏连接关闭之后:SQLite 关连接时会自己清掉空的或头部无效的 WAL(连同 shm),
/// 所以旁车文件只隔离此时还留在盘上的那些。
fn quarantine(path: &Path) {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since_epoch| since_epoch.as_millis())
        .unwrap_or(0);
    for suffix in ["", "-wal", "-shm"] {
        let source = append(path, suffix);
        let target = append(&source, &format!(".corrupt-{millis}"));
        let _ = std::fs::rename(&source, &target);
    }
}

/// 模板字符串的 `${path}${suffix}`:直接拼在路径末尾,不是 `with_extension`。
fn append(path: &Path, suffix: &str) -> PathBuf {
    let mut os_string: OsString = path.as_os_str().to_os_string();
    os_string.push(suffix);
    PathBuf::from(os_string)
}
