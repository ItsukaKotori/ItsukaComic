# ItsukaComic Reader Page Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add previous/next volume boundary prompts and logical page hiding (undo, restore, hidden pages removed from page count/progress/bookmarks/cover) to the readers.

**Architecture:** A new `hidden_pages` table (SQLite v7) keyed by stable page ref records hidden pages while `comic_pages` keeps the full sequence. Pure shared helpers map raw↔visible page indices. `LibraryStore` exposes visible values everywhere (snapshot, open, bookmarks, progress, cover) and owns hide/restore/prune/recompute; relink and scan paths maintain hidden refs. Renderer adds a shared boundary prompt plus hide/undo/restore UI in `ReaderView`.

**Tech Stack:** Electron 45, Node 22 `node:sqlite` (`DatabaseSync`), React 18, Tailwind, Vitest (node-only; no renderer test harness)

**Spec:** `docs/superpowers/specs/2026-12-05-reader-page-management-design.md`

## Global Constraints

- No new runtime or dev dependencies.
- SQLite `SCHEMA_VERSION = 7`; v6→v7 only creates `hidden_pages`; best-effort backup `library.sqlite.v6.bak`; no data loss; old v1–v6 migrate to v7.
- `comic_pages` keeps the complete page sequence; hidden pages live only in `hidden_pages(volume_path, page_ref, hidden_at)`.
- Public data (`ComicSummary`, `OpenComicResult`, `getBookmarks`, `getPageState`) exposes visible values; internal `ComicRecord` stays raw.
- Bookmarks and cover keep raw storage; hidden-page bookmarks/cover are filtered or fallen back at read time and return on restore.
- Hidden pages apply only to page-based volumes: `kind === 'images'`, `'pdf'`, or `epubMode === 'images'`. `epubMode` `fixed`/`reflowable` and temporary archives reject hide/restore.
- Boundary prompts never auto-advance; only click or Enter on the prompt switches volume, after flushing progress.
- Chinese UI copy; existing `paper`/`tea`/`ink` visual language.
- TDD for main/shared logic; renderer verified by `npm run typecheck`, `npm run build`, and manual acceptance (no renderer test harness).
- Existing library, archive, and update behavior must not regress; `npm test` must stay green.

## Review Focus

- Hide/restore immediately after turning a page (progress not yet flushed): the call must use the passed `currentVisibleIndex`, not the stale `last_page_index`. Pinned in Task 4.
- Scan or relink changes the page list: stale hidden refs must be pruned and progress/finished recomputed, or the shelf shows wrong counts. Pinned in Task 5.
- Bookmarks and cover on hidden pages: must disappear from UI and return after restore. Pinned in Task 3.
- Boundary prompt at first/last page in scroll, page, double, and epub.js readers: must not auto-advance and must flush progress. Pinned in Task 7 (manual) and Task 6 (IPC adjacency).
- Non-page volumes and temporary archives must not expose hide/restore; requests must be rejected. Pinned in Task 4 and Task 6.
- Hiding the last visible page must be refused with `last-page`. Pinned in Task 4.

---

### Task 1: Shared visibility helpers and API types

**Files:**
- Create: `src/shared/hiddenPages.ts`
- Modify: `src/shared/types.ts`, `src/main/archiveIpc.ts` (add `previousVolume: null` to the archive detail so the new required field typechecks)
- Test: `tests/hiddenPages.test.ts`

**Interfaces:**
- Produces in `src/shared/hiddenPages.ts`:
```ts
export interface HiddenPage {
  pageRef: string
  label: string
  originalIndex: number
  hiddenAt: string
}
export function visiblePageRefs(pages: readonly string[], hiddenRefs: ReadonlySet<string>): string[]
export function visiblePageCount(pages: readonly string[], hiddenRefs: ReadonlySet<string>): number
export function visibleIndexForRaw(pages: readonly string[], hiddenRefs: ReadonlySet<string>, rawIndex: number): number
export function rawIndexForVisible(pages: readonly string[], hiddenRefs: ReadonlySet<string>, visibleIndex: number): number
```
- Produces in `src/shared/types.ts` (import `type { HiddenPage }` from `./hiddenPages`):
```ts
export interface ComicPageState {
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  isFinished: boolean
  bookmarks: Bookmark[]
  hiddenPages: HiddenPage[]
}
export type PageVisibilityResult =
  | { ok: true; state: ComicPageState }
  | { ok: false; reason: 'invalid' | 'not-found' | 'last-page' }
```
- `OpenComicResult` gains `previousVolume: { folderPath: string; title: string } | null`.
- `ComicApi` gains `getHiddenPages`, `hidePages`, `restorePages`, `restoreAllHiddenPages` with the signatures in the spec.

