# ItsukaComic DMG Release Artifact Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish GitHub Releases as a `.dmg` instead of a `.zip`, the way the `Done.` project does, and make the in-app updater download that dmg.

**Architecture:** `electron-builder.yml` switches the mac target to `dmg` with a stable `artifactName` (`ItsukaComic-mac-arm64.${ext}`) so the update checker can find the asset by name. The workflow keeps producing the signed (or notarized) `.app` bundle exactly as today and then builds the dmg from that bundle with `electron-builder --mac dmg --prepackaged`, followed by the same `shasum` step for the `.sha256` sidecar. The update service's asset names, download file names and stale-part cleanup move from `.zip` to `.dmg`; the settings copy tells the user to drag the app into「应用程序」.

**Tech Stack:** electron-builder 26 (`dmg` target), GitHub Actions, Electron 45, TypeScript, Vitest (node environment).

**Spec:** User request in this session:「期望 release 产物不再是 zip，而是和本地的 `Done.` 项目一样」— `Done.` ships `electron-builder --mac dmg` from an ad-hoc-signed bundle (`/Users/itsuka/CodeSpace/Done./electron-builder.yml`, `.github/workflows/release.yml`).

## Global Constraints

- The release asset names are exactly `ItsukaComic-mac-arm64.dmg` and `ItsukaComic-mac-arm64.dmg.sha256` (no version in the name; the updater resolves assets by name).
- The `.app` bundle inside the dmg is the already-signed bundle: ad-hoc in the default branch, Developer ID + notarized + stapled when the Apple secrets are set. Nothing re-signs it after the fact.
- The dmg is built from the bundle with `electron-builder --mac dmg --prepackaged dist/mac-arm64/ItsukaComic.app`; `npm run dist` keeps producing `dist/mac-arm64/ItsukaComic.app`.
- The update flow is otherwise unchanged: checksum fetched first and held in memory only, sha256 verified, the downloaded file revealed in Finder, manual replacement by the user.
- No new dependencies. `package.json` scripts stay as they are.
- Chinese UI copy; comments in Chinese.
- `npm test` (697 tests at baseline) and `npm run typecheck` must stay green.
- `CHANGELOG.md`, the version bump and `docs/releases/v0.5.1.md` are written by the controller at release time — do not touch them.

## Review Focus

- A user on 0.5.0 (whose updater looks for the zip) must get a clear failure, not a broken download: with only a dmg on the new release, `parseRelease` reports「最新 Release 缺少更新文件」— existing behaviour, no change needed; the controller calls it out in the release notes.
- The dmg must contain the signed bundle: the workflow's dmg step runs after signing/stapling and uses `--prepackaged` so electron-builder cannot re-sign or rebuild. Pinned by reading the workflow in Task 2 Step 3 and by the real CI run at release.
- `artifactName` must apply to the dmg only; the `dir` target's output path `dist/mac-arm64/ItsukaComic.app` must not change, or `--prepackaged` and the signing step break. Manual check in Task 2.
- A leftover `.zip.part` from an older build must still be cleaned up at startup: the stale-part matcher changes to `.dmg.part`; old zip parts are no longer produced, and the ones left behind by 0.5.0 are harmless files in `~/Downloads`. Noted, no code.

---

### Task 1: The updater downloads a dmg

**Files:**
- Modify: `src/main/updateService.ts`
- Modify: `src/renderer/src/components/SettingsView.tsx` (one sentence of copy)
- Test: `tests/updateService.test.ts`, `tests/updateDownloadTeardown.test.ts`, `tests/updateIpc.test.ts` (fixture names only)

**Interfaces:**
- Produces (module constants, values change only):
```ts
const DMG_ASSET_NAME = 'ItsukaComic-mac-arm64.dmg'
const SHA256_ASSET_NAME = `${DMG_ASSET_NAME}.sha256`
```
- Download file names: `ItsukaComic-<tag>-mac-arm64.dmg` (and `-2`, `-3` … suffixes as today).
- Stale parts matched at startup: `ItsukaComic-*.dmg.part`.

- [ ] **Step 1: Update the tests**

In `tests/updateService.test.ts`:
- `ZIP_NAME = 'ItsukaComic-mac-arm64.zip'` → `DMG_NAME = 'ItsukaComic-mac-arm64.dmg'`; `SHA_NAME = \`${ZIP_NAME}.sha256\`` → built from `DMG_NAME`; every URL built from `ZIP_NAME` (`ZIP_URL`, `REFRESHED_ZIP_URL`) uses `DMG_NAME`.
- `downloadPath(tag)` returns `ItsukaComic-${tag}-mac-arm64.dmg`.
- The stale-part test (`removes stale part files on startup without touching final downloads`) seeds `ItsukaComic-v0.3.0-mac-arm64.dmg.part` (removed) and keeps a final `ItsukaComic-v0.3.1-mac-arm64.dmg` (kept).
- The suffix test (`adds -2 and -3 suffixes when target names already exist`) expects `.dmg` names.

