# ItsukaComic Tauri Refactor — Library Interactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port the library interaction layer — metadata/tags, volume order, bookmarks, progress, hidden pages, relink/remove/cover, `openComic` — and expose it through Tauri commands and the React bridge, with a hidden-page-aware snapshot.

**Architecture:** Pure functions over `rusqlite::Connection` in `library/{metadata,bookmarks,hidden,relink,open}.rs`, mirroring the Electron `LibraryStore` methods. `LibraryService` exposes them transactionally and emits `library:changed` after commits. `openComic` composes the page state, adjacent volumes and reader kind; image/PDF/EPUB rendering remains Plan 4. The bridge implements every library mutation method.

**Tech Stack:** Tauri 2.13, Rust 1.100, rusqlite 0.43 (bundled), serde/serde_json, React 18, Vite 8, Vitest 5, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — §4.4, §6.8, §7, §8, §11.

**Plan position:** Plan 3 of 5. Plans 1–2 are merged. Plan 4 = reading engines (`comic://`, images, PDF/EPUB rendering, archives, `readEpub`, page sizes). Plan 5 = release (updater, signing, CI, parity, delete Electron).

## Global Constraints

- macOS 13.3+ arm64; Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version `0.6.0`.
- Electron code stays untouched; no Node sidecar; npm only.
- Manual metadata/tags/bookmarks/hidden pages/progress/custom covers/volume order must survive scans and edits exactly like Electron.
- Hidden pages: last visible page cannot be hidden (`last-page`); hidden pages are excluded from page count, progress, finished state, bookmarks, covers and adjacent-volume eligibility; restore is idempotent.
- Relink preserves progress, bookmarks and hidden refs by page index; outcomes `not-found`, `not-missing`, `duplicate`, `no-images`.
- `openComic` rejects missing volumes, volumes with `issue`, and volumes with no page rows; adjacent volumes skip missing/issue volumes.
- Snapshot hidden-page visible values (`pageCount`, `lastPageIndex`, `coverPath`) must match Electron for volumes with hidden pages.
- All timestamps use `clock::now_iso`; all events emit only after the SQLite commit.
- Tests: behavioral port (not line-by-line) + bridge tests; `cargo test`, `npm test`, `typecheck`, `build` green.
- Do not commit generated fixtures, screenshots, or real user data/paths.

## Review Focus

- Hiding the last visible page must return `last-page` and change nothing; Task 3's `hiding_last_visible_page_is_rejected` pins it.
- Hidden pages must disappear from page count/progress/bookmarks/covers and return on restore; Task 3's `hidden_pages_update_snapshot_and_restore` pins it.
- Relink must preserve progress, bookmarks and hidden refs by page index, and reject duplicate/not-missing/no-images; Task 4's `relink_preserves_reading_data` pins it.
- Manual series tags/metadata must survive auto recompute and `tagsMode` switches; Task 1's `manual_tags_survive_auto_recompute` pins it.
- `openComic` must reject unopenable volumes and compute adjacent volumes skipping missing/issue; Task 5's `open_comic_rejects_and_skips_adjacent` pins it.

---

### Task 1: Metadata, tags, and volume order

