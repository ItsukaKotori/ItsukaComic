# ItsukaComic Update Checker Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the deferred update-checker items: strict HTTPS validation, released response bodies on failures, no leftover `.part` file after a cancelled download, a preload↔main channel contract test, and a settings panel that announces progress, keeps keyboard focus, and shows a pending state.

**Architecture:** The HTTPS check moves into `@shared/update` as a URL-parsing predicate used by both the update service and the cached-state sanitizer. The service cancels the body of every response it does not read, and waits for the download stream to be closed before it deletes the `.part` file. A new contract test walks the exposed preload API and compares its invoke channels with the channels the main process registers. In the renderer, the settings update section gets one visually hidden live region, a `progressbar` role for the download bar, focus hand-over after cancel/retry, and a pending state for the auto-check switch.

**Tech Stack:** Electron 45 (`net.fetch`, `ipcMain`, `ipcRenderer`), Node 22 streams, React 18, Tailwind, Vitest (node environment).

**Spec:** `docs/superpowers/backlog.md` §3「更新检查器（v0.3.1）」. The two backlog items that live in `src/main/index.ts` (`net.fetch` double cast, un-cleared 5 s auto-check timer) are implemented in `docs/superpowers/plans/2026-12-06-startup-failure-and-dev-data-dir.md`.

## Global Constraints

- No new dependencies. Vitest runs in the node environment: there is no renderer test harness, so renderer changes are verified with `npm run typecheck`, `npm run build`, and the manual acceptance lists.
- Only `https://` URLs with a real host are accepted. A value that merely starts with `https://` (for example `https://`) is rejected.
- A response whose body is not read must have its body cancelled, so the connection is released instead of lingering.
- A cancelled download must not leave a `.part` file behind: the file is removed only after the write stream has closed.
- Every channel the preload invokes has exactly one main-process handler, and vice versa. The contract test compares the sets; a mismatch is fixed in the source, never by weakening the assertion.
- Chinese UI copy; the existing `paper`/`tea`/`ink` visual language.
- `CHANGELOG.md` is only written at release time — do not touch it.
- `npm test` (635 tests at baseline) and `npm run typecheck` must stay green.

## Review Focus

- A cached release whose asset URL is `https://` (prefix only) must be dropped when the state file is read, not treated as a valid download URL. Pinned in Task 1.
- A failed check or a 404 download must not leave an open HTTP connection behind. Pinned in Task 2.
- Cancelling a slow download must remove the `.part` file — and must not delete a file that a later download has already started to write. Pinned in Task 4.
- A main-process handler without a preload caller (and the other way round) is dead code or a broken call. Pinned in Task 5.
- The download progress must be announced as a progress bar, and the buttons inside the live region must not be re-announced on every status change. Manual check 1 in Task 6.

---

### Task 1: Strict HTTPS validation shared by the service and the state file

**Files:**
- Modify: `src/shared/update.ts`
- Modify: `src/main/updateService.ts` (use the shared helper instead of its local copy)
- Modify: `src/main/updateState.ts` (`sanitizeCachedUpdate`)
- Test: `tests/update.test.ts`, `tests/updateState.test.ts`

**Interfaces:**
- Produces in `src/shared/update.ts`:
```ts
export function isHttpsUrl(value: unknown): value is string
```
- `updateService.ts` and `updateState.ts` import it; the local `isHttpsUrl` in `updateService.ts` is deleted.

- [ ] **Step 1: Write the failing tests**

In `tests/update.test.ts` add:

```ts
describe('isHttpsUrl', () => {
  it('accepts absolute https urls', () => {
    expect(isHttpsUrl('https://github.com/ItsukaKotori/ItsukaComic/releases')).toBe(true)
    expect(isHttpsUrl('HTTPS://api.github.com/repos')).toBe(true)
  })

  it('rejects values that only carry the prefix or are not https', () => {
    expect(isHttpsUrl('https://')).toBe(false)
    expect(isHttpsUrl('https:// ')).toBe(false)
    expect(isHttpsUrl('http://github.com')).toBe(false)
    expect(isHttpsUrl('github.com')).toBe(false)
    expect(isHttpsUrl('')).toBe(false)
    expect(isHttpsUrl(42)).toBe(false)
  })
})
```

and add `isHttpsUrl` to that file's import from `@shared/update`.

