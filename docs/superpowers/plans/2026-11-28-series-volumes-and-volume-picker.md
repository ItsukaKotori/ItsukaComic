# 系列/卷书架与卷选择弹框 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 ItsukaComic 从“一本漫画 = 一个文件夹”升级为“系列 = 文件夹，系列下每卷 = 子文件夹”，并实现系列书架、快速续读、卷选择 coverflow 弹框，同时移除压缩包直读。

**Architecture:** 保留现有 `comics` 表作为卷，新增 `series` 表和 `comics.series_path`；扫描时写入卷的系列归属，渲染层按系列聚合。书架显示系列卡；弹框用 Radix Dialog + pointer-driven CSS 3D coverflow。阅读进度仍按卷保存。

**Tech Stack:** Electron 45、React 18、TypeScript、electron-vite、Tailwind CSS v4、Radix UI Dialog、react-virtuoso、node:sqlite、Vitest。

**Spec:** `docs/superpowers/specs/2026-11-28-series-volumes-and-volume-picker-design.md`

## Global Constraints

- 不直接读取压缩包；只读解压后的图片文件夹（webp/jpg/jpeg/png/gif）。
- 系列显示名 = `customTitle ?? 文件夹名`；卷显示名 = `customTitle ?? “第 N 卷”`（N 为自然排序位置）。
- 系列进度、在读/读完、搜索、排序都以系列为单位；进度仍按卷保存。
- 现有 4 本迁移为一个系列（共同父目录 `漫画`，标题默认“漫画”，可编辑），卷按文件夹名自然排序。
- 弹框：从系列卡触发；Esc/背景/关闭按钮可关闭；焦点返回触发按钮；拖动换卷、松手吸附；键盘 ←/→/Enter 可用。
- 删除压缩包后，`comic://` 只服务 `comic_pages` 里的文件路径。
- 全部任务结束必须通过 `npm test`、`npm run typecheck`、`npm run build`。

## Review Focus

- 迁移后现有 4 本的进度/封面/读完状态不丢，且不会拆成 4 个系列或产生重复卷。
- 监控根本身直接含图片时（单卷系列）与“根下多个卷”时，系列归属都正确。
- 部分卷丢失的系列仍可打开其他卷；全部丢失的系列不能打开；清理后空系列不残留。
- 卷被重定位到系列目录外时，已重定位的卷不会在下次扫描被误标丢失。
- 弹框拖动后主按钮文案、选中卷计数、打开目标卷三者一致；快速关闭/重开不串状态。

---

### Task 1: Shared types, series view model, coverflow math

**Files:**
- Modify: `src/shared/types.ts`
- Create: `src/shared/seriesView.ts`
- Create: `src/shared/coverflow.ts`
- Modify: `src/shared/comicMeta.ts` (add series/volume display helpers; keep existing exports)
- Test: `tests/seriesView.test.ts`
- Test: `tests/coverflow.test.ts`

**Interfaces:**
- Produces:
  - `ComicSummary` gains `seriesPath: string`.
  - `SeriesMeta { seriesPath: string; title: string; customTitle?: string | null; author?: string }`
  - `SeriesSummary extends SeriesMeta { volumes: ComicSummary[] }`
  - `LibrarySnapshot { watchedFolders: string[]; comics: ComicSummary[]; series: SeriesSummary[] }`
  - `OpenComicResult` gains `seriesPath: string`, `seriesTitle: string`, `volumeTitle: string`.
  - `SeriesMetadata { customTitle: string | null; author: string }`
  - `ComicApi.updateSeries(seriesPath, metadata): Promise<void>`.
  - `seriesDisplayTitle(series): string`, `seriesDisplayAuthor(series): string`, `volumeDisplayTitle(volume, index): string`.
  - `seriesReadCount(series): number`, `seriesIsFinished(series): boolean`, `seriesIsReading(series): boolean`, `seriesIsMissing(series): boolean`, `seriesLastReadAt(series): string | null`, `seriesAddedAt(series): string`.
  - `continueTarget(series): { volume: ComicSummary; index: number } | null`.
  - `getSeriesCounts(series): { total; reading; finished }`, `getCurrentSeries(series): SeriesSummary | null`, `getShelfView(series, opts): { current, target, bandVisible, visible, visibleCount }`, `getVisibleSeries(series, opts)`, `countSeriesByFolder(series, folders)`, `formatRelative`.
  - `nearestVolumeIndex(position, count): number`, `clampVolumePosition(position, count): number`, `coverflowTransform(index, position): { y; z; rotate; scale; opacity; zIndex }`.

