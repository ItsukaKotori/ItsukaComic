# ItsukaComic Tauri Refactor — Library Scanning & Watching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port the Electron library scanner and watcher to Rust so the Tauri app discovers image folders, PDFs and EPUBs exactly like 0.5.1, keeps watched folders in sync, and stays stable on a 5,000-series library.

**Architecture:** A Rust `scanner` module performs directory walks and minimal document inspection (PDF page count/metadata via `lopdf`, EPUB OPF via `zip` + `quick-xml`). A store module applies scan results transactionally, preserving manual metadata, tags, bookmarks, hidden pages and progress. A directory-only `notify-debouncer-full` watcher replaces chokidar's per-file watches. Tauri commands expose add/remove watched folder, refresh, and a `library:changed` event; the React bridge implements those four methods.

**Tech Stack:** Tauri 2.13, Rust 1.100, rusqlite 0.43 (bundled), lopdf, zip, quick-xml, notify + notify-debouncer-full, serde/serde_json, React 18, Vite 8, Vitest 5, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — §4.4, §6.7, §6.8, §7, §8, §11.

**Plan position:** Plan 2 of 5. Plan 1 (Foundation) is merged. Plan 3 = library interactions (metadata, hidden pages, bookmarks, progress, relink, `openComic`, hidden-aware snapshot). Plan 4 = reading engines (images, `comic://`, PDF/EPUB rendering, archives). Plan 5 = release (updater, signing, CI, parity, delete Electron).

## Global Constraints

- macOS 13.3+ arm64; Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version stays `0.6.0` until release.
- Electron code stays untouched; no Node sidecar; npm only.
- Scanner parity: supported extensions `webp/jpg/jpeg/png/gif` and `pdf/epub`; same series/volume detection, natural sort, folder-year parsing, ComicInfo.xml precedence, same-disk rename identity, missing-volume handling.
- Watcher: **directory-level watches only** — never one native watch per file. Debounce 500 ms; write-stability 300 ms / poll 100 ms; ignore dot-prefixed files and directories; depth 12. A 5,000-series / 20,000-volume library must stay at near-0% CPU with stable RSS and no `EMFILE`.
- Scan results must never overwrite manual series/volume metadata, manual tags, bookmarks, hidden pages, reading progress, or custom covers.
- Encrypted/DRM PDF/EPUB is marked unopenable; no bypass attempts.
- All timestamps use the shared `clock::now_iso`; all path joins use existing helpers, not ad-hoc string concatenation.
- Tests: Rust behavioral port (not line-by-line), plus golden parity against the Electron scanner on a committed fixture tree; `cargo test`, `npm test`, `typecheck`, `build` green.
- Do not commit generated fixtures, benchmark output, screenshots, or real user data/paths.

## Review Focus

- A 5,000-series library must not open one native watch per file; Task 4's `watcher_uses_directory_watches_only` asserts the process fd count stays below 128 while watching the fixture.
- Renaming/moving a series folder on the same disk must keep manual metadata, tags, bookmarks, hidden pages, progress, cover and volume order; Task 3's `same_disk_rename_keeps_manual_data` pins it.
- A rescan must not overwrite manual ComicInfo.xml-derived or user-edited metadata; Task 3's `rescan_keeps_manual_metadata` pins it.
- Removing a watched folder must delete only volumes not covered by another watched root; Task 3's `remove_folder_respects_other_roots` pins it.
- Encrypted/DRM PDF and EPUB must be classified unopenable with the same issue strings; Task 2's `encrypted_documents_are_unopenable` pins it.

---

### Task 1: Scanner image volumes and metadata

