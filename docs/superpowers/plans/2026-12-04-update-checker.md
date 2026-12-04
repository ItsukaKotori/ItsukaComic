# ItsukaComic Update Checker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a half-automatic updater: check GitHub's latest release on launch/manually, prompt before download, download the macOS zip plus SHA-256, verify, and reveal it in Finder for manual replacement. No auto-install.

**Architecture:** A main-process `UpdateService` owns GitHub API checks, 24-hour caching, version comparison, streamed downloads, checksum verification, and Finder reveal. IPC/preload expose status and actions. The renderer shows a Settings update section and a dot on the Settings rail; no new runtime dependencies.

**Tech Stack:** Electron 45, `net.fetch`, Node `crypto`/streams, React 18, vitest

**Spec:** `docs/superpowers/specs/2026-12-04-update-checker-design.md`

## Global Constraints

- No auto-download and no auto-install; the user must click download and later replace the app manually.
- No Developer ID/notarization changes; continue ad-hoc signing.
- GitHub repo: `ItsukaKotori/ItsukaComic`; endpoint `/releases/latest`; no token.
- Asset names are fixed: `ItsukaComic-mac-arm64.zip` and `ItsukaComic-mac-arm64.zip.sha256`.
- Auto check only in packaged builds, at most once per 24 hours; manual check always allowed.
- `lastCheckAt` advances only after a successful GitHub response.
- Errors are auxiliary: never clear a known `latest` or `downloaded` state on a transient failure.
- Download to `~/Downloads`, write `.part`, verify SHA-256, then reveal; never auto-open/unzip.
- No new runtime dependencies; use Electron `net.fetch` and Node built-ins.
- Update state lives in `userData/update-state.json`; no `library.sqlite` changes.
- Chinese UI copy; preserve existing `paper`/`tea`/`ink` visual language.
- Feature ships as `v0.3.1`; `v0.3.0` users must install it manually once.

## Review Focus

- Malformed GitHub response, missing assets, rate limit, offline: show a clear manual error, never crash or fake a newer version.
- Version/tag mismatch: CI must reject a tag that differs from `package.json`; clients must not loop on the same release.
- Download integrity: checksum mismatch, missing checksum, cancel, partial file, 404, and already-downloaded same tag must leave a predictable state.
- State transitions: a later check/download failure must not hide a known update or a downloaded file; errors are additive.
- Settings UX: auto-check toggle, dot only for available updates, progress/cancel, Finder reveal, manual replacement copy, no accidental auto-install.

---

### Task 1: Shared update types and pure helpers

**Files:**
- Create: `src/shared/update.ts`
- Modify: `src/shared/types.ts` (only import/re-export if needed)
- Test: `tests/update.test.ts`

**Interfaces:**
- Produces:
```ts
export type UpdatePhase =
  | 'idle' | 'checking' | 'up-to-date' | 'available'
  | 'downloading' | 'downloaded' | 'error'

export interface UpdateRelease {
  version: string
  tag: string
  name: string
  releaseUrl: string
  publishedAt: string
  assetName: string
  checksumName: string
}

export interface UpdateDownloadProgress {
  fileName: string
  received: number
  total: number | null
}

export interface UpdateDownloaded {
  tag: string
  path: string
}

export interface UpdateStatus {
  phase: UpdatePhase
  currentVersion: string
  autoCheck: boolean
  latest?: UpdateRelease
  download?: UpdateDownloadProgress
  downloaded?: UpdateDownloaded
  error?: string
}
```
- Produces: `parseVersion(value): [number, number, number] | null`
- Produces: `compareVersions(a, b): number`
- Produces: `isNewerVersion(current, latest): boolean`
- Produces: `parseChecksum(text): string | null`

- [ ] **Step 1: Write the failing tests**

`tests/update.test.ts`:
```ts
expect(parseVersion('v0.3.1')).toEqual([0, 3, 1])
expect(parseVersion('0.10.0')).toEqual([0, 10, 0])
expect(parseVersion('v0.3')).toBeNull()
expect(parseVersion('nightly')).toBeNull()
expect(compareVersions('0.3.0', '0.3.1')).toBeLessThan(0)
expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0)
expect(compareVersions('v0.3.1', '0.3.1')).toBe(0)
expect(parseChecksum('a'.repeat(64) + '  ItsukaComic.zip')).toBe('a'.repeat(64))
expect(parseChecksum('not-a-hash')).toBeNull()
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/update.test.ts`
Expected: FAIL because the module is missing.

