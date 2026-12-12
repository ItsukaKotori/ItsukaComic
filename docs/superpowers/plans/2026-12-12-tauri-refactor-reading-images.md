# ItsukaComic Tauri Refactor — Image Reading & comic:// Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make image volumes readable in the Tauri app: decode folder images, slice ultra-tall pages, cache WebP tiles, serve them through a `comic://` URI scheme with the same access rules as Electron, and return page sizes to the existing React reader.

**Architecture:** A Rust `images` module handles decode/size/tile/WebP encode. A page-source + asset-cache module resolves `comic://` refs and deduplicates in-flight tile generation. A Tauri asynchronous URI scheme handler serves `comic://localhost/{f|d}/...` with DB-backed access checks. PDF/EPUB refs remain unresolved until Plan 5; the React reader, `comicUrl`, `getPageSize`, and scrolling stay unchanged except for the canonical URL host.

**Tech Stack:** Tauri 2.13, Rust 1.100, image 0.25, webp (libwebp), fast_image_resize (only if resize is needed), sha2, http/tauri, serde/serde_json, React 18, Vite 8, Vitest 5, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — §6.2, §6.4, §6.11, §7, §8, §11.

**Plan position:** Plan 4 of 6. Plans 1–3 are merged. Plan 5 = PDF/EPUB rendering, `readEpub`, archives/CBZ, native drag-drop. Plan 6 = release (updater, signing, CI, parity, delete Electron).

## Global Constraints

- macOS 13.3+ arm64; Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version `0.6.0`.
- Electron code stays untouched; no Node sidecar; npm only.
- `comic://` semantics: `comic://localhost/f/<encoded absolute path>` for folder images, `comic://localhost/d/<encoded doc ref>` for PDF/EPUB/cover refs. Query `tile=<n>` slices 8192px WebP q88; `w=<width>` is accepted but ignored for folder images. Access is DB-backed (`has_page` / `has_cover`); arbitrary paths return 403/404.
- Folder image decode covers `webp/jpg/jpeg/png/gif` (GIF first frame), matching Electron.
- Tile height `MAX_TILE_HEIGHT = 8192`; out-of-range tile → 404; WebP quality 88.
- Asset cache lives at `<data_dir>/page-cache`; keys are sha256 of the same semantic parts Electron used; in-flight requests share one generation.
- `getPageSize` returns dimensions for image refs; PDF/EPUB refs return `null` until Plan 5.
- CSP `img-src`/`connect-src` already allow `comic:`; do not weaken other directives.
- Tests: Rust unit/integration with generated images; Vitest for `comicUrl`/bridge; `cargo test`, `npm test`, `typecheck`, `build` green.
- No committed generated fixtures, screenshots, or user paths.

## Review Focus

- A tall image must be sliced into 8192px WebP tiles without decoding more than one tile at a time; Task 1's `slices_tall_image_into_8192_tiles` pins it.
- Concurrent requests for the same tile must share one encode; Task 2's `in_flight_requests_share_one_generation` pins it.
- `comic://` must never serve a path not present in `comic_pages`/`comics.cover_path`; Task 3's `protocol_rejects_unregistered_paths` pins it.
- `getPageSize` must return the real pixel dimensions for image refs and `null` for PDF/EPUB refs in this plan; Task 4's `get_page_size_handles_image_and_doc_refs` pins it.
- The React reader must load the first page through `comic://` without changing component code; Task 5's smoke pins it.

---

### Task 1: Image size, tile slicing, and WebP encoding

**Files:**
- Create: `src-tauri/src/images.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod images;`)
- Modify: `src-tauri/Cargo.toml` (`image`, `webp`)
- Test: `src-tauri/tests/images.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageSize { pub width: u32, pub height: u32 }

pub const MAX_TILE_HEIGHT: u32 = 8192;

pub fn image_size(path: &Path) -> Option<ImageSize>;
pub fn tile_count(height: u32) -> u32;
pub fn slice_webp(path: &Path, tile: u32) -> Option<Vec<u8>>;
pub fn decode_image(path: &Path) -> Option<image::DynamicImage>;
```
- `image_size` uses `image::image_dimensions` (no full decode).
- `slice_webp` decodes the image, crops `x=0, y=tile*8192, width=full, height=min(8192, remaining)`, encodes WebP quality 88. Out-of-range tile → `None`.
- GIF: first frame only.
- No resize in this task.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/images.rs`:
- `reads_dimensions_for_webp_png_jpeg`
- `slices_tall_image_into_8192_tiles`: generate a 100×20000 PNG; assert tile 0/1 have WebP bytes, tile 2 is `None`, and decoded tile heights are 8192/8192/3616.
- `rejects_out_of_range_tile`
- `handles_missing_or_corrupt_file`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test images`
Expected: FAIL — unresolved `images`.

- [ ] **Step 3: Implement the image module**

