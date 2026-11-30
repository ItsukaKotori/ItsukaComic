# ItsukaComic v0.3 A — Library Metadata & Filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add stable series metadata (tags/year/status/author), automatic extraction with manual override, a collapsible filter sidebar, and 5,000-series search/filter performance — without changing the reader or adding B-phase page hiding.

**Architecture:** SQLite v6 adds stable series identity (`series_id` + `folder_id`), metadata/tag tables, and path-remap logic. The scanner extracts per-volume metadata; the store aggregates it into series-level auto values while preserving manual values. The renderer uses a pure shared filter engine and a collapsible sidebar. The series grid is virtualized above 200 visible series.

**Tech Stack:** Electron 45, TypeScript, React 18, node:sqlite, fast-xml-parser, pdfjs-dist, vitest, react-virtuoso

**Spec:** `docs/superpowers/specs/2026-11-29-library-metadata-filters-design.md`

## Global Constraints

- `SCHEMA_VERSION = 6`; v5→v6 migration must back up `library.sqlite.v5.bak` best-effort.
- Existing `series.author` is treated as manual; migration never overwrites it.
- Tags: trimmed, whitespace-collapsed, case-insensitive dedupe; 32 chars max each; 30 per volume; 1900–2100 years.
- Tags filter is AND; filter groups are AND; options inside year/reading/format/author/status are OR.
- Auto values are the default; manual values win; tags use `tags_manual` (empty manual tags means no tags).
- Stable identity: `series_id` UUID + `folder_id` `dev:ino`; same-disk rename/move auto-remaps paths; cross-disk uses manual `series:relink`; no hidden ID files.
- Missing volumes keep stored auto metadata and format; all-missing series are excluded from reading-state filters; finished requires all volumes present and finished.
- The continue-reading card only shows when its series matches the full filter state.
- No new runtime dependencies; reuse `fast-xml-parser`, `pdfjs-dist`, `react-virtuoso`.
- No changes to reader page sequence, hidden pages, previous/next-volume controls, or CBZ temp viewing.
- User-facing copy is Chinese; preserve existing `paper`/`tea`/`ink` visual language.
- Target: 5,000 series / 20,000 volumes; pure filtering < 50ms; virtualize above 200 visible series.

## Review Focus

- Rename/move a series folder: metadata, progress, bookmarks, cover, page refs, and custom order survive; no duplicate series; PDF/EPUB refs rewrite correctly.
- Auto extraction never overwrites manual values; clearing year/author falls back to auto; tag auto/manual toggle is predictable; existing authors are not lost.
- Filter combinations: tag AND, group AND, option OR; unknown year/author/status and untagged series behave exactly as specified; all-missing series do not appear in reading filters.
- 5,000-series filtering and scrolling stay responsive; virtualization does not break the continue card, empty state, or keyboard focus.
- Migration is safe: v5 backup, old data preserved, `series_id` unique, zero-volume/lost series retained but not shown.

---

### Task 1: Schema v6, migration, and backup

**Files:**
- Modify: `src/main/libraryStore.ts`
- Test: `tests/libraryStore.test.ts`

**Interfaces:**
- Produces: `SCHEMA_VERSION = 6`
- Produces schema: `series.series_id`, `folder_id`, `last_seen_at`, `year`, `year_auto`, `status`, `author_auto`, `tags_manual`
- Produces schema: `comics.year_auto`, `author_auto`
- Produces tables: `tags`, `series_tags`, `comic_tags`
- Produces: migration backup `library.sqlite.v5.bak`

- [ ] **Step 1: Write the failing schema/migration tests**

Add tests for:
- New DB has `PRAGMA user_version = 6` and all new columns/tables.
- A v5-shaped DB (create with the existing v5 schema, set `PRAGMA user_version=5`) migrates; `series.author` and progress survive; `series_id` is a unique UUID; `folder_id` is null; backup file exists.
- Existing empty DB migration does not throw.

