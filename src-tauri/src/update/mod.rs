//! GitHub Release 更新：版本解析、状态持久化、检查、下载与校验。

pub mod install;
pub mod service;
pub mod state;
pub mod transport;
pub mod version;

pub use install::{UpdateInstallResult, prepare_install, spawn_installer};
pub use service::{UpdateOptions, UpdatePhase, UpdateService, UpdateStatus, parse_release};
pub use state::{CachedUpdate, UpdateRelease, UpdateStateFile, UpdateStateStore};
pub use transport::{BoxFuture, DownloadError, ReqwestTransport, UpdateTransport};
pub use version::{
    MAX_RELEASE_NOTES_LENGTH, compare_versions, is_https_url, is_newer_version, parse_checksum,
    parse_version,
};
