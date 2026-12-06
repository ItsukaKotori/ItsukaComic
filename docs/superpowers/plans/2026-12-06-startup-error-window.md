# ItsukaComic Startup Error Window Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the native `dialog.showErrorBox` of a failed startup with a small window that looks like the app, without losing the non-zero exit code.

**Architecture:** A pure module renders a self-contained HTML page (inline CSS with the app's palette and font stacks, no scripts, strict CSP). A second module shows it in a `hiddenInset` window, intercepts two in-page navigation actions (`open-data-dir`, `quit`), and resolves when the window closes. `runStartup` now awaits a `report()` hook instead of a blocking `showErrorBox`; `index.ts` implements `report()` with the styled window and falls back to the native box if the window cannot be shown. A failure flag makes `window-all-closed` and `before-quit` exit with code `1`.

**Tech Stack:** Electron 45 (`BrowserWindow`, `shell.openPath`), TypeScript, Vitest (node environment).

**Spec:** User request in this session:「软件启动失败的弹框能够和软件UI保持一致嘛」. Builds on `docs/superpowers/plans/2026-12-06-startup-failure-and-dev-data-dir.md` (already integrated).

## Global Constraints

- No new dependencies.
- The page is self-contained: inline CSS only, no `<script>`, no external requests (`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`), so it renders even when the renderer bundle is broken.
- Palette and fonts are the app's tokens from `src/renderer/src/styles.css`: paper `#F5EEE2`, paper-2 `#FAF5EC`, ink `#211C17`, ink-2 `#3C342B`, muted `#6F6558`, tea `#9F4F48`, tea-hi `#873F39`; display font `"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "Baskerville", serif`; sans `"PingFang SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif`; mono `"SF Mono", Menlo, monospace`.
- Every user-visible string that comes from an error or a path is HTML-escaped.
- The exit code stays `1` however the window goes away: the「退出」action, the red traffic light, or `Cmd+Q`.
- If the styled window cannot be shown (the app never becomes ready, the page fails to load), fall back to `dialog.showErrorBox` with the same text; the exit code is still `1`.
- The window chrome matches the main window: `titleBarStyle: 'hiddenInset'`, traffic lights at `{ x: 16, y: 16 }`, background `#F5EEE2`, not resizable.
- Code comments are Chinese; identifiers are English. `CHANGELOG.md` and `README.md` are only written at release time — do not touch them.
- `npm test` (669 tests at baseline) and `npm run typecheck` must stay green.

## Review Focus

- A failure **before** `app.whenReady()` resolves (the data directory cannot be created): the report hook must wait for ready and still show the styled window; only a broken window falls back to the native box. Manual check 3 in Task 4.
- `Cmd+Q` while the error window is up must exit with `1`, not `0`: `before-quit` is intercepted (handler in Task 4 Step 2; it cannot be driven from the background, so it is verified by code reading).
- Closing the window with the red traffic light races `window-all-closed` (`app.quit()` would exit `0`): the failure flag makes that path release and exit `1` as well. Manual check 1 in Task 4.
- An error message containing `<` or `"` must not be able to inject markup into the page. Pinned in Task 1.
- A failure after the main window exists (for example `registerIpc` throws): the main window stays behind the error window and is closed by `app.exit(1)` after dismissal. Verified by code reading (the same report → release → exit path as the other cases).
- A page that fails to load must fall back to the native box: the window promise rejects before the window is destroyed. Pinned by the fake-`BrowserWindow` test in Task 2.

---

### Task 1: The error page

**Files:**
- Create: `src/main/startupErrorPage.ts`
- Test: `tests/startupErrorPage.test.ts`

**Interfaces:**
- Produces:
```ts
export interface StartupErrorPageData {
  message: string
  dataDir: string
}
export function escapeHtml(value: string): string
export function renderStartupErrorPage(data: StartupErrorPageData): string
```
- Task 2 consumes `renderStartupErrorPage`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'
import {
  escapeHtml,
  renderStartupErrorPage
} from '../src/main/startupErrorPage'

describe('escapeHtml', () => {
  it('escapes markup delimiters', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
  })
})

