//! 打开书库数据库,对应 `LibraryStore` 的构造函数。

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, ErrorCode};

use super::error::LibraryError;
use super::migrate::init_schema;
use crate::clock::now_millis;
use crate::paths::append;

/// 锁等待上限(毫秒):在损坏探测之前就设好,避免并发锁直接触发 `SQLITE_BUSY`。
const BUSY_TIMEOUT_MS: u64 = 5000;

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

/// 严格打开:损坏时返回错误而不是隔离并新建空库(恢复备份与恢复后重开用)。
pub fn open_library_strict(path: &Path) -> Result<Connection, LibraryError> {
    let mut conn = open_connection_strict(path)?;
    conn.execute_batch(PRAGMAS)?;
    // 备份里的库已经迁移到当前版本;这里只兜底旧版本。
    init_schema(&mut conn, &path.with_file_name("library.json"))?;
    Ok(conn)
}

/// 打开并做完整性探测;不隔离、不新建。
pub fn open_connection_strict(path: &Path) -> Result<Connection, LibraryError> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))?;
    let check: String = conn.pragma_query_value(None, "quick_check", |row| row.get(0))?;
    if check != "ok" {
        return Err(LibraryError::Corrupt(format!(
            "sqlite quick_check failed: {check}"
        )));
    }
    Ok(conn)
}

/// 开库并确认它真的是一个可读的 SQLite 文件;坏文件先隔离,再重新开一个空库。
fn open_connection(path: &Path) -> Result<Connection, LibraryError> {
    match open_and_probe(path) {
        Ok(conn) => Ok(conn),
        Err(error) if is_corrupt(&error) => {
            // `open_and_probe` 返回错误时已释放坏连接的句柄,可以直接改名
            quarantine(path);
            Ok(open_and_probe(path)?)
        }
        Err(error) => Err(error.into()),
    }
}

/// 开库、先设 `busy_timeout`,再扫一次 `sqlite_master` 确认文件头和 schema 页都完好。
///
/// SQLite 开库是惰性的,`Connection::open` 并不读文件;只读文件头的 `PRAGMA schema_version`
/// 也查不出损坏的 schema 页。出错时 `conn` 会随函数返回立刻释放。
fn open_and_probe(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))?;
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
    Ok(conn)
}

fn is_corrupt(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(code, _)
            if matches!(code.code, ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)
    )
}

/// 把坏文件连同 WAL 旁车文件改名为 `<name>.corrupt-<millis>`,与 `openDatabase` 一致。
/// 文件不存在或无法改名时继续建新库。
///
/// 改名发生在坏连接关闭之后:SQLite 关连接时会自己清掉空的或头部无效的 WAL(连同 shm),
/// 所以旁车文件只隔离此时还留在盘上的那些。
fn quarantine(path: &Path) {
    let millis = now_millis();
    for suffix in ["", "-wal", "-shm"] {
        let source = append(path, suffix);
        let target = append(&source, &format!(".corrupt-{millis}"));
        let _ = std::fs::rename(&source, &target);
    }
}
