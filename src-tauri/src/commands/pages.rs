//! 页面尺寸命令；PDF/EPUB 渲染尺寸在 Plan 5 补齐。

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
