//! ComicInfo.xml 编辑命令：读取表单、单卷写入、系列批量预览/写入。

use rusqlite::OptionalExtension;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::library::comic_info_import::{
    ComicInfoImportFile, ComicInfoImportPreview, ComicInfoImportReport, preview_import_xml,
    read_import_file, volume_import_error,
};
use crate::library::{
    ComicInfoWritePreview, ComicInfoWriteReport, ComicInfoWriteRequest, image_volumes,
    preview_series_writes, series_write_requests,
};
use crate::scanner::comic_info_xml::{ComicInfoPatch, ComicInfoWriteError};
use crate::state::AppState;

fn not_image_error() -> String {
    crate::library::error_code(ComicInfoWriteError::NotImageVolume).to_string()
}

fn check_image_volume(state: &AppState, folder_path: &str) -> Result<(), String> {
    let conn = state.lock();
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM comics WHERE folder_path = ?1",
            [folder_path],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match kind.as_deref() {
        Some("images") => Ok(()),
        Some(_) => Err(not_image_error()),
        None => Err(crate::library::error_code(ComicInfoWriteError::VolumeMissing).to_string()),
    }
}

pub fn read_comic_info_form_for(
    state: &AppState,
    folder_path: &str,
) -> Result<crate::scanner::comic_info_xml::ComicInfoForm, String> {
    check_image_volume(state, folder_path)?;
    Ok(crate::scanner::comic_info_xml::read_comic_info_form(
        std::path::Path::new(folder_path),
    ))
}

pub fn write_comic_info_for(
    state: &AppState,
    folder_path: &str,
    patch: ComicInfoPatch,
) -> Result<ComicInfoWriteReport, String> {
    state.library.write_comic_info(vec![ComicInfoWriteRequest {
        folder_path: folder_path.to_string(),
        patch,
    }])
}

pub fn preview_series_comic_info_for(
    state: &AppState,
    series_path: &str,
    patch: ComicInfoPatch,
    auto_number: bool,
) -> Result<Vec<ComicInfoWritePreview>, String> {
    let volumes = {
        let conn = state.lock();
        image_volumes(&conn, series_path).map_err(|error| error.to_string())?
    };
    preview_series_writes(&volumes, &patch, auto_number).map_err(|error| error.to_string())
}

pub fn write_series_comic_info_for(
    state: &AppState,
    series_path: &str,
    patch: ComicInfoPatch,
    auto_number: bool,
) -> Result<ComicInfoWriteReport, String> {
    let requests = {
        let conn = state.lock();
        series_write_requests(&conn, series_path, &patch, auto_number)
            .map_err(|error| error.to_string())?
    };
    state.library.write_comic_info(requests)
}

fn import_volume_error(
    state: &AppState,
    folder_path: &str,
) -> Result<Option<ComicInfoWriteError>, String> {
    let conn = state.lock();
    volume_import_error(&conn, folder_path).map_err(|error| error.to_string())
}

pub fn preview_comic_info_import_for(
    state: &AppState,
    folder_path: &str,
    xml: &str,
) -> Result<ComicInfoImportPreview, String> {
    let volume_error = import_volume_error(state, folder_path)?;
    Ok(preview_import_xml(folder_path, volume_error, xml))
}

pub fn read_import_file_for(
    state: &AppState,
    folder_path: &str,
    path: &std::path::Path,
) -> Result<ComicInfoImportFile, String> {
    let volume_error = import_volume_error(state, folder_path)?;
    Ok(read_import_file(path, folder_path, volume_error))
}

pub fn import_comic_info_for(
    state: &AppState,
    folder_path: &str,
    xml: &str,
) -> Result<ComicInfoImportReport, String> {
    state
        .library
        .import_comic_info(folder_path.to_string(), xml.to_string())
}

#[tauri::command(async)]
pub fn read_comic_info_form(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<crate::scanner::comic_info_xml::ComicInfoForm, String> {
    read_comic_info_form_for(state.inner(), &folder_path)
}

#[tauri::command(async)]
pub fn write_comic_info(
    state: State<'_, AppState>,
    folder_path: String,
    patch: ComicInfoPatch,
) -> Result<ComicInfoWriteReport, String> {
    write_comic_info_for(state.inner(), &folder_path, patch)
}

#[tauri::command(async)]
pub fn preview_series_comic_info(
    state: State<'_, AppState>,
    series_path: String,
    patch: ComicInfoPatch,
    auto_number: bool,
) -> Result<Vec<ComicInfoWritePreview>, String> {
    preview_series_comic_info_for(state.inner(), &series_path, patch, auto_number)
}

#[tauri::command(async)]
pub fn write_series_comic_info(
    state: State<'_, AppState>,
    series_path: String,
    patch: ComicInfoPatch,
    auto_number: bool,
) -> Result<ComicInfoWriteReport, String> {
    write_series_comic_info_for(state.inner(), &series_path, patch, auto_number)
}

#[tauri::command(async)]
pub fn preview_comic_info_import(
    state: State<'_, AppState>,
    folder_path: String,
    xml: String,
) -> Result<ComicInfoImportPreview, String> {
    preview_comic_info_import_for(state.inner(), &folder_path, &xml)
}

#[tauri::command(async)]
pub fn pick_comic_info_file(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Option<ComicInfoImportFile>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("选择 ComicInfo.xml")
        .add_filter("ComicInfo XML", &["xml"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|error| error.to_string())?;
    read_import_file_for(state.inner(), &folder_path, &path).map(Some)
}

#[tauri::command(async)]
pub fn import_comic_info(
    state: State<'_, AppState>,
    folder_path: String,
    xml: String,
) -> Result<ComicInfoImportReport, String> {
    import_comic_info_for(state.inner(), &folder_path, &xml)
}
