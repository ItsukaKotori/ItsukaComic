//! ItsukaComic 的 Tauri 入口:解析数据目录、打开书库、启动监听与注册命令。

pub mod archive;
pub mod asset_cache;
pub mod backup;
mod clock;
pub mod commands;
pub mod epub;
pub mod images;
pub mod library;
pub mod library_service;
pub mod page_source;
pub mod paths;
pub mod pdfium;
pub mod protocol;
pub mod scanner;
pub mod startup_error;
pub mod state;
pub mod update;
pub mod watcher;

use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, Runtime, WindowEvent};

use library_service::seed_fixture_root;
use startup_error::{StartupFailure, show_startup_error};
use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let parts = match open_startup() {
        Ok(parts) => parts,
        Err(failure) => show_startup_error(failure),
    };
    let state = AppState::with_data_dir(parts.conn, parts.data_dir);
    run_app(state);
}

pub(crate) fn app_context() -> tauri::Context {
    tauri::generate_context!()
}

struct StartupParts {
    conn: rusqlite::Connection,
    data_dir: PathBuf,
}

fn open_startup() -> Result<StartupParts, StartupFailure> {
    let home = dirs::home_dir().ok_or_else(|| StartupFailure {
        message: "无法定位用户主目录，书库无法打开".to_string(),
        data_dir: PathBuf::new(),
    })?;
    let default_dir = paths::default_data_dir(&home);
    let env_dir = std::env::var("ITSUKA_DATA_DIR").ok();
    let data_dir = paths::resolve_data_dir(runtime_packaged(), &default_dir, env_dir.as_deref());

    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        return Err(StartupFailure {
            message: format!("无法创建数据目录 {}：{error}", data_dir.display()),
            data_dir: data_dir.clone(),
        });
    }

    // 与 Electron 相同:`library.json` 是旧版 JSON 书库,只在首次建库时导入。
    let library_path = data_dir.join("library.sqlite");
    let legacy_path = data_dir.join("library.json");
    let conn =
        library::open_library(&library_path, &legacy_path).map_err(|error| StartupFailure {
            message: format!("无法打开书库 {}：{error}", library_path.display()),
            data_dir: data_dir.clone(),
        })?;
    library::run_first_run(&conn, &data_dir);
    Ok(StartupParts { conn, data_dir })
}