- [ ] **Step 1: Write the failing tests**

`tests/hiddenPages.test.ts` covers: no hidden refs → identity; hide first/middle/last page; `visibleIndexForRaw` on a visible raw page, on a hidden raw page (next visible), on a hidden last page (previous visible); `rawIndexForVisible` clamping; all pages hidden → `visiblePageRefs` empty and both index helpers return `0`; `visiblePageCount`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/hiddenPages.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement the helpers and types**

Rules: `visibleIndexForRaw` counts visible pages before the raw index; when the raw page is hidden it returns the next visible page's index, or the previous visible page's index when none follows; out-of-range raw index clamps into the visible range; zero visible pages returns `0`. `rawIndexForVisible` clamps into `[0, visibleCount - 1]` and returns `0` when nothing is visible.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/hiddenPages.test.ts && npm run typecheck`
Expected: PASS. `src/shared/types.ts` must still typecheck (the new required `previousVolume` field is satisfied by the `archiveIpc.ts` change in this task; Task 6 only wires adjacent volumes for library comics).

- [ ] **Step 5: Commit**

```bash
git add src/shared/hiddenPages.ts src/shared/types.ts src/main/archiveIpc.ts tests/hiddenPages.test.ts
git commit -m "feat: add page visibility helpers and update types"
```

---

### Task 2: Hidden page table, store module, and v7 migration

**Files:**
- Create: `src/main/hiddenPagesStore.ts`
- Modify: `src/main/libraryStore.ts` (schema version, `createSchema`, `initSchema`, new `migrateV7`, new `backupBeforeV7`)
- Test: `tests/hiddenPagesStore.test.ts`, extend `tests/libraryStore.test.ts`

**Interfaces:**
- Consumes: `DatabaseSync` from `node:sqlite`.
- Produces in `src/main/hiddenPagesStore.ts` (all take `db: DatabaseSync`):
```ts
export interface HiddenPageRow { volume_path: string; page_ref: string; hidden_at: string }
export function createHiddenPagesTable(db: DatabaseSync): void
export function selectHiddenRefs(db: DatabaseSync, volumePath: string): Set<string>
export function selectHiddenCounts(db: DatabaseSync): Map<string, number>
export function selectHiddenRows(db: DatabaseSync, volumePath: string): HiddenPageRow[]
export function insertHiddenPage(db: DatabaseSync, volumePath: string, pageRef: string, hiddenAt: string): void
export function deleteHiddenPages(db: DatabaseSync, volumePath: string, pageRefs: readonly string[]): void
export function deleteAllHiddenPages(db: DatabaseSync, volumePath: string): void
export function pruneOrphanHiddenPages(db: DatabaseSync, volumePath: string): number
export function moveHiddenPages(db: DatabaseSync, fromPath: string, toPath: string, rewrite: (ref: string) => string): void
export function mergeHiddenPagesByIndex(db: DatabaseSync, fromPath: string, toPath: string): void
```
- `LibraryStore` migration contract: `SCHEMA_VERSION = 7`; `createSchema` creates `hidden_pages` plus `idx_hidden_pages_page`; `initSchema` handles `version === 6` by calling `migrateV7()`; v7 creates the table only.

- [ ] **Step 1: Write the failing tests**

`tests/hiddenPagesStore.test.ts` covers: table creation is idempotent; insert/select/delete/delete-all; `pruneOrphanHiddenPages` deletes rows whose page ref is not in `comic_pages` for that volume and returns the count; `selectHiddenCounts` aggregates per volume; `moveHiddenPages` rewrites volume path and page refs; `mergeHiddenPagesByIndex` unions old hidden pages into the target by matching page index and dedupes.

`tests/libraryStore.test.ts` adds: opening a v6 database migrates to v7, keeps existing rows, and creates `hidden_pages`; a best-effort `library.sqlite.v6.bak` is produced when the source file exists.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/hiddenPagesStore.test.ts tests/libraryStore.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the store module and migration**

`mergeHiddenPagesByIndex(fromPath, toPath)` reads both volumes' `comic_pages`, maps each hidden ref of `fromPath` to the target page at the same page index, inserts into `toPath` when that target page exists, and ignores rows that already exist. `moveHiddenPages` updates `volume_path` and rewrites each `page_ref` through the passed function; rows whose rewrite collides are dropped.

`initSchema`: when `version === 6`, call `backupBeforeV7()` (best-effort, writes `library.sqlite.v6.bak`) and then `migrateV7()`; when `version` is 1–5, run `migrateV7()` at the end of the existing chain (after `migrateV6`); `version === 0` uses `createSchema()`, which already includes the table. Do not run `backupBeforeV6()` for a v6 database, and do not run `backupBeforeV7()` for versions below 6.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/hiddenPagesStore.test.ts tests/libraryStore.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/hiddenPagesStore.ts src/main/libraryStore.ts tests/hiddenPagesStore.test.ts tests/libraryStore.test.ts
git commit -m "feat: add hidden page table and v7 migration"
```

