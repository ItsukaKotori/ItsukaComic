# Tauri Release, Updater and Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the Electron→Tauri migration: port the GitHub updater, add the startup-failure window, enforce CSP/permissions, replace the release pipeline (sign/notarize/rename/sha256), verify parity gates, then delete the Electron implementation and ship 0.6.0.

**Architecture:** Keep the React renderer and `ComicApi` contract. Implement update state/service/commands in Rust with `reqwest` (rustls) and `sha2`; use `tauri-plugin-opener` for Finder/release links. CI builds a signed Tauri `.app`, notarizes it, creates and notarizes the DMG, renames assets to the v0.5.1-compatible names, and publishes. Electron code is deleted only after the size, memory, 5,000-series and automated-parity gates pass.

**Tech Stack:** Tauri v2, Rust 2024, reqwest/rustls, sha2, serde, tauri-plugin-dialog, tauri-plugin-opener, GitHub Actions on macOS 15, hdiutil/notarytool.

**Spec:** `docs/superpowers/specs/2026-12-06-tauri-refactor-design.md` (§6.9–§6.11, §7–§10). Behavior reference: `src/main/updateService.ts`, `src/main/updateState.ts`, `src/shared/update.ts`, `src/main/startup*.ts`, `.github/workflows/build.yml`.

## Global Constraints

- macOS 13.3+, arm64 only; identifier `com.itsuka.comic`; productName `ItsukaComic`; release version `0.6.0`.
- Release assets must remain `ItsukaComic-mac-arm64.dmg` and `ItsukaComic-mac-arm64.dmg.sha256` (bare file names in the `.sha256`).
- Updater semantics unchanged: auto-check 5 s after launch, at most once per 24 h, user can disable; check/download only GitHub; verify sha256 before revealing; no auto-install; cancel supported.
- No Node sidecar. `ComicApi` signatures stay unchanged; only Tauri implementations change.
- Existing data directory and migration behavior stay unchanged; update-state file remains `<data_dir>/update-state.json` with `version: 1`.
- File access stays behind Rust commands/`comic://`; update downloads may only use `https://github.com/ItsukaKotori/ItsukaComic/...`.
- CSP, capabilities and opener permissions follow §6.11 exactly; do not add fs/asset protocol permissions.
- Electron code (`src/main`, `src/preload`, Electron configs/deps/scripts/tests) is deleted only in Task 9, after Task 8 gates.
- Every task commits; run `cargo fmt`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `npm test`, `npm run typecheck`, `npm run build:web` before its commit.

## Review Focus

1. A release/asset replaced mid-download: refresh at most once, never reveal an unverified file; checksum mismatch/cancel must leave no `.part` or target.
2. Auto-check throttling and dev behavior: 24 h window uses the injected clock; auto checks never run in debug builds; disabling auto-check persists.
3. Startup failure when the data dir/database cannot open: show the error window with the real data path, allow opening it, exit 1; if the window cannot load, fall back to a native dialog and still exit 1.
4. CSP/permissions: `comic://`, blob/data EPUB images, inline styles and dialog/opener still work; no fs/asset permission is granted; `open`/reveal only receives validated HTTPS URLs or the verified download path.
5. Signing/notarization: pdfium dylib is signed with the app, notarization is accepted and stapled, ad-hoc fallback produces a runnable app, and asset names/sha256 stay compatible.
6. Electron deletion gate: dmg ≤ 30 MB, `.app` ≤ 80 MB, idle memory ≤ 50% of the Electron baseline, 5,000-series CPU/RSS/fd stability, and all automated suites green before deletion.

---

### Task 1: Update version helpers and state store

**Files:**
- Create: `src-tauri/src/update/mod.rs`
- Create: `src-tauri/src/update/version.rs`
- Create: `src-tauri/src/update/state.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/state.rs`, `src-tauri/Cargo.toml`
- Test: `src-tauri/tests/update_state.rs`

