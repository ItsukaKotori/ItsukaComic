# ItsukaComic Tauri Refactor — PDF & EPUB Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make PDF and EPUB volumes readable in the Tauri app: render PDF pages through pdfium, extract image-only EPUB pages/covers, serve `comic://d` document refs, return page sizes, and feed `readEpub` to the existing epub.js reader.

**Architecture:** A `pdfium` module binds the bundled `libpdfium.dylib` once and renders pages to WebP at 1600px width through the existing asset cache. An `epub` module reuses the Plan 2 OPF/zip parsing to extract spine images and covers. `page_source` resolves `pdf:`/`epub:`/`epubcover:` refs into cached WebP; the `comic://d` protocol arm serves them. `getPageSize` returns fitted pixel dimensions. `readEpub` streams the EPUB bytes to the renderer, where epub.js handles text/fixed layouts unchanged.

**Tech Stack:** Tauri 2.13, Rust 1.100, pdfium-render 0.9 + libpdfium.dylib, image 0.25, webp 0.3, zip 9, quick-xml 0.42, serde, React 18, epub.js, Vite 8, Vitest 5, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — §6.3, §6.5, §6.11, §7, §8, §11.

**Plan position:** Plan 5 of 7. Plans 1–4 are merged. Plan 6 = temporary CBZ/ZIP archives + native drag-drop + `readEpub` remaining bits. Plan 7 = release (updater, signing, CI, parity, delete Electron).

## Global Constraints

- macOS 13.3+ arm64; Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version `0.6.0`.
- Electron code stays untouched; no Node sidecar; npm only.
- PDF rendering: bundled `libpdfium.dylib` (bblanchon mac-arm64, Apache-2.0/BSD-3); `pdfium-render` binds once; default page width 1600px; WebP q88; `PDF_RENDER_TIMEOUT_MS = 20000`; encrypted/password/invalid PDFs remain unopenable.
- PDF page size must be the fitted pixel size (width 1600, height scaled), matching Electron's `fitPageSize`.
- EPUB: `readEpub` returns the raw EPUB bytes; image-only EPUB pages and covers are extracted to WebP; text/fixed EPUB stays in epub.js and must not be re-implemented in Rust.
- `comic://d/<encoded ref>` serves only registered refs; `pdf:`/`epub:`/`epubcover:` refs resolve through the asset cache; out-of-range pages → 404.
- `getPageSize` must return dimensions for image, PDF, EPUB, and cover refs; unknown/unregistered → `None`.
- No arbitrary file reads: `comic://d` and `getPageSize` remain DB-authorized.
- Tests: Rust unit/integration with the committed scan fixtures and generated PDF/EPUB files; Vitest for bridge; `cargo test`, `npm test`, `typecheck`, `build` green.
- No committed generated fixtures beyond the existing `tests/fixtures/scan`, screenshots, or user paths.

## Review Focus

- A PDF with a CJK title/XMP metadata and a transparent page must render correctly and keep its metadata; Task 1's `renders_pdf_pages_and_preserves_metadata` pins it.
- An image-only EPUB must expose its spine images as `epub:` refs and its OPF cover as `epubcover:`; Task 2's `extracts_epub_pages_and_cover` pins it.
- A registered PDF page must be served through `comic://d` with `image/webp` and cache headers; an unregistered ref must be 403; Task 3's `serves_pdf_page_through_comic_d` pins it.
- `getPageSize` must return fitted PDF dimensions and EPUB image dimensions, and `None` for unregistered/unknown refs; Task 4's `page_size_covers_documents` pins it.
- Text/fixed EPUB must open in epub.js via `readEpub` without a Rust renderer; Task 5's smoke pins it.

---

### Task 1: pdfium binding, page size, and rendering

**Files:**
- Create: `src-tauri/src/pdfium.rs`
- Create: `src-tauri/resources/libpdfium.dylib` (vendored binary + license)
- Modify: `src-tauri/src/lib.rs` (`pub mod pdfium;`)
- Modify: `src-tauri/Cargo.toml` (`pdfium-render`, `image`, `webp` already present)
- Modify: `src-tauri/tauri.conf.json` (`bundle.resources` includes `resources/libpdfium.dylib`)
- Test: `src-tauri/tests/pdfium.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PdfPageSize { pub width: u32, pub height: u32 }

pub const PDF_RENDER_TIMEOUT_MS: u64 = 20000;
pub const DEFAULT_PDF_WIDTH: u32 = 1600;

pub fn bind_pdfium() -> Result<(), String>; // OnceLock; uses resource dir or PDFIUM_DYNAMIC_LIB_PATH
pub fn pdf_page_count(path: &Path) -> Option<u32>;
pub fn pdf_page_size(path: &Path, page: u32) -> Option<PdfPageSize>; // fitted pixels at 1600
pub fn render_pdf_page(path: &Path, page: u32, width: u32) -> Option<(Vec<u8>, PdfPageSize)>;
```
- `render_pdf_page` renders BGRA/RGBA to a bitmap, encodes WebP q88, and returns the encoded bytes plus fitted dimensions. It must not decode the whole document.
- Bind once in a `OnceLock`; `bind_pdfium` resolves `resources/libpdfium.dylib` from `tauri::path`/`PDFIUM_DYNAMIC_LIB_PATH` and falls back to `./`.
- Use `pdfium-render` 0.9.x with `thread_safe`/`sync` features; serialize calls behind a mutex if needed.
- `pdf_page_size` returns `width = 1600` and `height = round(page_height * 1600 / page_width)` (or the same fit rule as `src/main/pdfDocument.ts`).

