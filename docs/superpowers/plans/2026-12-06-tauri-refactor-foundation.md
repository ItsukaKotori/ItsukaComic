# ItsukaComic Tauri Refactor — Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the Tauri v2 app so it boots, resolves the existing data directory, migrates `library.sqlite` to schema v8, loads the real library snapshot, and persists settings — without touching the Electron app's behaviour.

**Architecture:** A new `src-tauri` Rust crate owns the data layer: path resolution, SQLite open/migration, snapshot queries, settings, and best-effort migration of Electron's localStorage. The renderer stays React; a small Tauri bridge installed as `window.comic` is the only renderer change. The Electron build keeps working untouched until the final release plan deletes it.

**Tech Stack:** Tauri 2.13 (stable), Rust 1.100.1, rusqlite 0.43 (bundled SQLite), serde/serde_json, ICU4X collator, rusty-leveldb 4, React 18, Vite 8, Vitest 5, Node 22, npm (`package-lock.json`).

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` — read §1–§8, §11 and §12 before starting.

**Plan position:** Plan 1 of 4. Later plans: Library (scanning/watcher/library mutations), Reading (images/protocol/PDF/EPUB/archives), Release (updater/signing/CI/parity/delete Electron).

## Global Constraints

- macOS 13.3+ and arm64 only; `bundle.macOS.minimumSystemVersion` is `13.3`.
- Tauri 2 stable; identifier `com.itsuka.comic`; productName `ItsukaComic`; version `0.6.0`.
- Data directory rule, in priority order: non-blank `ITSUKA_DATA_DIR` (resolved to an absolute path) → unpackaged/debug build appends `-dev` → `~/Library/Application Support/ItsukaComic`.
- SQLite schema v8 = v7 + `settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`; `PRAGMA user_version` is `8`; every v1–v7 migration must still run.
- Pragmas on every connection: `foreign_keys = ON`, `journal_mode = WAL`, `busy_timeout = 5000`.
- No Node sidecar, no new user-facing features, no renderer business-logic changes. The renderer keeps `window.comic` as its only backend contract.
- Electron scripts (`npm run dev`, `npm run build`, `npm run dist`, `npm run test`) must stay green and unchanged until Plan 4.
- npm is the package manager (`package-lock.json` is tracked; `pnpm-lock.yaml` is not).
- Chinese UI copy and Chinese error messages where the Electron app has them.
- Commits after every task; do not commit generated fixtures or benchmark output under `/tmp`.

## Review Focus

- A blank or whitespace-only `ITSUKA_DATA_DIR` must be treated as unset, in both packaged and dev modes — Task 4 test `treats_blank_env_dir_as_unset`.
- A database written by a newer app (`user_version > 8`) must fail with the existing Chinese message and must not be modified — Task 5 test `rejects_newer_schema_without_touching_data`.
- A corrupt `library.sqlite` must be quarantined as `library.sqlite.corrupt-<millis>` (plus `-wal`/`-shm`) and a fresh database opened, so the app still launches — Task 5 test `quarantines_corrupt_database_and_reopens`.
- A missing or unreadable Electron `Local Storage/leveldb` must not block first launch; preferences fall back to defaults — Task 9 test `first_run_succeeds_without_local_storage`.
- An empty database must return `{ watchedFolders: [], comics: [], series: [] }`, not an error — Task 8 test `empty_database_returns_empty_snapshot`.

---

### Task 1: Branch and synthetic fixture generator

**Files:**
- Create: `tools/gen-fixtures.mjs`
- Create: `tools/sample-memory.sh`
- Modify: `.gitignore` (add `tests/fixtures/generated/` if the generator is ever pointed inside the repo)

**Interfaces:**
- Produces CLI: `node tools/gen-fixtures.mjs --out <dir> [--series N] [--volumes-per-series N] [--quick]`.
  - Default: 5,000 series × 4 volumes = 20,000 volumes.
  - `--quick`: 20 series × 4 volumes, for smoke checks.
  - Output layout:
    - `<out>/library/系列0001/第1卷/001.webp`, `002.webp` (1600×2400 WebP), `第2卷.pdf` (2 pages), `第3卷.epub` (image-only), `第4卷/001.webp`, `002.webp`.
    - `<out>/pdf/200-page.pdf` (200 pages, 800×1200 pt, Latin text + rectangles + one page with semi-transparent shapes).
    - `<out>/strip/500-pages/001.webp` … `500.webp` (1600×2400).
    - `<out>/epub/text.epub`, `fixed.epub`, `images.epub`.
  - Exit non-zero with a list of missing/short files when any count is wrong.
- Produces `tools/sample-memory.sh <pid> <seconds>`: prints one line per second `epoch,rss_kb` and a final `max_rss_kb=<n>`.

- [ ] **Step 1: Create the `tauri` branch**

Run: `git checkout -b tauri`
Expected: branch `tauri` at the current `main` commit.

- [ ] **Step 2: Write `tools/gen-fixtures.mjs`**

Use `sharp` for WebP generation (one 1600×2400 base image, copied per page), `pdf-lib` for the 200-page PDF, and `yazl` for the three EPUBs. Image-only EPUB: OPF spine of 2 `<item>` images. Text EPUB: 3 XHTML chapters. Fixed EPUB: 2 XHTML pages with `rendition:layout pre-paginated` and a viewport meta. Keep the script dependency-free beyond packages already in `package.json`.

- [ ] **Step 3: Run quick generation and check counts**

Run: `node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures-quick --quick`
Expected: exit 0; output ends with `series=20 volumes=80 pdf_pages=200 strip_pages=500 epub=3`.

- [ ] **Step 4: Run full generation**

Run: `node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures`
Expected: exit 0; output ends with `series=5000 volumes=20000 pdf_pages=200 strip_pages=500 epub=3`.

- [ ] **Step 5: Write `tools/sample-memory.sh`**

Use `ps -o rss= -p "$pid"` in a loop and `sleep 1`; on macOS also print `footprint "$pid"` max if the tool exists. Kill the loop on `SIGINT` and still print `max_rss_kb`.

- [ ] **Step 6: Smoke-test the sampler**

Run: `sleep 30 & tools/sample-memory.sh $! 3`
Expected: three `epoch,rss_kb` lines and a `max_rss_kb=` line.

- [ ] **Step 7: Commit**

```bash
git add tools/gen-fixtures.mjs tools/sample-memory.sh .gitignore
git commit -m "test: add synthetic library fixtures and memory sampler"
```

---

### Task 2: Record the Electron baseline

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-06-electron-baseline.md`
- Create: `tools/measure-baseline.sh`

