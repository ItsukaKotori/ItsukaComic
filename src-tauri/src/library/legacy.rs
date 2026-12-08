//! v0 路径:导入 Electron 0.4 之前的 JSON 书库,对应 `libraryStore.ts` 的
//! `importLegacy`、`isValidLegacy`、`isComicRecord` 与 `renameCorrupt`。

use std::fs;
use std::path::Path;

use rusqlite::{Connection, params};
use serde_json::{Map, Value};

use super::LibraryError;
use crate::clock::now_millis;
use crate::paths::append;

/// 导入 `path` 上的旧 JSON 书库,返回是否真的导入了。
///
/// 文件不存在:不导入。不是合法 JSON、或者结构不符合 `LegacyLibraryFile`
/// (`{ version: 1, watchedFolders: string[], comics: LegacyComicRecord[] }`):不导入,
/// 把文件改名为 `<path>.corrupt-<millis>`(改名失败则保留原文件),库按空库启动,
/// 与 Electron 一样不把它当成启动错误。整个文件先校验再写入,不会出现只导入一半的行。
///
/// 在调用方的事务里执行。
pub fn import_legacy_json(conn: &Connection, path: &Path) -> Result<bool, LibraryError> {
    // `existsSync`:文件不存在就不导入,也不算损坏
    if !path.exists() {
        return Ok(false);
    }
    let library = match fs::read(path).ok().and_then(|bytes| parse_legacy(&bytes)) {
        Some(library) => library,
        None => {
            rename_corrupt(path);
            return Ok(false);
        }
    };

    let mut insert_folder =
        conn.prepare("INSERT OR IGNORE INTO watched_folders(path) VALUES (?1)")?;
    let mut insert_comic = conn.prepare_cached(
        "INSERT OR REPLACE INTO comics (
           folder_path, title, custom_title, author, cover_path, page_count,
           last_page_index, progress, last_read_at, is_finished, is_missing, added_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )?;
    let mut insert_page = conn.prepare_cached(
        "INSERT OR REPLACE INTO comic_pages(folder_path, page_index, path)
         VALUES (?1, ?2, ?3)",
    )?;

    for folder in &library.watched_folders {
        insert_folder.execute([folder])?;
    }
    for comic in &library.comics {
        // Electron 只校验 pageCount,写入时用的是 imagePaths 的长度
        insert_comic.execute(params![
            comic.folder_path.as_str(),
            comic.title.as_str(),
            comic.custom_title.as_deref(),
            comic.author.as_deref().unwrap_or(""),
            comic.cover_path.as_deref(),
            comic.image_paths.len() as i64,
            comic.last_page_index,
            comic.progress,
            comic.last_read_at.as_deref(),
            comic.is_finished as i64,
            comic.is_missing as i64,
            comic.added_at.as_str(),
        ])?;
        for (index, page) in comic.image_paths.iter().enumerate() {
            insert_page.execute(params![
                comic.folder_path.as_str(),
                index as i64,
                page.as_str()
            ])?;
        }
    }
    Ok(true)
}

/// `renameCorrupt`:改名为 `<path>.corrupt-<millis>`;无法改名时保留原文件。
fn rename_corrupt(path: &Path) {
    let _ = fs::rename(path, append(path, &format!(".corrupt-{}", now_millis())));
}

/// `LegacyLibraryFile`:校验通过的旧 JSON 书库。
struct LegacyLibrary {
    watched_folders: Vec<String>,
    comics: Vec<LegacyComic>,
}

/// `LegacyComicRecord`:校验通过的一条旧卷记录。
struct LegacyComic {
    folder_path: String,
    title: String,
    custom_title: Option<String>,
    author: Option<String>,
    cover_path: Option<String>,
    image_paths: Vec<String>,
    last_page_index: i64,
    progress: f64,
    last_read_at: Option<String>,
    is_finished: bool,
    is_missing: bool,
    added_at: String,
}

/// JSON 对象在 `serde_json` 里的样子;字段缺失就是 JS 的 `undefined`。
type Record = Map<String, Value>;