Use `image::open` for decode and `image::image_dimensions` for size. Encode with `webp::Encoder::from_image(&image)?.encode(88.0)`. Keep memory bounded: decode once per call, crop, drop the source before encoding.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test images`
Expected: 4 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/images.rs src-tauri/src/lib.rs src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tests/images.rs
git commit -m "feat: decode, size, and slice images in Rust"
```

---

### Task 2: Asset cache and page source

**Files:**
- Create: `src-tauri/src/page_source.rs`
- Create: `src-tauri/src/asset_cache.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: `src-tauri/tests/page_source.rs`

**Interfaces:**
- Produces:
```rust
pub struct AssetCache { /* dir, in-flight map */ }
impl AssetCache {
    pub fn new(dir: PathBuf) -> Self;
    pub async fn cached_webp<F, Fut>(&self, key_parts: &[String], produce: F) -> Result<PathBuf, String>
    where F: FnOnce() -> Fut, Fut: Future<Output = Result<Vec<u8>, String>>;
}

pub struct ResolvedAsset { pub file_path: PathBuf, pub width: u32, pub height: u32 }

pub fn resolve_asset(cache: &AssetCache, page_ref: &str, width: Option<u32>) -> Option<ResolvedAsset>;
pub fn asset_size(page_ref: &str) -> Option<ImageSize>;
pub fn asset_slice(page_ref: &str, tile: u32) -> Option<Vec<u8>>;
```
- `page_ref` is an absolute folder image path in this task; PDF/EPUB/cover refs return `None` (Plan 5).
- `resolve_asset` returns the source path and dimensions; `asset_slice` slices directly. `cached_webp` writes to `<data_dir>/page-cache/<sha256>.webp` atomically (temp + rename) and shares in-flight futures for the same key.
- Key parts: `["image", page_ref, mtime_ms, size, tile/width]` — use the same semantic fields Electron used (`assetCache.ts`).
- Add `assets: AssetCache` to `AppState` (created in `run()` at `<data_dir>/page-cache`), so the protocol handler and commands share one cache.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/page_source.rs`:
- `resolves_image_dimensions`
- `rejects_doc_refs_until_plan_5` (`pdf:...`, `epub:...`, `epubcover:...` → None)
- `in_flight_requests_share_one_generation`: use an `Arc<AtomicUsize>` producer; launch 5 concurrent `cached_webp` calls with the same key; assert producer runs once and all get the same path.
- `cache_file_is_webp_and_reused`
- `corrupt_cache_entry_is_regenerated`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test page_source`
Expected: FAIL — unresolved modules.

- [ ] **Step 3: Implement the cache and page source**

Use `tokio::sync::Mutex<HashMap<String, Arc<OnceCell<PathBuf>>>>` (or `tokio::sync::OnceCell`) for in-flight dedup; `sha2` for keys; `tokio::fs`/`std::fs` for atomic writes. Resolve dimensions with `images::image_size`. Do not hold the DB lock in this module.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test page_source`
Expected: 5 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/page_source.rs src-tauri/src/asset_cache.rs src-tauri/src/lib.rs src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tests/page_source.rs
git commit -m "feat: cache and resolve image assets"
```

---

### Task 3: comic:// protocol handler

**Files:**
- Create: `src-tauri/src/protocol.rs`
- Modify: `src-tauri/src/lib.rs` (register scheme)
- Modify: `src/shared/pageRef.ts` (canonical `comic://localhost/{f|d}/...`)
- Modify: `tests/pageRef.test.ts`
- Test: `src-tauri/tests/protocol.rs`

**Interfaces:**
- Produces:
```rust
pub enum ComicRequest {
    File { path: PathBuf, tile: Option<u32>, width: Option<u32> },
    Asset { page_ref: String, tile: Option<u32>, width: Option<u32> },
}
pub fn parse_comic_request(url: &str) -> Result<ComicRequest, u16>; // 400/404
pub fn content_type(path: &Path) -> &'static str;
```
- Register `comic` with `Builder::register_asynchronous_uri_scheme_protocol`. On macOS the request arrives as `comic://localhost/f/<encoded>`; parse host `localhost` and first path segment `f|d`. The handler obtains `AppState` from the app handle and uses `state.assets` for tile caching.
- `f` = absolute file path: check `has_page` or `has_cover`; serve file bytes or tile; 403 if unregistered, 404 if missing.
- `d` = doc/cover ref: parse `pdf:`/`epub:`/`epubcover:`; in this plan only `epubcover` with a resolvable cover image is served; PDF/EPUB page refs return 404 until Plan 5.
- Response headers: `content-type`, `cache-control: public, max-age=3600` for tiles/doc assets; file responses get content-type by extension.
- `comicUrl` changes to `comic://localhost/${doc?'d':'f'}/${encodeURIComponent(ref)}`; update `tests/pageRef.test.ts` expectations. No component changes.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/protocol.rs`:
- `parses_file_and_doc_urls`
- `rejects_unknown_scheme_or_host`
- `protocol_rejects_unregistered_paths`: a path not in `comic_pages`/`cover_path` → 403.
- `serves_registered_file`
- `serves_tile_with_webp_content_type`
- `cache_headers_on_tiles`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test protocol` and `npm test -- tests/pageRef.test.ts`
Expected: FAIL — unresolved protocol / old URL expectations.

