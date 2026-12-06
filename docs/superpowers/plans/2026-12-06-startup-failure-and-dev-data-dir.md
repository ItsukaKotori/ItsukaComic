# ItsukaComic Startup Failure Visibility and Dev Data Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a failed startup visible (system error box, non-zero exit code) and stop `npm run dev` from touching the real library by giving unpackaged builds their own data directory.

**Architecture:** `src/main/index.ts` no longer runs its boot body on a bare `app.whenReady().then(...)`; the body runs through `runStartup()`, which catches any failure, shows `dialog.showErrorBox`, releases whatever was already created, and calls `app.exit(1)`. The data directory comes from the pure function `resolveUserDataDir()` (env override → dev suffix → default). `LibraryStore` closes its connection and adds an "upgrade the app" hint when it meets a newer schema. Two leftover update-checker items that live in `index.ts` (the un-cleared 5 s auto-check timer and the `net.fetch` double cast) are folded in here so only one plan touches that file.

**Tech Stack:** Electron 45 (`dialog.showErrorBox`, `app.exit`, `app.setPath`, `net.fetch`), Node 22 `node:sqlite`, Vitest (node environment).

**Spec:** `docs/superpowers/backlog.md` §1「启动失败必须可见」, §2「开发模式强制隔离数据目录」, and the §3 update-checker items「`net.fetch` 双重 cast」「5s 启动检查定时器未在退出时清除」.

## Global Constraints

- No new dependencies. Tests live in `tests/` and use the Vitest node environment plus `tests/helpers/fixtures.ts`.
- A failed startup exits with code `1` through `app.exit(1)`: `app.quit()` takes no exit code, and `app.exit` does not emit `will-quit`, so resources are released explicitly before exiting.
- Dev mode is `!app.isPackaged`. Its data directory is the default `userData` path plus `-dev` (macOS: `~/Library/Application Support/ItsukaComic-dev`). A non-blank `ITSUKA_DATA_DIR` wins in every mode and is resolved to an absolute path. A missing data directory is created before `app.setPath`.
- Error box title is exactly `ItsukaComic 无法启动`; content is the error message, a blank line, then `数据目录：<dataDir>`.
- `LibraryStore` with `user_version > SCHEMA_VERSION` throws a message containing both `unsupported database version <N>` and `升级`, leaves the file untouched, and closes its connection.
- Code comments are Chinese like the surrounding code; identifiers are English. `CHANGELOG.md` is only written at release time — do not touch it.
- `npm test` (635 tests at baseline) and `npm run typecheck` must stay green.

## Review Focus

- The failure happens **after** a window exists (for example `registerIpc` throws): the window must not stay on screen — `app.exit(1)` closes it. Manual check 3 in Task 4.
- `ITSUKA_DATA_DIR` points somewhere that cannot be created (permission denied): must surface the error box and exit `1`, not an uncaught exception. Pinned by Task 1 (`start` rejects → exit 1) and manual check 2.
- An old build opening a newer library: the error box must appear, and the library file must be byte-for-byte untouched (no `.corrupt-*` rename, `user_version` unchanged). Pinned in Task 3.
- A normal `Cmd+Q` after a failed startup must not double-close the store (`node:sqlite` throws on a second `close()`); the release function is idempotent. Pinned in Task 1 (`release` throwing still exits) and by the `released` flag in Task 4.
- Other dev-only variables (`ITSUKA_UPDATE_CURRENT_VERSION`, `ITSUKA_FIXTURE_ROOT`) keep working with the dev data directory. Manual check 1.

---

### Task 1: Guarded startup `runStartup`

**Files:**
- Create: `src/main/startup.ts`
- Test: `tests/startup.test.ts`

**Interfaces:**
- Produces:
```ts
export const STARTUP_ERROR_TITLE = 'ItsukaComic 无法启动'
export function formatStartupError(error: unknown): string
export interface StartupDeps {
  dataDir: string
  start(): void | Promise<void>
  release(): void
  showErrorBox(title: string, content: string): void
  exit(code: number): void
}
export function runStartup(deps: StartupDeps): Promise<void>
```
- Task 4 consumes `runStartup` and `STARTUP_ERROR_TITLE`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it, vi } from 'vitest'
import { STARTUP_ERROR_TITLE, formatStartupError, runStartup } from '../src/main/startup'