Use `DatabaseSync` directly to create the v5 fixture; close it before opening `LibraryStore`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/libraryStore.test.ts`
Expected: FAIL on missing columns/tables/backup.

- [ ] **Step 3: Implement schema v6 and migration**

- `createSchema()` includes all v6 columns/tables from the spec.
- `initSchema()` adds a `version === 5` branch calling `migrateV6()`; for v1–v4, run the existing `migrateV5()` followed by `migrateV6()`.
- `migrateV6()`:
  - Best-effort backup before mutation. Use `copyFileSync(dbPath, `${dbPath}.v5.bak`)`; if the DB uses WAL, run `PRAGMA wal_checkpoint(FULL)` first; ignore backup errors after logging.
  - Add columns with `ALTER TABLE`.
  - Create `tags`, `series_tags`, `comic_tags` and indexes.
  - Generate `series_id = randomUUID()` for every existing series; set `last_seen_at` to now.
  - Create unique/indexes after backfill.
- `createSchema()` for a brand-new DB must include the same tables/columns and no migration.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryStore.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryStore.test.ts
git commit -m "feat: add library schema v6"
```

---

### Task 2: Series identity and path remap

**Files:**
- Create: `src/main/seriesIdentity.ts`
- Modify: `src/main/libraryStore.ts`
- Test: `tests/seriesIdentity.test.ts`
- Test: `tests/libraryStore.test.ts`

**Interfaces:**
- Produces: `folderIdFor(path: string): string | null`
- Produces: `rewritePageRef(ref: string, oldSeriesPath: string, newSeriesPath: string): string`
- Produces: `relativeVolumePath(seriesPath: string, volumePath: string): string`
- `LibraryStore.applyScan` reconciles identities before applying scans.
- `LibraryStore` no longer deletes zero-volume series rows; snapshot omits series with zero volumes.

- [ ] **Step 1: Write the failing identity/remap tests**

`tests/seriesIdentity.test.ts`:
```ts
expect(folderIdFor(root)).toMatch(/^\d+:\d+$/)
expect(rewritePageRef('/old/A/1.webp', '/old/A', '/new/A')).toBe('/new/A/1.webp')
expect(rewritePageRef(pdfPageRef('/old/A/a.pdf', 2), '/old/A', '/new/A'))
  .toBe(pdfPageRef('/new/A/a.pdf', 2))
expect(rewritePageRef(epubPageRef('/old/A/a.epub', 3), '/old/A', '/new/A'))
  .toBe(epubPageRef('/new/A/a.epub', 3))
```

`tests/libraryStore.test.ts`:
- Scan `/old/Series/Vol 1` with an image page, save progress, set a bookmark and cover, update series custom title/author, then rename the folder on disk to `/new/Series` and `applyScan` the new paths.
- Assert: one series (not two), same `series_id`, custom title/author, progress, bookmark, cover, page refs under `/new`.
- Repeat with a PDF ref and an EPUB ref to verify encoded path rewriting.
- Scan a series, then apply an empty scan for its affected root while the folder still exists with no volumes; the series row remains in DB but `getSnapshot().series` excludes it.
- Cross-disk behavior is not simulated by inode; verify an unmatched new path creates a new series and leaves the old one missing.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/seriesIdentity.test.ts tests/libraryStore.test.ts`
Expected: FAIL because identity reconciliation is missing.

- [ ] **Step 3: Implement identity helpers and remap**

`src/main/seriesIdentity.ts`:
- `folderIdFor` uses `statSync(path, { bigint: true })`; return `${dev}:${ino}` or null.
- `relativeVolumePath(seriesPath, volumePath)` returns a POSIX-relative key, rejecting paths outside the series.
- `rewritePageRef` handles plain image paths, `pdf:...`, `epub:...`, and `epubcover:...`; decodes/encodes only the path portion, preserving `#page`.