**Files:**
- Create: `src-tauri/src/scanner/mod.rs`
- Create: `src-tauri/src/scanner/images.rs`
- Create: `src-tauri/src/scanner/metadata.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod scanner;`)
- Modify: `src-tauri/Cargo.toml` (`quick-xml` for ComicInfo.xml)
- Test: `src-tauri/tests/scanner_images.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone)]
pub struct ScannedComic {
    pub folder_path: PathBuf,
    pub series_path: PathBuf,
    pub title: String,
    pub image_paths: Vec<PathBuf>,
    pub page_count: usize,
    pub kind: String,            // "images" | "pdf" | "epub"
    pub epub_mode: Option<String>,
    pub cover_path: Option<String>,
    pub issue: Option<String>,
    pub metadata: VolumeMetadata,
}
#[derive(Debug, Clone, Default)]
pub struct VolumeMetadata { pub year: Option<i64>, pub author: String, pub tags: Vec<String> }

pub fn scan_comic_folder(dir: &Path) -> Option<ScannedComic>;
pub fn scan_series_folder(dir: &Path) -> Vec<ScannedComic>;
pub fn scan_volume_path(path: &Path) -> Option<ScannedComic>;
pub fn has_supported_volume_source(path: &Path) -> bool;
pub fn is_supported_image_file(path: &Path) -> bool;
pub fn is_supported_document_file(path: &Path) -> bool;
```
- `scan_series_folder` returns image volumes for direct subfolders that contain images; document volumes are added in Task 2.
- `scan_comic_folder` and `scan_volume_path` must match `scannerService.ts:57-220`: image order natural-sorted, title = folder/file basename, `series_path` = parent, `cover_path` = first image, `page_count` = image count.
- Metadata: ComicInfo.xml (title/author/year/tags/series), folder-name year, `MIN_YEAR=1900`, `MAX_YEAR=2100`, `MAX_TAGS=30`, `MAX_TAG_LENGTH=32`, `MAX_AUTHOR_LENGTH=120`, normalized exactly like `volumeMetadata.ts`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/scanner_images.rs`:
- `detects_image_folder_volume`: 3 images in `第1卷` → `kind="images"`, `page_count=3`, `series_path=parent`, `cover_path=first natural-sorted image`.
- `sorts_pages_naturally`: `1.webp, 10.webp, 2.webp` → `1,2,10`.
- `single_volume_under_watched_root_keeps_own_series`: `scan_volume_path` on a folder that is its own watched root returns `series_path == folder_path`.
- `missing_or_empty_folder_is_none`: empty folder / missing path → `None`.
- `reads_comicinfo_xml`: ComicInfo.xml with author/year/tags → normalized metadata; manual values are not lowercased.
- `parses_folder_year`: `第2020卷` → 2020; out-of-range → `None`.
- `unsupported_extensions_are_ignored`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test scanner_images`
Expected: FAIL — unresolved `scanner`.

- [ ] **Step 3: Implement the scanner**