- [ ] **Step 1: Write failing seriesView tests**

Create fixtures where one series has vol1 finished, vol2 in progress, vol3 unread; a finished series; a missing series; an unread series. Assert:
- counts `{ total: 4, reading: 2, finished: 1 }` (missing excluded from reading/finished).
- current series = most recently read reading series.
- `continueTarget` returns vol2 for the progress series, vol1 for unread, vol1 for finished.
- search matches custom series title/author and volume folder title.
- sort by lastRead/addedAt/title uses series-level derived timestamps.
- `getShelfView` hides band for `finished` filter and when query misses current.
- `countSeriesByFolder` counts nested series by path.

Run: `npm test -- tests/seriesView.test.ts` → FAIL (module missing).

- [ ] **Step 2: Implement `src/shared/seriesView.ts`**

Use `SeriesSummary`/`ComicSummary`; use `naturalCompare` from `@shared/naturalSort` for volume order (sort copies, never mutate input). Implement the functions above. Derived timestamps: lastRead = max `lastReadAt`, addedAt = min `addedAt`. Finished = volumes non-empty and every volume `isFinished`; reading = not finished and at least one volume has `lastReadAt !== null || progress > 0 || isFinished`; missing = every volume missing. Continue target order: most recent in-progress volume; else first unfinished after last finished; else first volume; skip missing. Search includes `seriesDisplayTitle`, raw series title, author, and each volume `customTitle ?? title`.

- [ ] **Step 3: Write failing coverflow math tests**

Assert `nearestVolumeIndex(1.49, 4) === 1`, `nearestVolumeIndex(1.5, 4) === 2`, clamps at ends; `clampVolumePosition(-1, 4) === 0`, `clampVolumePosition(5, 4) === 3`; `coverflowTransform(2, 2)` has scale 1.16, rotate 0, z 0, opacity 1, zIndex 100; side items have smaller scale/opacity and non-zero rotation; far items clamp.

Run: `npm test -- tests/coverflow.test.ts` → FAIL.

- [ ] **Step 4: Implement `src/shared/coverflow.ts`**

Use the values already validated in the mockup: `FLOW_STEP = 136`, `FLOW_ITEM_WIDTH = 132`, center scale 1.16, per-step scale -.28 with min .58, rotate `delta * -24` clamped ±32, z `-min(150, abs*55)`, y `min(28, abs*12)`, opacity `max(.3, 1 - abs*.28)`, zIndex `100 - round(abs*10)`.

- [ ] **Step 5: Add display helpers and update types**

In `src/shared/comicMeta.ts` add:
```ts
export function seriesDisplayTitle(s: Pick<SeriesMeta, 'title' | 'customTitle'>): string
export function seriesDisplayAuthor(s: Pick<SeriesMeta, 'author'>): string
export function volumeDisplayTitle(v: Pick<ComicSummary, 'customTitle'>, index: number): string
```
`volumeDisplayTitle` returns trimmed custom title or `第 ${index + 1} 卷`.
Update `types.ts` per Interfaces. Keep old `ComicMetadata` export for the volume metadata tests; add `SeriesMetadata`.

- [ ] **Step 6: Run tests + typecheck**

Run: `npm test -- tests/seriesView.test.ts tests/coverflow.test.ts tests/comicMeta.test.ts`
Expected: PASS (comicMeta test may need series helper additions; keep old assertions).
Run: `npm run typecheck` — expect errors in callers that now miss `seriesPath`/`series`; those are fixed in later tasks. Do not commit until the repo typechecks? Commit Task 1 with test files and types; callers will be fixed in Task 2/3 before the full suite is run.

- [ ] **Step 7: Commit**

```bash
git add src/shared/types.ts src/shared/seriesView.ts src/shared/coverflow.ts src/shared/comicMeta.ts tests/seriesView.test.ts tests/coverflow.test.ts tests/comicMeta.test.ts
git commit -m "feat: add series view model and coverflow math"
```