**Interfaces:**
- Consumes: `crate::clock`, `crate::paths` conventions; `data_dir`.
- Produces:
```rust
pub const MAX_RELEASE_NOTES_LENGTH: usize = 20_000;
pub fn parse_version(value: &str) -> Option<[u64; 3]>;
pub fn compare_versions(a: &str, b: &str) -> i32;
pub fn is_newer_version(current: &str, latest: &str) -> bool;
pub fn parse_checksum(text: &str) -> Option<String>;
pub fn is_https_url(value: &str) -> bool;

#[derive(Clone, Serialize, Deserialize)] pub struct UpdateRelease { /* version, tag, name, release_url, published_at, asset_name, checksum_name, notes */ }
#[derive(Clone, Serialize, Deserialize)] pub struct CachedUpdate { /* UpdateRelease + zip_url, sha256_url */ }
pub struct UpdateStateStore { /* file_path, state */ }
impl UpdateStateStore {
    pub fn new(file_path: PathBuf) -> Self;
    pub fn get(&self) -> UpdateStateFile;
    pub fn set_auto_check(&self, enabled: bool);
    pub fn record_check(&self, latest: Option<CachedUpdate>, at: String);
    pub fn flush(&self);
}
```
- Serde is camelCase; `UpdateStateFile = {version:1, autoCheck, lastCheckAt, latest}`. Loading rejects other versions, renames corrupt files to `<file>.corrupt-<ms>`, sanitizes every field, validates HTTPS for `releaseUrl`/`zipUrl`/`sha256Url`, truncates notes, and dedupes nothing.
- Add `url = "2"` to `Cargo.toml`.

- [ ] **Step 1: Write failing tests** in `src-tauri/tests/update_state.rs`: `parses_and_compares_versions` (`v0.6.0`, suffix/prerelease handling, invalid → `None`); `parses_checksum_and_https_urls`; `state_round_trips_camel_case_json` (write, reload, compare JSON keys); `state_rejects_bad_shape_and_renames_corrupt`; `state_clamps_notes_and_ignores_unsafe_urls`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test update_state`** — expect unresolved module.
- [ ] **Step 3: Implement `version.rs`, `state.rs`, and module exports.** Reuse `clock::now_millis` for corrupt names; temp+rename flush; keep in-memory state on write failure.
- [ ] **Step 4: Run the test** — expect all passing.
- [ ] **Step 5: Wire `pub mod update;` and commit** `feat: add update version and state store`.

---

### Task 2: Update transport and release checking

**Files:**
- Create: `src-tauri/src/update/transport.rs`
- Create: `src-tauri/src/update/service.rs`
- Modify: `src-tauri/src/update/mod.rs`, `src-tauri/src/state.rs`, `src-tauri/Cargo.toml`
- Test: `src-tauri/tests/update_check.rs`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
```rust
pub enum UpdatePhase { Idle, Checking, UpToDate, Available, Downloading, Downloaded, Error } // kebab-case serde
pub struct UpdateStatus { phase, current_version, auto_check, latest: Option<UpdateRelease>, download: Option<UpdateDownloadProgress>, downloaded: Option<UpdateDownloaded>, error: Option<String> } // camelCase
pub struct UpdateOptions { current_version: String, state_path: PathBuf, downloads_dir: PathBuf, repo: (String, String), packaged: bool, now: Arc<dyn Fn() -> u128 + Send + Sync>, transport: Arc<dyn UpdateTransport> }
pub struct UpdateService { /* options, state, Mutex<RuntimeState>, listeners */ }
impl UpdateService {
    pub fn new(options: UpdateOptions) -> Self;
    pub fn get_status(&self) -> UpdateStatus;
    pub fn set_on_change(&self, listener: Arc<dyn Fn(UpdateStatus) + Send + Sync>);
    pub async fn check(&self, auto: bool) -> UpdateStatus;
    pub fn set_auto_check(&self, enabled: bool) -> UpdateStatus;
}
pub fn parse_release(payload: &serde_json::Value) -> Result<CachedUpdate, String>;
pub trait UpdateTransport: Send + Sync {
    fn fetch_json<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<serde_json::Value, String>>;
    fn fetch_text<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<String, String>>;
    fn download<'a>(&'a self, url: &'a str, part: &'a Path, cancel: Arc<AtomicBool>, progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync>) -> BoxFuture<'a, Result<(), DownloadError>>;
}
```
- `ReqwestTransport` uses `reqwest::Client` with rustls, GitHub `User-Agent: ItsukaComic`, no proxy reliance beyond defaults; streaming reads 64 KiB chunks and checks `cancel` between chunks.
- `check` mirrors `updateService.ts`: if a download is in flight return current status; dedupe concurrent checks; auto requires `packaged && auto_check` and skips when `now - lastCheckAt < 24h`; errors set phase `error` and a Chinese message; a non-newer release records `null` and phase `up-to-date`.
- Release parsing rejects drafts/prereleases, invalid tag/version, non-HTTPS `html_url`, empty `published_at`, and missing `ItsukaComic-mac-arm64.dmg` / `.dmg.sha256` assets.
- `crate::clock`: expose `pub(crate) fn iso_8601(millis: u128) -> String` so injected clocks produce the same format.

- [ ] **Step 1: Write failing tests** with a `FakeTransport` queue: `check_reports_newer_release_as_available`; `check_ignores_non_newer_and_records_up_to_date`; `check_rejects_prerelease_and_missing_assets`; `auto_check_is_throttled_and_respects_toggle`; `auto_check_skips_unpackaged`; `concurrent_checks_share_one_fetch`; `check_failure_sets_error_phase`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test update_check`** — expect unresolved service.
- [ ] **Step 3: Implement transport and checker.** Use `BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>`; runtime state holds phase/latest/inflight; listener failures are ignored.
- [ ] **Step 4: Run the test** — all passing.
- [ ] **Step 5: Commit** `feat: check GitHub releases for updates`.

