//! Electron(Chromium)localStorage 的 best-effort 迁移。
//!
//! Chromium 把 localStorage 存在 `Local Storage/leveldb` 里。键是
//! `_<origin>\x00\x01<键名>`,值是 `0x00`(UTF-8)或 `0x01`(UTF-16BE)加内容;
//! 没有这两个前缀的旧值按 UTF-8 解。只搬 ItsukaComic 认识的那几个键,
//! 其余一概忽略。
//!
//! 这一步是尽力而为:库不存在、读坏了都只算「跳过」,不能让首次启动失败。
//! 源目录绝不直接打开:先把 leveldb 目录复制到临时目录再读副本,
//! 因为 rusty-leveldb 没有只读模式,打开会拿 LOCK、写 LOG,甚至压缩、删文件。

use std::path::Path;

use rusqlite::Connection;
use rusty_leveldb::LdbIterator;

use super::settings::set_setting;

/// 迁移结果的标记键,写在 `settings` 表里。
pub const MARKER_KEY: &str = "migration.local-storage";

/// 读源库失败的原因,决定标记怎么写。
enum StoreError {
    /// 根本没有 `<data_dir>/Local Storage`:这台机器没跑过 Electron,永久跳过。
    Missing,

    /// 目录在,但复制/打开/遍历失败:可能被占用或损坏,标记不写,下次再试。
    Unreadable,
}

/// Chromium 认的全局偏好键。
const GLOBAL_KEYS: [&str; 4] = [
    "itsuka.reading-mode",
    "itsuka.reading-direction",
    "itsuka.library-filters",
    "itsuka.library-filters-collapsed",
];

/// 每卷阅读偏好的前缀与后缀:`itsuka.reader.<encodeURIComponent(volume)>.<后缀>`。
const READER_PREFIX: &str = "itsuka.reader.";
const READER_SUFFIXES: [&str; 5] = ["mode", "direction", "zoom", "theme", "font"];

/// 解开一条 Chromium localStorage 记录;未知键与坏记录返回 `None`。
pub fn decode_local_storage_entry(key: &[u8], value: &[u8]) -> Option<(String, String)> {
    let rest = key.strip_prefix(b"_")?;
    // 跳过 origin,直到 `\x00\x01` 版本分隔符
    let separator = rest.windows(2).position(|window| window == b"\x00\x01")?;
    let name = std::str::from_utf8(&rest[separator + 2..]).ok()?;
    if !is_imported_key(name) {
        return None;
    }
    Some((name.to_string(), decode_value(value)?))
}

/// 迁移 `<data_dir>/Local Storage/leveldb` 里的偏好,返回导入的条数。
///
/// 标记规则:源目录不存在 → 写 `skipped`;源目录在但读不了 → 不写标记,下次重试;
/// 成功读完(哪怕 0 条)→ 写 `done`。任何 LevelDB 错误都返回 `0`。
pub fn migrate_local_storage(conn: &Connection, data_dir: &Path) -> usize {
    migrate_and_record(conn, data_dir).unwrap_or(0)
}

/// 迁移并写标记:`Some(导入条数)` 表示跑完了,`None` 表示这次跳过。
pub(super) fn migrate_and_record(conn: &Connection, data_dir: &Path) -> Option<usize> {
    let entries = match collect_entries(data_dir) {
        Ok(entries) => entries,
        Err(StoreError::Missing) => {
            let _ = set_setting(conn, MARKER_KEY, Some("skipped"));
            return None;
        }
        // 暂时读不了:不写标记,下次启动再试
        Err(StoreError::Unreadable) => return None,
    };
    let mut imported = 0;
    for (key, value) in entries {
        if set_setting(conn, &key, Some(&value)).is_ok() {
            imported += 1;
        }
    }
    let _ = set_setting(conn, MARKER_KEY, Some("done"));
    Some(imported)
}

/// 把源库复制到临时目录,打开副本并收集所有认得的键;源目录只读不写。
fn collect_entries(data_dir: &Path) -> Result<Vec<(String, String)>, StoreError> {
    let directory = data_dir.join("Local Storage").join("leveldb");
    if !directory.is_dir() {
        return Err(StoreError::Missing);
    }
    let copy = copy_store(&directory).map_err(|_| StoreError::Unreadable)?;
    let options = rusty_leveldb::Options {
        create_if_missing: false,
        ..Default::default()
    };
    let mut db =
        rusty_leveldb::DB::open(copy.path(), options).map_err(|_| StoreError::Unreadable)?;
    let mut iter = db.new_iter().map_err(|_| StoreError::Unreadable)?;
    let mut entries: Vec<(String, String)> = Vec::new();
    while let Some((key, value)) = iter.next() {
        let Some((name, decoded)) = decode_local_storage_entry(&key, &value) else {
            continue;
        };
        // 迭代器可能给出同一个键的多个版本,后出现的覆盖先出现的
        match entries.iter_mut().find(|(existing, _)| existing == &name) {
            Some(entry) => entry.1 = decoded,
            None => entries.push((name, decoded)),
        }
    }
    Ok(entries)
}