- [ ] **Step 1: Vendor the pdfium dylib**

Download `pdfium-mac-arm64.tgz` from `bblanchon/pdfium-binaries`, extract `lib/libpdfium.dylib` to `src-tauri/resources/libpdfium.dylib`, add its LICENSE/NOTICE next to it. Do not commit the archive or scratch files.

- [ ] **Step 2: Write the failing tests**

In `src-tauri/tests/pdfium.rs`:
- `opens_the_fixture_pdf_and_counts_pages`
- `renders_first_page_to_webp_with_fitted_size`
- `renders_all_pages_without_panicking` (use the 2-page fixture; keep the 200-page test behind an env flag if too slow)
- `rejects_encrypted_or_invalid_pdf`
- `binds_once_across_threads`

- [ ] **Step 3: Run the tests to verify they fail**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test pdfium`
Expected: FAIL — unresolved `pdfium`.

- [ ] **Step 4: Implement the pdfium module**

Use `Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(dir))`, `load_pdf`, `pages().count()`, `page.get_width/height`/`get_viewport`, `render_with_config` to a bitmap, then `webp` encode. Keep the binding behind `OnceLock<Result<Pdfium, String>>` and guard page rendering with a `Mutex` if pdfium is not thread-safe. Timeouts are cooperative in this plan; document the limitation (a hung native parse requires restart) rather than adding a subprocess.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test pdfium`
Expected: 5 passing.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/pdfium.rs src-tauri/resources src-tauri/src/lib.rs src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json src-tauri/tests/pdfium.rs
git commit -m "feat: render PDF pages with pdfium"
```

---

### Task 2: EPUB page and cover extraction

**Files:**
- Create: `src-tauri/src/epub.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: `src-tauri/tests/epub.rs`

**Interfaces:**
- Produces:
```rust
pub fn extract_epub_page(path: &Path, spine_index: usize, width: u32) -> Option<(Vec<u8>, u32, u32)>;
pub fn extract_epub_cover(path: &Path, width: u32) -> Option<(Vec<u8>, u32, u32)>;
pub fn read_epub_bytes(path: &Path) -> Option<Vec<u8>>;
```
- Reuse the Plan 2 `scanner::document` OPF/zip parsing (expose `read_epub_package`/`resolve_epub_path` as `pub(crate)` if needed).
- `extract_epub_page` handles image spine items and markup spine items whose first image is the page; resize to `width` without enlarging; encode WebP q88; cap at `MAX_IMAGE_DIMENSION = 16383`.
- `extract_epub_cover` uses the OPF cover (fallback first image-only page).
- `read_epub_bytes` returns the raw file for the renderer.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/epub.rs`:
- `extracts_image_only_pages`
- `extracts_cover`
- `resizes_without_enlarging`
- `rejects_drm_or_invalid_epub`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test epub`
Expected: FAIL — unresolved `epub`.

- [ ] **Step 3: Implement the EPUB extraction**

Use `zip` + `quick-xml`; decode with `image`, resize with `image::imageops::resize` (or `fast_image_resize` if already available), encode WebP. Do not implement text layout.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test epub`
Expected: 4 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/epub.rs src-tauri/src/lib.rs src-tauri/tests/epub.rs
git commit -m "feat: extract EPUB pages and covers"
```

---

### Task 3: Document page source and comic://d

**Files:**
- Modify: `src-tauri/src/page_source.rs`
- Modify: `src-tauri/src/protocol.rs`
- Test: `src-tauri/tests/page_source.rs`, `src-tauri/tests/protocol.rs`

**Interfaces:**
- Extends:
```rust
pub fn resolve_asset(cache: &AssetCache, page_ref: &str, width: Option<u32>) -> Option<ResolvedAsset>;
pub fn asset_size(page_ref: &str) -> Option<ImageSize>;
pub fn asset_slice(page_ref: &str, tile: u32) -> Option<Vec<u8>>;
pub async fn cached_slice(cache: &AssetCache, page_ref: &str, tile: u32) -> Option<Vec<u8>>;
```
- Parse refs: `pdf:<encoded path>#<page>`, `epub:<encoded path>#<spine>`, `epubcover:<encoded path>` (the same `pageRef.ts` encoding; use the existing `encode_uri_component`/strict decoder).
- `asset_size` returns fitted PDF dimensions or EPUB image dimensions.
- `asset_slice` renders/extracts the page and slices at 8192px; `cached_slice` stores under `["tauri-v1", "pdf"|"epub"|"epubcover", path, page, width, tile]`.
- `protocol::serve` `Asset` arm: registered → resolve/serve WebP; unregistered → 403; out-of-range/invalid → 404; `cache-control: public, max-age=3600`.
- Keep `File` arm unchanged.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/page_source.rs`:
- `resolves_pdf_page_size`
- `resolves_epub_page_and_cover_size`
- `serves_pdf_page_through_comic_d` (use `protocol::serve` through a test-only public wrapper)
- `rejects_unregistered_document_ref`
- `rejects_out_of_range_pages`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test page_source --test protocol`
Expected: FAIL — document refs still `None`.