/// `readFileSync(path, 'utf8')` + `JSON.parse` + `isValidLegacy`:读不出、不是 JSON、
/// 或者结构不符合 `LegacyLibraryFile` 都返回 `None`。
///
/// Node 按 utf8 读文件时不会因为坏字节报错,而是换成 U+FFFD;这里用同样的方式解码,
/// 坏字节只会影响后面的 JSON 解析,而不会在解码这一步就出错。
fn parse_legacy(bytes: &[u8]) -> Option<LegacyLibrary> {
    let value: Value = serde_json::from_str(&String::from_utf8_lossy(bytes)).ok()?;
    let library = value.as_object()?;

    // `lib.version === 1`
    if number(library, "version")? != 1.0 {
        return None;
    }
    let watched_folders = string_array(library.get("watchedFolders")?)?;
    let comics = library
        .get("comics")?
        .as_array()?
        .iter()
        .map(comic_record)
        .collect::<Option<Vec<_>>>()?;
    Some(LegacyLibrary {
        watched_folders,
        comics,
    })
}

/// `isComicRecord`:逐字段照 `libraryStore.ts` 的条件校验。
fn comic_record(value: &Value) -> Option<LegacyComic> {
    let record = value.as_object()?;
    // 只校验、不使用:写入时 `page_count` 取 `imagePaths` 的长度
    non_negative_integer(record, "pageCount")?;
    Some(LegacyComic {
        folder_path: text(record, "folderPath")?.to_owned(),
        title: text(record, "title")?.to_owned(),
        // `undefined`、`null` 或字符串
        custom_title: optional_text(record, "customTitle")?,
        // `undefined` 或字符串;`null` 不合法
        author: optional_string(record, "author")?,
        // 必须存在,但可以是 `null`
        cover_path: nullable_text(record, "coverPath")?,
        image_paths: string_array(record.get("imagePaths")?)?,
        last_page_index: non_negative_integer(record, "lastPageIndex")?,
        progress: number(record, "progress")?,
        last_read_at: nullable_text(record, "lastReadAt")?,
        is_finished: boolean(record, "isFinished")?,
        is_missing: boolean(record, "isMissing")?,
        added_at: text(record, "addedAt")?.to_owned(),
    })
}

/// `typeof c[field] === 'string'`
fn text<'a>(record: &'a Record, field: &str) -> Option<&'a str> {
    record.get(field)?.as_str()
}

/// `c[field] === undefined || c[field] === null || typeof c[field] === 'string'`
fn optional_text(record: &Record, field: &str) -> Option<Option<String>> {
    match record.get(field) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(value)) => Some(Some(value.clone())),
        Some(_) => None,
    }
}

/// `c[field] === undefined || typeof c[field] === 'string'`;与 `optional_text` 不同,
/// `null` 不是合法值(`isComicRecord` 对 `author` 就是这么写的)。
fn optional_string(record: &Record, field: &str) -> Option<Option<String>> {
    match record.get(field) {
        None => Some(None),
        Some(Value::String(value)) => Some(Some(value.clone())),
        Some(_) => None,
    }
}

/// `c[field] === null || typeof c[field] === 'string'`,字段必须存在。
fn nullable_text(record: &Record, field: &str) -> Option<Option<String>> {
    match record.get(field) {
        Some(Value::Null) => Some(None),
        Some(Value::String(value)) => Some(Some(value.clone())),
        _ => None,
    }
}

/// `isStringArray(value)`
fn string_array(value: &Value) -> Option<Vec<String>> {
    value
        .as_array()?
        .iter()
        .map(|item| item.as_str().map(str::to_owned))
        .collect()
}

/// `typeof c[field] === 'number' && Number.isFinite(c[field])`:JSON 解析出来的数字
/// 都是有限的,后半个条件恒成立。
fn number(record: &Record, field: &str) -> Option<f64> {
    record.get(field)?.as_f64()
}

/// `Number.isInteger(c[field]) && c[field] >= 0`。JS 的数字都是 double:
/// JSON 里的 `1.0` 和 `1` 一样是整数。
fn non_negative_integer(record: &Record, field: &str) -> Option<i64> {
    let value = number(record, field)?;
    (value.fract() == 0.0 && value >= 0.0).then_some(value as i64)
}

