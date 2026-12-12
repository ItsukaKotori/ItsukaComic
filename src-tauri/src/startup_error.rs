//! 启动失败兜底：自包含错误页窗口 + 原生弹框回退。

use std::path::{Path, PathBuf};

use tauri::menu::{Menu, MenuItem};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupErrorAction {
    OpenDataDir,
    Quit,
}

#[derive(Debug, Clone)]
pub struct StartupFailure {
    pub message: String,
    pub data_dir: PathBuf,
}

/// 页面里的动作以导航 URL 表达；其它导航一律忽略。
pub fn resolve_startup_error_action(url: &str) -> Option<StartupErrorAction> {
    if url.starts_with("itsuka-error://open-data-dir") {
        Some(StartupErrorAction::OpenDataDir)
    } else if url.starts_with("itsuka-error://quit") {
        Some(StartupErrorAction::Quit)
    } else {
        None
    }
}

/// 自包含错误页：只有内联样式，无脚本、无外部资源。
pub fn render_startup_error_page(message: &str, data_dir: &Path) -> String {
    format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ItsukaComic</title>
<style>
  :root {{ color-scheme: light; }}
  html, body {{ height: 100%; margin: 0; }}
  body {{
    display: flex; flex-direction: column; box-sizing: border-box;
    overflow-y: auto; padding: 44px 40px 28px 96px;
    background: #F5EEE2; color: #211C17;
    font: 13px/1.7 "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased; user-select: none;
  }}
  .kicker {{ font: 8.5px/1 "SF Mono", Menlo, monospace; letter-spacing: .2em; color: #6F6558; }}
  h1 {{
    margin: 10px 0 0;
    font: 600 26px/1.2 "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Baskerville, serif;
    letter-spacing: .05em;
  }}
  p {{ margin: 14px 0 0; color: #3C342B; }}
  pre {{
    margin: 14px 0 0; padding: 12px 14px; max-height: 180px; overflow-y: auto;
    border: 1px solid rgba(33, 28, 23, 0.14); border-radius: 4px; background: #FAF5EC;
    white-space: pre-wrap; word-break: break-all; user-select: text;
    font: 12px/1.7 "SF Mono", Menlo, monospace; color: #211C17;
  }}
  .dir {{ margin: 10px 0 0; font-size: 11.5px; color: #6F6558; user-select: text; word-break: break-all; }}
  .actions {{
    position: sticky; bottom: 0; display: flex; justify-content: flex-end;
    gap: 10px; margin-top: auto; padding-top: 24px; background: #F5EEE2;
  }}
  a {{
    display: inline-flex; align-items: center; height: 36px; padding: 0 18px;
    border-radius: 4px; text-decoration: none; font-size: 12.5px; font-weight: 500;
  }}
  a:focus-visible {{ outline: 2px solid #9F4F48; outline-offset: 2px; }}
  .ghost {{ border: 1px solid rgba(33, 28, 23, 0.26); color: #3C342B; }}
  .ghost:hover {{ background: rgba(33, 28, 23, 0.05); color: #211C17; }}
  .primary {{ background: #9F4F48; color: #FAF5EC; }}
  .primary:hover {{ background: #873F39; }}
</style>
</head>
<body>
  <div class="kicker">ITSUKACOMIC</div>
  <h1>无法启动</h1>
  <p>应用在启动时遇到了问题，需要退出。下面的信息可以帮助定位原因。</p>
  <pre>{}</pre>
  <div class="dir">数据目录：{}</div>
  <div class="actions">
    <a class="ghost" href="itsuka-error://open-data-dir">打开数据目录</a>
    <a class="primary" href="itsuka-error://quit">退出</a>
  </div>
</body>
</html>"#,
        escape_html(message),
        escape_html(&data_dir.display().to_string())
    )
}

/// 显示错误窗口并阻塞到窗口关闭，然后以退出码 1 结束。
/// 只保留错误窗口：正常启动的 main 窗口配置必须清掉。
pub fn startup_context() -> tauri::Context {
    let mut context = crate::app_context();
    context.config_mut().app.windows.clear();
    context
}

/// 打开数据目录前先找到最近一个真实存在的目录（文件路径取父目录）。
pub fn nearest_existing_dir(path: &Path) -> PathBuf {
    let mut current = path;
    loop {
        if current.is_dir() {
            return current.to_path_buf();
        }
        match current.parent() {
            Some(parent) if parent != current => current = parent,
            _ => return PathBuf::from("/"),
        }
    }
}

pub fn show_startup_error(failure: StartupFailure) -> ! {
    eprintln!(
        "startup failed: {} (data dir {})",
        failure.message,
        failure.data_dir.display()
    );
    let html = render_startup_error_page(&failure.message, &failure.data_dir);
    let temp_dir = std::env::temp_dir();
    cleanup_stale_pages(&temp_dir);
    let page_path = temp_dir.join(format!("itsuka-startup-error-{}.html", std::process::id()));
    if std::fs::write(&page_path, html).is_err() {
        show_native_fallback(&failure);
    }
    let fallback = failure.clone();
    let setup_page = page_path.clone();
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // 错误窗口只保留自己的退出入口；默认菜单的 Cmd+Q 会以 0 退出。
        .menu(|app| {
            let quit = MenuItem::with_id(
                app,
                "startup-quit",
                "退出 ItsukaComic",
                true,
                Some("CmdOrCtrl+Q"),
            )?;
            Menu::with_items(app, &[&quit])
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "startup-quit" {
                app.exit(1);
            }
        })
        .setup(move |app| {
            let url = tauri::Url::from_file_path(&setup_page)
                .map_err(|_| "invalid startup error page".to_string())?;
            let open_handle = app.handle().clone();
            let close_handle = app.handle().clone();
            let data_dir = nearest_existing_dir(&failure.data_dir);
            let page_url = url.to_string();
            let window = WebviewWindowBuilder::new(app, "startup-error", WebviewUrl::External(url))
                .title("ItsukaComic")
                .inner_size(560.0, 400.0)
                .minimizable(false)
                .maximizable(false)
                .resizable(false)
                .visible(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .on_navigation(move |url| {
                    if url.as_str() == page_url {
                        return true;
                    }
                    match resolve_startup_error_action(url.as_str()) {
                        Some(StartupErrorAction::OpenDataDir) => {
                            let _ = open_handle
                                .opener()
                                .open_path(data_dir.to_string_lossy(), None::<&str>);
                        }
                        Some(StartupErrorAction::Quit) => {
                            if let Some(window) = open_handle.get_webview_window("startup-error") {
                                let _ = window.close();
                            }
                        }
                        None => {}
                    }
                    false
                })
                .build()
                .map_err(|error| error.to_string())?;
            let _ = window.show();
            window.on_window_event(move |event| {
                if matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                ) {
                    close_handle.exit(1);
                }
            });
            Ok(())
        })
        .build(startup_context());

    match result {
        Ok(app) => {
            let cleanup = page_path.clone();
            app.run(move |app, event| {
                if let tauri::RunEvent::ExitRequested { code, api, .. } = &event
                    && *code != Some(1)
                {
                    api.prevent_exit();
                    app.exit(1);
                }
                if matches!(event, tauri::RunEvent::Exit) {
                    let _ = std::fs::remove_file(&cleanup);
                }
            });
            let _ = std::fs::remove_file(&page_path);
            std::process::exit(1);
        }
        Err(error) => {
            eprintln!("startup error window failed: {error}");
            let _ = std::fs::remove_file(&page_path);
            show_native_fallback(&fallback)
        }
    }
}

/// 清掉上次进程崩溃/被强杀后留下的错误页。
pub fn cleanup_stale_pages(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with("itsuka-startup-error-") && name.ends_with(".html") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn show_native_fallback(failure: &StartupFailure) -> ! {
    rfd::MessageDialog::new()
        .set_title("ItsukaComic 无法启动")
        .set_description(format!(
            "{}\n\n数据目录：{}",
            failure.message,
            failure.data_dir.display()
        ))
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
    std::process::exit(1)
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