---

### Task 2: Scanner — volumes only, series path

**Files:**
- Modify: `src/main/scannerService.ts`
- Modify: `tests/scannerService.test.ts`
- Modify: `tests/helpers/fixtures.ts`
- Delete: `tests/archive.test.ts`
- Modify: `tests/comicProtocol.test.ts`, `tests/comicRequest.test.ts` (remove archive cases)

**Interfaces:**
- Produces:
  - `ScannedComic { folderPath: string; seriesPath: string; title: string; imagePaths: string[] }`.
  - `scanWatchedRoot(root): Promise<ScannedComic[]>`
  - `rescanDirs(dirs, watchedRoots): Promise<ScannedComic[]>`
  - `scanComicFolder(dir): ScannedComic | null` (seriesPath = dir)
- Removes: `scanArchive`, archive imports, `listArchiveEntries`, `archiveComic`, `isHiddenArchiveEntry`, `ARCHIVE` deps.

- [ ] **Step 1: Write failing scanner tests**

Replace archive tests with:
- Root directly contains images → one volume, `folderPath === root`, `seriesPath === root`.
- Root has `SeriesA/Vol1`, `SeriesA/Vol2` → two volumes with `seriesPath === SeriesA`.
- Root has `SeriesA/Vol1` and `SeriesB/Vol1` → series paths SeriesA/SeriesB.
- `rescanDirs([join(seriesA, 'Vol1', '1.webp')], [root])` returns the volume with seriesPath SeriesA; root outside ancestors not scanned.
- `scanComicFolder(vol)` sets seriesPath = vol.
- Natural order and hidden/symlink tests stay.
- Remove every `makeArchive`/`parseArchivePagePath` use.

Run: `npm test -- tests/scannerService.test.ts` → FAIL.

- [ ] **Step 2: Implement scanner changes**

`comicForDir(dir, images, watchedRoots)` returns `seriesPath = watchedRoots.some(r => resolve(r) === resolve(dir)) ? dir : dirname(dir)`. `scanWatchedRoot` passes `[root]`; `rescanDirs` passes the normalized watched roots; `scanComicFolder` passes `[dir]`. Remove archive scanning and `yauzl`.

- [ ] **Step 3: Remove archive fixtures/tests and deps**

Delete `tests/archive.test.ts`, remove `makeArchive` from `tests/helpers/fixtures.ts` and `yazl` import; remove archive cases from `tests/comicProtocol.test.ts` / `tests/comicRequest.test.ts` (keep file-path cases). Remove `yauzl`, `@types/yauzl`, `yazl`, `@types/yazl` from `package.json`; run `npm install` to update lockfile.

- [ ] **Step 4: Run scanner/protocol tests**

Run: `npm test -- tests/scannerService.test.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/scannerService.ts tests/scannerService.test.ts tests/helpers/fixtures.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts package.json package-lock.json
git rm tests/archive.test.ts
git commit -m "refactor: scan volumes only and record series path"
```

---

### Task 3: Store — series table, migration, snapshot, CRUD

**Files:**
- Modify: `src/main/libraryStore.ts`
- Modify: `tests/libraryStore.test.ts`
- Test: `tests/libraryStore.test.ts` (new migration/grouping cases)

**Interfaces:**
- Produces:
  - `LibraryStore.getSnapshot(): LibrarySnapshot` with `comics` and `series`.
  - `applyScan(partial: ScannedComic[], affectedDirectories: string[]): void` upserts series rows.
  - `updateSeries(seriesPath: string, metadata: SeriesMetadata): void`.
  - `removeComic(volumePath)` / `removeMissingComics()` clean empty series.
  - Schema `user_version = 2`: `series` table + `comics.series_path`.
- Migration:
  - group existing comics by `dirname(folderPath)`; groups ≥2 → series = parent, watched folders replace volume folders with parent; group of 1 → series = comic folder, old custom title/author move to series.
  - Legacy JSON import runs the same grouping.

- [ ] **Step 1: Write failing store tests**