Port `SUPPORTED_EXTENSIONS`, `SUPPORTED_DOCUMENT_EXTENSIONS`, `listDir`, `comicForDir`, `scanComicFolder`, `scanSeriesFolder`, `scanVolumePath`, `hasSupportedVolumeSource` from `src/main/scannerService.ts`. Reuse `library::natural_sort::natural_compare` and `collation::compare_paths`. Use `std::fs::read_dir` + `DirEntry::file_type`; do not follow symlink loops (match Electron's `lstat`/`stat` behavior where observable).

- [ ] **Step 4: Implement metadata**

Port `volumeMetadata.ts` including `parseFolderYear`, `normalizeYear`, `normalizeVolumeMetadata`, `splitTagList`, `readComicInfoMetadata` (use `quick-xml`; accept `ComicInfo.xml` case-insensitively). Do not implement EPUB metadata here.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test scanner_images`
Expected: 7 passing, pristine output.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/scanner src-tauri/src/lib.rs src-tauri/tests/scanner_images.rs
git commit -m "feat: scan image volumes in Rust"
```

---

### Task 2: PDF and EPUB document inspection

**Files:**
- Create: `src-tauri/src/scanner/document.rs`
- Modify: `src-tauri/src/scanner/mod.rs`
- Modify: `src-tauri/Cargo.toml` (`lopdf`, `zip`, `quick-xml`, `percent-encoding`)
- Test: `src-tauri/tests/scanner_documents.rs`
- Fixture: `tests/fixtures/scan/` (small committed PDF/EPUB files + ComicInfo)

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone)]
pub struct DocumentScan {
    pub kind: String,
    pub page_count: usize,
    pub page_refs: Vec<String>,      // pdf:<path>#<index> / epub:<path>#<spine>
    pub cover_path: Option<String>,  // epubcover:<path> for image-only EPUB
    pub epub_mode: Option<String>,   // images | fixed | reflowable
    pub issue: Option<String>,       // pdf-password | pdf-invalid | epub-invalid
    pub metadata: VolumeMetadata,
}
pub fn inspect_document(path: &Path) -> DocumentScan;
```
- Cache `inspect_document` by `(path, mtime_ms, size)` in a bounded LRU (Electron's `documentScanner` and `epubPackage` both cache this way). Repeat scans must not re-parse unchanged PDFs/EPUBs; a key mismatch is a natural invalidation.
- PDF: page count; Info dictionary + XMP metadata (same fallback order as `pdfDocument.ts`); encrypted/DRM → `pdf-password`; unreadable → `pdf-invalid`.
- EPUB: `META-INF/container.xml` → OPF; manifest/spine; cover; classification `images` (spine only images or markup with ≤20 visible chars and one image), `fixed` (`rendition:layout pre-paginated`), `reflowable` otherwise; encrypted → `epub-invalid`.
- Page refs must match `src/shared/pageRef.ts` exactly (`pdf:` / `epub:` / `epubcover:` with `encodeURIComponent`-equivalent encoding).

- [ ] **Step 1: Create the fixture tree**

Under `tests/fixtures/scan/` commit a small deterministic tree:
```text
系列A/
  第1卷/001.webp, 002.webp, ComicInfo.xml
  第2卷.pdf                 (2 pages, one Info title/author, one XMP-only author)
  第3卷.epub                (image-only: 2 spine images + cover)
  第4卷.epub                (fixed layout: 2 XHTML pages, pre-paginated)
  第5卷.epub                (reflowable: 3 XHTML chapters)
  第6卷.pdf                 (encrypted/password)
单卷系列/001.webp, 002.webp
系列B/第10卷/001.webp, 第2卷/001.webp
```
Use `tools/gen-fixtures.mjs --quick` or hand-build with `pdf-lib`/`yazl`; keep each file small. Do not commit anything generated outside this tree.

- [ ] **Step 2: Write the failing tests**

In `src-tauri/tests/scanner_documents.rs`:
- `pdf_page_count_and_info_metadata`
- `pdf_xmp_fallback_metadata`
- `pdf_encrypted_is_unopenable`
- `pdf_invalid_is_unopenable`
- `epub_images_classification_and_cover`
- `epub_fixed_layout_classification`
- `epub_reflowable_classification`
- `epub_page_refs_match_page_ref_format`
- `epub_encrypted_is_unopenable`

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test scanner_documents`
Expected: FAIL — unresolved `scanner::document`.

- [ ] **Step 4: Implement PDF inspection**

Use `lopdf` to load the document, count pages, read the Info dictionary, and extract the XMP stream from the catalog for the fallback metadata. Preserve `pdfDocument.ts`'s Info-first/XMP-fallback order and its failure classification. Do not render pages; Plan 4 owns rendering.

- [ ] **Step 5: Implement EPUB inspection**

Use `zip` + `quick-xml` to parse `container.xml`, OPF metadata/manifest/spine, cover, and `rendition:layout`. Port `epubPackage.ts`/`documentScanner.ts` classification (including `TEXT_OVERLAY_LIMIT = 20` and image-only detection). Respect `MAX_IMAGE_DIMENSION = 16383` only where it affects refs/covers.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test scanner_documents`
Expected: 9 passing.

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/scanner src-tauri/tests/scanner_documents.rs tests/fixtures/scan src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "feat: inspect PDF and EPUB volumes in Rust"
```

---

