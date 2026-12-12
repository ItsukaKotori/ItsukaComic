# ItsukaComic Tauri Refactor — Temporary Archives & Drag-Drop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port temporary CBZ/ZIP reading — archive listing limits, on-demand temp extraction, session lifecycle, page failures, recent-archive history, `comic://` archive refs, and native file drag-drop — so the existing reader can open a dropped archive exactly like Electron.

**Architecture:** A Rust `archive` module lists ZIP image entries with Electron's limits, materializes pages to a per-session temp directory on demand, and tracks failures. A `RecentArchivesStore` persists the same JSON shape as Electron. `ArchiveSessionManager` lives in `AppState`; `page_source`/`comic://d` serve archive pages; commands mirror the archive IPC channels; the bridge adds `onFileDrop` backed by Tauri's native drag-drop event.

**Tech Stack:** Tauri 2.13, Rust 1.100, zip 9, serde/serde_json, tempfile, image/webp (existing), React 18, Vite 8, Vitest 5, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — §4.4, §6.6, §6.10, §6.11, §8, §11.

**Plan position:** Plan 6 of 7. Plans 1–5 are merged. Plan 7 = release (updater, signing, CI, full parity, delete Electron).

## Global Constraints

- macOS 13.3+ arm64; Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version `0.6.0`.
- Electron code stays untouched except the intent to delete it in Plan 7; no Node sidecar; npm only.
- Archives: only `.cbz` / `.zip` (case-insensitive); CBR/RAR/7z/TAR are unsupported; encrypted archives are rejected. EPUB-looking ZIPs report `epub`.
- Limits exactly: `maxEntries=20_000`, `maxImages=10_000`, `maxPageBytes=64 MiB`, `maxSessionBytes=2 GiB`, `maxConcurrentReads=2`.
- Entry filtering: normalize `\`→`/`, strip leading `./`, reject empty/`.`/`..`/dot-prefixed/`__MACOSX` segments, `Thumbs.db`, `desktop.ini`; images `webp/jpg/jpeg/png/gif`; natural sort by page name.
- Temp pages: `<tmp>/itsuka-archive/<pid>/<session>/page-<index>.<ext>`; close/quit cleans the session; recent history is a separate JSON file, not the library DB.
- Archive page refs: `archive:<sessionId>#<page>`; `comicUrl` treats them as `d` refs; `comic://d` serves the materialized page (tile/slice as needed).
- Recent archives: same JSON shape/version/max 20 as Electron; 2 s debounced writes; missing flag on list.
- Drag-drop: Tauri native `tauri://drag-enter/over/drop/leave`; `drop` paths are absolute; window drop opens CBZ/ZIP only (no drag-to-relink). Do not break the Electron HTML5 drop path.
- Tests: Rust unit/integration with generated ZIPs; Vitest for `comicUrl`/bridge/App drop handling; `cargo test`, `npm test`, `typecheck`, `build` green.
- No committed generated archives, temp pages, screenshots, or user paths.

## Review Focus

- A ZIP with 10,001 images must fail with `too-many-entries`/`maxImages` (not OOM); Task 1's `enforces_archive_limits` pins it.
- An encrypted entry must report `encrypted`; an EPUB-in-ZIP must report `epub`; a corrupt file `corrupt`; Task 1's `classifies_archive_failures` pins it.
- Closing a session/quit must remove its temp directory; Task 2's `close_removes_temp_pages` pins it.
- Recent archives must preserve order, cap at 20, and mark missing files; Task 3's `recent_archives_cap_and_missing` pins it.
- A dropped archive must open through the same `openArchivePath` flow as the dialog; Task 5's `drop_paths_open_archive` pins it.

---

### Task 1: Archive listing and limits

**Files:**
- Create: `src-tauri/src/archive/mod.rs`
- Create: `src-tauri/src/archive/package.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod archive;`)
- Modify: `src-tauri/Cargo.toml` (`zip`, already present; `serde`)
- Test: `src-tauri/tests/archive_package.rs`

