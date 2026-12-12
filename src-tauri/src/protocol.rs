//! `comic://` 协议:解析、鉴权、切片与文件响应。

use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;
use tauri::http::{Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::library::scan::{has_cover, has_page};
use crate::page_source::{cached_document, cached_slice};
use crate::state::AppState;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComicRequest {
    File {
        path: PathBuf,
        tile: Option<u32>,
        width: Option<u32>,
    },
    Asset {
        page_ref: String,
        tile: Option<u32>,
        width: Option<u32>,
    },
}

fn query_u32(query: Option<&str>, key: &str) -> Result<Option<u32>, u16> {
    let Some(query) = query else { return Ok(None) };
    for part in query.split('&') {
        let Some((name, value)) = part.split_once('=') else {
            return Err(400);
        };
        if name == key {
            return value.parse::<u32>().map(Some).map_err(|_| 400);
        }
    }
    Ok(None)
}

fn strict_decode(encoded: &str) -> Result<String, u16> {
    let bytes = encoded.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'%'
            && (index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit())
        {
            return Err(400);
        }
    }
    percent_decode_str(encoded)
        .decode_utf8()
        .map(|value| value.into_owned())
        .map_err(|_| 400)
}

pub fn parse_comic_request(url: &str) -> Result<ComicRequest, u16> {
    if url.contains('#') {
        return Err(400);
    }
    let rest = url.strip_prefix("comic://").ok_or(400u16)?;
    let (authority, tail) = rest.split_once('/').ok_or(400u16)?;
    let (kind, body) = if authority == "f" || authority == "d" {
        (authority, tail)
    } else if authority == "localhost" {
        let (kind, body) = tail.split_once('/').ok_or(400u16)?;
        (kind, body)
    } else {
        return Err(400);
    };
    if kind != "f" && kind != "d" {
        return Err(404);
    }
    let (encoded, query) = body
        .split_once('?')
        .map_or((body, None), |(path, query)| (path, Some(query)));
    let decoded = strict_decode(encoded)?;
    let tile = query_u32(query, "tile")?;
    let width = query_u32(query, "w")?;
    if width == Some(0) || width.is_some_and(|value| value > 4096) {
        return Err(400);
    }
    if decoded.is_empty() || decoded.contains('\0') {
        return Err(400);
    }
    if kind == "f" {
        if !decoded.starts_with('/') {
            return Err(400);
        }
        Ok(ComicRequest::File {
            path: PathBuf::from(decoded),
            tile,
            width,
        })
    } else {
        if !["pdf:", "epub:", "epubcover:", "archive:"]
            .iter()
            .any(|prefix| decoded.starts_with(prefix))
        {
            return Err(400);
        }
        Ok(ComicRequest::Asset {
            page_ref: decoded,
            tile,
            width,
        })
    }
}

pub fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "epub" => "application/epub+zip",
        _ => "application/octet-stream",
    }
}

pub fn is_registered(state: &AppState, path: &Path) -> bool {
    let reference = path.to_string_lossy();
    let conn = state.library.lock();
    has_page(&conn, &reference) || has_cover(&conn, &reference)
}

fn response(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder().status(status).body(body).unwrap()
}

fn webp_response(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "image/webp")
        .header("cache-control", "public, max-age=3600")
        .body(bytes)
        .unwrap()
}

/// 临时归档页：会话即授权；未切片的请求直接回原图，切片请求复用普通图片缓存。
fn serve_archive(
    state: &AppState,
    page_ref: &str,
    tile: Option<u32>,
) -> Response<Vec<u8>> {
    let Ok(path) = state.archive.page_path_for_ref(page_ref) else {
        return response(StatusCode::NOT_FOUND, Vec::new());
    };
    if let Some(tile) = tile {
        return match tauri::async_runtime::block_on(cached_slice(
            &state.assets,
            &path.to_string_lossy(),
            tile,
        )) {
            Some(bytes) => webp_response(bytes),
            None => response(StatusCode::NOT_FOUND, Vec::new()),
        };
    }
    match std::fs::read(&path) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", content_type(&path))
            .header("cache-control", "public, max-age=3600")
            .body(bytes)
            .unwrap(),
        Err(_) => response(StatusCode::NOT_FOUND, Vec::new()),
    }
}

pub fn serve(state: &AppState, request: ComicRequest) -> Response<Vec<u8>> {
    let (page_ref, tile) = match request {
        ComicRequest::File { path, tile, .. } => (path.to_string_lossy().into_owned(), tile),
        ComicRequest::Asset {
            page_ref,
            tile,
            width,
        } => {
            if page_ref.starts_with("archive:") {
                return serve_archive(state, &page_ref, tile);
            }
            let registered = {
                let conn = state.library.lock();
                has_page(&conn, &page_ref) || has_cover(&conn, &page_ref)
            };
            if !registered {
                return response(StatusCode::FORBIDDEN, Vec::new());
            }
            let bytes = if let Some(tile) = tile {
                tauri::async_runtime::block_on(cached_slice(&state.assets, &page_ref, tile))
            } else {
                tauri::async_runtime::block_on(cached_document(
                    &state.assets,
                    &page_ref,
                    width.unwrap_or(1600),
                ))
            };
            return match bytes {
                Some(bytes) => Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "image/webp")
                    .header("cache-control", "public, max-age=3600")
                    .body(bytes)
                    .unwrap(),
                None => response(StatusCode::NOT_FOUND, Vec::new()),
            };
        }
    };
    let path = Path::new(&page_ref);
    if !is_registered(state, path) {
        return response(StatusCode::FORBIDDEN, Vec::new());
    }
    if let Some(tile) = tile {
        let bytes = tauri::async_runtime::block_on(cached_slice(&state.assets, &page_ref, tile));
        return match bytes {
            Some(bytes) => Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "image/webp")
                .header("cache-control", "public, max-age=3600")
                .body(bytes)
                .unwrap(),
            None => response(StatusCode::NOT_FOUND, Vec::new()),
        };
    }
    match std::fs::read(path) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", content_type(path))
            .body(bytes)
            .unwrap(),
        Err(_) => response(StatusCode::NOT_FOUND, Vec::new()),
    }
}

pub fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    let url = request.uri().to_string();
    tauri::async_runtime::spawn(async move {
        let response = tokio::task::spawn_blocking(move || match parse_comic_request(&url) {
            Ok(parsed) => {
                let state = app.state::<AppState>();
                serve(&state, parsed)
            }
            Err(status) => response(
                StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
                Vec::new(),
            ),
        })
        .await
        .unwrap_or_else(|_| response(StatusCode::INTERNAL_SERVER_ERROR, Vec::new()));
        responder.respond(response);
    });
}