**Interfaces:**
- Produces `tools/measure-baseline.sh <app-binary> <data-dir> <fixture-root>`: launches the app with `ITSUKA_DATA_DIR` and `ITSUKA_FIXTURE_ROOT`, waits 60 s, samples idle RSS for 10 s, prints `du -sh` of the `.app`, and leaves the app running for the peak-memory step.
- Produces the baseline table with these exact columns: metric, value, how measured.

- [ ] **Step 1: Build the Electron app**

Run: `npm run dist`
Expected: `dist/mac-arm64/ItsukaComic.app` exists.

- [ ] **Step 2: Write and run the launcher**

Run: `tools/measure-baseline.sh "$PWD/dist/mac-arm64/ItsukaComic.app/Contents/MacOS/ItsukaComic" "$(mktemp -d)" /tmp/itsuka-fixtures/library`
Expected: app launches and prints `app_pid=<pid>`, `idle_rss_kb=<n>`, `app_size=<du>`.

- [ ] **Step 3: Measure reading peak**

With the app running, run `tools/sample-memory.sh <pid> 180` in the background. Open `/tmp/itsuka-fixtures/pdf/200-page.pdf` through the app's library and flip all 200 pages. Then add `/tmp/itsuka-fixtures/strip` as a second watched folder through the app's settings, open `500-pages`, and scroll it end to end. Record `max_rss_kb`.
Expected: one peak number per scenario.

- [ ] **Step 4: Measure cold start and scan**

Stopwatch three cold launches to the library grid; record the median. Delete the data dir, relaunch with the fixture root, and time until the library grid shows 5,000 series; record the median.
Expected: two numbers in seconds.

- [ ] **Step 5: Write the baseline document**

Fill the table with: dmg/app size, cold start, idle RSS, PDF peak, strip peak, scan time, memory 30 s after closing the reader. Note the machine (Apple Silicon model), macOS version, and that samples are synthetic.

- [ ] **Step 6: Commit**

```bash
git add tools/measure-baseline.sh docs/superpowers/benchmarks/2026-12-06-electron-baseline.md
git commit -m "docs: record the Electron performance baseline"
```

---

### Task 3: Tauri scaffold with a placeholder frontend

**Files:**
- Create: `src-tauri/Cargo.toml`
- Create: `src-tauri/build.rs`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/src/lib.rs`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/capabilities/default.json`
- Create: `src-tauri/icons/*` (generated)
- Create: `src-tauri/placeholder/index.html`
- Modify: `package.json` (dev dependency + `tauri` script)

**Interfaces:**
- Produces crate `itsuka_comic_lib` with `pub fn run()`.
- Produces `src-tauri/Cargo.toml` with `tauri = { version = "2", features = [] }`, `serde`/`serde_json`, `tauri-build` as a build dependency.
- Produces `tauri.conf.json` with `productName: "ItsukaComic"`, `version: "0.6.0"`, `identifier: "com.itsuka.comic"`, window label `main`, 1600×1000, min 900×600, `titleBarStyle: "Overlay"`, `hiddenTitle: true`, `trafficLightPosition {x:16,y:16}`, `backgroundColor: "#F5EEE2"`, `bundle.targets: ["app", "dmg"]`, `bundle.macOS.minimumSystemVersion: "13.3"`, `frontendDist: "placeholder"` for this task.
- Produces capabilities with `core:default` only.

- [ ] **Step 1: Install the Tauri CLI**

Run: `npm install -D @tauri-apps/cli@^2.13`
Expected: `package.json` devDependencies contains `@tauri-apps/cli`; lockfile updated.

- [ ] **Step 2: Add the `tauri` script**

Run: `npm pkg set scripts.tauri="tauri"`
Expected: `npm run tauri -- --version` prints a 2.x version.

- [ ] **Step 3: Generate icons**

Run: `npm run tauri -- icon build/icon.png`
Expected: `src-tauri/icons/icon.icns`, `icon.png`, and the `32x32.png`/`128x128.png` set exist. If the CLI requires `tauri.conf.json` first, create that file in Step 5 and re-run this step; keep only the desktop icon set and delete generated `android/`/`ios/` directories.

- [ ] **Step 4: Create the crate files**

`main.rs` calls `itsuka_comic_lib::run()`; `lib.rs` builds a default Tauri app with `tauri::generate_context!()`. `Cargo.toml` uses crate-type `["staticlib", "cdylib", "rlib"]` and lib name `itsuka_comic_lib`.

- [ ] **Step 5: Create `tauri.conf.json`, capabilities, and placeholder**

The placeholder page shows `ItsukaComic bootstrap` on `#F5EEE2`; it must not import renderer code.

