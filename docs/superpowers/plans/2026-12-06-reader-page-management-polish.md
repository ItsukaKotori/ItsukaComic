# ItsukaComic Reader Page Management Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the deferred reader items of the page-management backlog: deterministic hidden-row handling, a shared `hidden_pages` DDL, no duplicate store queries, no progress reset when a volume has no visible page, corrupt bookmarks dropped instead of clamped, and the boundary prompt / hidden-pages panel made accessible and keyboard-safe.

**Architecture:** `hiddenPagesStore.ts` becomes the single source of the `hidden_pages` DDL and returns rows in a deterministic order, so `moveHiddenPages` always keeps the same survivor. `LibraryStore` reuses `selectHiddenCounts` for scan pruning, splits bookmark reading into a row loader plus a visible-index mapper, and refuses to write progress for a volume without visible pages. The renderer side fixes the boundary prompt (group semantics, tooltip, wheel pass-through), re-evaluates "at end of volume" when the list height changes, and keeps keyboard focus inside the hidden-pages panel after a single restore.

**Tech Stack:** Electron 45, Node 22 `node:sqlite` (`DatabaseSync`), React 18, react-virtuoso 4, Tailwind, Vitest (node environment).

**Spec:** `docs/superpowers/backlog.md` §3「阅读器页面管理（v0.4.0）」.

## Global Constraints