/// `typeof c[field] === 'boolean'`
fn boolean(record: &Record, field: &str) -> Option<bool> {
    record.get(field)?.as_bool()
}

#[cfg(test)]
mod tests {
    use super::parse_legacy;
    use serde_json::json;

    /// `tests/libraryStore.test.ts` 的 `legacyRecord()`:一条合法的旧卷记录。
    fn valid_record() -> serde_json::Value {
        json!({
            "folderPath": "/r/A",
            "title": "A",
            "coverPath": "/r/A/1.webp",
            "imagePaths": ["/r/A/1.webp", "/r/A/2.webp"],
            "pageCount": 99,
            "lastPageIndex": 1,
            "progress": 0.25,
            "lastReadAt": "2026-01-02T00:00:00.000Z",
            "isFinished": false,
            "isMissing": true,
            "addedAt": "2026-01-01T00:00:00.000Z"
        })
    }

    fn valid_file(comics: serde_json::Value) -> serde_json::Value {
        json!({ "version": 1, "watchedFolders": ["/r"], "comics": comics })
    }

    #[test]
    fn accepts_a_well_formed_file() {
        let library = parse_legacy(valid_file(json!([valid_record()])).to_string().as_bytes())
            .expect("a valid file parses");

        assert_eq!(library.watched_folders, ["/r"]);
        assert_eq!(library.comics.len(), 1);
        let comic = &library.comics[0];
        assert_eq!(comic.folder_path, "/r/A");
        assert_eq!(comic.title, "A");
        // 自定义书名和作者是可缺省的
        assert_eq!(comic.custom_title, None);
        assert_eq!(comic.author, None);
        assert_eq!(comic.cover_path.as_deref(), Some("/r/A/1.webp"));
        assert_eq!(comic.image_paths, ["/r/A/1.webp", "/r/A/2.webp"]);
        assert_eq!(comic.last_page_index, 1);
        assert_eq!(comic.progress, 0.25);
        assert_eq!(
            comic.last_read_at.as_deref(),
            Some("2026-01-02T00:00:00.000Z")
        );
        assert!(!comic.is_finished);
        assert!(comic.is_missing);
        assert_eq!(comic.added_at, "2026-01-01T00:00:00.000Z");
    }

    /// `tests/libraryStore.test.ts`:"旧库记录缺少自定义书名/作者时补默认值"。
    /// `customTitle` 可以是 `undefined | null | string`;`author` 只能是 `undefined | string`
    /// (`c.author === undefined || typeof c.author === 'string'`,null 不合法)。
    /// `coverPath`/`lastReadAt` 必须存在,但可以为 null。
    #[test]
    fn optional_fields_take_undefined_or_a_string() {
        for (custom_title, author) in [(json!(null), json!("")), (json!("自定义"), json!("作者甲"))]
        {
            let mut record = valid_record();
            record["customTitle"] = custom_title.clone();
            record["author"] = author.clone();
            record["coverPath"] = serde_json::Value::Null;
            record["lastReadAt"] = serde_json::Value::Null;
            let library = parse_legacy(valid_file(json!([record])).to_string().as_bytes()).unwrap();
            let comic = &library.comics[0];
            assert_eq!(comic.custom_title.as_deref(), custom_title.as_str());
            assert_eq!(comic.author.as_deref(), author.as_str());
            assert_eq!(comic.cover_path, None);
            assert_eq!(comic.last_read_at, None);
        }
    }

    /// JS 的数字都是 double:`Number.isInteger(1.0)` 为真,和 JSON 里的 `1` 没有区别。
    #[test]
    fn json_numbers_are_doubles() {
        let mut file = valid_file(json!([valid_record()]));
        file["version"] = json!(1.0);
        file["comics"][0]["pageCount"] = json!(3.0);
        file["comics"][0]["lastPageIndex"] = json!(0.0);
        assert!(parse_legacy(file.to_string().as_bytes()).is_some());

        for (field, value) in [
            ("pageCount", json!(1.5)),
            ("pageCount", json!(-1)),
            ("lastPageIndex", json!(1.5)),
            ("lastPageIndex", json!(-0.5)),
        ] {
            let mut file = valid_file(json!([valid_record()]));
            file["comics"][0][field] = value.clone();
            assert!(
                parse_legacy(file.to_string().as_bytes()).is_none(),
                "{field}: {value}"
            );
        }
    }