- [ ] **Step 6: Compile**

Run: `cargo check --manifest-path src-tauri/Cargo.toml`
Expected: no errors or warnings.

- [ ] **Step 7: Build the debug app**

Run: `npm run tauri -- build --debug`
Expected: `src-tauri/target/debug/bundle/macos/ItsukaComic.app` exists and opens the placeholder window.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json src-tauri
git commit -m "build: add the Tauri app scaffold"
```

---

### Task 4: Data directory resolution

**Files:**
- Create: `src-tauri/src/paths.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod paths;`)

**Interfaces:**
- Produces:
```rust
pub const DEV_DATA_DIR_SUFFIX: &str = "-dev";
pub fn default_data_dir(home: &Path) -> PathBuf;
pub fn resolve_data_dir(packaged: bool, default_path: &Path, env_dir: Option<&str>) -> PathBuf;
```
`default_data_dir` returns `<home>/Library/Application Support/ItsukaComic`.
`resolve_data_dir` matches `src/main/userDataDir.ts` exactly, including `resolve()` semantics for relative env values.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/src/paths.rs`, add tests mirroring `tests/userDataDir.test.ts`:
- `appends_dev_suffix_when_unpackaged`
- `keeps_default_when_packaged`
- `env_dir_wins_and_resolves_relative_paths`
- `treats_blank_env_dir_as_unset`

Use `/Users/u/Library/Application Support/ItsukaComic` as the default and assert `"/tmp/lib"` / `resolve("rel/data")` for env values.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml paths`
Expected: FAIL — unresolved `paths` module.

- [ ] **Step 3: Implement `paths.rs`**

Trim the env value; use it only when non-empty. For relative env values, join with `std::env::current_dir()` and normalise, matching Node's `path.resolve`. For the dev suffix, append to the default path as an `OsString`/`PathBuf` extension, not `with_extension`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml paths`
Expected: 4 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/paths.rs src-tauri/src/lib.rs
git commit -m "feat: resolve the ItsukaComic data directory in Rust"
```

---

### Task 5: Schema v8 and database open

**Files:**
- Create: `src-tauri/src/library/mod.rs`
- Create: `src-tauri/src/library/schema.rs`
- Create: `src-tauri/src/library/open.rs`
- Create: `src-tauri/src/library/migrate.rs`
- Create: `src-tauri/src/library/error.rs`
- Modify: `src-tauri/Cargo.toml` (`rusqlite` bundled, `dirs`, `thiserror`, `tempfile` dev-dep)
- Modify: `src-tauri/src/lib.rs`
- Test: `src-tauri/tests/library_open.rs`
- Test helper: `src-tauri/tests/common/mod.rs`

**Interfaces:**
- Produces:
```rust
pub const SCHEMA_VERSION: i64 = 8;
pub fn create_schema(conn: &Connection) -> rusqlite::Result<()>;          // full v8 DDL
pub fn migrate_v7_to_v8(conn: &Connection) -> rusqlite::Result<()>;       // adds settings
pub fn init_schema(conn: &mut Connection, legacy_json: &Path) -> Result<(), LibraryError>;
pub fn open_library(path: &Path, legacy_json: &Path) -> Result<Connection, LibraryError>;
```
- `LibraryError` variants: `Sqlite(rusqlite::Error)`, `Io(std::io::Error)`, `UnsupportedVersion(i64)`, `Migration(String)`. `UnsupportedVersion` displays exactly:
  `unsupported database version <n>：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开`
- `open_library` creates the parent directory, opens with the three pragmas, quarantines a corrupt file, calls `init_schema`, and returns the connection.
- `init_schema` handles version `0` (create schema) and `7` (add settings); versions `1..=6` return `LibraryError::Migration("migration v1-v6 not implemented yet")` until Tasks 6–7 fill them in.
- `create_schema` includes every v7 table/index from `src/main/libraryStore.ts:348-432` plus `HIDDEN_PAGES_DDL` from `src/main/hiddenPagesStore.ts`, and `settings`.

- [ ] **Step 1: Write the failing tests**

In `src-tauri/tests/library_open.rs`:
- `fresh_database_creates_v8_schema`: open a temp path; assert `PRAGMA user_version == 8`, `settings` exists, `watched_folders` exists.
- `v7_database_gains_settings_and_keeps_data`: create a v7 database with `tests/common` helper, insert one series and one comic, open; assert `settings` exists, `user_version == 8`, and the comic row is still there.
- `quarantines_corrupt_database_and_reopens`: write `not a sqlite file` to `library.sqlite`, open; assert a `library.sqlite.corrupt-*` file exists and the new database is usable.
- `rejects_newer_schema_without_touching_data`: create a database, set `PRAGMA user_version = 9`, insert a marker row in `watched_folders`, open; assert the error message above and the marker row still present.
- `sets_required_pragmas`: assert `journal_mode` is `wal`, `foreign_keys` is `1`, `busy_timeout` is `5000`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_open`
Expected: FAIL — unresolved `library` module.

- [ ] **Step 3: Implement the schema, error, and open modules**