**Interfaces:**
- Produces:
```rust
pub const ARCHIVE_LIMITS: ArchiveLimits = ArchiveLimits {
    max_entries: 20_000,
    max_images: 10_000,
    max_page_bytes: 64 * 1024 * 1024,
    max_session_bytes: 2 * 1024 * 1024 * 1024,
    max_concurrent_reads: 2,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveFailureReason {
    NotZip, Corrupt, Encrypted, NoImages, TooManyEntries, Epub,
}

pub struct ArchiveEntry { pub name: String, pub ext: String, pub index: usize }
pub struct ArchiveListing {
    pub archive_path: PathBuf,
    pub display_name: String,
    pub entries: Vec<ArchiveEntry>,
    pub page_count: usize,
    pub size: u64,
    pub mtime_ms: u64,
}

pub fn is_supported_archive_path(path: &Path) -> bool;
pub fn normalize_entry_name(name: &str) -> String;
pub fn is_archive_image_path(name: &str) -> bool;
pub fn archive_display_name(path: &Path) -> String;
pub fn open_archive_listing(path: &Path, limits: &ArchiveLimits) -> Result<ArchiveListing, ArchiveFailureReason>;
pub fn materialize_page(listing: &ArchiveListing, page: usize, temp_dir: &Path) -> Result<(PathBuf, u64), ArchiveFailureReason>;
```
- `materialize_page` opens the ZIP, extracts the entry to `page-<index>.<ext>` atomically, rejects entries over `max_page_bytes`, and returns the temp path and byte count.
- `open_archive_listing` checks extension, ZIP validity, encryption, image count/entry count, and `epub` (a `mimetype`/`META-INF/container.xml` ZIP).
- Sort entries with `library::natural_sort::natural_compare` on the normalized name; assign `index` 0..n.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/archive_package.rs` (generate ZIPs with the `zip` crate):
- `lists_images_in_natural_order`
- `filters_macos_and_unsupported_entries`
- `enforces_archive_limits` (use a tiny custom limit, not 10k files, plus one test with 20,001 entries if fast enough)
- `classifies_archive_failures` (`not-zip`, `corrupt`, `encrypted`, `no-images`, `epub`)
- `materializes_page_and_rejects_oversized_entry`
- `rejects_path_traversal_names`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_package`
Expected: FAIL — unresolved `archive`.

- [ ] **Step 3: Implement listing/materialization**

Port `archivePackage.ts` exactly: extension check, `zip` entry iteration, `encrypted` via entry flag/`encrypted()`; normalize/filter names; `natural_compare`; limits. Use `std::io::copy` with a `take(max_page_bytes+1)` guard and reject if the limit is exceeded.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_package`
Expected: 6 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/archive src-tauri/src/lib.rs src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tests/archive_package.rs
git commit -m "feat: list and materialize temporary archives"
```

---

### Task 2: Archive sessions and lifecycle

**Files:**
- Create: `src-tauri/src/archive/session.rs`
- Modify: `src-tauri/src/archive/mod.rs`
- Modify: `src-tauri/src/state.rs` (`ArchiveSessionManager`)
- Test: `src-tauri/tests/archive_session.rs`

**Interfaces:**
- Produces:
```rust
pub struct ArchiveSessionManager { /* sessions, temp_root, limits */ }
impl ArchiveSessionManager {
    pub fn new(temp_root: PathBuf) -> Self;
    pub fn open(&self, path: &Path) -> Result<ArchiveSessionInfo, ArchiveFailureReason>;
    pub fn page_path(&self, session_id: &str, page: usize) -> Result<PathBuf, ArchivePageFailure>;
    pub fn page_failure(&self, page_ref: &str) -> Option<ArchivePageFailure>;
    pub fn save_progress(&self, session_id: &str, page: usize);
    pub fn close(&self, session_id: &str);
    pub fn close_all(&self);
}

pub struct ArchiveSessionInfo {
    pub id: String,
    pub archive_path: PathBuf,
    pub display_name: String,
    pub page_count: usize,
    pub size: u64,
    pub mtime_ms: u64,
    pub temp_dir: PathBuf,
}
```
- Session IDs are UUIDs; temp dir `<temp_root>/<pid>/<uuid>`; pages are materialized lazily and deduplicated per page.
- `maxConcurrentReads=2` per session; failures map to `session-full`, `page-too-large`, `unavailable`.
- `close`/`close_all` remove temp dirs; `Drop` calls `close_all`.
- Add `archive: ArchiveSessionManager` to `AppState`, created in `run()` with `<tmp>/itsuka-archive`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/archive_session.rs`:
- `opens_and_materializes_pages_lazily`
- `shares_in_flight_page_extraction`
- `close_removes_temp_pages`
- `page_failure_reports_missing_and_oversized`
- `limits_concurrent_reads`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_session`
Expected: FAIL — unresolved session.

- [ ] **Step 3: Implement the session manager**