- [ ] **Step 3: Implement the shared helpers**

- `parseVersion` accepts optional `v`, requires three numeric components, ignores a `-...`/`+...` suffix.
- `compareVersions` compares major/minor/patch numerically.
- `isNewerVersion` returns `compareVersions(latest, current) > 0`.
- `parseChecksum` returns the first 64-character hex token, lowercased.
- Export the status/release interfaces.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/update.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/update.ts tests/update.test.ts
git commit -m "feat: add update status types and version helpers"
```

---

### Task 2: Update state store

**Files:**
- Create: `src/main/updateState.ts`
- Test: `tests/updateState.test.ts`

**Interfaces:**
- Consumes: `UpdateRelease` from `@shared/update`
- Produces:
```ts
export interface CachedUpdate extends UpdateRelease {
  zipUrl: string
  sha256Url: string
}

export interface UpdateStateFile {
  version: 1
  autoCheck: boolean
  lastCheckAt: string | null
  latest: CachedUpdate | null
}

export class UpdateStateStore {
  constructor(filePath: string)
  get(): UpdateStateFile
  setAutoCheck(enabled: boolean): void
  recordCheck(result: CachedUpdate | null, at: string): void
  flush(): void
}
```

- [ ] **Step 1: Write the failing state tests**

- File missing → `{version:1, autoCheck:true, lastCheckAt:null, latest:null}`.
- `setAutoCheck(false)` persists and reloads.
- `recordCheck(release, iso)` stores `lastCheckAt` + latest; `recordCheck(null, iso)` clears latest but keeps autoCheck.
- Corrupt JSON → defaults + backup `.corrupt-<timestamp>`.
- Atomic write: parent dirs created; reload sees values.
- `latest` sanitization drops invalid entries.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/updateState.test.ts`
Expected: FAIL because module is missing.

- [ ] **Step 3: Implement `UpdateStateStore`**

- Load in constructor; validate version/fields; rename corrupt files.
- `get()` returns a defensive copy.
- `setAutoCheck` mutates and flushes synchronously.
- `recordCheck` sets `lastCheckAt` and `latest`, clamps/sanitizes, flushes.
- Write `{version:1,...}` to a temp path and `renameSync`.
- Never throw on write failure; keep in-memory state.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/updateState.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateState.ts tests/updateState.test.ts
git commit -m "feat: persist update check state"
```

---

### Task 3: GitHub release check

**Files:**
- Create: `src/main/updateService.ts`
- Test: `tests/updateService.test.ts`

**Interfaces:**
- Consumes: `UpdateStateStore`, `UpdateStatus`, version helpers
- Produces:
```ts
export interface UpdateServiceOptions {
  currentVersion: string
  statePath: string
  downloadsDir: string
  repo: { owner: string; name: string }
  fetchImpl?: typeof fetch
  now?: () => Date
  packaged?: boolean
  openExternal?: (url: string) => Promise<void>
  showItemInFolder?: (path: string) => void
}

export class UpdateService {
  constructor(options: UpdateServiceOptions)
  getStatus(): UpdateStatus
  check(opts?: { auto?: boolean }): Promise<UpdateStatus>
  setAutoCheck(enabled: boolean): Promise<UpdateStatus>
  openRelease(): Promise<void>
  onChange(listener: (status: UpdateStatus) => void): () => void
  dispose(): void
}
```

- [ ] **Step 1: Write the failing check tests**

Use a fake `fetchImpl` returning GitHub JSON. Cases:
- Newer `v0.3.1` with current `0.3.0` → `phase:'available'`, `latest.tag`, `latest.version`, asset names.
- Same/older → `phase:'up-to-date'`, no latest.
- `prerelease`/`draft` → up-to-date/ignored.
- Missing zip or sha asset → `phase:'error'`, no fake latest.
- Non-semver tag → error.
- Malformed JSON / HTTP 500 / network reject → `phase:'error'`, no crash.
- Auto check within 24h → no second fetch; manual check always fetches.
- `autoCheck=false` → auto check does not fetch.
- Failed check does not advance `lastCheckAt`; successful check does.
- `getStatus().currentVersion` is injected current version.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/updateService.test.ts`
Expected: FAIL because module is missing.