Copy the v7 DDL verbatim (column names, defaults, foreign keys, partial unique indexes, `COLLATE NOCASE`) and append:
```sql
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```
`migrate_v7_to_v8` runs inside the caller's transaction and is idempotent. SQLite opens lazily, so probe corruption after opening: apply `PRAGMA busy_timeout = 5000` **before** the probe, then run `SELECT count(*) FROM sqlite_master` (not just `PRAGMA schema_version`, which only reads the header). On `ErrorCode::NotADatabase` **or** `ErrorCode::DatabaseCorrupt`, rename `path`, `path-wal`, `path-shm` to `<name>.corrupt-<millis>` (swallow individual rename errors), reopen, and re-apply the pragmas. Add a test with a valid SQLite header but a corrupt schema page. `init_schema` follows `libraryStore.ts:435-508`: version check, `BEGIN IMMEDIATE`, chain, `PRAGMA user_version = 8`, `COMMIT`, rollback on error.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_open`
Expected: 5 passing.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/src src-tauri/tests
git commit -m "feat: open the library database at schema v8"
```

---

### Task 6: Migrations v1–v4

**Files:**
- Create: `src-tauri/src/library/natural_sort.rs`
- Modify: `src-tauri/src/library/migrate.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Modify: `src-tauri/Cargo.toml` (`uuid` with `v4`)
- Test: `src-tauri/tests/library_migrations.rs`
- Test: `src-tauri/src/library/natural_sort.rs` (unit)
- Test helper: `src-tauri/tests/common/mod.rs` (legacy schema builders)

**Interfaces:**
- Produces:
```rust
pub fn migrate_v1_to_v2(conn: &Connection) -> rusqlite::Result<()>;  // groupExistingComics
pub fn migrate_v2_to_v3(conn: &Connection) -> rusqlite::Result<()>;  // sort_order
pub fn migrate_v3_to_v4(conn: &Connection) -> rusqlite::Result<()>;  // bookmarks
pub fn group_existing_comics(conn: &Connection) -> rusqlite::Result<()>;
pub fn assign_initial_sort_order(conn: &Connection) -> rusqlite::Result<()>;
pub fn natural_compare(a: &str, b: &str) -> Ordering;
```
- `init_schema` stays temporary in this task: versions 1–6 still return `LibraryError::Migration(...)`. Task 6 tests call the three migration functions directly inside a transaction. Task 7 wires the complete v1–v7 chain into `init_schema`; wiring a partial chain now would always roll back at v5 and could not be tested end to end.
- For versions 5–7, Task 7 replaces the temporary branch.

- [ ] **Step 1: Write the failing natural-sort unit tests**

In `natural_sort.rs`: `orders_numbers_by_value` (`第2卷` < `第10卷`), `prefixes_shorter_first` (`a` < `a2`), `leading_zeros_break_ties` (`01` after `1`), `is_case_insensitive` (`A` == `a`).

- [ ] **Step 2: Run the natural-sort tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml natural_sort`
Expected: FAIL — unresolved module/function.

- [ ] **Step 3: Implement natural sort**

Port `src/shared/naturalSort.ts` exactly, including the leading-zero tie-break (`rawA < rawB` when numeric values are equal).

- [ ] **Step 4: Run the natural-sort tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml natural_sort`
Expected: 4 passing.

- [ ] **Step 5: Write the failing migration tests**

In `src-tauri/tests/library_migrations.rs`, call the migration functions directly inside a transaction (do not use `open_library`; the full chain is wired in Task 7):
- `v1_groups_volumes_into_series`: build a v1 database with two volumes under `/lib/系列A` and one watched folder `/lib/系列A/第1卷`; run `migrate_v1_to_v2`; assert both comics have `series_path = /lib/系列A`, one series row exists, and the watched folder is now `/lib/系列A`.
- `v1_single_volume_under_watched_root_stays_own_series`: one volume at `/lib/单卷` with watched root `/lib/单卷`; assert `series_path = /lib/单卷`.
- `v2_adds_sort_order_naturally`: insert `第1卷`, `第2卷`, `第10卷`; run `migrate_v2_to_v3`; assert `sort_order` is `0,1,2` in that order.
- `v3_adds_bookmarks_table`: run `migrate_v3_to_v4`; assert `bookmarks` exists with the v4 columns and primary key.
- `v3_to_v4_preserves_comic_pages`: insert a comic with pages; run `migrate_v3_to_v4`; assert the comic and its `comic_pages` rows survive.

- [ ] **Step 6: Run the migration tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_migrations`
Expected: FAIL — unresolved functions.

- [ ] **Step 7: Implement the v1–v4 chain**

Port `groupExistingComics`, `assignInitialSortOrder`, `migrateSortOrder`, and `migrateBookmarks` from `libraryStore.ts`. Use the `uuid` crate with `v4` for `series_id` (also needed by Task 7). `assign_initial_sort_order` uses `natural_compare`. Do not wire these into `init_schema` yet.

- [ ] **Step 8: Run the migration tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_migrations`
Expected: 5 passing.

- [ ] **Step 9: Commit**

```bash
git add src-tauri/src src-tauri/tests src-tauri/Cargo.toml
git commit -m "feat: port library migrations v1 through v4"
```

---

### Task 7: Migrations v5–v7 and legacy JSON import

**Files:**
- Modify: `src-tauri/src/library/migrate.rs`
- Modify: `src-tauri/src/library/open.rs` (remove the temporary v5+ error)
- Test: `src-tauri/tests/library_migrations.rs` (extend)

**Interfaces:**
- Produces:
```rust
pub fn migrate_v4_to_v5(conn: &Connection) -> rusqlite::Result<()>;  // kind/locator/issue/bookmarks_v5
pub fn migrate_v5_to_v6(conn: &Connection) -> rusqlite::Result<()>;  // identity/metadata/tags
pub fn migrate_v6_to_v7(conn: &Connection) -> rusqlite::Result<()>;  // hidden_pages
pub fn import_legacy_json(conn: &Connection, path: &Path) -> Result<bool, LibraryError>;
```
- Backups before v6/v7/v8 are best-effort: checkpoint WAL when the mode is `wal`, copy the main file to `<path>.v5.bak` / `.v6.bak` / `.v7.bak`, log and continue on failure.