Use `Mutex<HashMap<String, Arc<Session>>>`, per-session `Mutex<HashMap<usize, ...>>` for in-flight pages, and a semaphore for concurrent reads. Do not hold a global lock across extraction.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_session`
Expected: 5 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/archive/session.rs src-tauri/src/archive/mod.rs src-tauri/src/state.rs src-tauri/src/lib.rs src-tauri/tests/archive_session.rs
git commit -m "feat: manage temporary archive sessions"
```

---

### Task 3: Recent archives store

**Files:**
- Create: `src-tauri/src/archive/recent.rs`
- Modify: `src-tauri/src/archive/mod.rs`
- Modify: `src-tauri/src/state.rs` (`RecentArchivesStore`)
- Test: `src-tauri/tests/recent_archives.rs`

**Interfaces:**
- Produces:
```rust
pub type RecentArchive = /* same JSON fields as src/shared/types.ts */;

pub struct RecentArchivesStore { /* file path, entries */ }
impl RecentArchivesStore {
    pub fn new(file_path: PathBuf) -> Self;
    pub fn list(&self) -> Vec<RecentArchive>;          // marks missing files
    pub fn record_open(&self, input: RecentArchiveOpenInput);
    pub fn remove(&self, path: &str);
    pub fn clear(&self);
    pub fn update_progress(&self, path: &str, page: usize);
}
```
- File shape `{ version: 1, entries: [...] }`; max 20; newest first; 2 s debounced flush; atomic temp+rename.
- Read the existing `<data_dir>/recent-archives.json` unchanged on first use.
- `missing` is computed on `list`, not stored.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/recent_archives.rs`:
- `records_and_orders_newest_first`
- `caps_at_twenty`
- `progress_update_does_not_duplicate`
- `remove_and_clear`
- `recent_archives_cap_and_missing` (create/delete a file)
- `reads_existing_electron_json`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test recent_archives`
Expected: FAIL — unresolved store.

- [ ] **Step 3: Implement the store**

Use serde JSON and `clock::now_iso`; reuse the path/rename helpers; debounce with a timer/worker (or flush on each mutation plus a timer—tests can call a `flush()` helper).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test recent_archives`
Expected: 6 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/archive/recent.rs src-tauri/src/archive/mod.rs src-tauri/src/state.rs src-tauri/tests/recent_archives.rs
git commit -m "feat: persist recent temporary archives"
```

---

### Task 4: Archive commands, menu, and comic:// archive refs

**Files:**
- Create: `src-tauri/src/commands/archive.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- Modify: `src-tauri/src/page_source.rs` (archive refs)
- Modify: `src-tauri/src/protocol.rs` (archive `d` refs)
- Modify: `src-tauri/src/commands/pages.rs` (`getPageSize`/`getPageFailure`)
- Modify: `src/renderer/src/tauri/bridge.ts`, `src/shared/pageRef.ts`
- Test: `src-tauri/tests/archive_commands.rs`, `src-tauri/tests/page_source.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces commands:
```rust
open_archive_dialog(app, state) -> Result<OpenArchiveResponse>
open_archive_path(state, path: String) -> Result<OpenArchiveResponse>
save_archive_progress(state, session_id: String, page_index: i64)
close_archive(state, session_id: String)
get_page_failure(state, page_ref: String) -> Option<ArchivePageFailure>
get_recent_archives(state) -> Vec<RecentArchive>
remove_recent_archive(state, path: String)
clear_recent_archives(state)
```
- `OpenArchiveResponse = {ok:true, detail: OpenComicResult}` or `{ok:false, reason}`; detail uses `reader="pages"`, `temporary=true`, `sessionId`, `archivePath`, `imagePaths=[]` (pages resolved via `comic://d`), pageCount, lastPageIndex from recent history.
- Dialog: title `打开压缩包`, filters CBZ/ZIP; canceled → `canceled`.
- `getPageSize`/`getPageFailure` handle `archive:` refs.
- `comic://d` archive refs resolve via the session manager to the materialized page, with tiles and cache headers.
- Menu File: `打开压缩包…` (`CmdOrCtrl+O`) emits `archive:command` `open`; `最近临时打开…` emits `recent`.
- Bridge implements all archive methods; `onArchiveCommand` listens (already a no-op in Plan 2).

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/archive_commands.rs`:
- `open_archive_path_returns_detail`
- `open_archive_path_classifies_failures`
- `save_and_close_session`
- `recent_archive_progress_round_trips`
- `comic_url_archive_ref_uses_d`

In `src-tauri/tests/page_source.rs`:
- `serves_archive_page_through_comic_d` (test-visible protocol wrapper)
- `archive_page_size_and_failure`

In `tests/tauriBridge.test.ts`: every archive method routes; `onArchiveCommand` listens.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_commands --test page_source` and `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — unresolved commands.

- [ ] **Step 3: Implement commands, menu, protocol, and bridge**

Commands are thin; session/recent logic lives in the service. Emit `library:changed` only for operations Electron broadcasts (archive progress does not). Menu wiring goes in `lib.rs`; `Cmd+O` must reach the renderer even when no window is focused.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test archive_commands --test page_source` and `npm test -- tests/tauriBridge.test.ts`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src src-tauri/tests src/renderer/src/tauri/bridge.ts tests/tauriBridge.test.ts
git commit -m "feat: open and serve temporary archives"
```

---

### Task 5: Native drag-drop and App integration

**Files:**
- Modify: `src/renderer/src/tauri/bridge.ts`
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/shared/types.ts` (`onFileDrop`)
- Modify: `src/preload/index.ts` (Electron parity)
- Modify: `src-tauri/src/commands/archive.rs` (native drop handling if needed)
- Test: `tests/tauriBridge.test.ts`

