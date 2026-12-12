//! ItsukaComic 的 Tauri 入口:解析数据目录、打开书库、注册命令。

mod clock;
pub mod commands;
pub mod library;
pub mod paths;
pub mod scanner;
pub mod state;
pub mod watcher;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let home = dirs::home_dir().unwrap_or_else(|| {
        fail_startup("无法定位用户主目录，书库无法打开");
    });
    let default_dir = paths::default_data_dir(&home);
    let env_dir = std::env::var("ITSUKA_DATA_DIR").ok();
    let data_dir = paths::resolve_data_dir(runtime_packaged(), &default_dir, env_dir.as_deref());

    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        fail_startup(&format!("无法创建数据目录 {}：{error}", data_dir.display()));
    }

    // 与 Electron 相同:`library.json` 是旧版 JSON 书库,只在首次建库时导入。
    let library_path = data_dir.join("library.sqlite");
    let legacy_path = data_dir.join("library.json");
    let conn = library::open_library(&library_path, &legacy_path).unwrap_or_else(|error| {
        fail_startup(&format!("无法打开书库 {}：{error}", library_path.display()));
    });
    library::run_first_run(&conn, &data_dir);

    let state = AppState::new(conn);
    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::library::get_library,
            commands::settings::get_setting,
            commands::settings::set_setting
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 本次运行是否打包发布。`tauri dev` 与 `tauri build --debug` 都是 debug 构建,
/// 视作未打包,数据目录带 `-dev` 后缀;只有 release 构建写正式目录。
fn runtime_packaged() -> bool {
    !cfg!(debug_assertions)
}

/// 启动失败时打印中文错误并以非零码退出。启动失败窗口属于后续计划。
fn fail_startup(message: &str) -> ! {
    eprintln!("ItsukaComic 启动失败：{message}");
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::{paths, runtime_packaged};

    /// 运行时数据目录必须跟构建剖面一致:debug(测试、`tauri dev`)带 `-dev`。
    #[test]
    fn runtime_profile_picks_the_matching_data_directory() {
        let default = Path::new("/data/ItsukaComic");
        #[cfg(debug_assertions)]
        {
            assert!(!runtime_packaged(), "debug builds are not packaged");
            assert_eq!(
                paths::resolve_data_dir(runtime_packaged(), default, None),
                PathBuf::from("/data/ItsukaComic-dev")
            );
        }
        #[cfg(not(debug_assertions))]
        {
            assert!(runtime_packaged(), "release builds are packaged");
            assert_eq!(
                paths::resolve_data_dir(runtime_packaged(), default, None),
                PathBuf::from("/data/ItsukaComic")
            );
        }
    }
}