- [ ] **Step 1: Write the failing tests**

Extend `src-tauri/tests/library_migrations.rs`:
- `v4_to_v5_preserves_bookmarks_and_adds_columns`: build v4 with a bookmark; open; assert `kind = 'images'`, `bookmarks` has `id`, `locator`, `label`, and the old page bookmark survives.
- `v5_to_v6_assigns_series_ids_and_tags`: build v5 with a series and a comic; open; assert `series_id` is a non-empty UUID, `author_auto` defaults to `''`, and tags tables exist.
- `v6_to_v7_creates_hidden_pages`: assert `hidden_pages` and `idx_hidden_pages_page` exist.
- `v5_backup_is_written_before_migration`: assert `library.sqlite.v5.bak` exists and is a valid SQLite file.
- `legacy_json_imports_and_is_renamed`: create version 0 with a `library.json` containing `{ version: 1, watchedFolders: ["/lib"], comics: [...] }`; open; assert the comics and watched folder exist and `library.json.migrated-*` exists.
- `malformed_legacy_json_fails_closed`: malformed JSON; assert an empty library, zero rows in `comics`/`comic_pages`/`series`/`watched_folders`, and `library.json.corrupt-*` (Electron `importLegacy` parity, not an open error).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_migrations`
Expected: FAIL — unresolved functions.

- [ ] **Step 3: Implement the v5–v7 chain and legacy import**

Port `migrateV5`, `migrateV6`, `migrateV7`, `backupBeforeV6/V7`, and `importLegacy` from `libraryStore.ts`. Remove the temporary `migration v5+ not implemented yet` and `migration v1-v6 not implemented yet` branches from `init_schema`; the full chain is now live. The legacy JSON shape is `LegacyLibraryFile` in `libraryStore.ts:67-71`; map `imagePaths` into `comic_pages` and set `page_count`/`last_page_index` from it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test library_migrations`
Expected: 14 passing (8 from Task 6 + 6 new).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src src-tauri/tests
git commit -m "feat: port library migrations v5 through v7 and legacy import"
```

---

### Task 8: Library snapshot and golden parity

**Files:**
- Create: `src-tauri/src/library/snapshot.rs`
- Create: `src-tauri/src/library/collation.rs`
- Modify: `src-tauri/src/library/migrate.rs` (use `compare_paths` for the sort-order tie-break)
- Modify: `src-tauri/src/library/mod.rs`
- Modify: `src-tauri/Cargo.toml` (`icu = { version = "2", features = ["compiled_data", "sync"] }`, `sys-locale`)
- Test: `src-tauri/tests/snapshot_golden.rs`
- Test: `src-tauri/src/library/collation.rs` (unit)
- Test: `tests/goldenLibrarySnapshot.test.ts`
- Create: `tests/fixtures/library-v7.sql`
- Create: `tests/golden/library-snapshot.json`

**Interfaces:**
- Produces:
```rust
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot { pub watched_folders: Vec<String>, pub comics: Vec<ComicSummary>, pub series: Vec<SeriesSummary> }
pub fn get_snapshot(conn: &Connection) -> Result<LibrarySnapshot, rusqlite::Error>;
pub fn compare_paths(a: &str, b: &str) -> Ordering;  // ICU collator, system locale
```
- `ComicSummary` fields exactly match `src/shared/types.ts:10-28`; `SeriesSummary` flattens `SeriesMeta` and adds `volumes`.
- `get_snapshot` returns comics in `rowid` order, groups by `series_path`, sorts volumes by `sort_order`, then `natural_compare(title)` from Task 6, then `compare_paths(folder_path)`, filters out series with no volumes, and applies the effective tag source (`manual` when `tags_manual = 1`, else `auto`).
- Hidden-page visible counts are **not** applied in this plan; the golden fixture contains no hidden pages. Plan 2 adds them with tests.

- [ ] **Step 1: Write the failing collation tests**

In `collation.rs`: `orders_english_case_insensitively` (`a` < `B`), `orders_chinese_by_pinyin` (`阿` < `北`), `falls_back_to_bytewise_on_unknown_locale`.

- [ ] **Step 2: Write the failing golden tests**

- `tests/fixtures/library-v7.sql`: v7 DDL + `PRAGMA user_version = 7` + rows:
  - watched folders: `/fixtures/系列A`, `/fixtures/单卷系列`
  - series: `系列A` (manual tags, `tags_manual = 1`, year `2020`), `单卷系列` (`tags_manual = 0`, `year_auto = 2021`)
  - comics: `第1卷` (`sort_order = 1`, 2 pages), `第2卷` (`sort_order = 2`, 2 pages), `第10卷` (`sort_order = 3`, 2 pages), `单卷系列` (pdf, 12 pages, `sort_order = 0`)
  - tags `奇幻`, `冒险`; `系列A` manual `奇幻`, auto `冒险`; `单卷系列` auto `冒险`
  - one bookmark on `第1卷` page 0
- `tests/goldenLibrarySnapshot.test.ts`: build a temp DB from the SQL, open `LibraryStore`, compare `getSnapshot()` to `tests/golden/library-snapshot.json`; with `UPDATE_GOLDEN=1` write it.
- `src-tauri/tests/snapshot_golden.rs`: same SQL, `open_library`, `get_snapshot`, compare `serde_json::to_value` to the golden JSON.
- `src-tauri/tests/snapshot_golden.rs` also adds `empty_database_returns_empty_snapshot`: a fresh temp DB must serialize to exactly `{"watchedFolders":[],"comics":[],"series":[]}`.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test snapshot_golden` and `npm test -- tests/goldenLibrarySnapshot.test.ts`
Expected: FAIL — unresolved modules / missing golden file.