---

### Task 3: Visible reads in LibraryStore

**Files:**
- Modify: `src/main/libraryStore.ts`
- Test: `tests/libraryVisibility.test.ts`

**Interfaces:**
- Consumes: `hiddenPagesStore` functions, `src/shared/hiddenPages.ts`.
- Produces on `LibraryStore`:
```ts
getHiddenPages(folderPath: string): HiddenPage[]
getPageState(folderPath: string): ComicPageState | null
```
- Behavior changes: `getSnapshot()` returns visible `pageCount`, `lastPageIndex`, `coverPath`; `getBookmarks()` returns visible-mapped bookmarks and drops hidden-page bookmarks; `toggleBookmark()` maps a visible index back to raw; `saveProgress()` maps a visible index back to raw when `locator` is null; `setComicCover()` refuses hidden page refs. `getComic()` stays raw.

- [ ] **Step 1: Write the failing tests**

`tests/libraryVisibility.test.ts` covers, with a volume of 5 pages and page 2 hidden:
- snapshot `pageCount` is 4, `lastPageIndex` maps correctly, cover falls back to the first visible page when the stored cover is hidden, and stays when it is visible;
- `getPageState` returns 4 visible refs, mapped `lastPageIndex`, mapped bookmarks (a bookmark on the hidden page is absent), and one `HiddenPage` entry with `originalIndex` and `label` (basename of the page ref, or `第 N 页` for `pdf:`/`epub:` refs);
- `getHiddenPages` returns the hidden entry;
- `toggleBookmark(folderPath, visibleIndex)` writes the raw index and `getBookmarks` returns it at the visible index;
- `saveProgress(folderPath, visibleIndex, …)` writes the raw index;
- `setComicCover` on a hidden page ref returns false;
- a volume with no hidden pages keeps raw values and adds no extra page query behavior (identity).

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/libraryVisibility.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement visible reads**

Rules: load hidden refs and page refs through small private helpers; use `visiblePageRefs`, `visibleIndexForRaw`, `rawIndexForVisible` for all mapping; only volumes with a non-zero hidden count need page queries in `getSnapshot`; locator bookmarks pass through unchanged; `label` for `pdf:`/`epub:` refs is `第 <originalIndex + 1> 页`; `toggleBookmark` rejects a visible index outside `[0, visiblePageCount - 1]` by returning the current bookmarks without writing.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryVisibility.test.ts tests/libraryStore.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts
git commit -m "feat: expose visible page state in the library store"
```

---

### Task 4: Hide/restore writes and visibility recompute

**Files:**
- Modify: `src/main/libraryStore.ts`
- Test: `tests/libraryVisibility.test.ts`

**Interfaces:**
- Produces on `LibraryStore`:
```ts
hidePages(folderPath: string, pageRefs: string[], currentVisibleIndex: number): PageVisibilityResult
restorePages(folderPath: string, pageRefs: string[], currentVisibleIndex: number): PageVisibilityResult
restoreAllHiddenPages(folderPath: string, currentVisibleIndex: number): PageVisibilityResult
```
- Private helper: `recomputeVisibility(folderPath: string, anchorRawIndex: number | null): void`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/libraryVisibility.test.ts`:
- hiding the current page moves the stored position to the next visible page and recomputes progress/finished; hiding when only one visible page remains returns `{ ok: false, reason: 'last-page' }` and changes nothing;
- hiding an already hidden ref is idempotent; unknown refs return `invalid`; unknown volume returns `not-found`; `epubMode` `fixed`/`reflowable` returns `invalid`;
- `restorePages` and `restoreAllHiddenPages` return the page(s) to the sequence, recompute progress, and hidden bookmarks/cover reappear in reads;
- `currentVisibleIndex` is the anchor: hiding while `last_page_index` is stale uses the passed index.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/libraryVisibility.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement writes and recompute**