---

### Task 3: Download, checksum, cancel and stale handling

**Files:**
- Modify: `src-tauri/src/update/service.rs`, `src-tauri/src/update/mod.rs`
- Test: `src-tauri/tests/update_download.rs`

**Interfaces:**
- Consumes: Task 2 service/transport.
- Produces:
```rust
impl UpdateService {
    pub async fn download(&self) -> UpdateStatus;
    pub fn cancel_download(&self) -> UpdateStatus;
    pub fn downloaded_path(&self) -> Option<PathBuf>;
    pub fn latest_release_url(&self) -> Option<String>;
}
pub struct DownloadError { pub cancelled: bool, pub message: String }
```
- Target path `<downloads_dir>/ItsukaComic-<sanitized-tag>-mac-arm64.dmg`; collision suffixes `-2`, `-3`; write `<target>.part`; on startup remove `ItsukaComic-*.zip.part` and `ItsukaComic-*.dmg.part`; only rename after sha256 matches.
- On checksum/asset 404 refresh the latest release once; if the tag changes, move to the new target and restart; a second 404 yields “更新文件已失效，请重新检查更新” and opens the release page through the caller.
- Cancellation deletes `.part`, clears progress/error, returns to `downloaded`/`available`/`error` via `completed_phase`.
- Progress is emitted at most every 200 ms (use injected clock); final progress is emitted before hashing.