- [ ] **Step 3: Implement check**

- Read state store; `autoCheck`/`lastCheckAt`.
- `check({auto})`:
  - If in-flight, return the same promise.
  - If auto and (!packaged || !autoCheck) → current status.
  - If auto and `lastCheckAt` < 24h and cached `latest` exists → apply cached state without network.
  - Fetch `https://api.github.com/repos/<owner>/<name>/releases/latest` with headers `Accept: application/vnd.github+json`, `User-Agent: ItsukaComic/<currentVersion>`.
  - Validate `tag_name` semver, `prerelease/draft` false, `html_url` string, assets contain exact zip/sha names and https URLs.
  - Compare `latest.version` to current. If newer → state latest + phase available; else clear latest + phase up-to-date.
  - Record successful check time; emit.
  - On failure: preserve known latest/downloaded; phase `available` if latest exists else `error`; set `error`; do not update lastCheckAt.
- `setAutoCheck` delegates to store, emits.
- `openRelease` calls `openExternal(latest.releaseUrl)` when present.
- `getStatus` returns current; `onChange` stores listeners.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/updateService.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateService.ts tests/updateService.test.ts
git commit -m "feat: check GitHub releases for updates"
```

---

### Task 4: Download, checksum, cancel, and Finder reveal

**Files:**
- Modify: `src/main/updateService.ts`
- Modify: `tests/updateService.test.ts`

**Interfaces:**
- Adds to `UpdateService`:
```ts
download(): Promise<UpdateStatus>
cancel(): void
showDownload(): void
```
- Reuses `downloaded?: { tag, path }`, `download?: { fileName, received, total }`.

- [ ] **Step 1: Write failing download tests**

- Newer release + fake zip bytes + correct sha → downloaded file exists; path, size, SHA verified; `showItemInFolder` called; phase `downloaded`.
- Same tag already downloaded → no second fetch/download; returns existing.
- Wrong checksum → `.part`/target removed; phase `available` with `error`; latest preserved.
- Missing sha asset → no download; error; latest preserved.
- 404 on zip → error, partial cleanup; re-query once if cached URL fails.
- Cancel a slow stream → abort, `.part` removed, phase `available`.
- Filename collision → suffix `-2`, `-3`.
- Progress events include received bytes and content-length.
- `showDownload()` calls `showItemInFolder`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/updateService.test.ts`
Expected: FAIL on missing download/cancel/show APIs.

- [ ] **Step 3: Implement download**

- Require `latest`; if `downloaded.tag === latest.tag`, return current.
- Fetch sha256 URL text, `parseChecksum`; missing/invalid → error.
- Fetch zip URL with `AbortController`; enforce HTTPS.
- Target `downloadsDir/ItsukaComic-<sanitized tag>-mac-arm64.zip`; collision suffix.
- Stream to `<target>.part` with a counting `Transform`; emit throttled progress (~200ms).
- After stream: hash the `.part` with `createHash('sha256')` via `createReadStream`; compare; mismatch → delete + error.
- Rename to target; set `downloaded`; phase `downloaded`; `showItemInFolder`.
- On error/cancel: delete `.part`, keep `latest`, `downloaded` if present, phase `available`, set `error`; cancel message undefined for manual abort.
- `showDownload` uses current `downloaded.path`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/updateService.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateService.ts tests/updateService.test.ts
git commit -m "feat: download and verify update packages"
```

---

### Task 5: IPC, preload, and main lifecycle

**Files:**
- Create: `src/main/updateIpc.ts`
- Modify: `src/shared/types.ts` (`ComicApi`)
- Modify: `src/preload/index.ts`
- Modify: `src/main/index.ts`
- Test: `tests/updateIpc.test.ts`

**Interfaces:**
- Consumes: `UpdateService`, `UpdateStatus`
- Produces `ComicApi`:
```ts
getUpdateStatus(): Promise<UpdateStatus>
checkForUpdates(): Promise<UpdateStatus>
downloadUpdate(): Promise<UpdateStatus>
cancelUpdateDownload(): Promise<void>
setAutoCheckUpdates(enabled: boolean): Promise<UpdateStatus>
openUpdateRelease(): Promise<void>
showDownloadedUpdate(): Promise<void>
onUpdateChanged(listener: (status: UpdateStatus) => void): () => void
```
- Channels: `update:status`, `update:check`, `update:download`, `update:cancel`, `update:setAutoCheck`, `update:openRelease`, `update:showDownload`, `update:changed`.

- [ ] **Step 1: Write failing IPC tests**

Mock `ipcMain.handle` and `BrowserWindow.getAllWindows`. Assert:
- `update:status` returns service status.
- `update:check` calls `check()` and returns status.
- `update:download` awaits service download; progress events broadcast.
- `update:cancel`, `update:setAutoCheck` (boolean validation), `openRelease`, `showDownload`.
- Invalid `setAutoCheck` argument returns current status/no throw.
- `service.onChange` broadcasts `update:changed` to all windows.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/updateIpc.test.ts`
Expected: FAIL because module is missing.