- [ ] **Step 4: Implement collation**

`compare_paths` builds one `icu::collator::Collator` in a `OnceLock` with `Collator::try_new(locale.into(), CollatorOptions::default())` from `sys_locale::get_locale()` (parse to `icu::locale::Locale`, fallback `en`), and returns bytewise comparison when construction fails. Replace the byte-order folder-path tie-break in `migrate.rs::assign_initial_sort_order` with `compare_paths` (Task 6 left it as a temporary divergence); add a migration test that `Vol 1`/`vol 1` ties follow the collator, not byte order.

- [ ] **Step 5: Implement the snapshot**

Port `getSnapshot`, `rowToSummary`, `rowToSeriesMeta`, `loadEffectiveTagsBySeries` from `libraryStore.ts:933-1028`. Use `serde` camelCase so the JSON matches the TypeScript types. Do not apply `visibleSummaryValues`; leave a `// Plan 2: hidden-page visible values` comment.

- [ ] **Step 6: Generate the golden file**

Run: `UPDATE_GOLDEN=1 npm test -- tests/goldenLibrarySnapshot.test.ts`
Expected: `tests/golden/library-snapshot.json` written with `watchedFolders` in rowid order, `series` volumes ordered `第1卷`, `第2卷`, `第10卷`, and `系列A.tags == ["奇幻"]`.

- [ ] **Step 7: Run all golden tests**

Run: `npm test -- tests/goldenLibrarySnapshot.test.ts` and `cargo test --manifest-path src-tauri/Cargo.toml --test snapshot_golden`
Expected: both pass, byte-identical JSON.

- [ ] **Step 8: Commit**

```bash
git add src-tauri tests/fixtures/library-v7.sql tests/golden tests/goldenLibrarySnapshot.test.ts
git commit -m "feat: port the library snapshot with golden parity"
```

---

### Task 9: Settings, first-run migration, and Electron localStorage

**Files:**
- Create: `src-tauri/src/library/settings.rs`
- Create: `src-tauri/src/library/local_storage.rs`
- Create: `src-tauri/src/library/first_run.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Modify: `src-tauri/Cargo.toml` (`rusty-leveldb`; promote `tempfile` to a runtime dependency for the copied store)
- Test: `src-tauri/tests/settings.rs`, `src-tauri/tests/first_run.rs`

**Interfaces:**
- Produces:
```rust
pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, SettingsError>;
pub fn set_setting(conn: &Connection, key: &str, value: Option<&str>) -> Result<(), SettingsError>;
pub fn validate_key(key: &str) -> Result<(), SettingsError>;  // 1..=4096 bytes, no control chars
pub fn decode_local_storage_entry(key: &[u8], value: &[u8]) -> Option<(String, String)>;
pub fn migrate_local_storage(conn: &Connection, data_dir: &Path) -> usize;  // best-effort count
pub fn run_first_run(conn: &Connection, data_dir: &Path) -> FirstRunReport;
```
- `FirstRunReport { local_storage: LocalStorageMigration }` with `LocalStorageMigration::{Done(usize), Skipped, AlreadyDone}`.
- Marker key: `migration.local-storage` = `done` or `skipped`.
- Imported keys: `itsuka.reading-mode`, `itsuka.reading-direction`, `itsuka.library-filters`, `itsuka.library-filters-collapsed`, and `itsuka.reader.<encoded volume>.<mode|direction|zoom|theme|font>`.
- Chromium localStorage key format: `_<origin>\x00<key-tag><key-bytes>` (the tag is `0x00` UTF-16LE or `0x01` Latin-1; our known keys are ASCII, so strip the tag and decode as UTF-8). Value prefix `0x00` = UTF-16LE, `0x01` = Latin-1 (ISO-8859-1); any other prefix falls back to UTF-8. This is the on-disk Chromium format (real-data smoke in Task 12 caught the earlier UTF-8/UTF-16BE assumption). Unknown keys are ignored.
- **Never open the live Electron store.** `rusty-leveldb` has no read-only mode: `DB::open` takes a LOCK and can rewrite the manifest/compact/delete files. Copy `<data_dir>/Local Storage/leveldb` into a `tempfile::TempDir` and open the copy; drop it afterwards.
- Marker rule: if the source `Local Storage` directory is absent, write `skipped`. If it exists but the copy/open/iterate fails (locked, corrupt, unparseable), return `Skipped` but leave the marker unset so the next launch retries; do not permanently lose preferences because of a transient lock.

- [ ] **Step 1: Write the failing settings tests**

In `src-tauri/tests/settings.rs`:
- `round_trips_a_value`
- `deleting_a_missing_key_is_ok`
- `rejects_empty_key`, `rejects_overlong_key`, `rejects_control_characters`
- `reads_back_the_exact_value` (including Chinese and newlines)

- [ ] **Step 2: Write the failing first-run tests**

In `src-tauri/tests/first_run.rs`:
- `first_run_succeeds_without_local_storage`: temp data dir with no `Local Storage`; assert `Skipped`, marker `skipped`, and a second call returns `AlreadyDone`.
- `present_but_unreadable_store_is_retried`: create `Local Storage/leveldb` with garbage; assert `Skipped` and no marker, and that a second call still attempts (marker still absent).
- `imports_long_cjk_volume_keys`: build a per-volume key longer than 128 bytes from a CJK path and assert it round-trips through settings and first-run import.
- `first_run_is_idempotent`: call twice; assert the marker and no duplicate rows.
- `decodes_latin1_value`, `decodes_utf16le_value`, `decodes_the_real_chromium_scroll_value` (`_file://\x00\x01itsuka.reading-mode` + `\x01scroll` → `("itsuka.reading-mode", "scroll")`), `ignores_unknown_keys`, `returns_none_for_malformed_entry` (unit tests in `local_storage.rs`).

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings --test first_run`
Expected: FAIL — unresolved modules.

- [ ] **Step 4: Implement settings**

Use `INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`; delete when `value` is `None`. Validate keys before touching the database.

- [ ] **Step 5: Implement the localStorage decoder and migration**

Copy the flat `leveldb/` directory into a `tempfile::TempDir`, then use `rusty_leveldb` iteration over the **copy**. For each key starting with `_`, strip the origin and the `\x00` tag (key bytes are UTF-16LE for tag `0x00`, Latin-1 for tag `0x01`), decode the value prefix (`0x00` UTF-16LE, `0x01` Latin-1), and keep only the known keys. The source directory is never opened or written. Return `0` on any `Err`, log unexpected `set_setting` failures to `stderr`, and signal whether the source was absent (skip) or present-but-unreadable (retry) to the first-run orchestrator.

- [ ] **Step 6: Implement first-run orchestration**

Read the marker; if absent, call `migrate_local_storage`. Write `skipped` only when the source directory was absent; write `done` when the read succeeded (even with 0 imported keys); leave the marker unset on a present-but-unreadable store. Do not touch the database when the marker exists.

- [ ] **Step 7: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test settings --test first_run`
Expected: all passing.

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src src-tauri/tests src-tauri/Cargo.toml
git commit -m "feat: persist settings and migrate Electron localStorage"
```

---

### Task 10: Tauri state and commands

**Files:**
- Create: `src-tauri/src/state.rs`
- Create: `src-tauri/src/commands/mod.rs`
- Create: `src-tauri/src/commands/library.rs`
- Create: `src-tauri/src/commands/settings.rs`
- Modify: `src-tauri/src/lib.rs` (wire data dir, open, first run, state, invoke handler)
- Modify: `src-tauri/Cargo.toml` (`dirs` if not already)
- Test: `src-tauri/tests/commands.rs`

**Interfaces:**
- Produces:
```rust
pub struct AppState { pub db: Mutex<Connection> }
impl AppState { pub fn new(db: Connection) -> Self; }