fn run_app(state: AppState) {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("comic", protocol::handle)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(build_menu)
        .on_menu_event(|app, event| {
            let command = match event.id().as_ref() {
                "archive-open" => "open",
                "archive-recent" => "recent",
                _ => return,
            };
            if let Err(error) = app.emit("archive:command", command) {
                eprintln!("failed to emit archive:command: {error}");
            }
        })
        .manage(state)
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(true) = event {
                window.state::<AppState>().library.refresh_on_focus();
            }
        })
        .setup(|app| {
            let emit_handle = app.handle().clone();
            let app_state = app.state::<AppState>();
            app_state.library.set_on_change(move |snapshot| {
                if let Err(error) = emit_handle.emit("library:changed", &snapshot) {
                    eprintln!("failed to emit library:changed: {error}");
                }
            });

            let update_emit = app.handle().clone();
            app_state.update.set_on_change(Arc::new(move |status| {
                if let Err(error) = update_emit.emit("update:changed", status) {
                    eprintln!("failed to emit update:changed: {error}");
                }
            }));
            app.state::<AppState>().assets.prune_in_background();
            let auto_update = app.state::<AppState>().update.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                auto_update.check(true).await;
            });

            // 后台完成夹具根目录注入、启动目录监听与首次刷新，避免大库启动阻塞主窗口显示。
            let startup_handle = app.handle().clone();
            if let Err(error) = thread::Builder::new()
                .name("itsuka-startup-scan".to_string())
                .spawn(move || {
                    let state = startup_handle.state::<AppState>();
                    let fixture = std::env::var("ITSUKA_FIXTURE_ROOT").ok();
                    let seeded = match seed_fixture_root(&state.library, fixture.as_deref()) {
                        Ok(seeded) => seeded,
                        Err(error) => {
                            eprintln!("failed to seed ITSUKA_FIXTURE_ROOT: {error}");
                            false
                        }
                    };
                    if !seeded {
                        if let Err(error) = state.library.start_watching() {
                            eprintln!("failed to start library watcher: {error}");
                        }
                        let has_roots = state
                            .library
                            .snapshot()
                            .map(|snap| !snap.watched_folders.is_empty())
                            .unwrap_or(false);
                        if has_roots && let Err(error) = state.library.refresh_all() {
                            eprintln!("failed to refresh library on startup: {error}");
                        }
                    }
                })
            {
                eprintln!("failed to spawn startup scan thread: {error}");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::library::get_library,
            commands::library::add_watched_folder,
            commands::library::remove_watched_folder,
            commands::library::refresh_all,
            commands::settings::get_setting,
            commands::settings::set_setting,
            commands::interactions::open_comic_command,
            commands::interactions::update_comic_command,
            commands::interactions::get_series_metadata_command,
            commands::interactions::update_series_command,
            commands::interactions::reorder_volumes_command,
            commands::interactions::get_bookmarks_command,
            commands::interactions::toggle_bookmark_command,
            commands::interactions::get_hidden_pages_command,
            commands::interactions::hide_pages_command,
            commands::interactions::restore_pages_command,
            commands::interactions::restore_all_hidden_pages_command,
            commands::interactions::set_comic_cover_command,
            commands::interactions::remove_comic_command,
            commands::interactions::remove_missing_comics_command,
            commands::interactions::save_progress_command,
            commands::interactions::relink_comic_command,
            commands::interactions::relink_series_command,
            commands::organize::get_epub_annotations,
            commands::organize::save_epub_annotation,
            commands::organize::delete_epub_annotation,
            commands::organize::get_tag_overview_command,
            commands::organize::set_tag_color_command,
            commands::organize::rename_tag_command,
            commands::organize::merge_tags_command,
            commands::organize::delete_tag_command,
            commands::organize::batch_set_read_command,
            commands::organize::batch_add_tags_command,
            commands::organize::batch_remove_tags_command,
            commands::organize::batch_set_hidden_command,
            commands::pages::get_page_size,
            commands::pages::read_epub,
            commands::archive::open_archive_dialog,
            commands::archive::open_archive_path,
            commands::archive::save_archive_progress,
            commands::archive::close_archive,
            commands::archive::get_page_failure,
            commands::archive::get_recent_archives,
            commands::archive::remove_recent_archive,
            commands::archive::clear_recent_archives,
            commands::update::get_update_status,
            commands::update::check_for_updates,
            commands::update::download_update,
            commands::update::cancel_update_download,
            commands::update::set_auto_check_updates,
            commands::update::open_update_release,
            commands::update::show_downloaded_update,
            commands::update::install_downloaded_update,
            commands::reading::record_reading_time,
            commands::reading::get_reading_stats,
            commands::maintenance::list_backups_command,
            commands::maintenance::create_backup_command,
            commands::maintenance::pick_backup_file,
            commands::maintenance::restore_backup_command,
            commands::maintenance::delete_backup_command,
            commands::maintenance::reveal_backup,
            commands::maintenance::get_cache_status,
            commands::maintenance::set_cache_limit,
            commands::maintenance::clear_cache,
            commands::comic_info::read_comic_info_form,
            commands::comic_info::write_comic_info,
            commands::comic_info::preview_series_comic_info,
            commands::comic_info::write_series_comic_info,
            commands::comic_info::preview_comic_info_import,
            commands::comic_info::pick_comic_info_file,
            commands::comic_info::import_comic_info,
            commands::volumes::get_volume_info,
            commands::volumes::preview_volume_renames_command,
            commands::volumes::apply_volume_renames_command
        ])
        .build(app_context())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let state = app.state::<AppState>();
                state.update.cancel_download();
                state.archive.close_all();
                state.recent_archives.flush();
            }
        });
}

/// 标准菜单 + 文件菜单里的临时压缩包入口。`Cmd+O` 是应用级菜单事件，
/// 即使没有聚焦窗口也会广播给渲染进程。
fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let open = MenuItem::with_id(
        app,
        "archive-open",
        "打开压缩包…",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let recent = MenuItem::with_id(app, "archive-recent", "最近临时打开…", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(submenu) = item
            && submenu.text().is_ok_and(|text| text == "File")
        {
            // Electron 的 File 菜单只有这两个临时压缩包入口；关窗保留在 Window 菜单。
            submenu.remove_at(0)?;
            submenu.prepend_items(&[&open, &recent, &separator])?;
            break;
        }
    }
    Ok(menu)
}

/// 本次运行是否打包发布。`tauri dev` 与 `tauri build --debug` 都是 debug 构建,
/// 视作未打包,数据目录带 `-dev` 后缀;只有 release 构建写正式目录。
fn runtime_packaged() -> bool {
    !cfg!(debug_assertions)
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