**Interfaces:**
- Add `onFileDrop(listener: (paths: string[]) => void): () => void` to `ComicApi`.
- Tauri bridge listens to `getCurrentWebviewWindow().onDragDropEvent` and forwards `event.payload.type === 'drop' ? event.payload.paths : []`; returns an unlisten.
- Electron preload keeps HTML5 `drop` + `getPathForFile` and calls the listener with paths, so both runtimes behave the same.
- `App.tsx` replaces its window-level `drop` handler with `api.onFileDrop(paths => { if (paths[0]) api.openArchivePath(paths[0]) })`; keep the existing overlay visuals.
- Window-level drops open CBZ/ZIP only; do not add drag-to-relink.

- [ ] **Step 1: Write the failing test**

Extend `tests/tauriBridge.test.ts`: mock `@tauri-apps/api/webviewWindow`; `onFileDrop` forwards `['/tmp/a.cbz']` and returns an unlisten; App drop integration can be tested with a component test or a focused unit around the callback.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — `onFileDrop` missing.

- [ ] **Step 3: Implement the bridge/preload/App changes**

Keep `getPathForFile` throwing in Tauri (unused after App changes); Electron keeps its implementation. Use `getCurrentWebviewWindow().onDragDropEvent` from `@tauri-apps/api/webviewWindow`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/tauriBridge.test.ts`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/App.tsx src/renderer/src/tauri/bridge.ts src/shared/types.ts src/preload/index.ts tests/tauriBridge.test.ts
git commit -m "feat: accept archives via native drag-drop"
```

---

### Task 6: Archive smoke

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-archive-smoke.md`
- Test: existing suites

**Interfaces:**
- Produces a committed smoke record: debug build opens a CBZ via `Cmd+O`, via drag-drop, and via the recent list; temp pages appear/clean up; 1,000-page archive scrolls; recent history persists.

- [ ] **Step 1: Build the debug app**

Run: `npm run tauri:build -- --debug`
Expected: app builds.

- [ ] **Step 2: CBZ smoke**

Open a generated 1,000-page CBZ via dialog, drag-drop, and recent list; verify page count, scrolling, close cleanup, and recent persistence. Record commands/observations; mark GUI checks not automated if applicable.

- [ ] **Step 3: Write the smoke document**

Record what rendered, temp paths/cleanup, recent JSON, and what was not measured.

- [ ] **Step 4: Confirm Electron untouched**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/benchmarks/2026-12-12-tauri-archive-smoke.md
git commit -m "docs: record the Tauri archive smoke test"
```

---

## Self-Review Notes

- **Spec coverage:** listing/limits (Task 1), sessions/lifecycle (2), recent store (3), commands/menu/protocol (4), drag-drop (5), smoke (6). Release/updater/signing/Electron deletion are Plan 7.
- **Type consistency:** `ArchiveFailureReason`, `ArchivePageFailure`, `ArchiveSessionInfo`, `OpenArchiveResponse`, `RecentArchive` mirror `src/shared/types.ts`; `comicUrl` archive refs stay `d`; `onFileDrop` is shared by Electron and Tauri.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** archive internals are referenced to `archivePackage.ts`/`archiveSession.ts`/`recentArchives.ts`; the plan specifies limits, interfaces, and assertions rather than transcribing bodies.