### Task 3: Scan roots, rescan, and transactional applyScan

**Files:**
- Modify: `src-tauri/src/scanner/mod.rs` (add `scan_watched_root`, `rescan_dirs`, integrate documents into `scan_series_folder`)
- Create: `src-tauri/src/library/scan.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/library_scan.rs`
- Golden: `tests/golden/scanner-*.json`, `tests/goldenScanner.test.ts`

**Interfaces:**
- Produces:
```rust
pub fn scan_watched_root(root: &Path) -> Vec<ScannedComic>;
pub fn rescan_dirs(dirs: &[PathBuf], watched_roots: &[PathBuf]) -> Vec<ScannedComic>;

pub fn apply_scan(
    conn: &mut Connection,
    partial: &[ScannedComic],
    affected_directories: &[PathBuf],
) -> Result<(), LibraryError>;
pub fn add_watched_folder(conn: &Connection, path: &Path) -> rusqlite::Result<()>;
pub fn remove_watched_folder(conn: &mut Connection, path: &Path) -> Result<usize, LibraryError>;
pub fn has_page(conn: &Connection, page_ref: &str) -> bool;
pub fn has_cover(conn: &Connection, cover_ref: &str) -> bool;
```
- Port `scanWatchedRoot`, `rescanDirs` (including ancestor collection within watched roots), `applyScan`, `reconcileSeriesIdentities`, `remapSeriesPaths`, `deleteEmptySeriesUnder`, `rebuildKnownImages`, `addWatchedFolder`, `removeWatchedFolder` from `libraryStore.ts` and `scannerService.ts`.
- `has_page`/`has_cover` replace the in-memory known-image/cover sets with DB queries so Plan 4's `comic://` access checks have a single source of truth.
- `ScannedComic` and `VolumeMetadata` derive `Serialize` with `#[serde(rename_all = "camelCase")]` so the golden JSON can be compared directly with Electron's `scanWatchedRoot` output.
- `applyScan` must run in one `BEGIN IMMEDIATE` transaction, preserve manual metadata/tags/bookmarks/hidden pages/progress/covers/volume order, mark missing volumes, and keep `sort_order` stable unless volumes are added/removed.
- **Unopenable-document rescans are non-destructive.** If `scanned.issue.is_some()` and the existing row has `page_count > 0` (or hidden pages), keep the existing `comic_pages`, `cover_path`, hidden pages and progress; update only `issue`. A first-time unopenable document inserts with `page_count = 0` as today. Add a test for a volume whose PDF/EPUB briefly fails to parse after it was readable.
- `with_immediate_tx` must roll back on unwind as well as on `Err` (a small `Drop` guard or `rusqlite` transaction type); add a unit test for the unwind path.

- [ ] **Step 1: Write the failing store tests**

In `src-tauri/tests/library_scan.rs`:
- `full_scan_populates_series_and_volumes`: scan `tests/fixtures/scan`, apply, assert series/volume/page counts and natural volume order.
- `same_disk_rename_keeps_manual_data`: scan, edit series title/tags/year/author, add bookmark + hidden page + progress + custom cover, rename the series folder, rescan the parent, assert all manual data and order survive.
- `rescan_keeps_manual_metadata`: manual ComicInfo/title values survive a rescan that would produce different auto values.
- `remove_folder_respects_other_roots`: two overlapping roots; removing one keeps volumes still covered by the other.
- `missing_volume_is_marked_not_deleted`: remove files under a volume, rescan, assert `is_missing=1` and manual data intact.
- `add_watch_folder_is_idempotent`.

- [ ] **Step 2: Write the failing golden tests**