In `tests/updateState.test.ts`, extend the `invalid` array inside the existing test `drops invalid latest entries on load` with one entry:

```ts
{ ...release, zipUrl: 'https://' },
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/update.test.ts tests/updateState.test.ts`
Expected: FAIL — `@shared/update` does not export `isHttpsUrl`, and the state file still accepts a prefix-only URL.

- [ ] **Step 3: Implement**

In `src/shared/update.ts`:

```ts
/** 只接受能解析、协议为 https 且带主机名的绝对 URL */
export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && url.hostname !== ''
}
```

In `src/main/updateService.ts` delete the local `isHttpsUrl` and import the shared one. In `src/main/updateState.ts` replace the prefix check in `sanitizeCachedUpdate`:

```ts
for (const field of URL_FIELDS) {
  if (!isHttpsUrl(strings[field])) return null
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/update.test.ts tests/updateState.test.ts tests/updateService.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/update.ts src/main/updateService.ts src/main/updateState.ts tests/update.test.ts tests/updateState.test.ts
git commit -m "fix: validate update urls by parsing them"
```

---

### Task 2: Release the body of every response that is not read

**Files:**
- Modify: `src/main/updateService.ts` (`fetchLatestRelease`, `fetchChecksum`, `runDownload`)
- Test: `tests/updateService.test.ts`

**Interfaces:**
- Produces a module-local helper in `src/main/updateService.ts`:
```ts
function discardBody(response: Response): void
```

- [ ] **Step 1: Write the failing tests**

Append to `tests/updateService.test.ts` (the file already provides `fakeFetch`, `makeService`, `writeState`, `jsonResponse`, `checksumResponse`, `ZIP_BYTES`, `CACHED_RELEASE`, `releasePayload`):

```ts
function trackedResponse(status: number): {
  response: Response
  cancel: ReturnType<typeof vi.fn>
} {
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start() {},
    cancel
  })
  return { response: new Response(body, { status }), cancel }
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('UpdateService response cleanup', () => {
  it('cancels the body of a failed release lookup', async () => {
    const { response, cancel } = trackedResponse(503)
    const { impl } = fakeFetch(response)
    const service = makeService(impl)

    const status = await service.check()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 503')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('cancels the body of a missing checksum and of a missing zip', async () => {
    writeState({ latest: CACHED_RELEASE })
    const checksum = trackedResponse(404)
    const refreshed = jsonResponse(refreshedPayload())
    const zip = trackedResponse(404)
    // 顺序:旧校验 404 → 重新取 release → 新校验成功 → zip 404
    const { impl } = fakeFetch(
      checksum.response,
      refreshed,
      checksumResponse(ZIP_BYTES),
      zip.response
    )
    const service = makeService(impl)

    const status = await service.download()
    await flush()

    expect(status.error).toBe('更新文件已失效，请重新检查更新')
    expect(checksum.cancel).toHaveBeenCalledTimes(1)
    expect(zip.cancel).toHaveBeenCalledTimes(1)
  })

  it('cancels the body of a failed zip response', async () => {
    writeState({ latest: CACHED_RELEASE })
    const zip = trackedResponse(500)
    const { impl } = fakeFetch(checksumResponse(ZIP_BYTES), zip.response)
    const service = makeService(impl)

    const status = await service.download()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 500')
    expect(zip.cancel).toHaveBeenCalledTimes(1)
  })

  it('does not throw when a failed response has no body', async () => {
    const { impl } = fakeFetch(new Response(null, { status: 500 }))
    const service = makeService(impl)

    const status = await service.check()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 500')
  })
})
```

The file needs `vi` imported (`import { beforeEach, describe, expect, it, vi } from 'vitest'`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/updateService.test.ts -t "response cleanup"`
Expected: FAIL — the bodies are never cancelled.

- [ ] **Step 3: Implement**

Add to `src/main/updateService.ts`:

```ts
/** 响应体不再使用时立刻取消,避免连接悬着 */
function discardBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {})
  } catch {
    // 取消失败不影响结果
  }
}
```

Call it in these places, before the function returns or retries:

- `fetchLatestRelease`: in the `if (!response.ok)` branch, right before `throw new CheckFailure(...)`.
- `fetchChecksum`: in the `if (!response.ok)` branch, right before the 404 / other failure throws.
- `runDownload`: in the `if (response.status === 404)` branch, before the refresh-and-retry logic, and in the `if (!response.ok)` branch, before the failure return.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/updateService.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateService.ts tests/updateService.test.ts
git commit -m "fix: release response bodies the update checker does not read"
```