    /// `tests/libraryStore.test.ts`:"结构无效的记录视为损坏并空库启动"。
    #[test]
    fn rejects_structurally_invalid_files() {
        fn file_with(set: impl FnOnce(&mut serde_json::Value)) -> serde_json::Value {
            let mut file = valid_file(json!([valid_record()]));
            set(&mut file);
            file
        }

        let mut bad = vec![
            json!(null),
            json!([1, 2]),
            json!({}),
            json!({ "version": 2, "watchedFolders": [], "comics": [] }),
            json!({ "version": "1", "watchedFolders": [], "comics": [] }),
            json!({ "watchedFolders": [], "comics": [] }),
            json!({ "version": 1, "comics": [] }),
            json!({ "version": 1, "watchedFolders": "/r", "comics": [] }),
            json!({ "version": 1, "watchedFolders": [123], "comics": [] }),
            json!({ "version": 1, "watchedFolders": [], "comics": {} }),
            json!({ "version": 1, "watchedFolders": [], "comics": [{}] }),
            json!({ "version": 1, "watchedFolders": [], "comics": [null] }),
            json!({ "version": 1, "watchedFolders": [], "comics": ["/r/A"] }),
        ];
        for key in ["version", "watchedFolders", "comics"] {
            bad.push(file_with(|file| file[key] = serde_json::Value::Null));
        }
        for (field, value) in [
            ("folderPath", json!(5)),
            ("title", json!(null)),
            ("coverPath", json!(5)),
            ("imagePaths", json!("nope")),
            ("imagePaths", json!([1])),
            ("imagePaths", json!([null])),
            ("imagePaths", json!({})),
            ("pageCount", json!("3")),
            ("pageCount", serde_json::Value::Null),
            ("lastPageIndex", json!("1")),
            ("progress", json!("0.5")),
            ("progress", serde_json::Value::Null),
            ("lastReadAt", json!(5)),
            ("isFinished", json!("true")),
            ("isFinished", json!(0)),
            ("isMissing", json!(1)),
            ("addedAt", json!(5)),
            ("addedAt", serde_json::Value::Null),
            ("customTitle", json!(123)),
            ("author", json!({})),
            // `author` 允许缺失或字符串,null 不是合法值(`customTitle` 才是三态)
            ("author", serde_json::Value::Null),
        ] {
            bad.push(file_with(|file| file["comics"][0][field] = value.clone()));
        }
        for field in [
            "folderPath",
            "title",
            "coverPath",
            "imagePaths",
            "pageCount",
            "lastPageIndex",
            "progress",
            "lastReadAt",
            "isFinished",
            "isMissing",
            "addedAt",
        ] {
            bad.push(file_with(|file| {
                file["comics"][0].as_object_mut().unwrap().remove(field);
            }));
        }

        for bad in bad {
            assert!(parse_legacy(bad.to_string().as_bytes()).is_none(), "{bad}");
        }
    }

    #[test]
    fn malformed_json_is_rejected() {
        // Node 的 utf8 读取不会去掉 BOM,`JSON.parse` 遇到它同样报 SyntaxError
        for text in ["", "{not json", "1", "\"x\"", "null", "[1,]", "\u{FEFF}{}"] {
            assert!(parse_legacy(text.as_bytes()).is_none(), "{text:?}");
        }
    }

    /// Node 按 utf8 读文件时不会因为坏字节报错,而是换成 U+FFFD,之后 `JSON.parse` 照常进行。
    #[test]
    fn invalid_utf8_is_replaced_not_rejected() {
        let bytes = b"{\"version\":1,\"watchedFolders\":[\"/lib/\xff\"],\"comics\":[]}";
        let library = parse_legacy(bytes).expect("the file is still JSON");
        assert_eq!(library.watched_folders, ["/lib/\u{FFFD}"]);
    }
}