**Files:**
- Create: `src-tauri/src/library/metadata.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/library_metadata.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicMetadata { pub custom_title: Option<String>, pub author: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMetadataDetail {
    pub series_path: String,
    pub custom_title: Option<String>,
    pub author: String,
    pub year: Option<i64>,
    pub status: Option<String>,
    pub tags: Vec<String>,
    pub tags_manual: bool,
    pub auto_year: Option<i64>,
    pub auto_author: String,
    pub auto_tags: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMetadataUpdate {
    pub custom_title: Option<Option<String>>,
    pub author: Option<String>,
    pub year: Option<Option<i64>>,
    pub status: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    pub tags_mode: Option<String>,
}

pub fn get_series_metadata(conn: &Connection, series_path: &str) -> Result<Option<SeriesMetadataDetail>, LibraryError>;
pub fn update_series(conn: &mut Connection, series_path: &str, update: &SeriesMetadataUpdate) -> Result<(), LibraryError>;
pub fn update_comic(conn: &Connection, folder_path: &str, metadata: &ComicMetadata) -> rusqlite::Result<()>;
pub fn reorder_volumes(conn: &mut Connection, series_path: &str, volume_paths: &[String]) -> Result<bool, LibraryError>;
pub fn recompute_series_auto(conn: &Connection, series_path: &str) -> rusqlite::Result<()>;
```
- `update_series` must distinguish a missing field (`None`) from an explicit `null` (`Some(None)`), apply year 1900–2100 and status `ongoing|completed|null`, and handle `tagsMode` exactly like `libraryStore.ts:1999-2067`. Serde maps an explicit `null` to `None` for `Option<Option<T>>` by default; use a small `double_option` deserializer (`#[serde(default, deserialize_with = ...)]`) or an untagged `Missing|Null|Value` enum per field, and test both missing and null.
- `reorder_volumes` must require exactly the current set of volume paths (no duplicates, no extras) and write `sort_order` 0..n in one transaction.
- `recompute_series_auto` ports `libraryStore.ts:1078-1130`: min auto year, first effective author, union of auto tags, preserving manual columns.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/library_metadata.rs`:
- `get_series_metadata_reports_manual_and_auto`
- `update_series_handles_missing_vs_null_fields`
- `update_series_rejects_out_of_range_year_and_status`
- `manual_tags_survive_auto_recompute`
- `tags_mode_switch_replaces_manual_tags`
- `update_comic_trims_and_clears_custom_title`
- `reorder_volumes_accepts_exact_set_and_rejects_partial_or_duplicates`
- `reorder_volumes_updates_sort_order`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_metadata`
Expected: FAIL — unresolved module.

- [ ] **Step 3: Implement metadata/tags/order**

Port `getSeriesMetadata`, `updateSeries`, `updateComic`, `reorderVolumes`, `replaceSeriesTags`, `resolveTagIds`, `normalizeTagNames`, `recomputeSeriesAuto` from `libraryStore.ts`. Reuse `library::scan::apply_scan` helpers only for shared tag normalization; do not duplicate SQL.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_metadata`
Expected: 8 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/library/metadata.rs src-tauri/src/library/mod.rs src-tauri/tests/library_metadata.rs
git commit -m "feat: port library metadata, tags, and volume order"
```

---

### Task 2: Bookmarks, progress, and page state