- [ ] **Step 3: Implement the protocol handler**

Use `tauri::http::{Request, Response, StatusCode}`. Parse with the `url` crate or `http::Uri`; percent-decode with `percent_encoding`. Access checks call `state.library.lock()` + `has_page`/`has_cover` (short critical section). Generate tiles via `page_source::asset_slice`; serve files with `tokio::fs::read` or `std::fs::read` off the main thread.

- [ ] **Step 4: Update comicUrl and tests**

Change only the URL host; keep `tile`/`w` query semantics and `f|d` prefixes. Update `tests/pageRef.test.ts` to expect `comic://localhost/...`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test protocol` and `npm test -- tests/pageRef.test.ts`
Expected: all passing.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/protocol.rs src-tauri/src/lib.rs src/shared/pageRef.ts tests/pageRef.test.ts src-tauri/tests/protocol.rs
git commit -m "feat: serve comic:// image assets"
```

---

### Task 4: getPageSize command and bridge

**Files:**
- Create: `src-tauri/src/commands/pages.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- Modify: `src/renderer/src/tauri/bridge.ts`
- Test: `src-tauri/tests/page_size.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize { pub width: u32, pub height: u32 }

#[tauri::command]
pub fn get_page_size(state: State<'_, AppState>, page_ref: String) -> Result<Option<PageSize>, String>;
```
- Image refs → real dimensions; PDF/EPUB/cover refs → `None` in this plan (Plan 5 fills them).
- Bridge implements `getPageSize(pageRef)` via `invoke('get_page_size', { pageRef })`; `getPageFailure`/`readEpub`/archive methods remain rejecting.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/page_size.rs`:
- `get_page_size_handles_image_and_doc_refs`: image path → Some(dimensions); `pdf:`/`epub:`/`epubcover:` → None.
- `get_page_size_rejects_unknown_path`.

In `tests/tauriBridge.test.ts`: `getPageSize` invokes `get_page_size` with `{ pageRef }`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test page_size` and `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — unresolved command.

- [ ] **Step 3: Implement the command and bridge**

Thin command: parse ref; call `page_source::asset_size`; map to `PageSize`. Register in `generate_handler!`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test page_size` and `npm test -- tests/tauriBridge.test.ts`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/commands/pages.rs src-tauri/src/commands/mod.rs src-tauri/src/lib.rs src/renderer/src/tauri/bridge.ts tests/tauriBridge.test.ts src-tauri/tests/page_size.rs
git commit -m "feat: expose page sizes for image reading"
```

---

### Task 5: Image reading smoke and memory check

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-image-reading-smoke.md`
- Modify: `src-tauri/tauri.conf.json` (only if CSP/config issue)
- Test: existing suites

**Interfaces:**
- Produces a committed smoke record: debug build opens an image volume through `openComic`, the reader loads pages via `comic://`, a 500-page strip scrolls, a tall image slices, and memory is sampled; differences from Electron are recorded.

- [ ] **Step 1: Build the debug app**

Run: `npm run tauri:build -- --debug`
Expected: app builds.

- [ ] **Step 2: Image volume smoke**

Launch with `ITSUKA_DATA_DIR=$(mktemp -d)` and `ITSUKA_FIXTURE_ROOT=/tmp/itsuka-fixtures/library` (or a small image fixture), open an image volume, verify pages render through `comic://` and `getPageSize` returns dimensions. Record commands and observations; mark GUI checks not automated if applicable.

- [ ] **Step 3: Tall image and memory**

Open the 500-page strip (or a generated tall image), scroll end to end, sample RSS/footprint and note tile behavior. Compare against the Electron strip baseline (487–490 MiB main, 908–919 MiB whole app) and record deltas.

- [ ] **Step 4: Write the smoke document**

Record build size, launch command, what rendered, tile behavior, memory numbers, and what was not measured.

- [ ] **Step 5: Confirm Electron untouched**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green; `src/main` and `src/preload` unchanged.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/benchmarks/2026-12-12-tauri-image-reading-smoke.md
git commit -m "docs: record the Tauri image reading smoke test"
```

---

## Self-Review Notes

- **Spec coverage:** image decode/size/tile (Task 1), cache/page source (2), `comic://` + `comicUrl` (3), `getPageSize` + bridge (4), smoke/memory (5). PDF/EPUB rendering, `readEpub`, archives/CBZ, and native drag-drop are Plan 5; updater/release is Plan 6.
- **Type consistency:** `ImageSize`, `PageSize`, `ComicRequest`, `ResolvedAsset` are shared; `comicUrl` and the protocol parser both use `comic://localhost/{f|d}`; `get_page_size` consumes `page_source::asset_size`.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** image/protocol internals are referenced to Electron's `imageSlicer.ts`/`comicProtocol.ts`/`assetCache.ts`; the plan specifies interfaces, limits, and assertions rather than transcribing bodies.