- [ ] **Step 3: Implement IPC/preload/main**

- `registerUpdateIpc(service)` registers channels and subscribes to `service.onChange` for broadcasts.
- Validate `setAutoCheck` boolean; ignore others.
- `update:download` awaits `service.download()`; progress arrives through `update:changed`.
- Preload maps methods; `onUpdateChanged` returns unsubscribe.
- `index.ts`:
  - Import `shell`, `UpdateService`, `registerUpdateIpc`.
  - Instantiate after `app.whenReady`:
    - `currentVersion = !app.isPackaged ? (process.env.ITSUKA_UPDATE_CURRENT_VERSION ?? app.getVersion()) : app.getVersion()`
    - `statePath = join(app.getPath('userData'),'update-state.json')`
    - `downloadsDir = app.getPath('downloads')`
    - `packaged = app.isPackaged`
    - `openExternal: url => shell.openExternal(url)`
    - `showItemInFolder: path => shell.showItemInFolder(path)`
  - `registerUpdateIpc(updateService)`.
  - After `createWindow`, `setTimeout(() => void updateService.check({auto:true}).catch(() => {}), 5000)`.
  - `will-quit`: `updateService.dispose()`.
- Keep `ITSUKA_UPDATE_CURRENT_VERSION` dev-only.

- [ ] **Step 4: Run tests, typecheck, build**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateIpc.ts src/shared/types.ts src/preload/index.ts src/main/index.ts tests/updateIpc.test.ts
git commit -m "feat: expose update checker over IPC"
```

---

### Task 6: Renderer hook, Settings update section, and Settings dot

**Files:**
- Create: `src/renderer/src/lib/useUpdateStatus.ts`
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/renderer/src/components/SettingsView.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Test: manual + `npm run typecheck`

**Interfaces:**
- Produces `useUpdateStatus(): UpdateController`:
```ts
interface UpdateController {
  status: UpdateStatus | null
  check(): Promise<void>
  download(): Promise<void>
  cancel(): Promise<void>
  setAutoCheck(enabled: boolean): Promise<void>
  openRelease(): Promise<void>
  showDownload(): Promise<void>
}
```
- `LibraryView` gains `hasUpdate: boolean`; `RailButton` gains `dot?: boolean`.
- `SettingsView` gains `update: UpdateController`.

- [ ] **Step 1: Implement `useUpdateStatus`**

- Initial `api.getUpdateStatus()`.
- Subscribe `api.onUpdateChanged`.
- Methods call API and update status; catch errors into a safe status/notice.
- Cleanup subscription on unmount.

- [ ] **Step 2: Wire App and Settings dot**

- App calls `useUpdateStatus`; passes `hasUpdate={update.status?.phase === 'available'}` to `LibraryView`; passes `update` to `SettingsView`.
- `RailButton` renders a small tea dot at the top-right when `dot` is true; settings aria-label becomes `打开书架设置，有新版本`.
- Settings footer version uses `update.status?.currentVersion ?? '…'`; remove hardcoded `0.1.0`.

- [ ] **Step 3: Build the Settings update section**

Place between the folder list and footer:

```text
更新
当前版本 0.3.1
[启动时检查更新] switch
[检查更新] button

发现 v0.3.2
发布于 2026-12-10
[下载更新] [打开 Release 说明]