Rules: every hide/restore runs in one transaction; validate refs against raw pages; refuse when the visible count would reach 0; anchor = `rawIndexForVisible` of the passed `currentVisibleIndex`, falling back to the stored `last_page_index` when the index is not an integer; after mutation call `recomputeVisibility(folderPath, anchorRaw)` which writes `last_page_index = rawIndexForVisible(...)`, `progress = pageStepProgress(visibleIndex, visibleCount)`, `is_finished = isFinishedAt(visibleIndex, visibleCount, progress)`; never write `cover_path`; return `getPageState`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryVisibility.test.ts tests/libraryStore.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts
git commit -m "feat: add page hiding, restore and visibility recompute"
```

---

### Task 5: Scan and relink visibility maintenance

**Files:**
- Modify: `src/main/libraryStore.ts`
- Test: `tests/libraryVisibility.test.ts`, `tests/libraryStore.test.ts`

**Interfaces:**
- Consumes: `hiddenPagesStore` functions, `recomputeVisibility` from Task 4.
- Produces private helpers: `pruneHiddenPagesForVolume(folderPath: string): void`.
- Maintenance hooks: `applyScan`, `relinkComic`, `relinkSeries` (remap path), `relinkSeriesOntoExisting` (merge/move), volume deletion.

- [ ] **Step 1: Write the failing tests**

Add to `tests/libraryVisibility.test.ts` and `tests/libraryStore.test.ts`:
- `applyScan` that removes a hidden page ref prunes the row and recomputes progress/finished;
- `applyScan` that keeps the page ref keeps the hidden row and visible values;
- `relinkComic` maps hidden pages by page index and prunes what no longer exists;
- `relinkSeries` (no existing target series) remaps hidden refs with the series path;
- `relinkSeriesOntoExisting` unions hidden pages into matched target volumes and moves them for unmatched volumes, then recomputes;
- deleting a volume removes its hidden rows.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/libraryVisibility.test.ts tests/libraryStore.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement maintenance**

`pruneHiddenPagesForVolume` deletes orphan refs for that volume and, when anything was deleted, calls `recomputeVisibility(folderPath, null)`. `applyScan` calls it for every scanned volume that had hidden rows before the page list was replaced. `relinkComic` maps hidden refs by page index into the new page list, then prunes and recomputes. `relinkSeries` remaps `hidden_pages` inside `remapSeriesPathsWithinTransaction` next to bookmarks and covers. `relinkSeriesOntoExisting` calls `mergeHiddenPagesByIndex` for matched volumes before deleting the old row, and `moveHiddenPages` for unmatched volumes; both recompute afterwards. Deleting a volume relies on `ON DELETE CASCADE`, with an explicit delete as a fallback.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryVisibility.test.ts tests/libraryStore.test.ts tests/ipc.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts tests/libraryStore.test.ts
git commit -m "feat: keep hidden pages consistent across scan and relink"
```

---

### Task 6: IPC, preload, and adjacent volumes

**Files:**
- Modify: `src/main/ipc.ts`, `src/preload/index.ts`
- Test: `tests/ipc.test.ts`

