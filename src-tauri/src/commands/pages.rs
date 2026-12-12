//! 页面尺寸命令；PDF/EPUB 渲染尺寸在 Plan 5 补齐。

use serde::Serialize;

use crate::page_source::asset_size;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    pub width: u32,
    pub height: u32,
}

#[tauri::command]
pub fn get_page_size(page_ref: String) -> Result<Option<PageSize>, String> {
    Ok(asset_size(&page_ref).map(|size| PageSize {
        width: size.width,
        height: size.height,
    }))
}
