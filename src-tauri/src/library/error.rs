//! 书库数据层的错误。

use thiserror::Error;

/// 打开、迁移书库时的错误。
///
/// `Sqlite` / `Io` / `Migration` 显示的就是底层错误的原文:Electron 把 `error.message`
/// 原样交给启动失败界面,这里保持一致。
#[derive(Debug, Error)]
pub enum LibraryError {
    #[error("{0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("{0}")]
    Io(#[from] std::io::Error),

    /// 库由更新版本的 ItsukaComic 写出。文案与 `libraryStore.ts` 的 `initSchema` 逐字一致。
    #[error(
        "unsupported database version {0}：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开"
    )]
    UnsupportedVersion(i64),

    #[error("{0}")]
    Migration(String),

    #[error("{0}")]
    InvalidInput(String),

    /// 书库文件损坏（恢复或严格打开时）。
    #[error("{0}")]
    Corrupt(String),
}