- [ ] **Step 1: Write failing tests** with `FakeTransport`: `downloads_verifies_and_renames`; `rejects_checksum_mismatch_and_removes_part`; `cancel_stops_download_and_cleans_up`; `refreshes_once_when_assets_are_stale`; `stale_twice_errors_and_exposes_release_url`; `collision_uses_suffix`; `startup_removes_old_part_files`; `checksum_404_refreshes_release`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test update_download`** — expect failures.
- [ ] **Step 3: Implement download state machine and sha256 hashing.** Keep the `.part` handle closed before rename; remove it on every error/cancel path.
- [ ] **Step 4: Run the test** — all passing.
- [ ] **Step 5: Commit** `feat: download and verify update dmgs`.

---

### Task 4: Update commands, auto-check and bridge

**Files:**
- Create: `src-tauri/src/commands/update.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/state.rs`, `src/renderer/src/tauri/bridge.ts`, `src/shared/types.ts` (only if a helper type is missing)
- Test: `src-tauri/tests/update_commands.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Consumes: `UpdateService`, `AppState`, Tauri opener plugin.
- Produces commands (all return `Result<UpdateStatus, String>` unless noted):
```rust
get_update_status(state) -> UpdateStatus
check_for_updates(state) -> UpdateStatus
download_update(state) -> UpdateStatus
cancel_update_download(state) -> UpdateStatus
set_auto_check_updates(state, enabled: bool) -> UpdateStatus
open_update_release(app, state) -> ()
show_downloaded_update(app, state) -> ()
```
- `open_update_release` only opens `https://github.com/ItsukaKotori/ItsukaComic/...`; `show_downloaded_update` only reveals `downloaded_path()`.
- App state gets `update: Arc<UpdateService>` created in `run()` after the data dir: current version = `ITSUKA_UPDATE_CURRENT_VERSION` when debug, otherwise `app.package_info().version`; state `<data_dir>/update-state.json`; downloads from `dirs::download_dir()`/`~/Downloads`; `packaged = !cfg!(debug_assertions)`; `now` from `clock::now_millis`.
- In `setup`, install an `update:changed` listener and spawn a 5 s task calling `check(true)`; no auto check in debug.
- Add `tauri-plugin-opener` dependency and `.plugin(tauri_plugin_opener::init())`.
- Bridge implements the seven methods with the command names above; `getUpdateStatus` stops being “unimplemented”.

- [ ] **Step 1: Write failing tests.** Rust: `update_status_round_trips`, `set_auto_check_persists`, `show_downloaded_update_requires_a_verified_file`, `open_release_rejects_non_github_url`. TS: replace the unimplemented-method assertion and add routing assertions for all seven methods (names/args).
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test update_commands` and `npm test -- tests/tauriBridge.test.ts`** — expect failures.
- [ ] **Step 3: Implement commands, state wiring, auto-check and bridge.**
- [ ] **Step 4: Run both tests** — all passing.
- [ ] **Step 5: Commit** `feat: expose updater commands to the renderer`.

---

### Task 5: Startup-failure window

**Files:**
- Create: `src-tauri/src/startup_error.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml` (add `rfd` fallback)
- Test: `src-tauri/tests/startup_error.rs`

**Interfaces:**
- Consumes: current `run()` resolution of home/data dir and DB open.
- Produces:
```rust
pub fn render_startup_error_page(message: &str, data_dir: &Path) -> String;
pub fn resolve_startup_error_action(url: &str) -> Option<StartupErrorAction>; // OpenDataDir | Quit
pub struct StartupFailure { pub message: String, pub data_dir: PathBuf }
pub fn show_startup_error(failure: StartupFailure) -> !; // builds window, blocks, exits 1
```
- `run()` splits resolution into `open_startup() -> Result<StartupParts, StartupFailure>`; on failure call `show_startup_error`.
- Error window: 560×400, non-resizable, hidden title bar, background `#F5EEE2`, loads a self-contained HTML data URL; navigation to `itsuka-error://open-data-dir` opens the data dir with opener and is blocked; `itsuka-error://quit` closes the window. When closing, exit 1.
- If the error window cannot be created/loaded, show a native `rfd::MessageDialog` with the message/data dir and exit 1.
- HTML escapes all text and includes no external resources or scripts; CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`.

- [ ] **Step 1: Write failing tests** in `src-tauri/tests/startup_error.rs`: `escapes_message_and_data_dir`; `routes_only_known_error_actions`; `page_has_no_external_resources`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test startup_error`** — expect unresolved module.
- [ ] **Step 3: Implement the page and window path; refactor `run()` without changing successful startup order.**
- [ ] **Step 4: Run the test and a corrupt-data-dir smoke:** `ITSUKA_DATA_DIR=<a regular file> ... --debug` app exits 1 and prints the same failure (window creation is not automated).
- [ ] **Step 5: Commit** `feat: show a startup failure window`.

---

### Task 6: CSP, permissions and bundle signing configuration

