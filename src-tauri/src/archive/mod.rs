//! 临时 CBZ/ZIP 归档。

pub mod package;
pub mod recent;
pub mod session;

pub use package::{
    ARCHIVE_LIMITS, ArchiveEntry, ArchiveFailureReason, ArchiveLimits, ArchiveListing,
    ArchivePageError, archive_display_name, is_archive_image_path, is_supported_archive_path,
    materialize_page, normalize_entry_name, open_archive_listing,
};
pub use recent::{RecentArchive, RecentArchiveOpenInput, RecentArchivesStore};
pub use session::{ArchivePageFailure, ArchiveSessionInfo, ArchiveSessionManager};
