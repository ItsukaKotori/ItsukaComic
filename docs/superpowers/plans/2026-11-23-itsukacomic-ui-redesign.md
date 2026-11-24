# ItsukaComic UI Redesign — 「纸与茶」Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the ItsukaComic renderer in the approved D2.5 「纸与茶」direction: warm paper, ink spine, tea-rose accent, 6px covers, restrained cat stamp, and a quiet dark reader.

**Architecture:** Keep the Electron main/preload/IPC and the existing reader data flow. Replace the hand-written renderer CSS with Tailwind CSS v4 theme tokens and Tailwind utilities, use Radix UI Dialog/DropdownMenu for accessible overlays, and use Lucide icons. Library state stays in the renderer; the library stays mounted behind the reader so scroll/search/sort survive opening and closing a comic.

**Tech Stack:** Electron 45, React 18, TypeScript 7, Vite 8 via electron-vite, react-virtuoso, Tailwind CSS v4 (`@tailwindcss/vite`), Radix UI (`@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`), Lucide React, clsx + tailwind-merge.

**Spec:** `.superpowers/brainstorm/16049-1795435981/content/paper-tea-v1.html` (approved D2.5 mockup; four screens, all interactions tested in the companion).

## Global Constraints

- Palette: paper `#F5EEE2`, paper-2 `#FAF5EC`, paper-3 `#EADFD0`, ink `#211C17`, ink-2 `#3C342B`, muted `#6F6558`, line `rgba(33,28,23,.14)`, line-strong `rgba(33,28,23,.26)`, tea `#9F4F48`, tea-hi `#873F39`, tea-soft `#D9A096`, reader `#0B0A08`.
- Type: display `Songti SC / STSong / Noto Serif SC`, body `PingFang SC / Hiragino Sans GB`.
- Radii: cover 6px, buttons 4px, stamp 3px. No pills, no gradients on paper, no violet.
- Copy: `本`, `读完`, `接着看`; no mascot name, no “小逸”, no “等你哦”.
- Keep all existing features: watch folders, scan, covers, search, sort, filters, progress, finish, missing, reader keyboard navigation, settings add/remove, progress saving.
- Add no invented features; the continue band uses existing `progress`, `lastReadAt`, `lastPageIndex`, `pageCount`.
- Accessibility: Radix dialog/menu semantics, visible focus rings, 44px tap targets where the desktop layout allows, keyboard Esc/⌘F, reduced-motion support.
- macOS window: `titleBarStyle: 'hiddenInset'`, traffic lights at 16/16, paper window background, draggable rail/header, no-drag controls.

## Review Focus

- A comic with `isMissing` must never open or enter the continue band; it stays visible only in “全部”.
- A finished comic must not appear in “在读” or the continue band.
- Search/sort/filter combinations must update both the header meta and the section count without showing a duplicate current comic.
- The reader must preserve progress saving and keyboard behavior after the chrome/page-width rewrite.
- The settings sheet must add/remove folders and update counts without losing dialog focus/escape behavior.

---

### Task 1: UI stack and design tokens

**Files:**
- Modify: `package.json`
- Modify: `electron.vite.config.ts`
- Replace: `src/renderer/src/styles.css`
- Create: `src/renderer/src/lib/cn.ts`

**Interfaces:**
- Produces: Tailwind theme utilities `bg-paper`, `text-ink`, `text-tea`, `font-display`, `rounded-cover`, `shadow-window`; `cn(...inputs: ClassValue[]): string`.