`src/main/libraryStore.ts`:
- In `applyScan`, before applying rows:
  - Build unique new series paths from `partial`.
  - For each, get `folderIdFor`.
  - If a series row with the same `folder_id` has a different `series_path`, call `remapSeriesPaths(oldPath, newPath)`.
  - Update existing series `folder_id`/`last_seen_at`; insert new rows with a UUID and folder_id.
- `remapSeriesPaths` in one transaction:
  - Build `old relative volume key → new volume path` from old `comics` and new scanned volumes.
  - Update `comics.folder_path`, `comics.series_path`, `series.series_path`.
  - Rewrite `comic_pages.path`, `comics.cover_path`, `bookmarks.volume_path`.
  - Update `series_tags.series_path`, `comic_tags.volume_path`; if foreign keys are off, do it explicitly.
  - Preserve `sort_order`, progress, locators, manual metadata.
- Change `deleteEmptySeries()` to a no-op for retention; `getSnapshot()` filters out series with zero volumes.
- Update `tests/libraryStore.test.ts` helpers/fixtures for the new `series_id` etc. if needed.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/seriesIdentity.test.ts tests/libraryStore.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/seriesIdentity.ts src/main/libraryStore.ts tests/seriesIdentity.test.ts tests/libraryStore.test.ts
git commit -m "feat: preserve series identity across folder moves"
```

---

### Task 3: Metadata types, store, snapshot, and IPC

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/main/libraryStore.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Test: `tests/libraryStore.test.ts`
- Test: `tests/ipc.test.ts`

**Interfaces:**
- Produces: `SeriesStatus = 'ongoing' | 'completed' | null`
- Produces: `SeriesMeta.year`, `.status`, `.tags`; `SeriesSummary` inherits
- Produces: `SeriesMetadataDetail`, `SeriesMetadataUpdate`
- Produces: `LibraryStore.getSeriesMetadata(seriesPath)`
- Produces: `LibraryStore.updateSeries(seriesPath, update: SeriesMetadataUpdate)`
- Produces: `series:metadata` IPC and updated `series:update`
- Produces: `ComicApi.getSeriesMetadata`, updated `updateSeries`

- [ ] **Step 1: Write failing store/IPC tests**

- `updateSeries` with manual year/status/tags stores them; `getSeriesMetadata` returns manual values plus empty auto values; `getSnapshot` returns effective values.
- `tagsMode: 'auto'` removes manual tag rows and uses auto tags; `tagsMode: 'manual'` with `['奇幻','科幻']` stores exactly those.
- Clearing year (`null`) and author (`''`) falls back to auto values.
- Existing `series.author` from a v5 fixture remains manual after migration.
- IPC `series:metadata` returns detail; `series:update` broadcasts `library:changed`.
- Snapshot tags/year/status are present; zero-volume series still excluded.
- Update all `SeriesSummary`/`SeriesMeta` fixtures in `tests/ipc.test.ts`, `tests/seriesView.test.ts`, and `tests/libraryStore.test.ts` with `year`, `status`, and `tags` defaults so the required fields compile.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/libraryStore.test.ts tests/ipc.test.ts`
Expected: FAIL on missing fields/methods/IPC.

- [ ] **Step 3: Implement types and store methods**

Types:
```ts
export type SeriesStatus = 'ongoing' | 'completed' | null
export interface SeriesMeta {
  // existing fields...
  year: number | null
  status: SeriesStatus
  tags: string[]
}
export interface SeriesMetadataDetail {
  seriesPath: string
  customTitle: string | null
  author: string
  year: number | null
  status: SeriesStatus
  tags: string[]
  tagsManual: boolean
  autoYear: number | null
  autoAuthor: string
  autoTags: string[]
}
export interface SeriesMetadataUpdate {
  // undefined = leave the field unchanged (backward-compatible with the old dialog)
  customTitle?: string | null
  author?: string
  year?: number | null
  status?: SeriesStatus
  tags?: string[]
  tagsMode?: 'manual' | 'auto'
}
```