---

### Task 3: Pin that a re-entrant `check()` cannot start a second request

**Files:**
- Test only: `tests/updateService.test.ts`

**Interfaces:**
- No production changes. The existing `inflight` bookkeeping (introduced with the deferred-status pattern) already serialises re-entrant calls.

- [ ] **Step 1: Write the test**

Append inside `describe('UpdateService.check')`:

```ts
it('does not start a second request when a listener re-enters check()', async () => {
  let calls = 0
  let resolveFetch!: (response: Response) => void
  const impl: FetchLike = () => {
    calls += 1
    return new Promise(resolve => {
      resolveFetch = resolve
    })
  }
  const service = makeService(impl)

  const reentered: Array<Promise<UpdateStatus>> = []
  service.onChange(status => {
    if (status.phase === 'checking' || status.phase === 'available') {
      reentered.push(service.check())
    }
  })

  const first = service.check()
  expect(calls).toBe(1)
  expect(reentered).toHaveLength(1)
  expect(reentered[0]).toBe(first)

  resolveFetch(jsonResponse(releasePayload()))
  const status = await first
  await flushPending()

  expect(calls).toBe(1)
  expect(status.phase).toBe('available')
  expect(reentered).toHaveLength(2)
  expect(reentered[1]).toBe(first)
})
```

with a local helper in the test file:

```ts
async function flushPending(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/updateService.test.ts -t "re-enters"`
Expected: PASS — the deferred-status bookkeeping already returns the in-flight promise to re-entrant callers, so this test only pins the behaviour. If it fails, stop and report instead of inventing a new locking scheme.

- [ ] **Step 3: Commit**

```bash
git add tests/updateService.test.ts
git commit -m "test: pin that re-entrant checks share one request"
```

---

### Task 4: Remove the `.part` file only after the write stream closed

**Files:**
- Modify: `src/main/updateService.ts` (`runDownload`, the pipeline block)
- Test: `tests/updateDownloadTeardown.test.ts` (new file)

**Interfaces:**
- Produces a module-local helper in `src/main/updateService.ts`:
```ts
function closed(stream: Writable): Promise<void>
```

- [ ] **Step 1: Write the failing test**

Create `tests/updateDownloadTeardown.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'

const mocks = vi.hoisted(() => ({ events: [] as string[] }))

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    createWriteStream: (...args: Parameters<typeof actual.createWriteStream>) => {
      const stream = actual.createWriteStream(...args)
      stream.on('close', () => mocks.events.push('close'))
      return stream
    },
    rmSync: (
      path: Parameters<typeof actual.rmSync>[0],
      options?: Parameters<typeof actual.rmSync>[1]
    ) => {
      if (String(path).endsWith('.part')) mocks.events.push('rm')
      return actual.rmSync(path, options)
    }
  }
})

import { UpdateService, type FetchLike } from '../src/main/updateService'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const ZIP_BYTES = Buffer.from('PK fake ItsukaComic update package contents')
const ZIP_URL = 'https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.3.2/ItsukaComic-mac-arm64.zip'
const SHA_URL = `${ZIP_URL}.sha256`
const RELEASE_URL = 'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.2'

let root: string
let statePath: string

beforeEach(() => {
  mocks.events.length = 0
  root = makeTempRoot()
  statePath = join(root, 'update-state.json')
  // 缓存一个更新的 release,download() 才有东西可下
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      autoCheck: true,
      lastCheckAt: null,
      latest: {
        version: '0.3.2',
        tag: 'v0.3.2',
        name: 'ItsukaComic 0.3.2',
        releaseUrl: RELEASE_URL,
        publishedAt: '2026-12-01T08:00:00Z',
        assetName: 'ItsukaComic-mac-arm64.zip',
        checksumName: 'ItsukaComic-mac-arm64.zip.sha256',
        zipUrl: ZIP_URL,
        sha256Url: SHA_URL
      }
    })
  )
})

function advancingNow(): () => Date {
  let offset = 0
  return () => new Date(NOW.getTime() + (offset += 1000))
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function slowZipResponse(firstChunk: Buffer): Response {
  let sent = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(new Uint8Array(firstChunk))
      }
      return new Promise<void>(() => {})
    }
  })
  return new Response(body, {
    status: 200,
    headers: { 'content-length': String(firstChunk.byteLength + 1) }
  })
}

describe('UpdateService download teardown', () => {
  it('removes the part file only after the write stream closed', async () => {
    const impl: FetchLike = async url => {
      if (url === SHA_URL) {
        return new Response(`${sha256Of(ZIP_BYTES)}  ItsukaComic-mac-arm64.zip\n`, {
          status: 200
        })
      }
      return slowZipResponse(Buffer.from('partial download bytes'))
    }
    const service = new UpdateService({
      currentVersion: '0.3.0',
      statePath,
      downloadsDir: join(root, 'downloads'),
      repo: { owner: 'ItsukaKotori', name: 'ItsukaComic' },
      fetchImpl: impl,
      now: advancingNow(),
      packaged: true
    })

    let notifyStreamed: () => void = () => {}
    const streamed = new Promise<void>(resolve => {
      notifyStreamed = resolve
    })
    service.onChange(status => {
      if (status.download && status.download.received > 0) notifyStreamed()
    })

    const pending = service.download()
    await streamed
    service.cancel()
    await pending

    expect(mocks.events).toEqual(['close', 'rm'])
    expect(service.getStatus().phase).toBe('available')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/updateDownloadTeardown.test.ts`
