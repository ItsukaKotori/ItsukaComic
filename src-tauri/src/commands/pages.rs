//! 页面尺寸命令；PDF/EPUB 渲染尺寸在 Plan 5 补齐。

use std::path::Path;

use serde::Serialize;
use tauri::State;

use crate::page_source::asset_size;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    pub width: u32,
    pub height: u32,
}

pub fn page_size_for(state: &AppState, page_ref: &str) -> Option<PageSize> {
    if page_ref.starts_with("archive:") {
        let path = state.archive.page_path_for_ref(page_ref).ok()?;
        let size = crate::images::image_size(&path)?;
        return Some(PageSize {
            width: size.width,
            height: size.height,
        });
    }
    let registered = {
        let conn = state.library.lock();
        crate::library::scan::has_page(&conn, page_ref)
            || crate::library::scan::has_cover(&conn, page_ref)
    };
    if !registered {
        return None;
    }
    asset_size(page_ref).map(|size| PageSize {
        width: size.width,
        height: size.height,
    })
}

#[tauri::command(async)]
pub fn get_page_size(
    state: State<'_, AppState>,
    page_ref: String,
) -> Result<Option<PageSize>, String> {
    Ok(page_size_for(state.inner(), &page_ref))
}

pub fn read_epub_for(state: &AppState, folder_path: &str) -> Option<Vec<u8>> {
    let registered = {
        let conn = state.library.lock();
        conn.query_row(
            "SELECT 1 FROM comics WHERE folder_path = ?1 AND kind = 'epub'",
            [folder_path],
            |row| row.get::<_, i64>(0),
        )
        .map(|_| true)
        .unwrap_or(false)
    };
    if !registered {
        return None;
    }
    crate::epub::read_epub_bytes(Path::new(folder_path))
}

#[tauri::command(async)]
pub fn read_epub(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<Option<Vec<u8>>, String> {
    Ok(read_epub_for(state.inner(), &folder_path))
}