- `tests/goldenScanner.test.ts`: run Electron `scanWatchedRoot` + `rescanDirs` on `tests/fixtures/scan`, normalize absolute paths, write/compare `tests/golden/scanner-full.json` and `scanner-rescan.json` (`UPDATE_GOLDEN=1` writes).
- `src-tauri/tests/library_scan.rs::scanner_matches_electron_golden`: same fixture, same normalization, compare `serde_json::Value`.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_scan` and `npm test -- tests/goldenScanner.test.ts`
Expected: FAIL — unresolved functions / missing golden.

- [ ] **Step 4: Implement the scan pipeline**

Port the scanner functions and the store merge. Keep the scan queue serial (no concurrent `apply_scan`). Use `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`; rebuild known image/cover sets after commit only when rows changed.

- [ ] **Step 5: Generate the golden files**

Run: `UPDATE_GOLDEN=1 npm test -- tests/goldenScanner.test.ts`
Expected: `scanner-full.json` and `scanner-rescan.json` written from the Electron implementation.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_scan` and `npm test -- tests/goldenScanner.test.ts`
Expected: all passing; Rust JSON equals the golden.

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src tests/golden tests/goldenScanner.test.ts
git commit -m "feat: apply library scans transactionally in Rust"
```

---

### Task 4: Directory-only watcher

**Files:**
- Create: `src-tauri/src/watcher.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod watcher;`)
- Modify: `src-tauri/Cargo.toml` (`notify`, `notify-debouncer-full`)
- Test: `src-tauri/tests/watcher.rs`

**Interfaces:**
- Produces:
```rust
pub struct WatcherService { /* ... */ }
impl WatcherService {
    pub fn new(on_change: impl Fn(Vec<PathBuf>) + Send + 'static) -> Self;
    pub fn watch(&self, roots: &[PathBuf]);
    pub fn stop(&self);
}
```
- Directory watches only: recursive watcher on each watched root, never `watch` per file. Debounce 500 ms; stability 300 ms / poll 100 ms; ignore dot-prefixed names; depth 12.
- Callback receives the changed directory (or parent directory of a changed file), deduplicated, after the debounce window.
- Errors are logged to `stderr`; a failed root never panics.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/watcher.rs`:
- `debounces_bursts_into_one_callback`: create 5 files quickly; one callback with the parent dir after ≥500 ms.
- `ignores_dot_files`: `.hidden` changes produce no callback.
- `stops_cleanly`: `stop()` then no callback.
- `watcher_uses_directory_watches_only`: create a 5,000-series / 20,000-volume temp tree (reuse `tools/gen-fixtures.mjs --out <tmp> --series 5000` via `std::process::Command` in the test, or generate dirs directly), start the watcher, sleep 2 s, then read `/dev/fd` (or `fcntl` count) and assert the process holds fewer than 128 descriptors. Also assert no `EMFILE` error output.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test watcher`
Expected: FAIL — unresolved `watcher`.

- [ ] **Step 3: Implement the watcher**

Use `notify::recommended_watcher` + `notify_debouncer_full::new_debouncer` with the exact timers. Recurse with `WatchMode::Recursive` on the roots; do not add per-file watches. Filter dot-prefixed path components. Convert file events to their parent directory. Keep the callback off the watcher thread where possible (spawn a thread/channel).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test watcher`
Expected: 4 passing; the fd test stays below 128.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/watcher.rs src-tauri/src/lib.rs src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tests/watcher.rs
git commit -m "feat: watch library roots with directory-level debouncer"
```

---

### Task 5: Library service, commands, and bridge

**Files:**
- Create: `src-tauri/src/library_service.rs`
- Modify: `src-tauri/src/state.rs` (hold `LibraryService`)
- Modify: `src-tauri/src/commands/library.rs` (add commands)
- Modify: `src-tauri/src/lib.rs` (wire service + commands)
- Modify: `src-tauri/Cargo.toml` (`tauri-plugin-dialog`)
- Modify: `src-tauri/capabilities/default.json` (`dialog:allow-open`)
- Modify: `src/renderer/src/tauri/bridge.ts`
- Test: `src-tauri/tests/library_service.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces:
```rust
pub struct LibraryService { /* db, watcher, scan queue */ }
impl LibraryService {
    pub fn new(conn: Connection) -> Self;
    pub fn add_watched_folder(&self, path: PathBuf) -> Result<(), String>;
    pub fn remove_watched_folder(&self, path: PathBuf) -> Result<(), String>;
    pub fn refresh_all(&self) -> Result<(), String>;
    pub fn scan_paths(&self, dirs: Vec<PathBuf>) -> Result<(), String>;
    pub fn snapshot(&self) -> Result<LibrarySnapshot, String>;
}

#[tauri::command]
pub fn add_watched_folder(app: AppHandle, state: State<'_, AppState>) -> Result<Option<String>, String>;
#[tauri::command]
pub fn remove_watched_folder(state: State<'_, AppState>, path: String) -> Result<(), String>;
#[tauri::command]
pub fn refresh_all(state: State<'_, AppState>) -> Result<(), String>;
```
- `LibraryService` owns the `Mutex<Connection>`, the watcher, and the serial scan queue. Replace `AppState { db }` with `AppState { library: LibraryService }`; the Plan 1 `get_library` / `get_setting` / `set_setting` commands delegate through the service so their behavior and tests stay unchanged.
- `add_watched_folder` opens the native directory dialog (title `选择漫画根文件夹`, `openDirectory` + `createDirectory`), inserts the folder, watches it, scans it, emits `library:changed`.
- `refresh_all` scans every watched root serially; watcher callbacks call `scan_paths` with the changed directories, then emit `library:changed`.
- **Directory events must scan recursively.** FSEvents reports a renamed/new series directory as a single path, not every child volume. `scan_paths` must, for each changed directory, run `rescan_dirs` (ancestor-aware, direct files) **and** `scan_watched_root(dir)` when the directory is a watched root or contains subdirectories (so a renamed series or new volume directory is discovered). Deduplicate the results. Pass only the changed directories as `affected_directories`; do **not** climb to the watched root, because `apply_scan` runs `has_supported_volume_source` over every volume under each affected dir inside the DB transaction, and a root-level affected dir would `stat` the whole library while holding the lock. Identity remap handles renamed series; deleted volumes are covered by their own changed dir. If an ancestor check is ever needed, precompute it outside the DB lock.
- Preserve the Electron dev helper: in `run()`, when `ITSUKA_FIXTURE_ROOT` is set and is not already a watched folder, add it and scan it once at startup. This keeps the fixture-based smoke and dev workflow working without a dialog.
- `library:changed` payload is the `LibrarySnapshot` JSON, same shape as Plan 1.
- Bridge: `addWatchedFolder`, `removeWatchedFolder`, `refreshAll`, `onLibraryChanged` implemented; all other `ComicApi` methods still reject (Plan 3/4 fill them).

- [ ] **Step 1: Write the failing service tests**

In `src-tauri/tests/library_service.rs`:
- `add_and_remove_watched_folder`: add fixture root, assert snapshot series count; remove, assert removed.
- `add_watched_folder_rejects_non_directory`: file path / missing path returns an error and is not persisted.
- `refresh_all_rebuilds_missing_volumes`: delete files, refresh, assert `isMissing`.
- `scan_queue_is_serial`: enqueue two overlapping scans; assert no interleaving and one consistent final snapshot.
- `scan_queue_coalesces_bursts`: queue several `ScanPaths` while a scan is running; assert one merged run and one `library:changed` emission per batch.
- `watcher_callback_scans_parent`: simulate a changed dir; assert the parent series is rescanned.
- `volume_rename_is_single_row_and_missing_old`: rename `Vol 1` → `Vol 1b` through the live watcher; assert one row, the old path is missing, progress/manual data untouched, and no duplicate volume.
- `focus_triggers_background_refresh`: simulate a window focus event; assert a coalesced `refresh_all` is queued (no duplicate concurrent scans).

- [ ] **Step 2: Write the failing bridge test additions**

Extend `tests/tauriBridge.test.ts`: `addWatchedFolder` invokes `add_watched_folder`; `removeWatchedFolder`/`refreshAll` invoke their commands; `onLibraryChanged` listens to `library:changed` and returns an unlisten function.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_service` and `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — unresolved service/commands.

- [ ] **Step 4: Implement the service and commands**

Use a serial scan queue (channel or mutex-queued task). Do not hold the DB mutex across a scan; scan first, then apply in a short transaction. Emit `library:changed` only after the apply commits. After add/remove, re-watch the remaining roots. Watcher callbacks must use `rescan_dirs` plus the recursive directory-event rule above, never a blanket full-root scan on every file event. Coalesce bursts: while a scan is running, drain consecutive queued `ScanPaths` jobs into one deduplicated directory set and collapse pending `RefreshAll` requests, emitting one event per actual run. Validate the picked folder is an existing directory before persisting it. Add a focus fallback: on `WindowEvent::Focused(true)`, enqueue a coalesced background `refresh_all`; retry/log watched roots that failed to register (re-watch on focus). Add the dialog plugin and capabilities. Seed `ITSUKA_FIXTURE_ROOT` in `run()` as described above.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_service` and `npm test -- tests/tauriBridge.test.ts`
Expected: all passing.

- [ ] **Step 6: Commit**

```bash
git add src-tauri src/renderer/src/tauri/bridge.ts tests/tauriBridge.test.ts
git commit -m "feat: expose library scanning commands and events"
```

---

### Task 6: Scanner golden parity and 5,000-series smoke

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-library-smoke.md`
- Modify: `docs/superpowers/plans/2026-12-12-tauri-refactor-library-scanning.md` (only if smoke reveals a config issue)
- Test: `src-tauri/tests/library_scan.rs` (golden), `src-tauri/tests/watcher.rs` (fd budget)

**Interfaces:**
- Produces a committed smoke record with:
  - Tauri app scans `tests/fixtures/scan` and shows the same series/volume counts as Electron.
  - Add/remove watched folder and rename/move detection work end-to-end.
  - 5,000-series watcher stability: descriptor count <128, CPU near 0% after settling, RSS stable over 60 s; measured with the Task 4 test and a short live sample.
  - No `EMFILE`; no app left running.

- [ ] **Step 1: Build the debug app**

Run: `npm run tauri:build -- --debug`
Expected: `src-tauri/target/debug/bundle/macos/ItsukaComic.app` exists.

- [ ] **Step 2: Run the fixture smoke**

Launch with `ITSUKA_DATA_DIR=$(mktemp -d)`, add `tests/fixtures/scan` through the app's add-folder dialog (or a test-only direct command if the dialog cannot be automated), and verify the series/volume counts. Record what was and wasn't automatable.

- [ ] **Step 3: Run the 5,000-series stability sample**

Start the Tauri app with a 5,000-series fixture library (or run the watcher test), sample descriptors/CPU/RSS for 60 s, and record the numbers. Expected: descriptors <128, CPU settles near 0%, RSS stable.

- [ ] **Step 4: Write the smoke document**

Record commands, counts, stability numbers, and any differences from Electron. Mark anything not measured as `not measured — <reason>`.

- [ ] **Step 5: Confirm Electron is untouched**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green; `src/main` and `src/preload` unchanged.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/benchmarks/2026-12-12-tauri-library-smoke.md
git commit -m "docs: record the Tauri library scanning smoke test"
```

---

## Self-Review Notes

- **Spec coverage:** scanner parity (Tasks 1–3), watcher directory-only + 5,000 stability (Task 4), store applyScan/manual-data preservation (Task 3), commands/events/bridge (Task 5), golden + smoke (Task 6). Library interactions, hidden-aware snapshot, reading engines, and release are explicitly Plan 3–5.
- **Type consistency:** `ScannedComic` is used by Tasks 1–3; `DocumentScan` by Task 2; `apply_scan` consumes `&[ScannedComic]`; `LibraryService` wraps the same store; `library:changed` payload remains `LibrarySnapshot`.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** internals are referenced to `scannerService.ts`/`libraryStore.ts`; the plan specifies interfaces, constants, fixtures, and assertions rather than transcribing bodies.