Add:
- Fresh `getSnapshot()` equals `{ watchedFolders: [], comics: [], series: [] }`.
- Apply scan for `seriesA/vol1`, `seriesA/vol2` → one series with title `seriesA`, two volumes sorted naturally; volume `seriesPath` correct.
- Rescan preserves custom series title/author.
- Migration v1: build a v1 DB via a store? Create a v1 DB by executing the old schema or use a helper that inserts `comics` rows and sets `user_version=1`; then open v2 and assert one series grouping, watched folders replaced, progress preserved.
- Single existing comic → single-volume series; custom title/author move to series.
- `updateSeries` trims/clears like `updateComic`.
- `removeComic` last volume removes the series row; `removeMissingComics` same.
- Existing progress/cover/relink tests adapt to `seriesPath` and snapshot shape.

Run: `npm test -- tests/libraryStore.test.ts` → FAIL.

- [ ] **Step 2: Implement schema v2 and migration**

`SCHEMA_VERSION = 2`; `initSchema`:
- If version 0: create `watched_folders`, `comics` with `series_path`, `comic_pages`, `series`, indexes; import legacy; run `groupLegacyComics()` if any comics; set version 2.
- If version 1: `BEGIN IMMEDIATE`; `ALTER TABLE comics ADD COLUMN series_path TEXT NOT NULL DEFAULT ''`; create `series`; create index; run `groupExistingComics()`; set version 2.
- `groupExistingComics()`: read all comics; group by dirname; for group size ≥2 use parent, else comic folder; update each `series_path`; insert series rows (title = basename(seriesPath), custom_title/author from the volume only for singleton); replace watched folders for grouped parents (remove volume paths, add parent); commit. Preserve progress.
- `importLegacy` inserts v2 columns? Insert `series_path` default '' then grouping.
- `getSnapshot` queries `series` and comics, groups in JS using `naturalCompare` on volume title/path; return both. Sort volumes natural.
- `applyScan`: upsert series before comics; `INSERT INTO series(series_path,title) VALUES (?,?) ON CONFLICT(series_path) DO UPDATE SET title=excluded.title` (preserve custom/author); upsert comics including `series_path`; mark missing; then `deleteEmptySeries()`.
- `updateSeries`, cleanup methods; `relinkComic` keeps `series_path` (do not update it from scanned).
- `removeWatchedFolder`: delete comics under removed path unless covered; cleanup series.
- `getComic` includes `seriesPath`; add `getSeries(seriesPath): SeriesMeta | null` if needed.
- `hasImage` reads `comic_pages` unchanged.

- [ ] **Step 3: Run store tests**

Run: `npm test -- tests/libraryStore.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryStore.test.ts
git commit -m "feat: persist series and migrate flat comics"
```

---

### Task 4: IPC, preload, protocol, main wiring

**Files:**
- Modify: `src/main/ipc.ts`
- Modify: `src/main/index.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/comicProtocol.ts`
- Modify: `src/main/comicRequest.ts` (remove archive parse)
- Delete: `src/main/archiveReader.ts`, `src/shared/archive.ts`
- Modify: `tests/ipc.test.ts`

**Interfaces:**
- `comic:open` returns `OpenComicResult` with `seriesPath`, `seriesTitle`, `volumeTitle`.
- New `series:update` IPC, exposed as `api.updateSeries`.
- `comic:relink` always directory picker (`openDirectory`), no archive branch.
- `comic:setCover`, `progress:save`, `comic:remove`, `comic:removeMissing` unchanged channel names, volume path semantics.
- `library:get` returns snapshot with `series`.

- [ ] **Step 1: Update IPC tests**

Add assertions for `series:update`, `openComic` returns series info, relink only `openDirectory`, no archive filters. Remove archive relink test.
Run: `npm test -- tests/ipc.test.ts` → FAIL.

- [ ] **Step 2: Implement IPC/preload/protocol**

- `ipc.ts`: remove archive imports/branch; `comic:open` gets `ComicRecord` + series meta from snapshot/store, returns `seriesTitle`/`volumeTitle` (volume display title by index in series); add `series:update` with validation; relink uses `scanComicFolder`.
- `preload.ts`: add `updateSeries`.
- `comicProtocol.ts`: file path only; `isAllowed` checks `store.hasImage`.
- `comicRequest.ts`: parse only `comic://f/<encoded file path>`; remove archive branches.
- `index.ts`: `refreshAll` scans roots, `applyScan` upserts series; watcher rescan unchanged (root-level is acceptable); remove archive references.
- Delete `archiveReader.ts` and `shared/archive.ts`; search all imports.

