use std::path::{Component, Path, PathBuf};

pub const DEV_DATA_DIR_SUFFIX: &str = "-dev";

/// 解析默认数据目录: `<home>/Library/Application Support/ItsukaComic`。
pub fn default_data_dir(home: &Path) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join("ItsukaComic")
}

/// 解析数据目录:
/// 1. `ITSUKA_DATA_DIR` 非空白时优先，按绝对路径解析；
/// 2. 否则开发模式（未打包）用默认目录加 `-dev` 后缀，与正式版隔离；
/// 3. 正式版直接用默认目录。
pub fn resolve_data_dir(packaged: bool, default_path: &Path, env_dir: Option<&str>) -> PathBuf {
    let trimmed = env_dir.map(str::trim).filter(|dir| !dir.is_empty());
    if let Some(dir) = trimmed {
        return resolve_path(dir);
    }
    if !packaged {
        return append_dev_suffix(default_path);
    }
    default_path.to_path_buf()
}

/// 模板字符串的 `${path}${suffix}`:直接拼在路径末尾,不是 `with_extension`。
/// `library.sqlite` 加上 `-wal`、`.corrupt-<millis>`、`.v5.bak` 都用它。
pub(crate) fn append(path: &Path, suffix: &str) -> PathBuf {
    let mut os_string = path.as_os_str().to_os_string();
    os_string.push(suffix);
    PathBuf::from(os_string)
}

/// 把 `-dev` 直接拼在路径字符串末尾（等价于模板字符串拼接，而非 `with_extension`）。
fn append_dev_suffix(path: &Path) -> PathBuf {
    append(path, DEV_DATA_DIR_SUFFIX)
}

/// 匹配 Node 的 `path.resolve(value)`：相对路径基于当前目录解析并规范化。
pub(crate) fn resolve_path(value: &str) -> PathBuf {
    let path = Path::new(value);
    if path.is_absolute() {
        return normalize(path);
    }
    match std::env::current_dir() {
        Ok(cwd) => normalize(&cwd.join(path)),
        Err(_) => normalize(path),
    }
}

/// 匹配 Node 的 `path.normalize`：折叠 `.` 与 `..`、多余分隔符和结尾分隔符。
fn normalize(path: &Path) -> PathBuf {
    let mut components: Vec<Component> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match components.last() {
                Some(Component::Normal(_)) => {
                    components.pop();
                }
                // 已经到根，无法再向上。
                Some(Component::RootDir | Component::Prefix(_)) => {}
                _ => components.push(component),
            },
            component => components.push(component),
        }
    }
    let mut result = PathBuf::new();
    for component in components {
        result.push(component.as_os_str());
    }
    if result.as_os_str().is_empty() {
        result.push(".");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    const DEFAULT: &str = "/Users/u/Library/Application Support/ItsukaComic";

    #[test]
    fn appends_dev_suffix_when_unpackaged() {
        assert_eq!(DEV_DATA_DIR_SUFFIX, "-dev");
        assert_eq!(
            resolve_data_dir(false, Path::new(DEFAULT), None),
            PathBuf::from(format!("{DEFAULT}-dev"))
        );
    }

    #[test]
    fn keeps_default_when_packaged() {
        assert_eq!(
            resolve_data_dir(true, Path::new(DEFAULT), None),
            PathBuf::from(DEFAULT)
        );
    }

    #[test]
    fn env_dir_wins_and_resolves_relative_paths() {
        assert_eq!(
            resolve_data_dir(true, Path::new(DEFAULT), Some("/tmp/lib")),
            PathBuf::from("/tmp/lib")
        );
        assert_eq!(
            resolve_data_dir(false, Path::new(DEFAULT), Some("rel/data")),
            std::env::current_dir().unwrap().join("rel/data")
        );
    }

    #[test]
    fn treats_blank_env_dir_as_unset() {
        assert_eq!(
            resolve_data_dir(false, Path::new(DEFAULT), Some("   ")),
            PathBuf::from(format!("{DEFAULT}-dev"))
        );
        assert_eq!(
            resolve_data_dir(true, Path::new(DEFAULT), Some("")),
            PathBuf::from(DEFAULT)
        );
    }

    /// `${path}${suffix}` 直接拼在末尾:文件名里有几个点都不动它,不是 `with_extension`。
    #[test]
    fn append_is_a_template_string_not_with_extension() {
        let library = Path::new("/data/library.sqlite");
        assert_eq!(
            append(library, "-wal"),
            PathBuf::from("/data/library.sqlite-wal")
        );
        assert_eq!(
            append(library, ".v5.bak"),
            PathBuf::from("/data/library.sqlite.v5.bak")
        );
        assert_eq!(
            append(Path::new("/data/library.json"), ".migrated-123"),
            PathBuf::from("/data/library.json.migrated-123")
        );
        assert_eq!(
            append(Path::new("library"), ".bak"),
            PathBuf::from("library.bak")
        );
    }
}