Expected: FAIL — the part file is removed before the write stream closes, so the events are `['rm', 'close']`.

- [ ] **Step 3: Implement**

In `src/main/updateService.ts`, add the helper:

```ts
/** 等待写入流真正关闭 */
function closed(stream: Writable): Promise<void> {
  return new Promise(resolve => {
    if (stream.closed) {
      resolve()
      return
    }
    stream.once('close', () => resolve())
  })
}
```

and change the pipeline block of `runDownload` from

```ts
try {
  await raceAbort(
    pipeline(source, counter, createWriteStream(partPath)),
    signal
  )
} catch {
  try {
    source.destroy()
  } catch {
    // The source may already be closed.
  }
  if (signal.aborted) return this.finishDownloadCancelled(partPath)
  return this.finishDownloadFailure('更新文件下载失败', partPath)
} finally {
```

to

```ts
const sink = createWriteStream(partPath)
const writing = pipeline(source, counter, sink)
try {
  await raceAbort(writing, signal)
} catch {
  try {
    source.destroy()
  } catch {
    // The source may already be closed.
  }
  // 取消时写入流可能还没关:等它关闭后再删 .part,否则文件会被延迟打开而残留
  await Promise.all([writing.catch(() => {}), closed(sink)])
  if (signal.aborted) return this.finishDownloadCancelled(partPath)
  return this.finishDownloadFailure('更新文件下载失败', partPath)
} finally {
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/updateDownloadTeardown.test.ts tests/updateService.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/updateService.ts tests/updateDownloadTeardown.test.ts
git commit -m "fix: wait for the download stream to close before removing the part file"
```

---

### Task 5: Pin the preload↔main channel contract

**Files:**
- Test only: `tests/ipcChannels.test.ts` (new file)

**Interfaces:**
- No production changes. The test reads the channels the preload exposes and the channels the main process registers.

- [ ] **Step 1: Write the test**