Store:
- Add tag helpers: `resolveTagIds(names)`, `replaceSeriesTags(seriesPath, source, names)`, `loadSeriesTags(seriesPath, source)`.
- `getSeriesMetadata` reads manual/auto columns and effective tags.
- `updateSeries`:
  - Trim custom title/author; year validate 1900–2100; status validate enum.
  - `tagsMode: 'manual'`: `tags_manual=1`, replace manual rows with normalized tags.
  - `tagsMode: 'auto'`: `tags_manual=0`, delete manual rows.
  - Never touch auto rows.
- `getSnapshot` loads effective tags/year/status in one query/group; author effective = manual non-empty else auto.
- Update `rowToSeriesMeta` and tests fixtures.

IPC/preload:
- `series:metadata` validates string and returns `getSeriesMetadata`.
- `series:update` validates payload shape (year integer/null, status enum/null, tags array of strings, tagsMode enum), calls store, broadcasts.
- Add preload methods and `ComicApi` types.

- [ ] **Step 4: Run tests, typecheck, and build**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts src/main/libraryStore.ts src/main/ipc.ts src/preload/index.ts tests/libraryStore.test.ts tests/ipc.test.ts
git commit -m "feat: store and edit series metadata"
```

---

### Task 4: Volume metadata extraction

**Files:**
- Create: `src/main/volumeMetadata.ts`
- Modify: `src/main/epubPackage.ts`
- Modify: `src/main/pdfDocument.ts`
- Modify: `src/main/documentScanner.ts`
- Test: `tests/volumeMetadata.test.ts`

**Interfaces:**
- Produces: `VolumeMetadata { year: number | null; author: string; tags: string[] }`
- Produces: `normalizeVolumeMetadata(input): VolumeMetadata`
- Produces: `readComicInfoMetadata(dir): VolumeMetadata | null`
- Produces: `parseFolderYear(name): number | null`
- Produces: `metadataFromEpubPackage(pkg): VolumeMetadata`
- Produces: `readPdfMetadata(filePath): Promise<VolumeMetadata>`
- `EpubPackage` adds `author`, `year`, `tags` (or a `metadata` object).
- `DocumentScan` adds `metadata: VolumeMetadata`.

- [ ] **Step 1: Write failing extractor tests**

`tests/volumeMetadata.test.ts`:
- ComicInfo with `Writer`, `Year`, `Genre`, `Tags`; malformed XML returns null; missing file returns null.
- Folder year: `Series (2018)` → 2018; `漫画 2021` → 2021; `1999`; out-of-range ignored.
- EPUB OPF with `dc:creator`, `dc:date`, two `dc:subject` values → expected `VolumeMetadata`.
- PDF with `Author`, `CreationDate: D:201912...`, `Keywords`/`Subject` → expected.
- Normalization: duplicate tags case-insensitive, max 30, max 32 chars, year range, whitespace.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/volumeMetadata.test.ts`
Expected: FAIL because module is missing.

- [ ] **Step 3: Implement extractors**