- [ ] **Step 3: Run IPC/protocol/watcher tests**

Run: `npm test -- tests/ipc.test.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts tests/watcherPipeline.test.ts`
Expected: PASS. Update watcher pipeline to series expectations (delete one volume marks it missing, sibling volume not missing; no archive test).

- [ ] **Step 4: Commit**

```bash
git add src/main/ipc.ts src/main/index.ts src/preload/index.ts src/main/comicProtocol.ts src/main/comicRequest.ts tests/ipc.test.ts tests/watcherPipeline.test.ts
git rm src/main/archiveReader.ts src/shared/archive.ts
git commit -m "refactor: wire series API and remove archive reading"
```

---

### Task 5: Series shelf — LibraryView, SeriesCard

**Files:**
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Create: `src/renderer/src/components/SeriesCard.tsx`
- Delete/replace: `src/renderer/src/components/ComicCard.tsx` (keep only if reused; remove archive branch)
- Modify: `src/renderer/src/App.tsx` (props/types; full wiring in Task 7)
- Modify: `src/renderer/src/api.ts` (types only)
- Modify: `src/renderer/src/components/MetadataDialog.tsx` (series metadata; full wiring in Task 7)

**Interfaces:**
- `LibraryView` props: `series: SeriesSummary[]`, `loading`, `settingsOpen`, `onSettings`, `onOpenVolume(volumePath)`, `onEditSeries(series)`, `onOpenVolumes(series, anchorEl)`, `onRelinkVolume(volumePath)`, `onRemoveVolume(volumePath)`.
- `SeriesCard` props: `series`, `onOpenVolume`, `onEdit`, `onOpenVolumes`, `onRelinkVolume`, `onRemoveVolume`.
- Card stack: up to 3 volume covers; front = first available; cover image via `comicUrl`; placeholder on error.

- [ ] **Step 1: Build the card from the approved mockup**

Implement `SeriesCard` with:
- `getShelfView`-provided `target`/`continueLabel`; meta `N 卷 · 已读 X 卷 · 第 N 卷 P%`; segmented bar (`series.volumes` order).
- Cover stack (3) with existing paper/tea classes and a missing badge.
- Primary button opens target volume; disabled if no target.
- Secondary “全部 N 卷” calls `onOpenVolumes(series, event.currentTarget)`.
- Edit pencil calls `onEdit`.
- Missing actions: if any missing volume, a small “有卷丢失” badge; the modal handles per-volume relink/remove. Do not block the card unless all missing.

- [ ] **Step 2: Rewrite LibraryView to series**

Use `getSeriesView` (seriesView) for counts/current/visible. Header title/meta: `N 个系列 · M 卷 · K 个在读`; section count `N 个系列`. Continue band shows series + target volume. Search placeholder “搜索系列或作者”. Sort labels unchanged. Render `SeriesCard`. Keep keyboard ⌘F, refresh, settings, empty state; update copy “每个系列文件夹下放卷文件夹”.

- [ ] **Step 3: Typecheck UI (expected API gaps fixed in Task 7)**