- [ ] **Step 3: Implement document page source and protocol arm**

Parse refs strictly; call `pdfium::pdf_page_size`/`render_pdf_page` and `epub::extract_*`. Use `spawn_blocking` + the existing decode semaphore for rendering. `serve` must not `fs::read` a doc ref.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test page_source --test protocol`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/page_source.rs src-tauri/src/protocol.rs src-tauri/tests/page_source.rs src-tauri/tests/protocol.rs
git commit -m "feat: serve PDF and EPUB pages through comic://"
```

---

### Task 4: readEpub, getPageSize, and bridge

**Files:**
- Modify: `src-tauri/src/commands/pages.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- Modify: `src/renderer/src/tauri/bridge.ts`
- Test: `src-tauri/tests/pages.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces:
```rust
#[tauri::command]
pub fn read_epub(state: State<'_, AppState>, folder_path: String) -> Result<Option<Vec<u8>>, String>;
```
- `read_epub` returns the raw EPUB bytes only for a registered EPUB volume; otherwise `None`.
- `page_size_for` handles image/PDF/EPUB/cover refs; unregistered → `None`.
- Bridge implements `readEpub(folderPath)` → `invoke('read_epub', { folderPath })` (binary payload: use `ArrayBuffer`/`Uint8Array` conversion in the bridge to match `ComicApi.readEpub(): Promise<ArrayBuffer | null>`); `getPageSize` already exists.
- `getPageFailure` stays rejecting (archives are Plan 6).

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/pages.rs`:
- `read_epub_returns_bytes_for_registered_epub`
- `read_epub_rejects_unregistered_or_pdf`
- `page_size_covers_documents`: image, PDF page, EPUB page, cover; unregistered → None.

In `tests/tauriBridge.test.ts`: `readEpub` invokes `read_epub` with `{ folderPath }` and returns an `ArrayBuffer`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test pages` and `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — unresolved command/bridge.

- [ ] **Step 3: Implement the command and bridge**

Register `read_epub`; map `Vec<u8>` to `ArrayBuffer` in the bridge. Keep DB authorization in the command.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `PDFIUM_DYNAMIC_LIB_PATH=src-tauri/resources cargo test --manifest-path src-tauri/Cargo.toml --test pages` and `npm test -- tests/tauriBridge.test.ts`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/commands src-tauri/src/lib.rs src/renderer/src/tauri/bridge.ts tests/tauriBridge.test.ts src-tauri/tests/pages.rs
git commit -m "feat: expose readEpub and document page sizes"
```

---

### Task 5: Document reading smoke

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-document-reading-smoke.md`
- Modify: `src-tauri/tauri.conf.json` (only if bundling/CSP issue)
- Test: existing suites

**Interfaces:**
- Produces a committed smoke record: debug build opens the fixture PDF and EPUBs through `openComic`, PDF pages render via `comic://d`, image-only EPUB pages render, text/fixed EPUB opens in epub.js via `readEpub`, and memory is sampled for a 200-page PDF.

- [ ] **Step 1: Build the debug app**

Run: `npm run tauri:build -- --debug`
Expected: app builds with `libpdfium.dylib` bundled.

- [ ] **Step 2: PDF smoke**

Open the 200-page fixture PDF (or `/tmp/itsuka-fixtures/pdf/200-page.pdf`), flip pages, verify `comic://d` renders and `getPageSize` returns 1600-wide fitted dimensions. Record memory peak.

- [ ] **Step 3: EPUB smoke**

Open image-only, fixed-layout, and reflowable EPUB fixtures; verify image-only pages via `comic://d`, text/fixed via epub.js, and `readEpub` returns bytes.

- [ ] **Step 4: Write the smoke document**

Record build size, launch command, PDF page count/size, EPUB behaviors, memory, and what was not measured.

- [ ] **Step 5: Confirm Electron untouched**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/benchmarks/2026-12-12-tauri-document-reading-smoke.md
git commit -m "docs: record the Tauri document reading smoke test"
```

---

## Self-Review Notes

- **Spec coverage:** PDF binding/rendering/size (Task 1), EPUB extraction (2), document page source + `comic://d` (3), `readEpub`/`getPageSize` + bridge (4), smoke (5). Archives, drag-drop, updater, signing, and Electron deletion are Plans 6–7.
- **Type consistency:** `PdfPageSize`, `ImageSize`, `PageSize`, `ComicRequest`, `ResolvedAsset` are shared; `page_source` and `protocol` use the same ref parsing; `readEpub` returns `ArrayBuffer` to the renderer.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** pdfium/EPUB internals are referenced to the design and the existing scanner; the plan specifies interfaces, limits, and assertions rather than transcribing bodies.