**Files:**
- Modify: `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`
- Create: `src-tauri/entitlements.plist`
- Test: existing suites + debug build smoke

**Interfaces:**
- CSP exactly `default-src 'self'; img-src 'self' comic: blob: data:; connect-src ipc: http://ipc.localhost comic:; style-src 'self' 'unsafe-inline'`; add `worker-src blob:` only if the EPUB smoke proves it is required.
- Capabilities add `opener:allow-open-url` and `opener:allow-reveal-item-in-dir` for `main` only; keep `core:default` and `dialog:allow-open`; no fs/asset permission.
- `tauri.conf.json` macOS gets `"entitlements": "entitlements.plist"`, `"minimumSystemVersion": "13.3"`, `"bundle.targets": ["app","dmg"]`; keep pdfium resources.
- `entitlements.plist` copies `build/entitlements.mac.plist` (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`).

- [ ] **Step 1: Write the CSP/permission assertion test** — a Rust test reading `tauri.conf.json`/capabilities and asserting the exact CSP string, no `fs:`/`asset:` permissions, and `opener` permissions present.
- [ ] **Step 2: Run it** — expect failure before config edits.
- [ ] **Step 3: Apply config/plugin changes and build.**
- [ ] **Step 4: Run `cargo test`, `npm test`, `npm run typecheck`, `npm run tauri:build -- --debug`; open a folder comic, a PDF, a fixed/text EPUB and a CBZ; confirm images, EPUB pages, dialogs and archive pages still render (record any not observed).**
- [ ] **Step 5: Commit** `chore: enforce CSP and opener permissions`.

---

### Task 7: Tauri release pipeline (sign, notarize, rename, sha256)

**Files:**
- Create: `scripts/release-macos.sh`
- Modify: `.github/workflows/build.yml`
- Test: shell syntax/dry-run, local ad-hoc package

**Interfaces:**
- `scripts/release-macos.sh` consumes env `SIGN_IDENTITY` (empty → ad-hoc), `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, optional `SKIP_NOTARIZE`; produces `dist/ItsukaComic-mac-arm64.dmg` and `.dmg.sha256`.
- Steps: `npm run tauri:build -- --bundles app`; locate `ItsukaComic.app` under `src-tauri/target/release/bundle/macos`; sign `Contents/Resources/resources/libpdfium.dylib`; sign the app with `--options runtime` (Developer ID) or `--deep` ad-hoc; verify with `codesign --verify --deep --strict`; notarize an app zip and staple; create a UDZO DMG with an `/Applications` symlink; notarize/staple the DMG; copy to `dist/`; write `shasum -a 256 ItsukaComic-mac-arm64.dmg > ItsukaComic-mac-arm64.dmg.sha256` from inside `dist`.
- Workflow test job runs `npm ci`, `npm test`, typecheck, `npm run build:web`, Rust toolchain, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- Package job maps existing secrets: `APPLE_CERTIFICATE=$CSC_LINK` (base64-encode first when the secret is a file path), `APPLE_CERTIFICATE_PASSWORD=$CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD=$APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; imports the certificate into a temporary keychain; calls the script; uploads/publishes the two fixed-name assets with `softprops/action-gh-release`.

- [ ] **Step 1: Write a shell test** `scripts/release-macos.test.sh` that asserts `bash -n` clean, renames the Tauri versioned DMG, writes a bare-name checksum, and rejects missing app bundle input (run with a fake bundle dir).
- [ ] **Step 2: Run it** — expect failure before the script exists.
- [ ] **Step 3: Implement the script and rewrite the workflow.**
- [ ] **Step 4: Run `bash -n`, the shell test, and a local ad-hoc release build**; verify `hdiutil verify`, `codesign --verify`, asset names, checksum, and that the dmg mounts. Mark notarization `not measured` locally.
- [ ] **Step 5: Commit** `build: package signed Tauri releases`.

---

### Task 8: Parity and performance gate

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-12-tauri-release-smoke.md`
- Modify: none in product code (failures go back to the owning task)

**Interfaces:**
- Consumes: release build, `tools/gen-fixtures.mjs`, `tools/measure-baseline.sh`, existing `tests/golden/*`, all suites.
- Produces a recorded gate: dmg ≤ 30 MB; `.app` ≤ 80 MB; idle RSS ≤ 50% of the Electron baseline; 5,000-series CPU near 0, stable RSS, fd budget, 0 EMFILE; cold start/scan ≤ 110% where measurable; all tests green.

- [ ] **Step 1: Build release artifacts** with `scripts/release-macos.sh` (ad-hoc if needed) and record sizes.
- [ ] **Step 2: Run the 5,000-series stability smoke** using `node tools/gen-fixtures.mjs --out <tmp> --series 5000` and the release app with `ITSUKA_DATA_DIR`; sample CPU/RSS/fd for 60 s.
- [ ] **Step 3: Run automated parity** — `npm test`, `npm run typecheck`, `npm run build:web`, `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`; confirm existing scanner/snapshot goldens pass.
- [ ] **Step 4: Smoke the main flows** (folder images, PDF, fixed/text/image EPUB, CBZ dialog/drag/recent, update check/download/cancel, startup failure). Record what was not observed; any regression stops the plan before Task 9.
- [ ] **Step 5: Commit the benchmark record** `docs: record the Tauri release gate`.

---

### Task 9: Delete Electron, bump version and ship docs

**Files:**
- Delete: `src/main/**`, `src/preload/**`, `electron-builder.yml`, `electron.vite.config.ts`, Electron-only tests, Electron deps/scripts
- Modify: `package.json`, `package-lock.json`, `tsconfig.node.json`, `README.md`, `CHANGELOG.md`, `.github/workflows/build.yml`
- Create: `docs/releases/v0.6.0.md`

**Interfaces:**
- Consumes: Task 8 gate passed.
- Produces: Tauri-only repo at 0.6.0; README dev/build/release instructions; release notes covering automatic data migration and the one-time manual dmg replacement.

- [ ] **Step 1: Delete Electron sources and Electron-only tests**, then remove now-unused dependencies (`electron`, `electron-builder`, `electron-vite`, `chokidar`, `sharp`, `yauzl`, `yazl`, `pdfjs-dist`, `@napi-rs/canvas`, `fast-xml-parser`, related `@types/*`; keep tools/tests deps only if still referenced).
- [ ] **Step 2: Update scripts/tsconfig** — `dev` = `tauri dev`; `build` = `npm run build:web`; keep `typecheck`, `test`, `tauri:build`; `tsconfig.node` includes only `src/shared`, `tests`, `src/renderer/src/tauri`, `tools`; remove `main`/Electron configs.
- [ ] **Step 3: Bump versions** with `npm version 0.6.0 --no-git-tag-version`; update `CHANGELOG.md`, `README.md`, `docs/releases/v0.6.0.md` (install, data migration, updater/manual replacement, dev/release commands, architecture).
- [ ] **Step 4: Run the full gate after deletion** — `npm ci`, `npm test`, `npm run typecheck`, `npm run build:web`, `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, `npm run tauri:build -- --debug`; verify no import references `src/main`/`src/preload` remain.
- [ ] **Step 5: Commit** `chore: remove Electron and release 0.6.0`.

---

## Self-Review

- **Spec coverage:** updater (§6.9) → Tasks 1–4; startup window (§6.10) → Task 5; CSP/capabilities/opener (§6.11) → Task 6; signing/CI/asset names (§6.9) → Task 7; performance gates/§8.2 → Task 8; README/CHANGELOG/version/Electron deletion (§6.9, §9 stage 10) → Task 9.
- **Review Focus mapped:** stale download → Task 3 tests; throttle/dev auto-check → Task 2; startup failure → Task 5; CSP/permissions → Task 6; signing/asset compatibility → Task 7; deletion gate → Task 8.
- **Type consistency:** Rust camelCase structs mirror `src/shared/update.ts`; bridge command names match Task 4; `UpdateService` ownership is `Arc` in `AppState`.
- **Open execution choice already supplied:** Native (executor implements in this session, then one fresh whole-branch review).