In `tests/updateDownloadTeardown.test.ts`: the `ZIP_URL`/`SHA_URL` constants end in `.dmg` / `.dmg.sha256` and the checksum line names `ItsukaComic-mac-arm64.dmg`.

In `tests/updateIpc.test.ts`: the mock progress `fileName: 'ItsukaComic.zip'` → `'ItsukaComic.dmg'`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/updateService.test.ts tests/updateDownloadTeardown.test.ts`
Expected: FAIL — the service still looks for `.zip` assets.

- [ ] **Step 3: Implement**

In `src/main/updateService.ts`:
- rename `ZIP_ASSET_NAME` → `DMG_ASSET_NAME = 'ItsukaComic-mac-arm64.dmg'` and derive `SHA256_ASSET_NAME` from it; update the comment.
- `resolveDownloadTarget`: `.zip` → `.dmg` in both the base and the suffixed names.
- `cleanupStaleParts`: `entry.endsWith('.zip.part')` → `.dmg.part`.
- any message or comment that says「zip」→「dmg」(`更新文件` messages stay).

In `src/renderer/src/components/SettingsView.tsx`, the downloaded card's hint becomes:
`退出 ItsukaComic 后打开 dmg，把 ItsukaComic 拖进「应用程序」并替换旧版本。`

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run typecheck && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateService.ts src/renderer/src/components/SettingsView.tsx tests/updateService.test.ts tests/updateDownloadTeardown.test.ts tests/updateIpc.test.ts
git commit -m "feat: download the update as a dmg"
```

---

### Task 2: Build a dmg in CI

**Files:**
- Modify: `electron-builder.yml`
- Modify: `.github/workflows/build.yml`
- Verify by a local build (the controller) and by the release run

**Interfaces:**
- Produces: `dist/ItsukaComic-mac-arm64.dmg` from `electron-builder --mac dmg --prepackaged dist/mac-arm64/ItsukaComic.app`; `dist/ItsukaComic-mac-arm64.dmg.sha256` next to it; the workflow uploads and publishes both.

- [ ] **Step 1: `electron-builder.yml`**

Change the `mac` block's target and add the stable artifact name:

```yaml
mac:
  icon: build/icon.icns
  category: public.app-category.books
  # Release 产物是 dmg;文件名不带版本号,更新检查器按这个名字找
  artifactName: ItsukaComic-mac-arm64.${ext}
  target:
    - target: dmg
      arch: [arm64]
  hardenedRuntime: true
  gatekeeperAssess: false
  entitlements: build/entitlements.mac.plist
  entitlementsInherit: build/entitlements.mac.plist
```

Everything else in the file stays.

- [ ] **Step 2: `build.yml`**

In the `package` job's "Package, sign and notarize" step, keep the signing/notarization branches as they are and change only how the final artifact is produced:

- ad-hoc branch (the `else`): after `codesign --verify --deep --strict --verbose=2 dist/mac-arm64/ItsukaComic.app`, replace `cd dist/mac-arm64` with:

```bash
            # 用已签名的应用包打 dmg;--prepackaged 不会再签名或重新打包
            CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --prepackaged dist/mac-arm64/ItsukaComic.app
```

- notarized branch: after `codesign --verify --deep --strict --verbose=2 ItsukaComic.app` and `rm -f ItsukaComic-notarize.zip` (inside `cd dist/mac-arm64`), go back up and build the dmg from the stapled bundle:

```bash
            cd ..
            npx electron-builder --mac dmg --prepackaged dist/mac-arm64/ItsukaComic.app
```

- both branches then run, from the repo root:

```bash
          shasum -a 256 dist/ItsukaComic-mac-arm64.dmg > dist/ItsukaComic-mac-arm64.dmg.sha256
```

Remove the old `ditto -c -k … ItsukaComic-mac-arm64.zip` line and the old `cd dist/mac-arm64` at the end of the ad-hoc branch.

- "Upload build artifact" paths become `dist/ItsukaComic-mac-arm64.dmg` and `dist/ItsukaComic-mac-arm64.dmg.sha256`.
- "Publish GitHub release" `files:` become the same two paths.

- [ ] **Step 3: Verify the workflow by reading it once end to end**

Check, in order: `npm run dist` still writes `dist/mac-arm64/ItsukaComic.app`; both branches sign/verify that bundle before the dmg step; the dmg step uses `--prepackaged` with that path; the sha256 step runs after it on the dmg; upload and publish list the dmg and its sidecar. No step references `.zip` any more.

- [ ] **Step 4: Commit**

```bash
git add electron-builder.yml .github/workflows/build.yml
git commit -m "build: publish the macOS release as a dmg"
```

---

### Task 3: Documentation

**Files:**
- Modify: `README.md` (更新 section)

- [ ] **Step 1: Update the two bullets**

- `点「下载更新」后，从 Release 下载 \`ItsukaComic-mac-arm64.dmg\`（本地文件名包含版本号）和对应的 \`.sha256\`；校验信息只在内存中读取、不保存，校验通过后在 Finder 中显示。`
- `不会自动安装：退出应用，打开 dmg，把 ItsukaComic 拖进「应用程序」替换旧版本。`

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: describe the dmg release artifact"
```