- `volumeMetadata.ts`: types, normalization, ComicInfo parser (`fast-xml-parser`), folder year, merge helpers.
- `epubPackage.ts`: extract `dc:creator`, `dc:date`, `dc:subject` from the OPF metadata; expose them on `EpubPackage`.
- `pdfDocument.ts`: extend `PdfDocument` with optional `getMetadata(): Promise<{ info?: Record<string, unknown>; metadata?: unknown }>`; add `readPdfMetadata` using `getDocument`; parse `CreationDate`/`ModDate`, `Author`, `Keywords`, `Subject`.
- `documentScanner.ts`: add `metadata` to `DocumentScan`; fill from EPUB package or PDF; empty scans return empty metadata.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/volumeMetadata.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/volumeMetadata.ts src/main/epubPackage.ts src/main/pdfDocument.ts src/main/documentScanner.ts tests/volumeMetadata.test.ts
git commit -m "feat: extract volume metadata"
```

---

### Task 5: Scanner and store aggregation

**Files:**
- Modify: `src/main/scannerService.ts`
- Modify: `src/main/libraryStore.ts`
- Test: `tests/scannerService.test.ts`
- Test: `tests/libraryStore.test.ts`

**Interfaces:**
- `ScannedComic` adds `metadata: VolumeMetadata` (use empty metadata when none).
- `scannerService` reads ComicInfo for image volumes and folder-year fallback.
- `LibraryStore.applyScan` writes `comics.year_auto`, `comics.author_auto`, `comic_tags` and recomputes series auto values.
- Produces: `LibraryStore.recomputeSeriesAuto(seriesPath): void` (private or public)

- [ ] **Step 1: Write failing scanner/aggregation tests**

- Image folder with `ComicInfo.xml` gets metadata; doc file gets `DocumentScan.metadata`.
- Two volumes: years 2018/2020 → series `year_auto=2018`; tags union; author first non-empty.
- Missing volume metadata still contributes to series auto tags/year/author.
- Rescan with changed volume metadata replaces auto values but preserves manual series values.
- Empty manual tags overrides auto tags; `tagsMode:'auto'` restores them.
- Folder year fallback works when no structured year.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/scannerService.test.ts tests/libraryStore.test.ts`
Expected: FAIL on missing metadata/aggregation.

- [ ] **Step 3: Implement scanner and aggregation**

- `scannerService`:
  - `comicForDir` reads `ComicInfo.xml` and `parseFolderYear` fallback.
  - `docComicForFile` copies `scan.metadata`.
  - `rescanDirs` same.
  - Update the `scanned()` test helper in `tests/libraryStore.test.ts` to include empty `metadata`; update any other `ScannedComic` fixtures.
- `LibraryStore.applyScan`:
  - Update `comics.year_auto`/`author_auto` from `scanned.metadata`.
  - Replace `comic_tags` for the volume.
  - After each series, call `recomputeSeriesAuto(seriesPath)`:
    - Query all `comics` for series; compute min year, first effective author, union tags.
    - Update `series.year_auto`, `series.author_auto`.
    - Replace `series_tags` source `auto` with the union.
  - Do not touch manual columns/rows.
- Add tests for missing volumes and zero volumes.

- [ ] **Step 4: Run tests, typecheck, and build**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/scannerService.ts src/main/libraryStore.ts tests/scannerService.test.ts tests/libraryStore.test.ts
git commit -m "feat: aggregate volume metadata into series"
```

---

### Task 6: Series relink IPC

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/main/libraryStore.ts`
- Modify: `src/main/scannerService.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Test: `tests/libraryStore.test.ts`
- Test: `tests/ipc.test.ts`

**Interfaces:**
- Produces: `SeriesRelinkResult`
- Produces: `LibraryStore.relinkSeries(oldPath, scanned: ScannedComic[]): SeriesRelinkResult`
- Produces: `scannerService.scanSeriesFolder(dir): Promise<ScannedComic[]>`
- Produces: `series:relink` IPC and `ComicApi.relinkSeries`

- [ ] **Step 1: Write failing relink tests**

- Store: old series with two volumes, progress/bookmarks/manual tags; new folder with same relative volume names; relink preserves metadata/progress and moves paths.
- Store: no matching relative volumes → `no-matching-volumes`, no changes.
- Store: target path already belongs to another series → `duplicate`.
- IPC: directory picker canceled → `canceled`; success broadcasts `library:changed`.
- Scanner: `scanSeriesFolder` returns direct image folders and PDF/EPUB files.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/libraryStore.test.ts tests/ipc.test.ts`
Expected: FAIL on missing relink.

- [ ] **Step 3: Implement relink**