- No new dependencies. Vitest runs in the node environment: there is no renderer test harness, so renderer changes are verified with `npm run typecheck`, `npm run build`, and the manual acceptance lists — not with unit tests.
- `hidden_pages` keeps `PRIMARY KEY (volume_path, page_ref)` with `ON DELETE CASCADE ON UPDATE CASCADE` on `volume_path`, plus the index `idx_hidden_pages_page` on `page_ref`. The DDL string lives in `src/main/hiddenPagesStore.ts` and is used by the store, the schema creator, and the v6→v7 migration.
- `hidden_pages` rows are read in `page_ref` order everywhere, so "which row survives a rewrite conflict" is deterministic.
- `comic_pages` keeps the complete page sequence; hidden pages live only in `hidden_pages`. Visible values (page count, progress, finished, bookmarks, cover) stay derived at read time.
- A volume without visible pages has no valid reading position: progress writes are ignored and stored positions are kept as they are (same rule as `recomputeVisibility`).
- Corrupt bookmarks (page index outside the volume's page list) are dropped when read, never clamped onto another page.
- Chinese UI copy; the existing `paper`/`tea`/`ink` visual language; the boundary card stays at `bottom-[104px]`.
- `CHANGELOG.md` is only written at release time — do not touch it.
- `npm test` (635 tests at baseline) and `npm run typecheck` must stay green.

## Review Focus

- A volume whose pages all disappear from disk while hidden rows remain: the shelf must not show a bogus page count, and the stored reading position must survive. Pinned in Task 2 and Task 4.
- Two hidden rows rewritten onto the same page ref: exactly one row may survive, and it must always be the same one. Pinned in Task 1.
- A bookmark pointing at a page that no longer exists: it must disappear from the bookmark list instead of jumping to the last page. Pinned in Task 3.
- `restorePages` failing halfway (for example a database error while recomputing progress) must not leave the pages half restored. Pinned in Task 6.
- The boundary prompt must never swallow the wheel: scrolling over the card has to keep scrolling (scroll mode) or turning the page (page/double mode). Manual check 1 in Task 8.

---

### Task 1: One `hidden_pages` DDL and deterministic row order

**Files:**
- Modify: `src/main/hiddenPagesStore.ts` (`createHiddenPagesTable`, `selectHiddenRows`)
- Modify: `src/main/libraryStore.ts` (`createSchema`, `migrateV7`)
- Test: `tests/hiddenPagesStore.test.ts`

**Interfaces:**
- Produces in `src/main/hiddenPagesStore.ts`:
```ts
export const HIDDEN_PAGES_DDL: string
export function createHiddenPagesTable(db: DatabaseSync): void   // unchanged signature
export function selectHiddenRows(db: DatabaseSync, volumePath: string): HiddenPageRow[]  // now ordered by page_ref
```
- `libraryStore.ts` imports `HIDDEN_PAGES_DDL` and uses it in `createSchema()` and `migrateV7()` instead of the inline copies.

- [ ] **Step 1: Write the failing tests**

Append to `tests/hiddenPagesStore.test.ts` (the file already has `seedVolume(volumePath, pages)`, `hiddenRows(volumePath)` and imports `insertHiddenPage` / `moveHiddenPages`):

```ts
describe('selectHiddenRows order', () => {
  it('按 page_ref 排序返回,保证同卷移动的幸存者可预期', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/a', '2026-01-01T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    expect(hiddenRows('/v').map(row => row.page_ref)).toEqual([
      '/v/a',
      '/v/b',
      '/v/c'
    ])
  })
})

describe('moveHiddenPages 同卷移动', () => {
  it('同卷重写时自身行不作为冲突基线', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')

    // b → a, c → b:两行错开后互不冲突,隐藏时间跟着各自的行走
    moveHiddenPages(db, '/v', '/v', ref => (ref === '/v/b' ? '/v/a' : '/v/b'))

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-02T00:00:00.000Z' },
      { volume_path: '/v', page_ref: '/v/b', hidden_at: '2026-01-03T00:00:00.000Z' }
    ])
  })

  it('重写到同一个引用时按 page_ref 顺序留下确定的那一行', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')

    moveHiddenPages(db, '/v', '/v', () => '/v/a')

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-02T00:00:00.000Z' }
    ])
  })

  it('重写为自身引用时保持原样', () => {
    seedVolume('/v', ['/v/a', '/v/b'])
    insertHiddenPage(db, '/v', '/v/a', '2026-01-01T00:00:00.000Z')

    moveHiddenPages(db, '/v', '/v', ref => ref)

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-01T00:00:00.000Z' }
    ])
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/hiddenPagesStore.test.ts`
Expected: FAIL — `selectHiddenRows` returns rows in insertion order, so the ordering test fails. The three same-volume tests document behaviour that has to keep working.

- [ ] **Step 3: Implement**

- `HIDDEN_PAGES_DDL` holds the exact SQL that is currently inlined in `createHiddenPagesTable` (table + `idx_hidden_pages_page`), including the `IF NOT EXISTS` clauses.
- `createHiddenPagesTable(db)` executes `HIDDEN_PAGES_DDL`.
- `selectHiddenRows` appends `ORDER BY page_ref` to its query.
- `libraryStore.createSchema()` replaces its inline `hidden_pages` block with `${HIDDEN_PAGES_DDL}`; `migrateV7()` executes `HIDDEN_PAGES_DDL` instead of its own copy. Import `HIDDEN_PAGES_DDL` from `./hiddenPagesStore`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/hiddenPagesStore.test.ts tests/libraryStore.test.ts`
Expected: PASS — the v6→v7 migration test still sees the same columns and index.

- [ ] **Step 5: Commit**

```bash
git add src/main/hiddenPagesStore.ts src/main/libraryStore.ts tests/hiddenPagesStore.test.ts
git commit -m "refactor: share the hidden pages DDL and order rows deterministically"
```

---

### Task 2: Scan pruning uses hidden counts and keeps the position when nothing is visible

**Files:**
- Modify: `src/main/libraryStore.ts` (`applyScan`)
- Test: `tests/libraryVisibility.test.ts` (the existing `describe('applyScan 隐藏页维护')` block)

**Interfaces:**
- Consumes: `selectHiddenCounts` from `src/main/hiddenPagesStore.ts` (already imported by `libraryStore.ts`).

- [ ] **Step 1: Write the failing test**

Append inside `describe('applyScan 隐藏页维护')` (the file already provides `scanned(volume, images)`, `readHiddenRefs()`, `readComicRow()`, and the `volume` / `pages` constants):

```ts
it('扫描清掉部分隐藏引用后已无可见页:保留存储位置', () => {
  expect(store.hidePages(volume, ['/r/A/3.webp', '/r/A/4.webp'], 0).ok).toBe(true)
  store.saveProgress(volume, 2, 0.75, false) // 可见 2 → 原始 4(5.webp)
  const before = readComicRow()

  // 磁盘上只剩被隐藏的 3.webp:4.webp 的隐藏行被清理,但可见页为 0
  store.applyScan([scanned(volume, ['/r/A/3.webp'])], ['/r'])

  expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])
  // 扫描会换封面,所以只比较阅读位置
  const after = readComicRow()
  expect(after.last_page_index).toBe(before.last_page_index)
  expect(after.progress).toBe(before.progress)
  expect(after.is_finished).toBe(before.is_finished)

  const state = store.getPageState(volume)!
  expect(state.imagePaths).toEqual([])
  expect(state.pageCount).toBe(0)
  expect(state.hiddenPages.map(page => page.pageRef)).toEqual(['/r/A/3.webp'])
  expect(store.getSnapshot().comics[0].pageCount).toBe(0)
})
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/libraryVisibility.test.ts -t "已无可见页"`
Expected: PASS — this pins existing behaviour (the test is the deliverable of this task).

- [ ] **Step 3: Replace the per-volume hidden lookup with one counts query**

In `applyScan`, the current line

```ts
const hadHiddenRows = selectHiddenRefs(this.db, scanned.folderPath).size > 0
```

becomes a lookup in a counts map computed **once** per scan, right before the `for (const scanned of partial)` loop (after `reconcileSeriesIdentities`, because remapping moves hidden rows):

```ts
const hiddenCounts = selectHiddenCounts(this.db)
```

and inside the loop:

```ts
if ((hiddenCounts.get(scanned.folderPath) ?? 0) > 0) {
  this.pruneHiddenPagesForVolume(scanned.folderPath)
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/libraryVisibility.test.ts tests/libraryStore.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts
git commit -m "perf: read hidden page counts once per scan"
```

---

### Task 3: Drop corrupt bookmarks and stop querying twice per `getPageState`

**Files:**
- Modify: `src/main/libraryStore.ts` (`getBookmarks`, `getPageState`)
- Test: `tests/libraryVisibility.test.ts` (new `describe('getBookmarks 读取')`)

**Interfaces:**
- Produces inside `LibraryStore` (private):
```ts
private loadBookmarkRows(folderPath: string): Bookmark[]
private visibleBookmarks(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>,
  rows: Bookmark[]
): Bookmark[]
```

- [ ] **Step 1: Write the failing test**

Append to `tests/libraryVisibility.test.ts` (the file already imports `DatabaseSync`, `HIDDEN_AT` and `volume`):

```ts
describe('getBookmarks 读取', () => {
  it('页索引越界的损坏书签在读取时被丢弃', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)

    const db = new DatabaseSync(dbFile)
    db.prepare(
      `INSERT INTO bookmarks(volume_path, page_index, locator, label, created_at)
       VALUES (?, 99, NULL, NULL, ?)`
    ).run(volume, HIDDEN_AT)
    db.close()

    expect(store.getBookmarks(volume)).toEqual([])
    expect(store.getPageState(volume)!.bookmarks).toEqual([])
  })

  it('正常书签仍按可见序返回', () => {
    expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
    store.toggleBookmark(volume, 3) // 可见 3 → 原始 4(5.webp)

    expect(store.getBookmarks(volume).map(item => item.pageIndex)).toEqual([3])
    expect(store.getPageState(volume)!.bookmarks.map(item => item.pageIndex)).toEqual([3])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/libraryVisibility.test.ts -t "损坏书签"`
Expected: FAIL — the out-of-range bookmark is currently clamped onto the last visible page instead of being dropped.

- [ ] **Step 3: Implement**

- `loadBookmarkRows(folderPath)` returns the bookmark rows of a volume unchanged (the current query of `getBookmarks`).
- `visibleBookmarks(pages, hiddenRefs, rows)`:
  - `hiddenRefs.size === 0` → return `rows` unchanged (no page query for volumes without hidden pages).
  - a row with a non-null `locator` passes through unchanged.
  - otherwise `ref = pages[row.pageIndex]`: `ref === undefined` → drop the row (corrupt bookmark); `hiddenRefs.has(ref)` → drop the row; else return `{ ...row, pageIndex: visibleIndexForRaw(pages, hiddenRefs, row.pageIndex) }`.
- `getBookmarks(folderPath)` = `loadBookmarkRows` + `loadHiddenPages`; when there are no hidden refs return the rows directly, otherwise load the page refs and call `visibleBookmarks`.
- `getPageState(folderPath)` reuses the pages and hidden refs it already loaded: `bookmarks: this.visibleBookmarks(pages, hiddenRefs, this.loadBookmarkRows(folderPath))` — no second page/hidden query.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/libraryVisibility.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts
git commit -m "fix: drop corrupt bookmarks and reuse loaded rows in getPageState"
```

---

### Task 4: Progress writes are ignored while a volume has no visible page

**Files:**
- Modify: `src/main/libraryStore.ts` (`saveProgress`)
- Test: `tests/libraryVisibility.test.ts` (the `describe('saveProgress 可见索引')` block)

**Interfaces:**
- Consumes: `visiblePageCount` from `@shared/hiddenPages` (already imported by `libraryStore.ts`).

- [ ] **Step 1: Write the failing test**

Append inside `describe('saveProgress 可见索引')`:

```ts
it('没有可见页时写入被忽略,存储位置保持不变', () => {
  expect(store.hidePages(volume, ['/r/A/3.webp', '/r/A/4.webp'], 0).ok).toBe(true)
  store.saveProgress(volume, 2, 0.75, false)
  store.applyScan([scanned(volume, ['/r/A/3.webp'])], ['/r'])
  const before = readComicRow()

  store.saveProgress(volume, 0, 1, true)

  expect(readComicRow()).toEqual(before)
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/libraryVisibility.test.ts -t "没有可见页时写入被忽略"`
Expected: FAIL — the write currently stores `last_page_index = 0`, `progress = 1`, `is_finished = 1`.

- [ ] **Step 3: Implement**

In `saveProgress`, the visible-index branch becomes:

```ts
if (key === null) {
  const { hiddenRefs } = this.loadHiddenPages(folderPath)
  if (hiddenRefs.size > 0) {
    const pages = this.loadPageRefs(folderPath)
    // 没有可见页就没有可写的位置:保持存储值不动
    if (visiblePageCount(pages, hiddenRefs) === 0) return
    rawIndex = rawIndexForVisible(pages, hiddenRefs, pageIndex)
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/libraryVisibility.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryVisibility.test.ts
git commit -m "fix: ignore progress writes for volumes without visible pages"
```

---

### Task 5: Pin hidden rows when a partial remap moves an unmatched volume

**Files:**
- Test only: `tests/libraryStore.test.ts` (next to the existing test `moves volumes omitted from a partial remap so their progress survives the next scan`)

- [ ] **Step 1: Write the test**

```ts
it('moves hidden rows of volumes omitted from a partial remap to the expected path', () => {
  const fsRoot = makeTempRoot()
  const oldSeries = makeDir(fsRoot, 'old/Series')
  const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
  const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp', '2.webp'])
  const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
  store.applyScan(
    [
      scanned(oldVol1, [join(oldVol1, '1.webp')], oldSeries),
      scanned(
        oldVol2,
        [join(oldVol2, '1.webp'), join(oldVol2, '2.webp')],
        oldSeries
      )
    ],
    [fsRoot]
  )
  expect(store.hidePages(oldVol2, [join(oldVol2, '2.webp')], 0).ok).toBe(true)
  const hiddenAt = store.getHiddenPages(oldVol2)[0].hiddenAt

  const newSeries = join(makeDir(fsRoot, 'new'), 'Series')
  renameSync(oldSeries, newSeries)
  const newVol1 = join(newSeries, 'Vol 1')
  const newVol2 = join(newSeries, 'Vol 2')

  // 扫描只看到 Vol 1:Vol 2 没有新匹配,但隐藏行必须跟着走到预期路径
  store.remapSeriesPaths(oldSeries, newSeries, [
    scanned(newVol1, [join(newVol1, '1.webp')], newSeries)
  ])

  expect(
    store.getHiddenPages(newVol2).map(page => ({
      pageRef: page.pageRef,
      originalIndex: page.originalIndex,
      hiddenAt: page.hiddenAt
    }))
  ).toEqual([
    {
      pageRef: join(newVol2, '2.webp'),
      originalIndex: 1,
      hiddenAt
    }
  ])
  expect(store.getHiddenPages(oldVol2)).toEqual([])

  // 下一次扫描采用这个卷之后,隐藏状态仍在
  store.applyScan(
    [
      scanned(
        newVol2,
        [join(newVol2, '1.webp'), join(newVol2, '2.webp')],
        newSeries
      )
    ],
    [fsRoot]
  )
  expect(store.getHiddenPages(newVol2).map(page => page.pageRef)).toEqual([
    join(newVol2, '2.webp')
  ])
})
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/libraryStore.test.ts -t "hidden rows of volumes omitted"`
Expected: PASS — this pins existing behaviour (the test is the deliverable of this task).

- [ ] **Step 3: Commit**

```bash
git add tests/libraryStore.test.ts
git commit -m "test: pin hidden rows across a partial series remap"
```

---

### Task 6: `restorePages` is atomic

**Files:**
- Test only: `tests/libraryVisibility.test.ts` (the `describe('restorePages')` block)

- [ ] **Step 1: Write the test**

```ts
it('中途失败时回滚,隐藏行保持不变', () => {
  expect(store.hidePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)

  const db = new DatabaseSync(dbFile)
  db.exec(
    `CREATE TRIGGER fail_recompute BEFORE UPDATE ON comics
     BEGIN SELECT RAISE(ABORT, 'boom'); END;`
  )
  db.close()

  expect(() => store.restorePages(volume, ['/r/A/3.webp'], 0)).toThrow(/boom/)
  expect(readHiddenRefs()).toEqual(['/r/A/3.webp'])

  const cleanup = new DatabaseSync(dbFile)
  cleanup.exec('DROP TRIGGER fail_recompute')
  cleanup.close()

  expect(store.restorePages(volume, ['/r/A/3.webp'], 0).ok).toBe(true)
  expect(readHiddenRefs()).toEqual([])
})
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/libraryVisibility.test.ts -t "中途失败时回滚"`
Expected: PASS — `restorePages` already wraps the delete and the recompute in one transaction (the test is the deliverable of this task).

- [ ] **Step 3: Commit**

```bash
git add tests/libraryVisibility.test.ts
git commit -m "test: pin that restoring pages is atomic"
```

---

### Task 7: Pin the raw↔visible index round trip

**Files:**
- Test only: `tests/hiddenPages.test.ts`

- [ ] **Step 1: Write the test**

```ts
describe('raw↔visible 往返', () => {
  function subsets<T>(items: T[]): T[][] {
    return items.reduce<T[][][]>(
      (acc, item) => [...acc, ...acc.map(set => [...set, item])],
      [[]]
    )
  }

  it('任意隐藏集合下,可见页的原始索引与可见索引互为逆映射', () => {
    for (let size = 1; size <= 6; size += 1) {
      const pages = Array.from({ length: size }, (_, index) => `p${index}`)
      for (const hidden of subsets(pages)) {
        const hiddenRefs = new Set(hidden)
        if (hiddenRefs.size === pages.length) continue

        pages.forEach((page, raw) => {
          if (hiddenRefs.has(page)) return
          expect(
            rawIndexForVisible(
              pages,
              hiddenRefs,
              visibleIndexForRaw(pages, hiddenRefs, raw)
            )
          ).toBe(raw)
        })

        for (let visible = 0; visible < pages.length - hiddenRefs.size; visible += 1) {
          expect(
            visibleIndexForRaw(
              pages,
              hiddenRefs,
              rawIndexForVisible(pages, hiddenRefs, visible)
            )
          ).toBe(visible)
        }
      }
    }
  })

  it('越界的可见索引夹到首尾可见页', () => {
    const pages = ['p0', 'p1', 'p2', 'p3']
    const hiddenRefs = new Set(['p1', 'p2'])
    expect(rawIndexForVisible(pages, hiddenRefs, -5)).toBe(0)
    expect(rawIndexForVisible(pages, hiddenRefs, 99)).toBe(3)
  })

  it('全部隐藏时两个方向都返回 0', () => {
    const pages = ['p0', 'p1']
    const hiddenRefs = new Set(pages)
    expect(rawIndexForVisible(pages, hiddenRefs, 0)).toBe(0)
    expect(visibleIndexForRaw(pages, hiddenRefs, 0)).toBe(0)
  })
})
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/hiddenPages.test.ts`
Expected: PASS — this pins existing behaviour (the test is the deliverable of this task).

- [ ] **Step 3: Commit**

```bash
git add tests/hiddenPages.test.ts
git commit -m "test: pin the raw and visible index round trip"
```

---

### Task 8: Boundary prompt accessibility, wheel pass-through, and notice stacking

**Files:**
- Modify: `src/renderer/src/components/VolumeBoundaryPrompt.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx` (notice positions)

**Interfaces:**
- No new exported symbols. `VolumeBoundaryPrompt` keeps its props.

- [ ] **Step 1: Make the boundary card an accessible group with tooltips and a working wheel**

In `src/renderer/src/components/VolumeBoundaryPrompt.tsx`, the card container:

- gains `role="group"` and `aria-label="卷切换提示"`,
- loses `onWheel={event => event.stopPropagation()}` so the wheel reaches the reader root (scroll mode scrolls the list, page/double mode turns the page).

The two volume buttons gain a `title` with the untruncated label:

```tsx
<button type="button" title={`上一卷：${previous.title}`} …>
<button type="button" title={`下一卷：${next.title}`} …>
```

- [ ] **Step 2: Stack the cover notice above the boundary card**

In `src/renderer/src/components/ReaderView.tsx`, replace the current `undoToastBottom` constant with:

```ts
const boundaryVisible = showPrev || showNext
const coverNoticeBottom = boundaryVisible ? 148 : 96
const undoToastBottom = boundaryVisible
  ? coverNotice
    ? 180
    : 168
  : coverNotice
    ? 148
    : 116
```

and give the cover notice element that offset instead of the `bottom-24` class:

```tsx
{coverNotice && (
  <div
    role="status"
    className="pointer-events-none absolute left-1/2 z-30 -translate-x-1/2 rounded-[3px] border border-paper/15 bg-paper/95 px-3 py-1.5 text-[10px] tracking-[.06em] text-ink shadow-menu"
    style={{ bottom: `${coverNoticeBottom}px` }}
  >
    {coverNotice}
  </div>
)}
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npm run build`
Expected: both succeed.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/VolumeBoundaryPrompt.tsx src/renderer/src/components/ReaderView.tsx
git commit -m "fix: make the volume boundary prompt accessible and unblock the wheel"
```

- [ ] **Step 5: Manual acceptance (GUI; report the result)**

1. Scroll mode, at the end of a volume with a following volume: the card is visible; the mouse wheel over the card still scrolls the page list; the wheel over the card in single-page mode turns the page.
2. The card announces itself as a group; hovering a truncated title shows the full title.
3. Trigger the cover notice ("设为封面") while the boundary card is visible: the notice sits above the card and does not overlap it; the undo toast sits above both.

---

### Task 9: The boundary card appears right after jumping to the end of a volume

**Files:**
- Modify: `src/renderer/src/components/ReaderView.tsx` (the `Virtuoso` usage and `jumpToPage`)

**Interfaces:**
- No new exported symbols.

- [ ] **Step 1: Re-evaluate "at end" when the list height changes**

In `src/renderer/src/components/ReaderView.tsx`, the `Virtuoso` element gains a `totalListHeightChanged` callback (react-virtuoso 4 supports it):

```tsx
totalListHeightChanged={() => {
  requestAnimationFrame(() => paintProgress(false, true))
}}
```

`paintProgress` recomputes `scrollAtEnd` from the scroller geometry, so the boundary card appears as soon as the list settles, without waiting for another wheel or scroll event.

- [ ] **Step 2: Repaint once after a jump**

In `jumpToPage`, the scroll branch appends, right after `virtuosoRef.current?.scrollToIndex({ index, align: 'start' })`:

```ts
requestAnimationFrame(() => paintProgress(false, true))
```

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npm run build`
Expected: both succeed.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/ReaderView.tsx
git commit -m "fix: show the volume boundary card right after jumping to the end"
```

- [ ] **Step 5: Manual acceptance (GUI; report the result)**

Scroll mode, open a volume that has a following volume, press `G`, jump to the last page: the "下一卷" card appears without an extra scroll gesture; scrolling away and back shows it again.

---

### Task 10: Keyboard focus stays in the hidden-pages panel after a single restore

**Files:**
- Modify: `src/renderer/src/components/HiddenPagesDialog.tsx`

**Interfaces:**
- No new exported symbols. `HiddenPagesDialog` keeps its props.

- [ ] **Step 1: Move focus to the next row after a restore**

In `src/renderer/src/components/HiddenPagesDialog.tsx`:

- add `const restoreAllRef = useRef<HTMLButtonElement>(null)` and put `ref={restoreAllRef}` on the "全部恢复" button,
- change `restore` to take the click event so it can find the neighbouring row:

```tsx
async function restore(
  event: React.MouseEvent<HTMLButtonElement>,
  pageRef: string
): Promise<void> {
  if (busy) return
  // 行会在恢复后消失:先记下焦点应该去哪里
  const row = event.currentTarget.closest('li')
  const sibling =
    row?.nextElementSibling ?? row?.previousElementSibling ?? null
  const next =
    sibling?.querySelector<HTMLButtonElement>('button:not([disabled])') ??
    restoreAllRef.current
  setBusy(true)
  try {
    await onRestore(pageRef)
  } finally {
    setBusy(false)
  }
  if (next?.isConnected) next.focus()
}
```

- the row button calls `onClick={event => void restore(event, page.pageRef)}`.

- [ ] **Step 2: Verify**

Run: `npm run typecheck && npm run build`
Expected: both succeed.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/src/components/HiddenPagesDialog.tsx
git commit -m "fix: keep keyboard focus in the hidden pages panel after a restore"
```

- [ ] **Step 5: Manual acceptance (GUI; report the result)**

Open the hidden-pages panel with at least three hidden pages, press `Tab` to a row's "恢复" button, press it: focus moves to the next row's "恢复" button (not to the page body); restoring the last remaining row closes the panel without leaving focus on a detached element.