Create `tests/ipcChannels.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, unknown>()
  const invokes: string[] = []
  const listens: string[] = []
  const sends: string[] = []
  let api: Record<string, (...args: unknown[]) => unknown> | undefined
  return {
    handlers,
    invokes,
    listens,
    sends,
    api: () => api,
    expose: (value: Record<string, (...args: unknown[]) => unknown>) => {
      api = value
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (
      _name: string,
      value: Record<string, (...args: unknown[]) => unknown>
    ) => {
      mocks.expose(value)
    }
  },
  ipcRenderer: {
    invoke: (channel: string) => {
      mocks.invokes.push(channel)
      return Promise.resolve(undefined)
    },
    on: (channel: string) => {
      mocks.listens.push(channel)
    },
    removeListener: vi.fn()
  },
  ipcMain: {
    handle: (channel: string, handler: unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: vi.fn() },
  webUtils: { getPathForFile: () => '/tmp/file' },
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string) => {
            mocks.sends.push(channel)
          }
        }
      }
    ]
  }
}))

import '../src/preload/index'
import { broadcastLibraryChanged, registerIpc } from '../src/main/ipc'
import { registerArchiveIpc } from '../src/main/archiveIpc'
import { registerUpdateIpc } from '../src/main/updateIpc'
import type { LibrarySnapshot } from '@shared/types'

const snapshot: LibrarySnapshot = { watchedFolders: [], comics: [], series: [] }

function preloadChannels(): { invoke: Set<string>; listen: Set<string> } {
  const api = mocks.api()!
  const invoke = new Set<string>()
  const listen = new Set<string>()
  for (const [key, fn] of Object.entries(api)) {
    if (key.startsWith('on')) {
      mocks.listens.length = 0
      fn(() => {})
      for (const channel of mocks.listens) listen.add(channel)
      continue
    }
    mocks.invokes.length = 0
    try {
      fn('/tmp/volume', 0)
    } catch {
      // preload 只做转发,参数不合法也不能影响通道收集
    }
    for (const channel of mocks.invokes) invoke.add(channel)
  }
  return { invoke, listen }
}

function registerMainHandlers(): Set<string> {
  registerIpc({
    store: { getSnapshot: () => snapshot },
    watcher: { watch: vi.fn() },
    refreshAll: vi.fn(),
    archives: { hasPage: () => false }
  } as unknown as Parameters<typeof registerIpc>[0])
  registerArchiveIpc({
    archives: {},
    recent: { list: () => [], remove: () => {}, clear: () => {} }
  } as unknown as Parameters<typeof registerArchiveIpc>[0])
  registerUpdateIpc({
    onChange: () => () => {}
  } as unknown as Parameters<typeof registerUpdateIpc>[0])
  return new Set(mocks.handlers.keys())
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.invokes.length = 0
  mocks.listens.length = 0
  mocks.sends.length = 0
})

describe('preload and main IPC channels', () => {
  it('every preload invoke channel has exactly one main handler and vice versa', () => {
    const { invoke } = preloadChannels()
    const handled = registerMainHandlers()

    expect([...invoke].sort()).toEqual([...handled].sort())
  })

  it('the preload listens to every channel the main process sends', () => {
    const { listen } = preloadChannels()
    registerMainHandlers()

    broadcastLibraryChanged(snapshot)

    expect(mocks.sends).toContain('library:changed')
    for (const channel of mocks.sends) {
      expect(listen.has(channel)).toBe(true)
    }
    expect(listen.has('archive:command')).toBe(true)
  })
})
```

- [ ] **Step 2: Run the test to verify it passes**

Run: `npx vitest run tests/ipcChannels.test.ts`
Expected: PASS — the preload and the main process currently use the same 39 channels. If the sets differ, report the difference and remove or add the dead channel in the source; do not weaken the assertion.

- [ ] **Step 3: Commit**

```bash
git add tests/ipcChannels.test.ts
git commit -m "test: pin the preload and main IPC channel contract"
```

---

### Task 6: Progress semantics, downloaded tag, and one live region in the settings

**Files:**
- Modify: `src/renderer/src/components/SettingsView.tsx`

**Interfaces:**
- No new exported symbols.

- [ ] **Step 1: Show the downloaded tag**

In the downloaded card, the label becomes:

```tsx
<span className="text-[10.5px] font-medium text-ink">
  已下载并校验{' '}
  <strong className="font-semibold text-tea">{downloaded.tag}</strong>
</span>
```

- [ ] **Step 2: Give the download bar progress semantics**

```tsx
<div
  role="progressbar"
  aria-label="更新下载进度"
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={downloadPercent ?? undefined}
  className="mt-2 h-1 overflow-hidden rounded-full bg-line"
>
```

`aria-valuenow` stays undefined while the total size is unknown, which marks the bar as indeterminate.

- [ ] **Step 3: Announce state changes through one visually hidden region**

Remove `aria-live="polite"` from the wrapper `<div aria-live="polite" className="mt-3 space-y-2.5">` (it wraps the buttons, so every label change was announced) and add a dedicated status region as the first child of that wrapper:

```tsx
<span role="status" aria-live="polite" className="sr-only">
  {liveMessage}
</span>
```

with

```ts
const liveMessage = ((): string => {
  if (updateStatus?.error) return updateStatus.error
  switch (updateStatus?.phase) {
    case 'checking':
      return '正在检查更新'
    case 'up-to-date':
      return '当前已是最新版本'
    case 'available':
      return latest ? `发现新版本 ${latest.tag}` : ''
    case 'downloading':
      return '正在下载更新'
    case 'downloaded':
      return downloaded ? `已下载 ${downloaded.tag}` : '更新已下载'
    default:
      return ''
  }
})()
```