- `scannerService.scanSeriesFolder(dir)`: scan direct children as volumes with `seriesPath=dir`; do not recurse beyond series level.
- `LibraryStore.relinkSeries`: validate old series exists and is missing; build relative map; require at least one match; reject duplicate target; reuse path-rewrite transaction; preserve manual metadata; mark unmatched old volumes missing.
- IPC `series:relink(oldPath)` opens a directory picker; on selection scans and calls store; maps failures to `SeriesRelinkResult`.
- Preload/`ComicApi`.
- Tests use real temp folders.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryStore.test.ts tests/ipc.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts src/main/libraryStore.ts src/main/scannerService.ts src/main/ipc.ts src/preload/index.ts tests/libraryStore.test.ts tests/ipc.test.ts
git commit -m "feat: relink moved series"
```

---

### Task 7: Shared filter engine

**Files:**
- Create: `src/shared/libraryFilters.ts`
- Test: `tests/libraryFilters.test.ts`
- Modify: `src/shared/types.ts` (`SeriesSortKey` only if needed)

**Interfaces:**
- Produces:
```ts
type SeriesReadingState = 'unread' | 'reading' | 'finished'
type SeriesFormat = 'images' | 'pdf' | 'epub' | 'mixed'
interface SeriesFilterState {
  query: string
  tags: string[]
  yearMin: number | null
  yearMax: number | null
  includeUnknownYear: boolean
  includeUntagged: boolean
  reading: SeriesReadingState[]
  formats: SeriesFormat[]
  authors: string[]
  includeUnknownAuthor: boolean
  statuses: ('ongoing' | 'completed' | 'unknown')[]
}
```
- Produces: `seriesFormats(series)`, `seriesIsUnread(series)`, `seriesMatchesFilters(series, filters)`, `filterSeries(series, filters)`, `filterCounts(series)`, `getShelfView(series, { filters, sort })`
- Produces: `SeriesSortKey` adds `'year'`.

- [ ] **Step 1: Write failing filter tests**

Cases:
- tags AND: `['奇幻','完结']` matches only series with both.
- groups AND: tag + year + format must all match.
- within-group OR: `['unread','finished']`.
- year range, unknown year, untagged, unknown author, status unknown.
- all-missing series excluded from reading filters; format still matches.
- query matches title/author/tag/volume title.
- counts reflect current visible set.
- 5,000 synthetic series filter returns < 50ms.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/libraryFilters.test.ts`
Expected: FAIL because module is missing.

- [ ] **Step 3: Implement filter engine**

