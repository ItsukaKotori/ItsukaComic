//! Electron(Chromium)localStorage 的 best-effort 迁移。
//!
//! Chromium 把 localStorage 存在 `Local Storage/leveldb` 里。键是
//! `_<origin>\x00<tag><键名>`,tag 为 `0x00`(UTF-16LE)或 `0x01`(Latin-1);
//! 值是同样的 tag 加内容,`0x00` = UTF-16LE,`0x01` = Latin-1(ISO-8859-1)。
//! 没有这两个前缀的旧值按 UTF-8 解。只搬 ItsukaComic 认识的那几个键,
//! 其余一概忽略。
//!
//! 这一步是尽力而为:库不存在、读坏了都只算「跳过」,不能让首次启动失败。
//! 源目录绝不直接打开:先把 leveldb 目录复制到临时目录再读副本,
//! 因为 rusty-leveldb 没有只读模式,打开会拿 LOCK、写 LOG,甚至压缩、删文件。

use std::io::ErrorKind;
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

    /// 目录在,但检查/复制/打开/遍历失败:可能无权限、被占用或损坏,记日志、不写标记,下次再试。
    Unreadable(String),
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
    // origin 以 NUL 结束,紧跟一个字节的编码 tag(`0x00` = UTF-16LE,`0x01` = Latin-1)
    let origin_end = rest.iter().position(|&byte| byte == 0x00)?;
    let (&tag, name_bytes) = rest[origin_end + 1..].split_first()?;
    let name = decode_tagged(tag, name_bytes)?;
    if !is_imported_key(&name) {
        return None;
    }
    Some((name, decode_value(value)?))
}

/// 迁移 `<data_dir>/Local Storage/leveldb` 里的偏好,返回导入的条数。
///
/// 标记规则:源目录不存在 → 写 `skipped`;源目录在但读不了 → 记日志、不写标记,下次重试;
/// 成功读完(哪怕 0 条)→ 写 `done`。任何 LevelDB 错误都返回 `0`。
pub fn migrate_local_storage(conn: &Connection, data_dir: &Path) -> usize {
    migrate_and_record(conn, data_dir).unwrap_or(0)
}

/// 迁移并写标记:`Some(导入条数)` 表示跑完了,`None` 表示这次跳过。
pub(super) fn migrate_and_record(conn: &Connection, data_dir: &Path) -> Option<usize> {
    let entries = match collect_entries(data_dir) {
        Ok(entries) => entries,
        Err(StoreError::Missing) => {
            if let Err(error) = set_setting(conn, MARKER_KEY, Some("skipped")) {
                eprintln!("failed to record localStorage migration marker: {error}");
            }
            return None;
        }
        // 暂时读不了:记日志、不写标记,下次启动再试
        Err(StoreError::Unreadable(reason)) => {
            eprintln!("failed to migrate Electron localStorage: {reason}");
            return None;
        }
    };
    let mut imported = 0;
    for (key, value) in entries {
        match set_setting(conn, &key, Some(&value)) {
            Ok(()) => imported += 1,
            Err(error) => {
                eprintln!("failed to migrate localStorage setting {key:?}: {error}");
            }
        }
    }
    if let Err(error) = set_setting(conn, MARKER_KEY, Some("done")) {
        eprintln!("failed to record localStorage migration marker: {error}");
    }
    Some(imported)
}

/// 把源库复制到临时目录,打开副本并收集所有认得的键;源目录只读不写。
fn collect_entries(data_dir: &Path) -> Result<Vec<(String, String)>, StoreError> {
    let directory = data_dir.join("Local Storage").join("leveldb");
    match std::fs::metadata(&directory) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Err(StoreError::Unreadable(format!(
                "{} is not a directory",
                directory.display()
            )));
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err(StoreError::Missing);
        }
        Err(error) => {
            return Err(StoreError::Unreadable(format!(
                "cannot inspect {}: {error}",
                directory.display()
            )));
        }
    }
    let copy = copy_store(&directory).map_err(|error| {
        StoreError::Unreadable(format!("cannot copy {}: {error}", directory.display()))
    })?;
    let options = rusty_leveldb::Options {
        create_if_missing: false,
        ..Default::default()
    };
    let mut db = rusty_leveldb::DB::open(copy.path(), options).map_err(|error| {
        StoreError::Unreadable(format!(
            "cannot open leveldb copy of {}: {error}",
            directory.display()
        ))
    })?;
    let mut iter = db.new_iter().map_err(|error| {
        StoreError::Unreadable(format!(
            "cannot iterate leveldb copy of {}: {error}",
            directory.display()
        ))
    })?;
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

/// 按 Chromium 的单字节编码 tag 解码:`0x00` = UTF-16LE,`0x01` = Latin-1。
fn decode_tagged(tag: u8, bytes: &[u8]) -> Option<String> {
    match tag {
        0x00 => decode_utf16le(bytes),
        0x01 => Some(bytes.iter().map(|&byte| byte as char).collect()),
        _ => None,
    }
}