Run: `npm run typecheck` — fix local prop/type errors; remaining App/Reader/Settings errors are handled next.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/LibraryView.tsx src/renderer/src/components/SeriesCard.tsx src/renderer/src/components/ComicCard.tsx src/renderer/src/App.tsx src/renderer/src/api.ts src/renderer/src/components/MetadataDialog.tsx
git commit -m "feat: series-first shelf"
```

---

### Task 6: Coverflow component + SeriesVolumesDialog

**Files:**
- Create: `src/renderer/src/components/Coverflow.tsx`
- Create: `src/renderer/src/components/SeriesVolumesDialog.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx` (open dialog)
- Modify: `src/renderer/src/styles.css` (coverflow/modal keyframes and 3D helpers)
- Test: `tests/coverflow.test.ts` (already from Task 1) + manual

**Interfaces:**
- `Coverflow` props:
```ts
{
  volumes: ComicSummary[]
  initialIndex: number
  onOpen(index: number): void
  onSelect?(index: number): void
}
```
- Renders a focusable `role="listbox"` viewport, draggable track, 3D covers, arrows; uses `nearestVolumeIndex`, `clampVolumePosition`, `coverflowTransform`.
- `SeriesVolumesDialog` props:
```ts
{
  series: SeriesSummary
  open: boolean
  anchorEl: HTMLElement | null
  onClose(): void
  onOpenVolume(volumePath: string): void
  onRelinkVolume(volumePath: string): void
  onRemoveVolume(volumePath: string): void
}
```
- Radix Dialog; title/meta/segmented bar; coverflow; footer selected title/status/count and primary action; missing volume actions.

- [ ] **Step 1: Implement Coverflow**

Use `useRef`/`useState`; `FLOW_STEP=136`, `FLOW_ITEM_WIDTH=132`; pointerdown/move/up with `setPointerCapture`; `pointermove` updates float position; `pointerup` snaps via `animateFlow` (requestAnimationFrame, cubic ease); click on active item calls `onOpen`; click other item animates to it; arrows and ArrowLeft/Right/Enter; `touch-action: pan-y`; focus the viewport on open. Cover `<img src={comicUrl(volume.coverPath)}>`; missing/error placeholder; overlay “已丢失”. Use `coverflowTransform` inline styles and Tailwind classes.

- [ ] **Step 2: Implement SeriesVolumesDialog**

Radix Dialog (`Dialog.Root open onOpenChange`; Portal/Overlay/Content). Overlay `bg-ink/50 backdrop-blur-[2.5px]`; content paper-2, width 760, 8px radius, shadow, `data-[state=open]:animate-modal-in`. Compute transform-origin from `anchorEl` (series card cover rect) and content rect; set via inline style before paint (`useLayoutEffect`). Header: `系列 · N 卷`, title, meta `已读 X / N 卷 · 第 Y 卷 Z%`, segmented bar, close X. Footer: selected volume label/status/count; primary button label adapts (`接着看/开始阅读/重读` for initial current volume, `打开第 N 卷` otherwise); missing volume primary disabled and show relink/remove links. On open: close then `onOpenVolume` (via parent) and focus return handled by Radix. Esc/backdrop via Radix.

- [ ] **Step 3: Wire LibraryView**

Open dialog state `{ series, anchorEl } | null`; dialog rendered once; `onOpenVolume` closes and calls `LibraryView` `onOpenVolume`; `onRelinkVolume`/`onRemoveVolume` callbacks from props. The modal initial index = continue target index (or last read volume / 0).

- [ ] **Step 4: CSS**

Add `@keyframes modal-in` (opacity 0 + scale .93 + translateY 10px → 1/0), `coverflow` perspective/fade classes, `.flow-item` transform styles if not inline. Respect reduced motion.

- [ ] **Step 5: Typecheck/build**

Run: `npm run typecheck`; `npm run build`; fix errors.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/src/components/Coverflow.tsx src/renderer/src/components/SeriesVolumesDialog.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/styles.css tests/coverflow.test.ts
git commit -m "feat: volume picker coverflow dialog"
```

---

### Task 7: App, Reader, Settings, metadata integration