#[tauri::command]
pub fn get_library(state: State<'_, AppState>) -> Result<LibrarySnapshot, String>;
#[tauri::command]
pub fn get_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String>;
#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: Option<String>) -> Result<(), String>;
```
- `lib.rs::run()` resolves the data dir from `dirs::home_dir()`, `std::env::var("ITSUKA_DATA_DIR")`, and `!cfg!(debug_assertions)` (the `packaged` flag; debug builds get the `-dev` suffix); opens `<data_dir>/library.sqlite` with `<data_dir>/library.json` as the legacy path; runs `run_first_run`; manages `AppState`; registers the three commands.

- [ ] **Step 1: Write the failing command tests**

In `src-tauri/tests/commands.rs`, call the pure functions behind the commands (factor `get_library(&AppState)` etc. so they do not require a Tauri runtime):
- `get_library_returns_the_snapshot`
- `set_then_get_setting_round_trips`
- `invalid_setting_key_is_an_error_string`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test commands`
Expected: FAIL — unresolved `state`/`commands`.

- [ ] **Step 3: Implement state and commands**

Keep the Tauri wrappers one line each: lock the mutex, call the library function, map errors to `String`. Do not hold the lock across an `await`; all commands are synchronous. On a poisoned mutex, log to `stderr` and `ROLLBACK` if `!conn.is_autocommit()` before returning the inner guard, so a panic mid-transaction cannot poison later commands.

- [ ] **Step 4: Wire `run()`**

Compute `default_data_dir(&home)`, `resolve_data_dir(!cfg!(debug_assertions), &default, env)`, `open_library`, `run_first_run`, `AppState::new`, `tauri::Builder::default().manage(state).invoke_handler(tauri::generate_handler![...])`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml --test commands`
Expected: 3 passing.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src src-tauri/tests
git commit -m "feat: expose library and settings commands"
```

---

### Task 11: Renderer bridge, Vite, and Tauri dev/build

**Files:**
- Create: `vite.config.ts`
- Create: `src/renderer/src/tauri/bridge.ts`
- Modify: `src/renderer/src/main.tsx`
- Modify: `src/renderer/src/env.d.ts`
- Modify: `src/renderer/index.html` (CSP `connect-src` adds `ipc: http://ipc.localhost comic:`; `ws://localhost:1420` must be injected only in Vite dev, never in the static production tag)
- Modify: `src-tauri/tauri.conf.json` (`frontendDist: "../dist"`, `devUrl: "http://localhost:1420"`, `beforeDevCommand: "npm run dev:web"`, `beforeBuildCommand: "npm run build:web"`)
- Modify: `package.json` (`@tauri-apps/api`, `vite`, scripts `dev:web`, `build:web`, `tauri:dev`, `tauri:build`)
- Test: `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces `src/renderer/src/tauri/bridge.ts`:
```ts
export async function installTauriBridge(): Promise<void>
```
It assigns `window.comic` with `getLibrary: () => invoke<LibrarySnapshot>('get_library')` and every other `ComicApi` method rejecting with `Error("not implemented in tauri yet: <method>")`.
- `main.tsx` bootstraps asynchronously: if `__TAURI_INTERNALS__` is present, install the bridge **before importing `App`**, then render; otherwise import/render immediately (Electron keeps working). A static `import { App }` would evaluate `api.ts` and read `window.comic` before the bridge exists, so use `const { App } = await import('./App')` after the bridge (or make `api.ts` lazy; prefer the dynamic import).

- [ ] **Step 1: Install the frontend dependencies**

Run: `npm install @tauri-apps/api@^2.13 && npm install -D vite@^8.4`
Expected: `package.json` contains both; `npm ls @tauri-apps/api vite` resolves.

- [ ] **Step 2: Write the failing bridge test**

In `tests/tauriBridge.test.ts`, mock `@tauri-apps/api/core` with `vi.mock`, call `installTauriBridge()`, assert `window.comic.getLibrary()` invokes `get_library`, and `window.comic.openComic('/x')` rejects with the not-implemented message.

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- tests/tauriBridge.test.ts`
Expected: FAIL — cannot find `./tauri/bridge`.

- [ ] **Step 4: Implement the bridge and bootstrap**

Use a `Proxy` over an explicit overrides object so unimplemented methods share one rejection path. Return `undefined` for unknown non-string properties and for `then` (never make the bridge a thenable). Add `getPathForFile` as a synchronous override that throws a clear error (its `ComicApi` return type is `string`, not a Promise). Add `__TAURI_INTERNALS__` to `env.d.ts` as `unknown`. In `main.tsx`, install the bridge first and only then `await import('./App')`, so `api.ts` never captures `undefined` for `window.comic`.

- [ ] **Step 5: Add Vite config and scripts**

`vite.config.ts`: root `src/renderer`, `base: './'`, `server.port = 1420`, `strictPort`, `build.outDir = '../../dist'`, `emptyOutDir`, React + Tailwind plugins, aliases `@shared`/`@renderer`. Add a `transformIndexHtml` plugin active only for `command === 'serve'` that appends `ws://localhost:1420` to `connect-src`; the static `index.html` keeps the production CSP free of dev endpoints (Electron bundles it too).
Scripts: `dev:web: "vite"`, `build:web: "vite build"`, `tauri:dev: "tauri dev"`, `tauri:build: "tauri build"`.

- [ ] **Step 6: Typecheck and build the web bundle**

Run: `npm run typecheck && npm run build:web`
Expected: both exit 0; `dist/index.html` and `dist/assets/*` exist.

- [ ] **Step 7: Run the Tauri dev app**

Run: `ITSUKA_DATA_DIR=$(mktemp -d) npm run tauri:dev`
Expected: the real React shell renders its empty-library state (or an existing library if you point `ITSUKA_DATA_DIR` at a populated data dir), and `window.comic.getLibrary()` returns the snapshot via Tauri IPC. This is the first end-to-end bridge check; Task 12 repeats it against a copy of real data.

- [ ] **Step 8: Commit**

```bash
git add vite.config.ts src/renderer package.json package-lock.json src-tauri/tauri.conf.json tests/tauriBridge.test.ts
git commit -m "feat: run the React renderer inside Tauri"
```

---

### Task 12: Debug build smoke test and handoff notes

**Files:**
- Modify: `src-tauri/tauri.conf.json` (only if smoke reveals a config issue)
- Create: `docs/superpowers/plans/2026-12-06-tauri-refactor-foundation.md` (this file — no changes expected)
- Create: `docs/superpowers/benchmarks/2026-12-06-tauri-foundation-smoke.md`

**Interfaces:**
- Produces a committed smoke record with the debug `.app` size, launch result, library row counts, and the exact command used.

- [ ] **Step 1: Build the debug app**

Run: `npm run tauri:build -- --debug`
Expected: `src-tauri/target/debug/bundle/macos/ItsukaComic.app` exists.

- [ ] **Step 2: Launch with a copy of real data**

Run the app with `ITSUKA_DATA_DIR` pointing at a copy of `~/Library/Application Support/ItsukaComic` (not the original), and `ITSUKA_FIXTURE_ROOT=/tmp/itsuka-fixtures/library`.
Expected: the library grid renders; series/volumes counts match the copy.

- [ ] **Step 3: Verify schema and settings**

Open the copied `library.sqlite` with `sqlite3`: `PRAGMA user_version` → `8`; `SELECT count(*) FROM settings` → at least `1` (the first-run marker).
Expected: both values.

- [ ] **Step 4: Record the smoke result**

Write `docs/superpowers/benchmarks/2026-12-06-tauri-foundation-smoke.md` with app size, launch command, library counts, and any visual differences from Electron.

- [ ] **Step 5: Confirm Electron is untouched**

Run: `npm test && npm run typecheck && npm run build`
Expected: all green; Electron build still produces `out/main/index.js`.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/benchmarks/2026-12-06-tauri-foundation-smoke.md src-tauri
git commit -m "docs: record the Tauri foundation smoke test"
```

---

## Self-Review Notes

- **Spec coverage:** data dir (Task 4), schema v8 + migrations (5–7), snapshot (8), settings + localStorage (9), commands (10), renderer bridge (11), smoke (12). Scanning/watcher, images/PDF/EPUB/archives, updater/signing, and Electron deletion are explicitly deferred to Plans 2–4.
- **Type consistency:** `LibrarySnapshot` field names match `src/shared/types.ts`; command names `get_library`/`get_setting`/`set_setting` are used identically in Rust and the bridge; `SCHEMA_VERSION = 8` appears in schema and tests.
- **Review Focus:** each line has a named test in the owning task.
- **Proportion:** the plan specifies interfaces, fixture rows, and assertions; DDL/migration bodies are referenced to `libraryStore.ts` rather than transcribed.