- Use effective `series.year`, `status`, `tags`, `author`, volumes.
- `seriesFormats` returns a set; mixed when >1 kind.
- `seriesIsUnread` excludes all-missing; no available volume has progress/lastRead.
- Normalize tag comparisons case-insensitively.
- `filterCounts` returns tag/author/status counts from the filtered result.
- `getShelfView` returns current/target/bandVisible/visible/visibleCount; continue card only when `current` matches filters.
- Add `year` sort (newest first; null last).
- Keep old `seriesView` exports for now; new module is used by Task 9.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/libraryFilters.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/libraryFilters.ts src/shared/types.ts tests/libraryFilters.test.ts
git commit -m "feat: add shared library filter engine"
```

---

### Task 8: Metadata editor

**Files:**
- Create: `src/renderer/src/components/TagInput.tsx`
- Modify: `src/renderer/src/components/MetadataDialog.tsx`
- Modify: `src/renderer/src/App.tsx` only if props need updating
- Test: manual + `npm run typecheck`

**Interfaces:**
- Consumes: `api.getSeriesMetadata`, `api.updateSeries`, `SeriesMetadataDetail`
- Produces: `TagInput` with `value: string[]`, `onChange`, `suggestions: string[]`

- [ ] **Step 1: Implement `TagInput`**

- Chip input: Enter/comma adds; Backspace removes last empty; click x removes.
- Autocomplete from existing tags; no empty/duplicate tags.
- Keyboard focus and `aria-label`.

- [ ] **Step 2: Extend `MetadataDialog`**

- Load detail on open; show loading/error.
- Fields: series name, author, year, status, tags.
- Manual values in inputs; auto values as hints/placeholders.
- Tag section toggle `使用自动标签`:
  - On: read-only auto tags; save `tagsMode:'auto'`.
  - Off: copy auto tags into editable chips; save `tagsMode:'manual'`.
- Year/author clear = auto fallback.
- Save calls `api.updateSeries`; close on success; show error on failure.
- `App` passes the series summary; no other layout change.

- [ ] **Step 3: Manual check**

Run `npm run dev`:
- Edit tags/year/status/author; save; shelf/snapshot updates.
- Reopen: manual values shown; auto hints shown.
- Restore auto tags; save; auto tags return.
- Clear year/author; save; auto values return.
- Cancel/Esc does not save.

- [ ] **Step 4: Typecheck/build and commit**

Run: `npm run typecheck && npm run build`
Expected: PASS.

```bash
git add src/renderer/src/components/TagInput.tsx src/renderer/src/components/MetadataDialog.tsx src/renderer/src/App.tsx
git commit -m "feat: edit series tags and metadata"
```

---

### Task 9: Collapsible filter sidebar

**Files:**
- Create: `src/renderer/src/components/FilterSidebar.tsx`
- Create: `src/renderer/src/components/FilterChips.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/App.tsx` only if layout needs it
- Test: manual + `npm run typecheck`

**Interfaces:**
- Consumes: `SeriesFilterState`, `filterSeries`, `filterCounts`, `getShelfView`
- Produces: sidebar with `collapsed` state, active chips, counts, clear-all

- [ ] **Step 1: Build `FilterSidebar`**

- Sections: tags, year, reading, format, author, series status.
- Tags: selected pinned, top 12 by count, show-all, search when >20, untagged option.
- Year: decade chips + min/max inputs + unknown year toggle.
- Reading/format/author/status: multi-select OR; author search + unknown.
- Active filter count, collapse button, clear all.
- Counts from `filterCounts`.
- Scrollable; narrow layout overlay.

- [ ] **Step 2: Integrate into `LibraryView`**

- Rail becomes 书架 / 临时 / 设置; remove 在读/读完 rail filters (reading state lives in sidebar).
- Layout: rail + 240px sidebar + content; <1100px overlay drawer.
- Persist sidebar collapsed and filter state in localStorage; restore on mount.
- Header keeps search/sort/refresh; search placeholder includes tags.
- Use `getShelfView`/`filterSeries` with the new state.
- Empty state `没有符合条件的系列` + clear filters.
- Continue card uses `bandVisible` from the new view.
- Existing volume picker/edit/remove/relink props unchanged.

- [ ] **Step 3: Manual check**

- Collapse/expand; restart restores state.
- Tag AND, year range, reading/format/author/status OR; clear all.
- Search + filters combine.
- Empty state and continue card correct.
- Keyboard focus, Escape, narrow window overlay.

- [ ] **Step 4: Typecheck/build and commit**

Run: `npm run typecheck && npm run build`
Expected: PASS.

```bash
git add src/renderer/src/components/FilterSidebar.tsx src/renderer/src/components/FilterChips.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/App.tsx
git commit -m "feat: add collapsible library filter sidebar"
```

---

### Task 10: Virtualized series grid

**Files:**
- Create: `src/renderer/src/components/SeriesGrid.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Test: manual + `npm run build`

**Interfaces:**
- Consumes: `SeriesSummary[]`, `SeriesCard` props
- Produces: `SeriesGrid` that renders rows/cards with `VirtuosoGrid` above 200 items

- [ ] **Step 1: Implement `SeriesGrid`**

- Use `VirtuosoGrid` from `react-virtuoso`.
- Responsive columns: 2 / 3 / 4 based on width; preserve existing card sizing/gaps.
- `itemContent` renders `SeriesCard` with existing callbacks.
- Fallback to the current grid when `series.length <= 200`.
- Keep scroll container and section header in `LibraryView`.

- [ ] **Step 2: Integrate and manual check**