describe('renderStartupErrorPage', () => {
  const html = renderStartupErrorPage({
    message: 'unsupported database version 99：请升级应用',
    dataDir: '/Users/u/Library/Application Support/ItsukaComic'
  })

  it('shows the message and the data directory', () => {
    expect(html).toContain('unsupported database version 99：请升级应用')
    expect(html).toContain('数据目录：/Users/u/Library/Application Support/ItsukaComic')
    expect(html).toContain('无法启动')
  })

  it('uses the app palette and both actions', () => {
    expect(html).toContain('#F5EEE2')
    expect(html).toContain('#9F4F48')
    expect(html).toContain('href="itsuka-error://open-data-dir"')
    expect(html).toContain('href="itsuka-error://quit"')
    expect(html).toContain('打开数据目录')
    expect(html).toContain('退出')
  })

  it('is self-contained: no scripts, no external requests', () => {
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'")
  })

  it('escapes error text so it cannot inject markup', () => {
    const injected = renderStartupErrorPage({
      message: '<img src=x onerror="alert(1)">&',
      dataDir: '<b>/tmp</b>'
    })
    expect(injected).not.toContain('<img')
    expect(injected).not.toContain('<b>')
    expect(injected).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;')
    expect(injected).toContain('&lt;b&gt;/tmp&lt;/b&gt;')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/startupErrorPage.test.ts`
Expected: FAIL — cannot resolve `../src/main/startupErrorPage`.

- [ ] **Step 3: Implement `src/main/startupErrorPage.ts`**

`escapeHtml` replaces `&`, `<`, `>`, `"`, `'` (in that order). `renderStartupErrorPage` returns exactly this document, with `{message}` and `{dataDir}` replaced by their escaped values:

```html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ItsukaComic</title>
<style>
  :root { color-scheme: light; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column; box-sizing: border-box;
    padding: 44px 40px 28px 96px;
    background: #F5EEE2; color: #211C17;
    font: 13px/1.7 "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased; user-select: none;
  }
  .kicker { font: 8.5px/1 "SF Mono", Menlo, monospace; letter-spacing: .2em; color: #6F6558; }
  h1 {
    margin: 10px 0 0;
    font: 600 26px/1.2 "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Baskerville, serif;
    letter-spacing: .05em;
  }
  p { margin: 14px 0 0; color: #3C342B; }
  pre {
    margin: 14px 0 0; padding: 12px 14px;
    border: 1px solid rgba(33, 28, 23, 0.14); border-radius: 4px; background: #FAF5EC;
    white-space: pre-wrap; word-break: break-all; user-select: text;
    font: 12px/1.7 "SF Mono", Menlo, monospace; color: #211C17;
  }
  .dir { margin: 10px 0 0; font-size: 11.5px; color: #6F6558; user-select: text; word-break: break-all; }
  .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: auto; padding-top: 24px; }
  a {
    display: inline-flex; align-items: center; height: 36px; padding: 0 18px;
    border-radius: 4px; text-decoration: none; font-size: 12.5px; font-weight: 500;
  }
  a:focus-visible { outline: 2px solid #9F4F48; outline-offset: 2px; }
  .ghost { border: 1px solid rgba(33, 28, 23, 0.26); color: #3C342B; }
  .ghost:hover { background: rgba(33, 28, 23, 0.05); color: #211C17; }
  .primary { background: #9F4F48; color: #FAF5EC; }
  .primary:hover { background: #873F39; }
</style>
</head>
<body>
  <div class="kicker">ITSUKACOMIC</div>
  <h1>无法启动</h1>
  <p>应用在启动时遇到了问题，需要退出。下面的信息可以帮助定位原因。</p>
  <pre>{message}</pre>
  <div class="dir">数据目录：{dataDir}</div>
  <div class="actions">
    <a class="ghost" href="itsuka-error://open-data-dir">打开数据目录</a>
    <a class="primary" href="itsuka-error://quit">退出</a>
  </div>
</body>
</html>
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/startupErrorPage.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/startupErrorPage.ts tests/startupErrorPage.test.ts
git commit -m "feat: render a self-contained startup error page"
```

---

### Task 2: The error window

**Files:**
- Create: `src/main/startupErrorWindow.ts`
- Verify only (Electron side effects; not importable under Vitest)

**Interfaces:**
- Consumes: `renderStartupErrorPage` from Task 1.
- Produces:
```ts
export type StartupErrorAction = 'open-data-dir' | 'quit'
export function resolveStartupErrorAction(url: string): StartupErrorAction | null
export interface StartupErrorWindowOptions {
  message: string
  dataDir: string
  openDataDir(dataDir: string): void
}
export function showStartupErrorWindow(options: StartupErrorWindowOptions): Promise<void>
```
- The promise resolves when the window has closed; it rejects when the page could not be loaded (the rejection is delivered before the window is destroyed, so a synchronous `closed` event cannot win the race). `resolveStartupErrorAction` is the pure dispatch the `will-navigate` handler relies on; both are pinned in `tests/startupErrorWindow.test.ts` (the window with a fake `BrowserWindow` whose `destroy()` emits `closed` synchronously).

- [ ] **Step 1: Implement `src/main/startupErrorWindow.ts`**

```ts
import { BrowserWindow } from 'electron'
import { renderStartupErrorPage } from './startupErrorPage'

const OPEN_DATA_DIR = 'itsuka-error://open-data-dir'
const QUIT = 'itsuka-error://quit'

/**
 * 启动失败窗口:自包含页面,不依赖渲染层 bundle。
 * 窗口关闭时 resolve;页面加载失败时销毁窗口并 reject,由调用方退回系统弹框。
 */
export function showStartupErrorWindow(options: StartupErrorWindowOptions): Promise<void> {
  const win = new BrowserWindow({
    width: 560,
    height: 400,
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'ItsukaComic',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#F5EEE2',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  })

  return new Promise<void>((resolve, reject) => {
    let settled = false
    win.once('closed', () => {
      settled = true
      resolve()
    })
    // 页面里的动作以导航形式发出;一律拦截,不离开错误页
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (url.startsWith(OPEN_DATA_DIR)) options.openDataDir(options.dataDir)
      else if (url.startsWith(QUIT)) win.close()
    })
    const html = renderStartupErrorPage({ message: options.message, dataDir: options.dataDir })
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(
      () => {
        if (!settled && !win.isDestroyed()) win.show()
      },
      error => {
        if (settled) return
        settled = true
        win.destroy()
        reject(error)
      }
    )
  })
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add src/main/startupErrorWindow.ts
git commit -m "feat: show startup failures in an app-styled window"
```

---

### Task 3: `runStartup` awaits a report hook

**Files:**
- Modify: `src/main/startup.ts`
- Test: `tests/startup.test.ts`

**Interfaces:**
- Produces (replaces `showErrorBox`):
```ts
export interface StartupFailure {
  title: string
  message: string
  dataDir: string
}
export interface StartupDeps {
  dataDir: string
  start(): void | Promise<void>
  release(): void
  report(failure: StartupFailure): void | Promise<void>
  exit(code: number): void
}
export async function runStartup(deps: StartupDeps): Promise<void>
```
- Task 4 consumes `report` and `StartupFailure`.

- [ ] **Step 1: Update the tests**

In `tests/startup.test.ts`, replace the `showErrorBox` stub with a recording `report`:

```ts
function makeDeps(start: () => Promise<void>) {
  const calls: string[] = []
  const deps = {
    dataDir: '/tmp/itsuka-data',
    start,
    release: () => {
      calls.push('release')
    },
    report: (failure: { title: string; message: string; dataDir: string }) => {
      calls.push(`report:${failure.title}:${failure.message}:${failure.dataDir}`)
    },
    exit: (code: number) => {
      calls.push(`exit:${code}`)
    }
  }
  return { calls, deps }
}
```

and the expectations:

```ts
it('reports the failure with the data dir, releases resources, then exits with 1', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { calls, deps } = makeDeps(async () => {
    throw new Error('unsupported database version 7')
  })
  await runStartup(deps)
  expect(calls).toEqual([
    'report:ItsukaComic 无法启动:unsupported database version 7:/tmp/itsuka-data',
    'release',
    'exit:1'
  ])
})

it('waits for the report before releasing and exiting', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const calls: string[] = []
  let dismiss!: () => void
  const shown = new Promise<void>(resolve => {
    dismiss = resolve
  })
  await runStartup({
    dataDir: '/tmp/itsuka-data',
    start: () => {
      throw new Error('boom')
    },
    release: () => {
      calls.push('release')
    },
    report: () => {
      calls.push('report')
      return shown
    },
    exit: code => calls.push(`exit:${code}`)
  }).then(() => calls.push('done'))
  await Promise.resolve()
  expect(calls).toEqual(['report'])
  dismiss()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(calls).toEqual(['report', 'release', 'exit:1', 'done'])
})

it('still exits with 1 when report or release throws', async () => {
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
    report: () => {
      throw new Error('no window')
    },
    exit
  })
  expect(exit).toHaveBeenCalledWith(1)
})
```

Keep the other tests ("does nothing else when start resolves", "handles a synchronous throw from start") with the stub renamed. Remove the inline `vi.restoreAllMocks()` calls if any remain (the file has a top-level `afterEach`).

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/startup.test.ts`
Expected: FAIL — `showErrorBox` is no longer part of `StartupDeps` and `report` is not called.

- [ ] **Step 3: Implement `src/main/startup.ts`**

```ts
export interface StartupFailure {
  title: string
  message: string
  dataDir: string
}

export interface StartupDeps {
  dataDir: string
  start(): void | Promise<void>
  release(): void
  report(failure: StartupFailure): void | Promise<void>
  exit(code: number): void
}

/**
 * 启动失败时的兜底流程:展示失败(等用户处理完)→ 释放资源 → 以退出码 1 结束。
 * 展示或释放资源本身失败只记录日志,不阻断退出。
 */
export async function runStartup(deps: StartupDeps): Promise<void> {
  try {
    await deps.start()
  } catch (error) {
    console.error('startup failed', error)
    try {
      await deps.report({
        title: STARTUP_ERROR_TITLE,
        message: formatStartupError(error),
        dataDir: deps.dataDir
      })
    } catch (reportError) {
      console.error('failed to report the startup failure', reportError)
    }
    try {
      deps.release()
    } catch (releaseError) {
      console.error('failed to release resources after startup failure', releaseError)
    }
    deps.exit(1)
  }
}
```

Keep `STARTUP_ERROR_TITLE` and `formatStartupError` unchanged.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/startup.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/startup.ts tests/startup.test.ts
git commit -m "refactor: let the startup guard await a report hook"
```

---

### Task 4: Wire the styled window into `index.ts`

**Files:**
- Modify: `src/main/index.ts`
- Verify by typecheck/build plus manual acceptance (the window needs a real Electron session)

**Interfaces:**
- Consumes: `showStartupErrorWindow` (Task 2), `report` / `StartupFailure` (Task 3), `runStartup` / `releaseResources` (already in the file).

- [ ] **Step 1: Implement the report hook**

In `src/main/index.ts`:

- import `showStartupErrorWindow` from `./startupErrorWindow` and `type StartupFailure` from `./startup`.
- add module state and the hook:

```ts
let startupFailure: StartupFailure | null = null

/** 优先用应用自己的界面展示启动失败;窗口出不来时退回系统弹框 */
async function reportStartupFailure(failure: StartupFailure): Promise<void> {
  startupFailure = failure
  try {
    if (!app.isReady()) await app.whenReady()
    await showStartupErrorWindow({
      message: failure.message,
      dataDir: failure.dataDir,
      openDataDir: dir => {
        void shell.openPath(dir)
      }
    })
    return
  } catch (error) {
    console.error('failed to show the startup error window', error)
  }
  dialog.showErrorBox(failure.title, `${failure.message}\n\n数据目录：${failure.dataDir}`)
}
```

- pass it to the guard: replace `showErrorBox: (title, content) => dialog.showErrorBox(title, content)` with `report: reportStartupFailure`.

- [ ] **Step 2: Keep the exit code at 1 on every way out**

Replace the `window-all-closed` handler and add a `before-quit` handler:

```ts
// 启动失败后,无论怎么关掉错误窗口(退出按钮、红绿灯、Cmd+Q)都以 1 退出
app.on('window-all-closed', () => {
  if (startupFailure) {
    releaseResources()
    app.exit(1)
    return
  }
  app.quit()
})

app.on('before-quit', event => {
  if (!startupFailure) return
  event.preventDefault()
  releaseResources()
  app.exit(1)
})
```

`app.on('will-quit', releaseResources)` stays as it is.

- [ ] **Step 3: Typecheck, test, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: clean, 675 tests pass (669 + 5 + 1), build succeeds.

- [ ] **Step 4: Commit**

```bash
git add src/main/index.ts
git commit -m "feat: show startup failures in an app-styled window"
```

- [ ] **Step 5: Manual acceptance (needs a GUI; the controller runs it with a v99 database and records each result)**

1. Red traffic light: launch the built app with a `user_version = 99` library — the styled window appears (paper background, kicker `ITSUKACOMIC`, title「无法启动」, the message in a mono block, 「数据目录：…」, two buttons); closing it with the red traffic light ends the process with exit code `1`. Verified.
2. 「退出」action: same setup, click「退出」— exit code `1`. Verified.
3. Failure before ready: `ITSUKA_DATA_DIR` pointing under a regular file (the directory cannot be created) — the same styled window appears (showing the `ENOTDIR` message) and exits `1`. Verified.
4. 「打开数据目录」 opens the data directory in Finder (or the nearest existing ancestor when it was never created). Verified.
5. `Cmd+Q` while the window is up, and a failure after the main window exists: cannot be driven from the background; verified by code reading (the `before-quit` handler and the shared report → release → exit path).
6. Fallback: pinned by the fake-`BrowserWindow` test in Task 2 — the window promise rejects before the window is destroyed, so `dialog.showErrorBox` runs; its text is unchanged.