- [x] Install `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `lucide-react`, `clsx`, `tailwind-merge`; dev-install `tailwindcss`, `@tailwindcss/vite`.
- [x] Add `tailwindcss()` to the renderer plugins in `electron.vite.config.ts`.
- [x] Replace `styles.css` with `@import "tailwindcss";`, `@theme` tokens for the palette/type/radii/shadows, base body/root styles, paper-grain, drag regions, scrollbar, reader page-error, and sheet/fade keyframes.
- [x] Verify `npm run typecheck` and `npm run build` pass.

### Task 2: Pure library view model (TDD)

**Files:**
- Create: `src/renderer/src/lib/libraryView.ts`
- Create: `tests/libraryView.test.ts`

**Interfaces:**
- Produces:
  - `type ShelfFilter = 'all' | 'reading' | 'finished'`
  - `type SortKey = 'lastRead' | 'addedAt' | 'title'`
  - `getComicCounts(comics: ComicRecord[]): { total: number; reading: number; finished: number }`
  - `getCurrentComic(comics: ComicRecord[]): ComicRecord | null`
  - `getVisibleComics(comics: ComicRecord[], opts: { filter: ShelfFilter; query: string; sort: SortKey; excludeFolderPath?: string }): ComicRecord[]`
  - `formatRelative(iso: string | null, now?: number): string`

- [x] Write failing tests for counts, continue selection, filters, search, three sort modes, missing exclusion, exclude-current, and relative dates.
- [x] Run tests; expect failures.
- [x] Implement the pure functions using `naturalCompare` from `@shared/naturalSort`.
- [x] Run tests; expect pass.

### Task 3: Shared UI primitives

**Files:**
- Create: `src/renderer/src/components/ui/Button.tsx`
- Create: `src/renderer/src/components/BrandMark.tsx`
- Create: `src/renderer/src/components/CatStamp.tsx`

**Interfaces:**
- Produces: `<Button variant="primary" | "ink" | "ghost" | "icon">`; `<BrandMark size="sm" | "rail" />`; `<CatStamp className? />` using Lucide `Cat`.

- [x] Add the button variants with the approved heights, radii, hover/press/focus states.
- [x] Add the seal wordmark and the line-cat stamp.
- [x] Typecheck.

### Task 4: ComicCard

**Files:**
- Replace: `src/renderer/src/components/ComicCard.tsx`

**Interfaces:**
- Consumes: `ComicRecord`, `comicUrl`, `formatRelative`, `Button` (not required inside card).
- Produces: `<ComicCard comic={comic} onOpen={() => void} />`.

- [x] Render a keyboard-native `<button>` card with 3:4 cover, 6px radius, hover lift/zoom, title, meta, thin progress line.
- [x] Render the outline `读完` stamp for finished, a `已丢失` stamp for missing (disabled), and no progress for unread.
- [x] Verify missing cards are disabled and hover is suppressed.
- [x] Typecheck.

### Task 5: LibraryView and App route preservation

**Files:**
- Replace: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/renderer/src/api.ts` (only if a loading flag helper is needed; prefer passing `snapshot === null` from App)

**Interfaces:**
- Consumes: `getComicCounts`, `getCurrentComic`, `getVisibleComics`, `formatRelative`, `ComicCard`, `Button`, `BrandMark`.
- Produces: `<LibraryView comics loading onSettings onOpen />`.

- [x] Build the ink rail with 书架/在读/读完/设置 and the tea-rose active bar.
- [x] Build the fixed topbar: title/meta, underline search with ⌘F, Radix DropdownMenu sort, refresh.
- [x] Build the dark continue band with cover, title, page/progress, relative time, and `接着看`.
- [x] Build the grid, loading state, no-results state, and first-run empty state with the line cat.
- [x] Preserve library state/scroll by keeping the library mounted behind the reader in `App`.
- [x] Wire ⌘F, refresh spin, filter changes, counts, and open actions.
- [x] Typecheck.

### Task 6: Settings sheet with Radix Dialog

**Files:**
- Replace: `src/renderer/src/components/SettingsView.tsx`

**Interfaces:**
- Consumes: `LibrarySnapshot`, `api`, `Button`, `CatStamp`.
- Produces: `<SettingsView snapshot onClose />` rendered as an open Radix dialog.

- [x] Use `Dialog.Root open`, `Dialog.Portal`, overlay, content, title/description, close.
- [x] Render folder rows with last path segment, full path title, computed count, remove, add.
- [x] Render the scan-status line and the small cat stamp footer.
- [x] Verify Escape/overlay close, focus trap, add/remove calls, empty folder list.
- [x] Typecheck.

### Task 7: ReaderView chrome and page width

**Files:**
- Replace: `src/renderer/src/components/ReaderView.tsx`

**Interfaces:**
- Consumes: existing `OpenComicResult`, `comicUrl`, `pageProgress`, `isFinishedAt`, `Virtuoso`.
- Produces: reader with 680px page, dark cocoa chrome, tea-rose progress rail, back button, page count, keyboard hints.

- [x] Keep the size probing, progress painting, save scheduling, unload/visibility saves, and keyboard handlers unchanged in behavior.
- [x] Add a 92px Virtuoso header spacer, centered 680px pages, and 20px inter-page gaps.
- [x] Add top chrome (back/title/count/Esc), bottom hints, right progress rail, top progress line.
- [x] Stop propagation on chrome/back so click-to-hide still works on the page.
- [x] Verify save/restore and keyboard navigation with the existing tests plus a manual launch.
- [x] Typecheck.

### Task 8: Window chrome and final verification

**Files:**
- Modify: `src/main/index.ts`
- Modify: `src/renderer/index.html`
- Modify: `README.md` (feature list only if needed)

- [x] Set `titleBarStyle: 'hiddenInset'`, `trafficLightPosition: { x: 16, y: 16 }`, `backgroundColor: '#F5EEE2'`.
- [x] Add theme-color meta; keep CSP.
- [x] Run `npm run typecheck`, `npm test`, `npm run build`.
- [x] Launch with a temporary fixture root and inspect library, reader, settings, and empty state at 1600×1000 and 900×600.
- [x] Run a final self-review against the approved mockup and the Review Focus list.