**Files:**
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx`
- Modify: `src/renderer/src/components/SettingsView.tsx`
- Modify: `src/renderer/src/components/MetadataDialog.tsx`
- Modify: `src/renderer/src/components/ConfirmDialog.tsx` (copy only)
- Modify: `src/renderer/src/env.d.ts` if needed
- Modify: `src/shared/comicMeta.ts` imports

**Interfaces:**
- App state `editingSeries: SeriesSummary | null`, `removingVolume: ComicSummary | null`; `editSeries` uses `api.updateSeries`; remove/relink volume dialogs use volume path.
- Reader accepts `OpenComicResult` with `seriesTitle`/`volumeTitle`; header shows `seriesTitle · volumeTitle`; save progress uses `detail.folderPath` (volume path).
- Settings counts series; copy explains series/volumes; missing count counts volumes (or series? use volumes; label “卷”).
- Metadata dialog edits series `customTitle`/`author`, placeholder series title, copy “系列名会替换文件夹名显示；作者会参与搜索”.

- [ ] **Step 1: Update App wiring**

Pass series to LibraryView; `onOpenVolume` calls `api.openComic(volumePath)`; `onEditSeries`; `onOpenVolumes` handled in LibraryView; remove archive copy; ConfirmDialog text for missing volume “卷文件夹”；`api.removeComic(volumePath)`.

- [ ] **Step 2: Reader header**

Find the chrome title (search `detail.title` in ReaderView) and render `detail.seriesTitle` + `detail.volumeTitle`; keep the rest. `setCover` still uses `detail.folderPath`.

- [ ] **Step 3: Settings + Metadata**

Update counts to `countSeriesByFolder(snapshot.series, folders)`; missing count from `snapshot.comics`; copy. MetadataDialog prop `series: SeriesSummary`; `api.updateSeries(series.seriesPath, ...)`; title/comic references to series.

- [ ] **Step 4: Remove archive references**

`grep -R "archive\\|isArchivePath\\|yauzl\\|cbz\\|zip" src tests` — remove/replace. App/ComicCard/Reader no archive branches.

- [ ] **Step 5: Run typecheck + tests**

Run: `npm run typecheck`; `npm test`; fix remaining type/test failures.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/src/App.tsx src/renderer/src/components/ReaderView.tsx src/renderer/src/components/SettingsView.tsx src/renderer/src/components/MetadataDialog.tsx src/renderer/src/components/ConfirmDialog.tsx src/renderer/src/env.d.ts
git commit -m "feat: series metadata, reader and settings integration"
```

---

### Task 8: Cleanup, docs, full verification

**Files:**
- Modify: `README.md` (features, structure, no archives, series/volume usage)
- Modify: `package.json` (scripts unchanged; deps clean)
- Delete remaining archive files/tests
- Modify: `tests/*` for series naming where still old
- Modify: `src/renderer/src/components/ComicCard.tsx` (delete if unused)
- Modify: `src/shared/libraryView.ts` (delete if unused or keep only formatRelative; prefer migrate to seriesView)

- [ ] **Step 1: Search for stale concepts**

`grep -R "ComicSummary\|comicDisplay\|getComicCounts\|getVisibleComics\|countComicsByFolder\|archive\|cbz\|zip" src tests README.md` — rename/remove; no unused archive imports.

- [ ] **Step 2: Full test/typecheck/build**

Run: `npm test` → all pass.
Run: `npm run typecheck` → pass.
Run: `npm run build` → pass.
Run: `npm run dist` only if the user wants a packaged app; not required for the plan.

- [ ] **Step 3: Manual fixture check**

Create a temp root with `系列A/第1卷/*.webp`, `系列A/第2卷/*.webp`, `系列B/*.webp`; run `ITSUKA_FIXTURE_ROOT=<temp> npm run dev`; verify:
- Series cards; continue; modal drag/side click/arrows/keyboard; open volume; Esc/backdrop close; metadata; missing volume by deleting a folder and refreshing.
- Existing real library migration: back up `library.sqlite` first; launch once; verify 4 volumes under one series “漫画”, progress preserved.

- [ ] **Step 4: Commit**

```bash
git add README.md src tests package.json package-lock.json
git commit -m "docs: update series library docs and verify"
```

---

## Self-Review

- Spec coverage: series model (Tasks 2–3), migration (Task 3), shelf (Task 5), modal (Task 6), reader/settings (Task 7), archive removal (Tasks 2/4/7/8), tests (Tasks 1–4, 8).
- Type consistency: `seriesPath` on `ComicSummary`; `LibrarySnapshot.series`; `SeriesSummary.volumes`; `updateSeries`; `OpenComicResult` additions; `ScannedComic.seriesPath`; `Coverflow` props.
- Review Focus tests: migration grouping (Task 3), single-volume vs multi-volume (Task 2), partial/total missing (Tasks 1/3), relink outside series (Task 3), modal selection/action consistency (Task 6 manual + coverflow math Task 1).
- Proportion: plan is long because the refactor touches backend, migration, and UI; implementation steps are grouped by testable deliverable rather than transcribed code.
