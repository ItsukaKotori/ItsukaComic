//! GitHub Release 更新：版本解析、状态持久化、检查、下载与校验。

pub mod state;
pub mod version;

pub use state::{CachedUpdate, UpdateRelease, UpdateStateFile, UpdateStateStore};
pub use version::{
    MAX_RELEASE_NOTES_LENGTH, compare_versions, is_https_url, is_newer_version, parse_checksum,
    parse_version,
};