describe('formatStartupError', () => {
  it('uses the message of Error values and stringifies strings', () => {
    expect(formatStartupError(new Error('boom'))).toBe('boom')
    expect(formatStartupError('plain')).toBe('plain')
  })

  it('falls back to a generic message for empty or unknown errors', () => {
    expect(formatStartupError(new Error(''))).toBe('未知错误')
    expect(formatStartupError(undefined)).toBe('未知错误')
    expect(formatStartupError({ code: 1 })).toBe('未知错误')
  })
})

function makeDeps(start: () => Promise<void>) {
  const calls: string[] = []
  const deps = {
    dataDir: '/tmp/itsuka-data',
    start,
    release: () => {
      calls.push('release')
    },
    showErrorBox: (title: string, content: string) => {
      calls.push(`box:${title}:${content}`)
    },
    exit: (code: number) => {
      calls.push(`exit:${code}`)
    }
  }
  return { calls, deps }
}

describe('runStartup', () => {
  it('does nothing else when start resolves', async () => {
    const { calls, deps } = makeDeps(async () => {})
    await runStartup(deps)
    expect(calls).toEqual([])
  })

  it('shows the error with the data dir, releases resources, then exits with 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { calls, deps } = makeDeps(async () => {
      throw new Error('unsupported database version 7')
    })
    await runStartup(deps)
    expect(calls).toEqual([
      `box:${STARTUP_ERROR_TITLE}:unsupported database version 7\n\n数据目录：/tmp/itsuka-data`,
      'release',
      'exit:1'
    ])
    vi.restoreAllMocks()
  })

  it('still exits with 1 when release or the dialog throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.fn()
    await runStartup({
      dataDir: '/tmp/itsuka-data',
      start: () => {
        throw new Error('boom')
      },
      release: () => {
        throw new Error('release failed')
      },
      showErrorBox: () => {
        throw new Error('no display')
      },
      exit
    })
    expect(exit).toHaveBeenCalledWith(1)
    vi.restoreAllMocks()
  })

  it('handles a synchronous throw from start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.fn()
    await runStartup({
      dataDir: '/tmp/itsuka-data',
      start: () => {
        throw 'disk full'
      },
      release: () => {},
      showErrorBox: () => {},
      exit
    })
    expect(exit).toHaveBeenCalledWith(1)
    vi.restoreAllMocks()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/startup.test.ts`
Expected: FAIL — cannot resolve `../src/main/startup`.

- [ ] **Step 3: Implement `src/main/startup.ts`**

- `formatStartupError`: `Error` → its `message`; string → the string; otherwise `'未知错误'`. An `Error` whose message is empty also yields `'未知错误'`.
- `runStartup`: `try { await deps.start() } catch (error) { ... }`. In the catch: `console.error('startup failed', error)`, then call `showErrorBox(STARTUP_ERROR_TITLE, \`${formatStartupError(error)}\n\n数据目录：${deps.dataDir}\`)`) and `release()` each inside its own try/catch (a thrown error is logged with `console.error` and swallowed), then `deps.exit(1)` outside any try so a throwing `exit` is not hidden.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/startup.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/startup.ts tests/startup.test.ts
git commit -m "feat: add guarded startup that surfaces failures"
```

---

### Task 2: Data directory resolution `resolveUserDataDir`

**Files:**
- Create: `src/main/userDataDir.ts`
- Test: `tests/userDataDir.test.ts`

**Interfaces:**
- Produces:
```ts
export const DEV_DATA_DIR_SUFFIX = '-dev'
export function resolveUserDataDir(options: {
  packaged: boolean
  defaultPath: string
  envDir: string | undefined
}): string
```
- Task 4 consumes `resolveUserDataDir`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import { DEV_DATA_DIR_SUFFIX, resolveUserDataDir } from '../src/main/userDataDir'

const DEFAULT = '/Users/u/Library/Application Support/ItsukaComic'

describe('resolveUserDataDir', () => {
  it('appends the dev suffix to the default userData path when unpackaged', () => {
    expect(DEV_DATA_DIR_SUFFIX).toBe('-dev')
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: undefined })
    ).toBe(`${DEFAULT}-dev`)
  })

  it('keeps the default userData path when packaged', () => {
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: undefined })
    ).toBe(DEFAULT)
  })

  it('lets ITSUKA_DATA_DIR win in both modes and resolves it to an absolute path', () => {
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: '/tmp/lib' })
    ).toBe('/tmp/lib')
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: 'rel/data' })
    ).toBe(resolve('rel/data'))
  })

  it('treats a blank ITSUKA_DATA_DIR as unset', () => {
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: '   ' })
    ).toBe(`${DEFAULT}-dev`)
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: '' })
    ).toBe(DEFAULT)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/userDataDir.test.ts`
Expected: FAIL — cannot resolve `../src/main/userDataDir`.

- [ ] **Step 3: Implement `src/main/userDataDir.ts`**

Order of decisions: a `envDir` that is a string with non-whitespace content → `resolve(envDir.trim())`; otherwise `!packaged` → `${defaultPath}${DEV_DATA_DIR_SUFFIX}`; otherwise `defaultPath`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/userDataDir.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/userDataDir.ts tests/userDataDir.test.ts
git commit -m "feat: resolve an isolated data directory for dev builds"
```

---

### Task 3: `LibraryStore` refuses newer schemas with an upgrade hint

**Files:**
- Modify: `src/main/libraryStore.ts` (constructor and the `version > SCHEMA_VERSION` branch of `initSchema`)
- Test: `tests/libraryStore.test.ts` (new `describe` at the end of the file; it reuses the module-level `root` / `dbFile` and the existing `DatabaseSync`, `readdirSync` imports)

- [ ] **Step 1: Write the failing test**

```ts
describe('newer schema versions', () => {
  it('refuses a database from a newer app, asks for an upgrade, and leaves the file alone', () => {
    const raw = new DatabaseSync(dbFile)
    raw.exec('PRAGMA user_version = 99')
    raw.close()

    let thrown: unknown
    try {
      new LibraryStore(dbFile)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    const message = (thrown as Error).message
    expect(message).toMatch(/unsupported database version 99/)
    expect(message).toMatch(/升级/)

    const check = new DatabaseSync(dbFile)
    expect(
      (check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    ).toBe(99)
    check.close()
    expect(readdirSync(root).some(name => name.includes('corrupt'))).toBe(false)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/libraryStore.test.ts -t "newer schema versions"`
Expected: FAIL on `expect(message).toMatch(/升级/)`.

- [ ] **Step 3: Implement**

- Message: `` `unsupported database version ${version}：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开` ``.
- Constructor: wrap `this.initSchema(legacyJsonPath)` and `this.rebuildKnownImages()` in a try/catch that calls `this.db.close()` and rethrows, so a refused or failed migration never leaks an open connection.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/libraryStore.test.ts`
Expected: PASS (whole file).

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryStore.test.ts
git commit -m "fix: explain newer library schemas and close the connection on failure"
```

---

### Task 4: Wire the guarded startup and the dev data directory into `index.ts`

**Files:**
- Modify: `src/main/index.ts`
- Verify only (no new unit test: `index.ts` runs Electron side effects at import and is not importable under Vitest)

**Interfaces:**
- Consumes: `runStartup`, `STARTUP_ERROR_TITLE` (not used directly — `runStartup` owns the title), `resolveUserDataDir` from Tasks 1–2.

- [ ] **Step 1: Restructure the boot sequence**

Make these edits to `src/main/index.ts`; everything not listed stays as is.

1. Imports: add `dialog` to the `electron` import, `mkdirSync` from `fs`, `runStartup` from `./startup`, `resolveUserDataDir` from `./userDataDir`.
2. Delete the top-level block `if (process.env.ITSUKA_DATA_DIR) { app.setPath('userData', process.env.ITSUKA_DATA_DIR) }` and replace it with:
   ```ts
   const dataDir = resolveUserDataDir({
     packaged: app.isPackaged,
     defaultPath: app.getPath('userData'),
     envDir: process.env.ITSUKA_DATA_DIR
   })
   ```
3. Add module state and one idempotent release function:
   ```ts
   let autoCheckTimer: ReturnType<typeof setTimeout> | undefined
   let released = false

   function releaseResources(): void {
     if (released) return
     released = true
     if (autoCheckTimer !== undefined) clearTimeout(autoCheckTimer)
     updateService?.dispose()
     archives?.closeAll()
     recentArchives?.dispose()
     store?.close()
   }
   ```
4. Replace `app.whenReady().then(async () => { … })` with `void runStartup({ dataDir, start, release, showErrorBox, exit })` where:
   - `start` is the old callback body, preceded by `mkdirSync(dataDir, { recursive: true })`, `app.setPath('userData', dataDir)` and `await app.whenReady()` (in that order, all inside `start` so a bad path is reported the same way).
   - `release: releaseResources`
   - `showErrorBox: (title, content) => dialog.showErrorBox(title, content)`
   - `exit: code => app.exit(code)`
5. Inside `start`, replace the bare `setTimeout(() => void service.check({ auto: true }).catch(() => {}), 5000)` with an assignment to `autoCheckTimer` whose callback first sets `autoCheckTimer = undefined` and then runs the same check.
6. Replace `app.on('will-quit', () => { … })` with `app.on('will-quit', releaseResources)`.
7. Collapse the `net.fetch` double cast into one documented adapter used as `fetchImpl`:
   ```ts
   /** Electron 的 net.fetch 与全局 Response 类型不同源,类型收口只放在这一处 */
   function fetchViaNet(
     url: string,
     init?: { headers?: Record<string, string>; signal?: AbortSignal }
   ): Promise<Response> {
     return net.fetch(url, init as RequestInit) as unknown as Promise<Response>
   }
   ```
   Then try removing each cast in turn and keep only the ones `npm run typecheck` still requires. Put `fetchImpl: fetchViaNet` in the `UpdateService` options.

- [ ] **Step 2: Typecheck, test, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: typecheck clean, 646 tests pass (baseline 635 + 6 + 4 + 1), zero failures, build succeeds.

- [ ] **Step 3: Commit**

```bash
git add src/main/index.ts
git commit -m "fix: report startup failures and isolate the dev data directory"
```

- [ ] **Step 4: Manual acceptance (needs a GUI; record the result of each check in the final report)**

1. Dev data directory: run `npm run dev`, wait for the window, quit. `~/Library/Application Support/ItsukaComic-dev/library.sqlite` exists and the modification time of `~/Library/Application Support/ItsukaComic/library.sqlite` is unchanged.
2. Env override: `ITSUKA_DATA_DIR="$(mktemp -d)/nested" npm run dev` — the `nested` directory is created and holds `library.sqlite`.
3. Visible failure with exit code 1, using the dev build so no release artifact is touched:
   ```bash
   D="$(mktemp -d)"
   node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('PRAGMA user_version = 99');d.close()" "$D/library.sqlite"
   npm run build
   ITSUKA_DATA_DIR="$D" npx electron . ; echo "exit=$?"
   ```
   Expected: a dialog titled `ItsukaComic 无法启动` with `unsupported database version 99：书库由更新版本的 ItsukaComic 创建，请升级应用后再打开` and `数据目录：$D`; after dismissing it the process ends and `exit=1`; no window stays open.

---

### Task 5: Document the dev data directory

**Files:**
- Modify: `README.md` (开发辅助环境变量 list, lines ~198–202)

- [ ] **Step 1: Update the two bullets**

Replace the `ITSUKA_DATA_DIR` bullet and add the dev default so the list reads:

```markdown
- `ITSUKA_FIXTURE_ROOT=/path/to/dir`：启动时自动把目录加入监控。
- 开发模式（`npm run dev`）默认使用独立数据目录 `<userData>-dev`（macOS 为 `~/Library/Application Support/ItsukaComic-dev`），不会读写正式版书架。
- `ITSUKA_DATA_DIR=/path/to/data`：显式指定数据目录（正式包同样生效），目录不存在会自动创建。
- `ITSUKA_UPDATE_CURRENT_VERSION=0.2.0`：仅开发模式生效，覆盖当前版本号以测试更新界面。
```

- [ ] **Step 2: Verify**

Run: `grep -n "ITSUKA_DATA_DIR\|ItsukaComic-dev" README.md`
Expected: both bullets present.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: describe the isolated dev data directory"
```