The message must not contain the download percentage: it changes several times per second and would flood the screen reader.

- [ ] **Step 4: Verify**

Run: `npm run typecheck && npm run build`
Expected: both succeed.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/SettingsView.tsx
git commit -m "fix: announce update progress and show the downloaded tag"
```

- [ ] **Step 6: Manual acceptance (GUI; report the result)**

1. With a screen reader or the accessibility inspector: the download bar is a `progressbar` with a value while the total size is known; only the phase text is announced; the buttons are not re-announced on every progress tick.
2. The downloaded card shows the tag of the downloaded release next to「已下载并校验」.

---

### Task 7: Focus hand-over after cancel/retry and a pending auto-check switch

**Files:**
- Modify: `src/renderer/src/lib/useUpdateStatus.ts`
- Modify: `src/renderer/src/components/SettingsView.tsx`

**Interfaces:**
- Produces in `src/renderer/src/lib/useUpdateStatus.ts`:
```ts
export interface UpdateController {
  status: UpdateStatus | null
  autoCheckPending: boolean
  check(): Promise<void>
  download(): Promise<void>
  cancel(): Promise<void>
  setAutoCheck(enabled: boolean): Promise<void>
  openRelease(): Promise<void>
  showDownload(): Promise<void>
}
```

- [ ] **Step 1: Expose a pending state from the hook**

In `src/renderer/src/lib/useUpdateStatus.ts`:

```ts
const [autoCheckPending, setAutoCheckPending] = useState(false)
```

and

```ts
setAutoCheck: async enabled => {
  setAutoCheckPending(true)
  try {
    await run(() => api.setAutoCheckUpdates(enabled))
  } finally {
    if (mountedRef.current) setAutoCheckPending(false)
  }
}
```

`autoCheckPending` is returned from the hook and added to the `UpdateController` interface.

- [ ] **Step 2: Hand the focus over when the update card rebuilds itself**

In `src/renderer/src/components/SettingsView.tsx`, add `useLayoutEffect` to the React import and add:

```tsx
const statusRef = useRef<HTMLDivElement>(null)
const focusInsideRef = useRef(false)

useLayoutEffect(() => {
  const root = statusRef.current
  if (!root) return
  const active = document.activeElement
  if (active instanceof HTMLElement && root.contains(active)) {
    focusInsideRef.current = true
    return
  }
  if (!focusInsideRef.current) return
  // 焦点原本落在更新区,状态切换后按钮被卸载导致焦点掉回 body:
  // 把焦点交给区内下一个可用按钮
  const next = root.querySelector<HTMLButtonElement>('button:not([disabled])')
  if (!next) return
  focusInsideRef.current = false
  next.focus()
}, [updateStatus])
```

The status wrapper becomes `<div ref={statusRef} className="mt-3 space-y-2.5">`.

- [ ] **Step 3: Show the pending state on the auto-check switch**

```tsx
<button
  type="button"
  role="switch"
  aria-checked={autoCheck}
  aria-busy={update.autoCheckPending}
  aria-disabled={update.autoCheckPending}
  onClick={() => {
    if (update.autoCheckPending) return
    void update.setAutoCheck(!autoCheck)
  }}
  className={cn(
    'flex items-center gap-2 text-[10.5px] text-muted transition-colors hover:text-ink',
    update.autoCheckPending && 'opacity-60'
  )}
>
```

The switch uses `aria-disabled` rather than `disabled` so it keeps keyboard focus while the request is in flight.

- [ ] **Step 4: Verify**

Run: `npm run typecheck && npm run build`
Expected: both succeed.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/lib/useUpdateStatus.ts src/renderer/src/components/SettingsView.tsx
git commit -m "fix: keep focus in the update card and show a pending auto-check switch"
```

- [ ] **Step 6: Manual acceptance (GUI; report the result)**

1. Start a download, press "取消": focus moves to the "下载更新" button instead of falling back to the page body.
2. With no known release, trigger an error and press "重试": when the check finishes, focus lands on the button of the resulting card.
3. Click the auto-check switch twice quickly: the switch shows the pending state and the second click is ignored until the first request finished; the final state matches the last request.