**Files:**
- Create: `src-tauri/src/library/bookmarks.rs`
- Create: `src-tauri/src/library/hidden.rs` (shared page/hidden helpers; Task 3 extends it)
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/library_bookmarks.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenPage { pub page_ref: String, pub page_index: usize, pub hidden_at: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark { pub id: i64, pub page_index: i64, pub locator: Option<String>, pub label: Option<String>, pub created_at: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicPageState {
    pub image_paths: Vec<String>,
    pub page_count: usize,
    pub last_page_index: i64,
    pub progress: f64,
    pub is_finished: bool,
    pub bookmarks: Vec<Bookmark>,
    pub hidden_pages: Vec<HiddenPage>,
}

pub fn get_page_state(conn: &Connection, folder_path: &str) -> Option<ComicPageState>;
pub fn get_bookmarks(conn: &Connection, folder_path: &str) -> Vec<Bookmark>;
pub fn toggle_bookmark(conn: &Connection, folder_path: &str, page_index: i64, locator: Option<&str>, label: Option<&str>) -> Vec<Bookmark>;
pub fn save_progress(conn: &Connection, folder_path: &str, page_index: i64, progress: f64, is_finished: bool, locator: Option<&str>) -> rusqlite::Result<()>;
```
- `get_page_state` must filter hidden pages, map `lastPageIndex` to visible order, filter hidden bookmarks, and include `hiddenPages` with original page indices.
- `toggle_bookmark` maps visible page indices back to raw indices when locator is absent; locator bookmarks use the raw page index and support a trimmed label.
- `save_progress` clamps progress to `[0,1]`, maps visible→raw when locator is absent, writes `last_read_at = now_iso`, and ignores writes when there are no visible pages.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/library_bookmarks.rs`:
- `get_page_state_filters_hidden_pages_and_remaps_indices`
- `toggle_bookmark_adds_and_removes_page_bookmark`
- `toggle_bookmark_maps_visible_to_raw_index`
- `toggle_bookmark_ignores_out_of_range_index`
- `locator_bookmark_uses_raw_index_and_label`
- `save_progress_maps_visible_index_and_clamps`
- `save_progress_updates_last_read_at`
- `hidden_bookmarks_are_excluded_until_restored`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_bookmarks`
Expected: FAIL — unresolved module.

- [ ] **Step 3: Implement bookmarks/progress/page state**

Port `getComic`, `getPageState`, `getBookmarks`, `visibleBookmarks`, `visibleBookmarkIndex`, `toggleBookmark`, `saveProgress`, `loadBookmarkRows` from `libraryStore.ts`. In `hidden.rs`, implement the shared helpers this task needs (`load_page_refs`, `load_hidden_refs`, `visible_page_refs`, `visible_index_for_raw`, `raw_index_for_visible`, `HiddenPage`). Task 3 extends `hidden.rs` with the mutation/validation functions; do not create it again.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_bookmarks`
Expected: 8 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/library/bookmarks.rs src-tauri/src/library/mod.rs src-tauri/tests/library_bookmarks.rs
git commit -m "feat: port bookmarks, progress, and page state"
```

---

### Task 3: Hidden pages and hidden-aware snapshot

**Files:**
- Modify: `src-tauri/src/library/hidden.rs` (extend the Task 2 helpers)
- Modify: `src-tauri/src/library/mod.rs`
- Modify: `src-tauri/src/library/snapshot.rs`
- Test: `src-tauri/tests/library_hidden.rs`, `src-tauri/tests/snapshot_golden.rs`

**Interfaces:**
- Uses `HiddenPage` and the shared page/hidden helpers from Task 2.
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum PageVisibilityResult {
    Ok(VisibilityOk),
    Err(VisibilityErr),
}
#[derive(Debug, Clone, Serialize)]
pub struct VisibilityOk { pub ok: bool, pub state: ComicPageState }   // ok = true
#[derive(Debug, Clone, Serialize)]
pub struct VisibilityErr { pub ok: bool, pub reason: String }         // ok = false

pub fn get_hidden_pages(conn: &Connection, folder_path: &str) -> Vec<HiddenPage>;
pub fn hide_pages(conn: &mut Connection, folder_path: &str, page_refs: &[String], current_visible_index: i64) -> PageVisibilityResult;
pub fn restore_pages(conn: &mut Connection, folder_path: &str, page_refs: &[String], current_visible_index: i64) -> PageVisibilityResult;
pub fn restore_all_hidden_pages(conn: &mut Connection, folder_path: &str, current_visible_index: i64) -> PageVisibilityResult;
```
- The JSON shape must be `{ok: true, state: {...}}` / `{ok: false, reason: "invalid"|"not-found"|"last-page"}`, matching `src/shared/types.ts`; use the helper structs or a manual `Serialize`, not a string tag on `ok`.
- Port `validateVisibilityRequest`, `visibilityAnchor`, `recomputeVisibility`, `hidePages`, `restorePages`, `restoreAllHiddenPages`, `getHiddenPages` from `libraryStore.ts`.
- Snapshot: `get_snapshot` must apply `visibleSummaryValues` to every volume with hidden pages: visible page count, visible last index, and cover fallback when the stored cover is hidden.
- The existing `tests/golden/library-snapshot.json` has no hidden pages, so it stays valid; add hidden-specific snapshot tests.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/library_hidden.rs`:
- `hiding_last_visible_page_is_rejected`
- `hide_pages_requires_known_refs_and_non_missing_volume`
- `hidden_pages_update_snapshot_and_restore`
- `restore_all_is_idempotent`
- `recompute_visibility_keeps_progress_consistent`
- `hidden_cover_falls_back_to_first_visible_page`
- `hidden_bookmarks_return_after_restore`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_hidden`
Expected: FAIL — unresolved module.

- [ ] **Step 3: Implement hidden pages and snapshot**

Port the hidden-page logic and `visibleSummaryValues` from `libraryStore.ts:856-875, 1197-1385`. Keep `hidden_pages` rows keyed by stable page refs; write only `last_page_index`/`progress`/`is_finished` on recompute, never `cover_path`/`last_read_at`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_hidden` and `cargo test --manifest-path src-tauri/Cargo.toml --test snapshot_golden`
Expected: 7 + existing golden tests passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/library/hidden.rs src-tauri/src/library/mod.rs src-tauri/src/library/snapshot.rs src-tauri/tests/library_hidden.rs
git commit -m "feat: port hidden pages and hidden-aware snapshots"
```

---

### Task 4: Relink, remove, and custom cover

**Files:**
- Create: `src-tauri/src/library/relink.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/library_relink.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum RelinkResult { Ok(RelinkOk), Err(RelinkErr) }
#[derive(Debug, Clone, Serialize)]
pub struct RelinkOk { pub ok: bool }                                  // ok = true
#[derive(Debug, Clone, Serialize)]
pub struct RelinkErr { pub ok: bool, pub reason: String }             // ok = false

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum SeriesRelinkResult { Ok(SeriesRelinkOk), Err(RelinkErr) }
#[derive(Debug, Clone, Serialize)]
pub struct SeriesRelinkOk { pub ok: bool, pub moved_volumes: usize }  // ok = true

pub fn relink_comic(conn: &mut Connection, old_path: &str, scanned: &ScannedComic) -> RelinkResult;
pub fn relink_series(conn: &mut Connection, old_path: &str, scanned: &[ScannedComic]) -> SeriesRelinkResult;
pub fn set_comic_cover(conn: &Connection, folder_path: &str, page_path: &str) -> bool;
pub fn remove_comic(conn: &mut Connection, folder_path: &str) -> bool;
pub fn remove_missing_comics(conn: &mut Connection) -> usize;
```
- `relink_comic` preserves progress, bookmarks, hidden refs (mapped by page index), metadata and series membership; rejects `not-found`, `not-missing`, `duplicate`, `no-images`.
- `relink_series` ports `libraryStore.ts:2189+` including duplicate/no-matching-volumes handling.
- `set_comic_cover` only accepts an existing non-hidden page of the volume.
- `remove_comic` / `remove_missing_comics` delete rows and empty series, preserving other volumes.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/library_relink.rs`:
- `relink_preserves_reading_data`
- `relink_rejects_not_missing_duplicate_no_images`
- `relink_series_moves_matching_volumes`
- `set_comic_cover_requires_existing_non_hidden_page`
- `remove_comic_deletes_only_target_and_empty_series`
- `remove_missing_comics_keeps_present_volumes`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_relink`
Expected: FAIL — unresolved module.

- [ ] **Step 3: Implement relink/remove/cover**

Port `relinkComic`, `relinkSeries`, `relinkSeriesOntoExisting`, `setComicCover`, `removeComic`, `removeMissingComics` from `libraryStore.ts`. Use `with_immediate_tx` and the shared hidden helpers; do not rewrite page refs outside the transaction.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_relink`
Expected: 6 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/library/relink.rs src-tauri/src/library/mod.rs src-tauri/tests/library_relink.rs
git commit -m "feat: port relink, remove, and custom cover"
```

---

### Task 5: openComic and Tauri commands

**Files:**
- Create: `src-tauri/src/library/open_comic.rs`
- Create: `src-tauri/src/commands/library_interactions.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/commands/library.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/library_service.rs`
- Test: `src-tauri/tests/open_comic.rs`, `src-tauri/tests/commands_interactions.rs`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComicResult {
    pub folder_path: String,
    pub series_path: String,
    pub title: String,
    pub series_title: String,
    pub volume_title: String,
    pub author: String,
    pub kind: String,
    pub epub_mode: Option<String>,
    pub reader: String, // "pages" | "epub"
    pub image_paths: Vec<String>,
    pub page_count: usize,
    pub last_page_index: i64,
    pub progress: f64,
    pub is_finished: bool,
    pub locator: Option<String>,
    pub bookmarks: Vec<Bookmark>,
    pub next_volume: Option<AdjacentVolume>,
    pub previous_volume: Option<AdjacentVolume>,
}
pub fn open_comic(conn: &Connection, folder_path: &str) -> Option<OpenComicResult>;
```
- Port `ipc.ts:105-165`: reject missing/issue/no page rows; `reader = "epub"` for fixed/reflowable EPUB else `"pages"`; image paths only for pages; adjacent volumes skip missing/issue and use the series' sorted volume order.
- Commands (all synchronous, delegate to `LibraryService`, emit `library:changed` after commit for mutations): `open_comic`, `update_comic`, `get_series_metadata`, `update_series`, `reorder_volumes`, `relink_series`, `get_bookmarks`, `toggle_bookmark`, `get_hidden_pages`, `hide_pages`, `restore_pages`, `restore_all_hidden_pages`, `set_comic_cover`, `relink_comic`, `remove_comic`, `remove_missing_comics`, `save_progress`.
- `relink_comic` / `relink_series` open the native dialog exactly like `ipc.ts:350-383` / `272-308`: comic title `选择这一卷的新文件` for PDF/EPUB (file filter matching the kind) or `选择这一卷的新文件夹` for images, then `scanner::scan_volume_path`; series title `选择系列的新文件夹`, then `scan_series_folder`, falling back to `scan_comic_folder` for a single-volume series. Return `{ok:false, reason:"canceled"}` on cancel. Use the existing `tauri-plugin-dialog`; no new plugin.
- `save_progress` emits `library:changed` after the update, matching Electron's `progress:save` handler.

- [ ] **Step 1: Write the failing openComic tests**

In `src-tauri/tests/open_comic.rs`:
- `open_comic_returns_page_state_and_titles`
- `open_comic_rejects_missing_issue_or_empty`
- `open_comic_uses_epub_reader_for_fixed_and_reflowable`
- `open_comic_adjacent_volumes_skip_missing_and_issue`
- `open_comic_marks_previous_and_next`

- [ ] **Step 2: Write the failing command tests**

In `src-tauri/tests/commands_interactions.rs`, call the pure service functions:
- `update_and_read_series_metadata`
- `hide_and_restore_pages_through_service`
- `bookmark_toggle_through_service`
- `relink_through_service_preserves_progress`
- `mutations_emit_library_changed_once`

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test open_comic --test commands_interactions`
Expected: FAIL — unresolved modules.

- [ ] **Step 4: Implement openComic and commands**

Port the `openComic` handler from `ipc.ts`, including `volumeDisplayTitle`/`seriesDisplayTitle` from `src/shared/comicMeta.ts`. Keep commands thin; put transaction/event logic in `LibraryService`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test open_comic --test commands_interactions`
Expected: 10 passing.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src src-tauri/tests
git commit -m "feat: expose library interactions and openComic"
```

---

### Task 6: Bridge and interaction smoke

**Files:**
- Modify: `src/renderer/src/tauri/bridge.ts`
- Modify: `tests/tauriBridge.test.ts`
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-library-interactions-smoke.md`

**Interfaces:**
- Produces bridge implementations for: `openComic`, `updateComic`, `getSeriesMetadata`, `updateSeries`, `reorderVolumes`, `relinkSeries`, `getBookmarks`, `toggleBookmark`, `getHiddenPages`, `hidePages`, `restorePages`, `restoreAllHiddenPages`, `setComicCover`, `relinkComic`, `removeComic`, `removeMissingComics`, `saveProgress`.
- Still rejecting (Plans 4–5): `getPageSize`, `getPageFailure`, `readEpub`, archive methods, updater methods; `getPathForFile` keeps its synchronous throw.

- [ ] **Step 1: Write the failing bridge tests**

Extend `tests/tauriBridge.test.ts`: each new method invokes the matching command with the same arguments; `hidePages`/`restorePages` forward `currentVisibleIndex`; `toggleBookmark` forwards optional locator/label; unknown methods still reject.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — methods still not implemented.

- [ ] **Step 3: Implement the bridge methods**

Use the same `invoke` pattern; keep argument order identical to `ComicApi`. Do not change the UI components.

- [ ] **Step 4: Run the full verification**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`, `npm test`, `npm run typecheck`, `npm run build`.
Expected: all green.

- [ ] **Step 5: Interaction smoke**

Build the debug app; on a copy of `tests/fixtures/scan` (or a populated data dir), verify at least: edit series metadata/tags, hide/restore a page, toggle a bookmark, save progress, and `openComic` returns the expected page state. Use direct `LibraryService` calls in a temporary ignored test if GUI automation is unavailable; record what was and wasn't automated in `docs/superpowers/benchmarks/2026-12-12-tauri-library-interactions-smoke.md`.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/src/tauri/bridge.ts tests/tauriBridge.test.ts docs/superpowers/benchmarks/2026-12-12-tauri-library-interactions-smoke.md
git commit -m "feat: wire library interactions through the Tauri bridge"
```

---

## Self-Review Notes

- **Spec coverage:** metadata/tags/order (Task 1), bookmarks/progress/page state (2), hidden pages + snapshot (3), relink/remove/cover (4), openComic + commands (5), bridge + smoke (6). Reading engines, archives, `readEpub`, updater, and Electron deletion are Plans 4–5.
- **Type consistency:** `ComicPageState`, `Bookmark`, `HiddenPage`, `PageVisibilityResult`, `OpenComicResult` are shared across tasks; `LibraryService` wraps the same connection; `library:changed` remains `LibrarySnapshot`.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** internals are referenced to `libraryStore.ts`/`ipc.ts`/`comicMeta.ts`; the plan specifies interfaces, edge cases, and assertions rather than transcribing bodies.