**Interfaces:**
- Channels: `comic:hiddenPages`, `comic:hidePages`, `comic:restorePages`, `comic:restoreAllHiddenPages`.
- `comic:open` returns visible `imagePaths`, visible `pageCount`, visible `lastPageIndex`, visible `bookmarks`, plus `previousVolume` and `nextVolume` computed from the series `sort_order` while skipping `isMissing` and `issue` volumes; it returns null when the visible page count is 0. (`archiveIpc` already sets `previousVolume: null` from Task 1.)
- Preload maps the four new methods to the four channels.

- [ ] **Step 1: Write the failing tests**

Extend `tests/ipc.test.ts`:
- `comic:open` includes `previousVolume` and `nextVolume`, skips missing/issue neighbors, and returns visible pages/count/bookmarks when a page is hidden;
- `comic:hiddenPages` returns the hidden list and `[]` for invalid input;
- `comic:hidePages` / `comic:restorePages` / `comic:restoreAllHiddenPages` validate string path, non-empty string array, integer index, and return the store result unchanged; temporary/unknown paths return `not-found` or `invalid` without throwing.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/ipc.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement IPC and preload**

`comic:open` uses `ctx.store.getComic` for series/title data and `ctx.store.getPageState` for visible pages/bookmarks; adjacency uses the snapshot series volumes around the current index. Handlers return `[]` / `{ ok: false, reason: 'invalid' }` for malformed arguments instead of throwing.

- [ ] **Step 4: Run tests, typecheck, build**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/ipc.ts src/preload/index.ts tests/ipc.test.ts
git commit -m "feat: expose page visibility and adjacent volumes over IPC"
```

---

### Task 7: Volume boundary prompt

**Files:**
- Create: `src/renderer/src/components/VolumeBoundaryPrompt.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx`, `src/renderer/src/components/EpubReaderView.tsx`
- Test: manual + `npm run typecheck && npm run build`

**Interfaces:**
- Produces:
```ts
export function VolumeBoundaryPrompt(props: {
  previous: { folderPath: string; title: string } | null
  next: { folderPath: string; title: string } | null
  visible: boolean
  onOpen(folderPath: string): void
  onDismiss(): void
}): JSX.Element | null
```
- Consumes: `detail.previousVolume`, `detail.nextVolume`, `onOpenVolume`, `flushSave`.

- [ ] **Step 1: Implement the shared prompt component**

Bottom-centered card above the bottom chrome, `app-no-drag`, dark translucent with tea accent. Shows `上一卷：<title>` and/or `下一卷：<title>` buttons, a close button, and is hidden when `visible` is false or both neighbors are null. Buttons call `onOpen(folderPath)`; close calls `onDismiss()`.

- [ ] **Step 2: Wire `ReaderView`**

Show the prompt when the reader is at the first page/spread and `previousVolume` exists, or at the last page/spread and `nextVolume` exists; in scroll mode use the first/last visible index from `rangeChanged`/`pageIndex`. Remove the toolbar「下一卷」button. Opening flushes progress first. Do not render for `temporary`.

- [ ] **Step 3: Wire `EpubReaderView`**

Show the prompt at 0% (`location.start.index === 0 && displayed.page === 1`) and at ≥99.5%; remove the toolbar「下一卷」button; flush before opening.

- [ ] **Step 4: Verify**

Run: `npm run typecheck && npm run build`
Then manual: `npm run dev`, open a multi-volume series, confirm first/last page prompts appear in scroll/page/double modes and in an EPUB, that clicking switches volumes, that dismissing hides the card, and that no toolbar next button remains.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/VolumeBoundaryPrompt.tsx src/renderer/src/components/ReaderView.tsx src/renderer/src/components/EpubReaderView.tsx
git commit -m "feat: add volume boundary prompt"
```

---

### Task 8: ReaderView page state refactor

**Files:**
- Modify: `src/renderer/src/components/ReaderView.tsx`
- Test: manual + `npm run typecheck && npm run build`

**Interfaces:**
- Produces local state in `ReaderView`: `pages: string[]` initialised from `detail.imagePaths`, `total = pages.length`, and per-page caches (`aspects`, `pageSizes`, `spreads`) derived from `pages`. Bookmarks and progress stay in state.

- [ ] **Step 1: Move pages into local state**

