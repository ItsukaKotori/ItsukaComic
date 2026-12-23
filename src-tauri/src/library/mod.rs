//! 书库数据层:SQLite 打开、schema 版本与迁移。

pub mod annotations;
pub mod batch;
pub mod bookmarks;
pub mod collation;
pub mod comic_info;
pub mod comic_info_import;
pub mod error;
pub mod first_run;
pub mod hidden;
pub mod legacy;
pub mod local_storage;
pub mod metadata;
pub mod migrate;
pub mod natural_sort;
pub mod open;
pub mod open_comic;
pub mod reading_log;
pub mod relink;
pub mod rename;
pub mod scan;
pub mod schema;
pub mod settings;
pub mod snapshot;
pub mod tags;
pub mod volume_info;
pub mod volume_key;

pub use annotations::{
    EpubAnnotation, EpubAnnotationInput, delete_annotation, get_annotations, save_annotation,
};
pub use batch::{
    BatchTagReport, batch_add_tags, batch_remove_tags, batch_set_hidden, batch_set_read,
};
pub use bookmarks::{
    Bookmark, ComicPageState, get_bookmarks, get_page_state, save_progress, toggle_bookmark,
};
pub use collation::compare_paths;
pub use comic_info::{
    ComicInfoChange, ComicInfoWritePreview, ComicInfoWriteReport, ComicInfoWriteRequest,
    ComicInfoWriteStatus, error_code, image_volumes, preview_image_volume, preview_series_writes,
    preview_volume_write, series_write_requests,
};
pub use comic_info_import::{
    ComicInfoImportFile, ComicInfoImportPreview, ComicInfoImportReport,
    ComicInfoImportResultStatus, ComicInfoImportStatus, preview_import_xml, read_import_file,
    volume_import_error, write_import_file,
};
pub use error::LibraryError;
pub use first_run::{FirstRunReport, LocalStorageMigration, run_first_run};
pub use hidden::{
    HiddenPage, PageVisibilityResult, get_hidden_pages, hide_pages, restore_all_hidden_pages,
    restore_pages,
};
pub use legacy::import_legacy_json;
pub use local_storage::{decode_local_storage_entry, migrate_local_storage};
pub use metadata::{
    ComicMetadata, SeriesMetadataDetail, SeriesMetadataUpdate, get_series_metadata,
    reorder_volumes, update_comic, update_series,
};
pub use migrate::{
    assign_initial_sort_order, group_existing_comics, init_schema, migrate_v1_to_v2,
    migrate_v2_to_v3, migrate_v3_to_v4, migrate_v4_to_v5, migrate_v5_to_v6, migrate_v6_to_v7,
    migrate_v7_to_v8, migrate_v8_to_v9, migrate_v9_to_v10, migrate_v10_to_v11,
};
pub use natural_sort::natural_compare;
pub use open::open_library;
pub use open_comic::{AdjacentVolume, OpenComicResult, open_comic};
pub use reading_log::{
    MAX_SESSION_SECONDS, ReadingSession, ReadingSessionInput, ReadingStats, reading_stats,
    record_session, sessions_since, total_seconds,
};
pub use relink::{
    RelinkResult, SeriesRelinkResult, relink_comic, relink_series, remove_comic,
    remove_missing_comics, set_comic_cover,
};
pub use rename::{
    VolumeRenameError, VolumeRenamePreview, VolumeRenameReport, VolumeRenameResult,
    VolumeRenameStatus, apply_volume_renames, preview_volume_renames,
};
pub use scan::{
    add_watched_folder, apply_scan, has_cover, has_page, recompute_series_auto, remap_series_paths,
    remove_watched_folder,
};
pub use schema::{SCHEMA_VERSION, create_schema};
pub use settings::{SettingsError, get_setting, set_setting, validate_key};
pub use snapshot::{ComicSummary, LibrarySnapshot, SeriesMeta, SeriesSummary, get_snapshot};
pub use tags::{
    TagMutationResult, TagOverview, delete_tag, get_tag_overview, merge_tags, rename_tag,
    set_tag_color,
};
pub use volume_info::{VolumeInfo, get_volume_info};
pub use volume_key::{
    VolumeSortKey, VolumeTitle, compare_volume_sort, effective_volume_number, volume_display_title,
};