下载中 42% [取消]
已下载并校验 [在 Finder 中显示]
退出 ItsukaComic 后解压 zip，替换「应用程序」里的旧版本。
```

- `checking` disables check; `downloading` shows progress/cancel; `downloaded` shows reveal+instructions.
- Error shown inline; if latest exists, download/release buttons remain.
- `up-to-date` shows「当前已是最新版本」.
- Auto-check switch calls `setAutoCheck`.
- Use existing small-type, border, tea accent styles.

- [ ] **Step 4: Manual check with dev version override**

Run:
```bash
ITSUKA_UPDATE_CURRENT_VERSION=0.2.0 npm run dev
```
Open Settings → check → v0.3.0 available; dot appears; download zip+sha; verify Finder reveal; cancel; reopen.
Also verify auto-check toggle persistence in `user-data/update-state.json`.

- [ ] **Step 5: Typecheck/build and commit**

Run: `npm run typecheck && npm run build`
Expected: PASS.

```bash
git add src/renderer/src/lib/useUpdateStatus.ts src/renderer/src/App.tsx src/renderer/src/components/SettingsView.tsx src/renderer/src/components/LibraryView.tsx
git commit -m "feat: add update settings and status dot"
```

---

### Task 7: CI tag/version guard and release docs

**Files:**
- Modify: `.github/workflows/build.yml`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `docs/releases/v0.3.1.md`

- [ ] **Step 1: Add the tag/version guard**

In the package job, before packaging:

```bash
if [[ "${GITHUB_REF_NAME}" == v* ]]; then
  node -e '
    const p = require("./package.json");
    if (`v${p.version}` !== process.env.GITHUB_REF_NAME) {
      console.error(`tag ${process.env.GITHUB_REF_NAME} does not match package.json ${p.version}`);
      process.exit(1);
    }
  '
fi
```

- [ ] **Step 2: Documentation**

- README add a「更新」section:
  - Startup check every 24h; settings switch.
  - Manual check; prompt before download.
  - Download zip + SHA-256, Finder reveal, manual replacement.
  - No auto-install; ad-hoc signing means manual replace.
  - Network only for GitHub update check/download.
- CHANGELOG `[Unreleased]` → `[0.3.1] - 2026-12-04` with update checker entries.
- `docs/releases/v0.3.1.md`: user-facing notes, install/replace steps, known limitation (manual install).
- Bump `package.json`/lock to `0.3.1`.

- [ ] **Step 3: Run full gates**

Run: `npm test && npm run typecheck && npm run build && CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist`
Expected: all pass; app exists.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/build.yml README.md CHANGELOG.md package.json package-lock.json docs/releases/v0.3.1.md
git commit -m "chore: prepare 0.3.1 update checker release"
```

---

### Task 8: Final verification and manual acceptance

**Files:** none (verification only)

- [ ] **Step 1: Automated gates**

Run:
```bash
npm test
npm run typecheck
npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist
```
Expected: all pass.

- [ ] **Step 2: Manual acceptance**

- Settings button checks GitHub; current version (0.3.1) vs latest (0.3.0) → up-to-date.
- Dev override `ITSUKA_UPDATE_CURRENT_VERSION=0.2.0` → available; Settings dot; download real v0.3.0 zip; progress; checksum; Finder reveal; cancel; corrupted checksum.
- Auto-check toggle persists; restart no auto request when off.
- No update: no dot.
- Close/reopen Settings; downloaded state preserved in the session.
- README/release notes accurate; no auto-install claim.
- `update-state.json` contains no library data.

- [ ] **Step 3: Report**

Write the report to:
`docs/superpowers/plans/...` execution report path chosen by the controller. Include commands, screenshots/observations, limitations.

---

## Self-Review Notes

- Spec coverage: shared types/version (Task 1), state (Task 2), check/cache (Task 3), download/checksum/cancel (Task 4), IPC/main (Task 5), UI/dot (Task 6), CI/docs/version (Task 7), verification (Task 8).
- The state machine keeps `latest`/`downloaded` on errors; dot is driven by `phase === 'available'`, and downloaded same tag is preserved.
- CI guard prevents tag/package mismatch; the dev version env is restricted to non-packaged builds.
- No renderer test harness is added; UI is manual, main/shared logic is automated.
- No auto-install or signing changes; the release remains ad-hoc.