/// 把 leveldb 目录里的平铺文件复制进一个新临时目录;副本随 `TempDir` 一起删掉。
fn copy_store(directory: &Path) -> std::io::Result<tempfile::TempDir> {
    let copy = tempfile::TempDir::new()?;
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            std::fs::copy(entry.path(), copy.path().join(entry.file_name()))?;
        }
    }
    Ok(copy)
}

/// 这个键是不是我们要搬的偏好。
fn is_imported_key(key: &str) -> bool {
    GLOBAL_KEYS.contains(&key)
        || READER_SUFFIXES.iter().any(|suffix| {
            key.strip_prefix(READER_PREFIX)
                .and_then(|rest| rest.strip_suffix(&format!(".{suffix}")))
                .is_some_and(|volume| !volume.is_empty())
        })
}

/// 解值:`0x00` = UTF-8,`0x01` = UTF-16BE,其他前缀按整段 UTF-8 解。
fn decode_value(value: &[u8]) -> Option<String> {
    match value.split_first()? {
        (0x00, rest) => String::from_utf8(rest.to_vec()).ok(),
        (0x01, rest) => decode_utf16be(rest),
        _ => String::from_utf8(value.to_vec()).ok(),
    }
}

/// 大端 UTF-16,奇数字节或非法代理对都算坏值。
fn decode_utf16be(bytes: &[u8]) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_be_bytes(*pair))
        .collect();
    String::from_utf16(&units).ok()
}

#[cfg(test)]
mod tests {
    use super::decode_local_storage_entry;

    /// Chromium 的键:`_<origin>\x00\x01<键名>`。
    fn chromium_key(name: &str) -> Vec<u8> {
        let mut key = b"_http://localhost\x00\x01".to_vec();
        key.extend_from_slice(name.as_bytes());
        key
    }

    #[test]
    fn decodes_utf8_value() {
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x00page"),
            Some(("itsuka.reading-mode".to_string(), "page".to_string()))
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.library-filters"), "夜读".as_bytes()),
            Some(("itsuka.library-filters".to_string(), "夜读".to_string())),
            "没有已知前缀的值按 UTF-8 解"
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x00"),
            Some(("itsuka.reading-mode".to_string(), String::new())),
            "0x00 后是合法的空串"
        );
    }

    #[test]
    fn decodes_utf16be_value() {
        let mut value = vec![0x01];
        for unit in "夜读".encode_utf16() {
            value.extend_from_slice(&unit.to_be_bytes());
        }
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reader.v.mode"), &value),
            Some(("itsuka.reader.v.mode".to_string(), "夜读".to_string()))
        );
    }

    #[test]
    fn ignores_unknown_keys() {
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.not-a-setting"), b"\x00x"),
            None
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reader.v.speed"), b"\x00x"),
            None,
            "reader 键只认 mode/direction/zoom/theme/font"
        );
        assert_eq!(
            decode_local_storage_entry(b"META:http://localhost", b"x"),
            None,
            "Chromium 的元数据键不以 _ 开头"
        );
        assert_eq!(
            decode_local_storage_entry(b"itsuka.reading-mode", b"\x00page"),
            None,
            "没有 Chromium 的 origin 前缀"
        );
    }

    #[test]
    fn returns_none_for_malformed_entry() {
        // 没有 \x00\x01 分隔
        assert_eq!(
            decode_local_storage_entry(b"_http://localhostitsuka.reading-mode", b"\x00x"),
            None
        );
        // 键名不是 UTF-8
        let mut bad_key = b"_http://localhost\x00\x01".to_vec();
        bad_key.extend_from_slice(&[0xff, 0xfe]);
        assert_eq!(decode_local_storage_entry(&bad_key, b"\x00x"), None);
        // 空值,连前缀字节都没有
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b""),
            None
        );
        // UTF-16BE 码元必须是偶数个字节
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x01\x00a\x00"),
            None
        );
        // 0x00 后不是合法 UTF-8
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x00\xff"),
            None
        );
    }
}