Replace every `detail.imagePaths` use with `pages`; make `total` derive from `pages`; key aspect/size caches by page ref so hiding a page does not corrupt them; recompute spreads from `pages`; keep scroll/paged behavior identical.

- [ ] **Step 2: Verify no behavior change**

Run: `npm run typecheck && npm run build`
Then manual: scroll/page/double modes, page jump, bookmarks, cover setting, zoom, and progress saving behave as before.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/src/components/ReaderView.tsx
git commit -m "refactor: keep reader pages in local state"
```

---

### Task 9: Hide, undo, and restore UI in ReaderView

**Files:**
- Create: `src/renderer/src/components/HiddenPagesDialog.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx`
- Test: manual + `npm run typecheck && npm run build`

**Interfaces:**
- Consumes: `api.hidePages`, `api.restorePages`, `api.restoreAllHiddenPages`, `api.getHiddenPages`, `ComicPageState`.
- Produces: hide button + `H` shortcut, undo toast, hidden-pages dialog.

- [ ] **Step 1: Implement `HiddenPagesDialog`**

Radix Dialog styled like the existing settings sheet: lists hidden pages (`第 N 页 · <label>`), a `恢复` button per row, and `全部恢复`; closing returns focus to the reader.

- [ ] **Step 2: Wire hiding into `ReaderView`**

Toolbar adds「隐藏此页」(double mode label「隐藏这两页」) and, when hidden pages exist,「隐藏页 N」. `H` triggers hide unless an input/dialog is open. The call passes the current visible index (double mode: spread start). On `{ ok: true }` replace `pages`, bookmarks, progress and hidden list from `state`, and scroll to `state.lastPageIndex`; on `last-page` show `至少保留一页`. After a successful hide show a 6-second toast `已隐藏第 N 页 · 撤销`; undo calls `restorePages` with the same refs and current index. Do not render any of this for `temporary`.

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npm run build`
Then manual: hide in page/scroll/double modes, undo, restore single and all, confirm page count/progress/bookmarks/cover update on the shelf, and that the last visible page cannot be hidden.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/HiddenPagesDialog.tsx src/renderer/src/components/ReaderView.tsx
git commit -m "feat: add page hiding UI to the reader"
```

---

### Task 10: Docs and full gates

**Files:**
- Modify: `README.md`, `CHANGELOG.md`

- [ ] **Step 1: Update docs**

README: add「上一卷 / 下一卷」boundary prompt and「隐藏页」to 功能/阅读, add `H` to 快捷键, mention `hidden_pages` in 数据, remove「阅读器的「上一卷」跳转与逻辑隐藏页属于后续版本」from 已知限制, and move「阅读器页面管理」out of Roadmap. CHANGELOG: add an `## [Unreleased]` section describing boundary prompts, page hiding, undo/restore, and the v7 migration. No version bump or release notes in this task.

- [ ] **Step 2: Run full gates**

Run: `npm test && npm run typecheck && npm run build && CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist`
Expected: all pass; `dist/mac-arm64/ItsukaComic.app` exists.

- [ ] **Step 3: Commit**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: document reader page management"
```

---

### Task 11: Final verification and manual acceptance

**Files:** none (verification only)

- [ ] **Step 1: Automated gates**

Run: `npm test && npm run typecheck && npm run build`
Expected: all pass.

- [ ] **Step 2: Manual acceptance**

- Volume boundary prompt in scroll/page/double modes and in an EPUB; click switches, dismiss hides, no toolbar next button, no auto-advance.
- Hide current page / double spread; page disappears; reader lands on the next visible page; shelf page count and progress update.
- Undo within 6 seconds; restore single and all from the hidden-pages dialog.
- Bookmarks and cover on hidden pages disappear and return after restore.
- Last visible page cannot be hidden.
- Hide/restore with an unflushed page position uses the current page.
- Scan after renaming a hidden page prunes it and recomputes progress; same-disk move and cross-disk relink keep hidden state.
- Temporary CBZ/ZIP and `epubMode=fixed/reflowable` show no hide/adjacent-volume UI.
- `update-state.json`, update checker, and library filters still behave as before.

- [ ] **Step 3: Report**

Write the execution report path chosen by the controller with commands, observations, and limitations.