/// 解值:`0x00` = UTF-16LE,`0x01` = Latin-1,其他前缀按整段 UTF-8 解。
fn decode_value(value: &[u8]) -> Option<String> {
    match value.split_first()? {
        (&tag @ (0x00 | 0x01), rest) => decode_tagged(tag, rest),
        _ => String::from_utf8(value.to_vec()).ok(),
    }
}

/// 小端 UTF-16,奇数字节或非法代理对都算坏值。
fn decode_utf16le(bytes: &[u8]) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    String::from_utf16(&units).ok()
}

#[cfg(test)]
mod tests {
    use super::decode_local_storage_entry;

    /// Chromium 的键:`_<origin>\x00\x01<键名>`(Latin-1 tag)。
    fn chromium_key(name: &str) -> Vec<u8> {
        let mut key = b"_http://localhost\x00\x01".to_vec();
        key.extend_from_slice(name.as_bytes());
        key
    }

    #[test]
    fn decodes_latin1_value() {
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x01scroll"),
            Some(("itsuka.reading-mode".to_string(), "scroll".to_string()))
        );
        // Latin-1 的 0xE9 是 é,不是 UTF-8 的两个字节
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.library-filters"), b"\x01caf\xe9"),
            Some(("itsuka.library-filters".to_string(), "café".to_string()))
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x01"),
            Some(("itsuka.reading-mode".to_string(), String::new())),
            "0x01 后是合法的空串"
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), "夜读".as_bytes()),
            Some(("itsuka.reading-mode".to_string(), "夜读".to_string())),
            "没有已知前缀的值按 UTF-8 解"
        );
    }

    #[test]
    fn decodes_utf16le_value() {
        let mut value = vec![0x00];
        for unit in "夜读".encode_utf16() {
            value.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reader.v.mode"), &value),
            Some(("itsuka.reader.v.mode".to_string(), "夜读".to_string()))
        );
    }

    /// 真实 Electron 数据里的字节:`_file://\x00\x01itsuka.reading-mode` + `\x01scroll`。
    #[test]
    fn decodes_the_real_chromium_scroll_value() {
        assert_eq!(
            decode_local_storage_entry(b"_file://\x00\x01itsuka.reading-mode", b"\x01scroll"),
            Some(("itsuka.reading-mode".to_string(), "scroll".to_string()))
        );
        // key tag 为 0x00 时键名按 UTF-16LE 编码
        let mut utf16_key = b"_file://\x00\x00".to_vec();
        for unit in "itsuka.reading-direction".encode_utf16() {
            utf16_key.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(
            decode_local_storage_entry(&utf16_key, b"\x01rtl"),
            Some(("itsuka.reading-direction".to_string(), "rtl".to_string()))
        );
        // key tag 为 0x01 时键名按 Latin-1 编码(0xE9 = é)
        assert_eq!(
            decode_local_storage_entry(
                b"_file://\x00\x01itsuka.reader.caf\xe9.theme",
                b"\x01sepia"
            ),
            Some(("itsuka.reader.café.theme".to_string(), "sepia".to_string()))
        );
    }

    #[test]
    fn ignores_unknown_keys() {
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.not-a-setting"), b"\x01x"),
            None
        );
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reader.v.speed"), b"\x01x"),
            None,
            "reader 键只认 mode/direction/zoom/theme/font"
        );
        assert_eq!(
            decode_local_storage_entry(b"META:http://localhost", b"x"),
            None,
            "Chromium 的元数据键不以 _ 开头"
        );
        assert_eq!(
            decode_local_storage_entry(b"itsuka.reading-mode", b"\x01page"),
            None,
            "没有 Chromium 的 origin 前缀"
        );
    }

    #[test]
    fn returns_none_for_malformed_entry() {
        // 没有结束 origin 的 NUL
        assert_eq!(
            decode_local_storage_entry(b"_http://localhostitsuka.reading-mode", b"\x01x"),
            None
        );
        // UTF-16LE key 必须按 UTF-16LE 解:奇数字节或直接塞入的 ASCII 字节都不认
        assert_eq!(
            decode_local_storage_entry(b"_http://localhost\x00\x00a", b"\x01x"),
            None
        );
        assert_eq!(
            decode_local_storage_entry(b"_file://\x00\x00itsuka.reading-direction", b"\x01rtl"),
            None
        );
        // 未知的 key tag
        assert_eq!(
            decode_local_storage_entry(b"_http://localhost\x00\x02itsuka.reading-mode", b"\x01x"),
            None
        );
        // 只有 NUL,没有 tag
        assert_eq!(
            decode_local_storage_entry(b"_http://localhost\x00", b"\x01x"),
            None
        );
        // 空值,连前缀字节都没有
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b""),
            None
        );
        // UTF-16LE 码元必须是偶数个字节
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\x00\x00a\x00"),
            None
        );
        // 没有前缀的旧值必须本身是合法 UTF-8
        assert_eq!(
            decode_local_storage_entry(&chromium_key("itsuka.reading-mode"), b"\xff"),
            None
        );
    }
}