- 5,000 synthetic series: scrolling remains smooth; filters update without jank.
- Continue card, empty state, volume picker, and focus behavior still work.
- Search/sort/filter still update the grid.

- [ ] **Step 3: Typecheck/build and commit**

Run: `npm run typecheck && npm run build`
Expected: PASS.

```bash
git add src/renderer/src/components/SeriesGrid.tsx src/renderer/src/components/LibraryView.tsx
git commit -m "perf: virtualize the series grid"
```

---

### Task 11: Series relink UI

**Files:**
- Modify: `src/renderer/src/components/SeriesCard.tsx` or `SeriesVolumesDialog.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/App.tsx`
- Test: manual + `npm run typecheck`

**Interfaces:**
- Consumes: `api.relinkSeries(seriesPath)`, `SeriesRelinkResult`
- Produces: a visible `重新关联系列` action for a series whose volumes are all missing

- [ ] **Step 1: Add the action**

- Show `重新关联系列` on the series card/volume dialog when `series.volumes.length > 0` and all volumes are missing.
- Call `api.relinkSeries(seriesPath)`; on failure show a Chinese notice mapped from `SeriesRelinkFailure`.
- On success the library snapshot refreshes; the series card shows the new paths.

- [ ] **Step 2: Manual check**

- Rename a series folder across two temp roots (simulate cross-disk by changing path without inode matching) or use a copied fixture; old series shows missing, relink restores metadata/progress.
- Cancel returns without changes.
- Target already belongs to another series shows `duplicate`.

- [ ] **Step 3: Typecheck/build and commit**

Run: `npm run typecheck && npm run build`
Expected: PASS.

```bash
git add src/renderer/src/components/SeriesCard.tsx src/renderer/src/components/SeriesVolumesDialog.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/App.tsx
git commit -m "feat: relink moved series from the shelf"
```

---

### Task 12: Documentation and full verification

**Files:**
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Update: design/plan statuses if needed

- [ ] **Step 1: Docs**

- README: metadata sources, sidebar filters, tag AND, manual override/restore, same-disk rename behavior, cross-disk relink, 5,000-series target.
- CHANGELOG `[Unreleased]` section with metadata/filter/identity entries.
- Do not bump version or create a release.

- [ ] **Step 2: Full gate**

Run:
```bash
npm test
npm run typecheck
npm run build
npm run dist
```
Expected: all pass; `dist/mac-arm64/ItsukaComic.app` exists.

- [ ] **Step 3: Manual acceptance**

- 5,000 synthetic series: filter < 50ms, scroll smooth.
- Tag AND, year range, unknown/untagged, reading/format/author/status.
- Sidebar collapse/restart state.
- ComicInfo/EPUB/PDF/folder-year extraction.
- Manual override + restore; rescan doesn't overwrite.
- Same-disk rename preserves metadata/progress/bookmarks/cover/page refs.
- Cross-disk relink preserves metadata/progress.
- v5 migration backup exists; old data opens.
- Existing image/PDF/EPUB reading unaffected.

- [ ] **Step 4: Commit**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: document library metadata and filters"
```

---

## Self-Review Notes

- Spec coverage: schema/migration (Task 1), identity/remap (Task 2), metadata store/API (Task 3), extraction (Tasks 4–5), relink (Tasks 2/6/11), filters (Task 7), editor (Task 8), sidebar (Task 9), virtualization (Task 10), docs/gates (Task 12).
- The `series_id`/`folder_id` identity is implemented before any metadata UI, so later tasks build on a stable key.
- The continue card is gated by `getShelfView` in Task 7 and exercised in Task 9.
- Missing-volume aggregation and all-missing reading semantics are covered in Tasks 5 and 7.
- The plan deliberately leaves B-phase page hiding and previous/next-volume controls out; those belong to the separate B design.
- UI tasks use manual checks because the repo has no renderer test harness; shared filter logic and all main-process behavior have automated tests.
