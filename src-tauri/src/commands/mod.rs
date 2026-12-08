//! 暴露给前端的 Tauri 命令。

pub mod library;
pub mod settings;

pub use library::library_snapshot;
pub use settings::{read_setting, write_setting};
