# ItsukaComic 临时压缩包查看 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 CBZ/ZIP 以“临时会话”方式打开和阅读，带最近临时打开列表；不进入书架、不改 `library.sqlite`。

**Architecture:** 主进程新增 ZIP 列表/过滤、临时会话与临时页、最近记录三个模块；页面走现有 `comic://d/` 文档协议。渲染层复用 `ReaderView`，用 `temporary` 能力位隐藏书架专属操作；App 负责打开/关闭会话和拖拽入口。

**Tech Stack:** Electron 45, TypeScript, React 18, vitest, yauzl (prod), sharp (prod), yazl (test fixture)

**Spec:** `docs/superpowers/specs/2026-11-29-temporary-archive-viewing-design.md`

## Global Constraints

- `SCHEMA_VERSION` 保持 5；压缩包不得写 `library.sqlite`、`comic_pages`、`bookmarks`。
- 只支持 `.cbz`/`.zip`；不做 CBR/RAR/7z/TAR、加密包、嵌套包。
- 同一时间最多一个临时会话；阅读器打开时忽略新的打开请求。
- 临时目录固定为 `os.tmpdir()/itsuka-archive/<sessionId>/`；页面文件名只按页码生成。
- 上限：20,000 条目、10,000 图片、64 MB/页、2 GB/会话、2 个并发解压。
- 不新增运行时依赖；`yauzl`/`sharp` 已在依赖中，`yazl` 只用于测试。
- 不处理签名、公证、自动更新、版本号或 Release 标签。
- 所有面向用户的文案使用中文，视觉沿用现有 `paper`/`tea`/`ink` 体系。

## Review Focus

- 加密或损坏的 ZIP 必须给出明确错误，不能变成空书、崩溃或静默 `no-images`。
- 条目名含 `../`、绝对路径、隐藏段、`__MACOSX` 时，不得写到会话临时目录之外，也不得进入页列表。
- 1000 页 ZIP 不能整包解压或预取全部页；首屏应小于 1 秒，内存受单页上限约束。
- 打开 ZIP 不得出现在 `LibrarySnapshot`、搜索、统计或 `library:changed` 中；同一文件重开应恢复最近页码。
- 关闭/重开/快速翻页不得泄漏临时目录或 zip handle，也不得把进度写到已关闭或另一个会话。

---

### Task 1: Shared archive page refs and reader types

**Files:**
- Modify: `src/shared/pageRef.ts`
- Modify: `src/shared/types.ts`
- Test: `tests/pageRef.test.ts`

**Interfaces:**
- Produces: `archivePageRef(sessionId: string, page: number): string`
- Produces: `parseAssetRef(ref)` returns `{ kind: 'archive'; sessionId: string; page: number }` for archive refs
- Produces: `ReaderKind = ComicKind | 'archive'`
- Produces: `OpenComicResult.temporary?`, `.sessionId?`, `.archivePath?`
- Produces: `RecentArchive`, `ArchiveFailureReason`, `OpenArchiveResponse`

- [ ] **Step 1: Write the failing page-ref tests**

Add to `tests/pageRef.test.ts`:

```ts
import { archivePageRef } from '@shared/pageRef'

it('round-trips archive pages', () => {
  const ref = archivePageRef('session-1', 4)
  expect(ref).toBe('archive:session-1#4')
  expect(parseAssetRef(ref)).toEqual({
    kind: 'archive',
    sessionId: 'session-1',
    page: 4
  })
})

it('rejects malformed archive refs', () => {
  expect(parseAssetRef('archive:#0')).toBeNull()
  expect(parseAssetRef('archive:s#-1')).toBeNull()
  expect(parseAssetRef('archive:s#1.5')).toBeNull()
  expect(parseAssetRef('archive:s')).toBeNull()
})

it('uses the document host for archive refs', () => {
  const ref = archivePageRef('session-1', 0)
  expect(isDocRef(ref)).toBe(true)
  expect(comicUrl(ref, { tile: 1 })).toBe(
    `comic://d/${encodeURIComponent(ref)}?tile=1`
  )
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/pageRef.test.ts`

Expected: FAIL because `archivePageRef` is not exported and archive refs are not parsed.

- [ ] **Step 3: Implement the shared types and refs**

`src/shared/pageRef.ts`:

```ts
export type DocRefKind = 'pdf' | 'epub' | 'archive'

export interface ArchivePageRef {
  kind: 'archive'
  sessionId: string
  page: number
}

export type AssetRef = DocPageRef | EpubCoverRef | ArchivePageRef

const DOC_PREFIXES = ['pdf:', 'epub:', 'epubcover:', 'archive:'] as const

export function archivePageRef(sessionId: string, page: number): string {
  return `archive:${sessionId}#${page}`
}
```

`parseAssetRef` adds an `archive:` branch. Parse the session id as a non-empty string with no `#`; parse the page with the same integer validation as PDF/EPUB. Malformed values return `null`.

`src/shared/types.ts`:

```ts
export type ReaderKind = ComicKind | 'archive'

export interface OpenComicResult {
  // existing fields unchanged
  kind: ReaderKind
  temporary?: boolean
  sessionId?: string
  archivePath?: string
}

export interface RecentArchive {
  path: string
  displayName: string
  pageCount: number
  lastPageIndex: number
  lastOpenedAt: string
  size: number
  mtimeMs: number
  missing: boolean
}

export type ArchiveFailureReason =
  | 'canceled'
  | 'missing'
  | 'unsupported'
  | 'not-zip'
  | 'corrupt'
  | 'encrypted'
  | 'no-images'
  | 'too-many-entries'
  | 'epub'

export type OpenArchiveResponse =
  | { ok: true; detail: OpenComicResult }
  | { ok: false; reason: ArchiveFailureReason }
```

Do not add the `ComicApi` methods yet; Task 7 adds them with the preload implementation so each task leaves `npm run typecheck` green.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/pageRef.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/pageRef.ts src/shared/types.ts tests/pageRef.test.ts
git commit -m "feat: add temporary archive page refs and reader types"
```

---

### Task 2: ZIP entry listing and filtering

**Files:**
- Create: `src/main/archivePackage.ts`
- Create: `tests/helpers/zip.ts`
- Create: `tests/archivePackage.test.ts`
- Create: `tests/fixtures/encrypted.zip`

**Interfaces:**
- Produces: `ARCHIVE_LIMITS` and `ArchiveLimits`
- Produces: `ArchiveListError` with `reason: 'not-zip' | 'corrupt' | 'encrypted' | 'no-images' | 'too-many-entries' | 'epub'`
- Produces: `openArchiveListing(filePath, limits?): Promise<ArchiveListing>`
- Produces: `ArchiveListing { zip, archivePath, displayName, entries, pageCount, size, mtimeMs }`
- Produces: `isSupportedArchivePath(path)`, `isArchiveImagePath(name)`, `normalizeArchiveEntryName(name)`

- [ ] **Step 1: Add the ZIP test helper and encrypted fixture**

`tests/helpers/zip.ts`:

```ts
import { createWriteStream } from 'fs'
import { ZipFile } from 'yazl'

export function writeZip(
  filePath: string,
  entries: Array<{ name: string; data: string | Buffer; compress?: boolean }>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile()
    const output = createWriteStream(filePath)
    output.on('close', () => resolve())
    output.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)
    for (const entry of entries) {
      const data = typeof entry.data === 'string' ? Buffer.from(entry.data) : entry.data
      zip.addBuffer(data, entry.name, { compress: entry.compress ?? true })
    }
    zip.end()
  })
}
```

Create the encrypted fixture once (the entry only needs a `.png` extension; listing does not decode it):

```bash
mkdir -p tests/fixtures /tmp/itsuka-encrypted
printf 'x' > /tmp/itsuka-encrypted/1.png
(cd /tmp/itsuka-encrypted && zip -P secret "$OLDPWD/tests/fixtures/encrypted.zip" 1.png)
```

- [ ] **Step 2: Write the failing listing tests**

`tests/archivePackage.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { join } from 'path'
import { writeFileSync } from 'fs'
import { makeTempRoot } from './helpers/fixtures'
import { writeZip } from './helpers/zip'
import {
  ArchiveListError,
  isArchiveImagePath,
  openArchiveListing
} from '../src/main/archivePackage'

const png = Buffer.from('png-placeholder')

async function listing(file: string) {
  return openArchiveListing(file)
}

describe('openArchiveListing', () => {
  it('filters hidden, mac metadata and non-image entries', async () => {
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    await writeZip(file, [
      { name: '001.png', data: png },
      { name: '__MACOSX/._001.png', data: png },
      { name: '.hidden/002.png', data: png },
      { name: 'notes.txt', data: 'x' },
      { name: 'Thumbs.db', data: 'x' },
      { name: 'folder/004.PNG', data: png }
    ])
    const result = await listing(file)
    expect(result.entries.map(entry => entry.name)).toEqual([
      '001.png',
      'folder/004.PNG'
    ])
    expect(isArchiveImagePath('../003.png')).toBe(false)
    expect(isArchiveImagePath('/absolute/003.png')).toBe(false)
    result.zip.close()
  })

  it('sorts by full relative path, not basename', async () => {
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    await writeZip(file, [
      { name: 'Chapter 10/001.png', data: png },
      { name: 'Chapter 2/002.png', data: png },
      { name: 'Chapter 2/001.png', data: png }
    ])
    const result = await listing(file)
    expect(result.entries.map(entry => entry.name)).toEqual([
      'Chapter 2/001.png',
      'Chapter 2/002.png',
      'Chapter 10/001.png'
    ])
    result.zip.close()
  })

  it('rejects an epub renamed to .zip', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.zip')
    await writeZip(file, [
      { name: 'mimetype', data: 'application/epub+zip', compress: false },
      { name: 'META-INF/container.xml', data: '<container/>' },
      { name: 'OEBPS/1.png', data: png }
    ])
    await expect(listing(file)).rejects.toMatchObject({ reason: 'epub' })
  })

  it('rejects archives with no images', async () => {
    const root = makeTempRoot()
    const file = join(root, 'empty.cbz')
    await writeZip(file, [{ name: 'notes.txt', data: 'x' }])
    await expect(listing(file)).rejects.toMatchObject({ reason: 'no-images' })
  })

  it('enforces the image count limit', async () => {
    const root = makeTempRoot()
    const file = join(root, 'many.cbz')
    await writeZip(file, [
      { name: '1.png', data: png },
      { name: '2.png', data: png },
      { name: '3.png', data: png }
    ])
    await expect(
      openArchiveListing(file, { maxImages: 2 })
    ).rejects.toMatchObject({ reason: 'too-many-entries' })
  })

  it('reports encrypted image entries', async () => {
    const fixture = join(process.cwd(), 'tests/fixtures/encrypted.zip')
    await expect(listing(fixture)).rejects.toMatchObject({ reason: 'encrypted' })
  })

  it('reports corrupt archives', async () => {
    const root = makeTempRoot()
    const file = join(root, 'broken.cbz')
    writeFileSync(file, 'not a zip')
    await expect(listing(file)).rejects.toBeInstanceOf(ArchiveListError)
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/archivePackage.test.ts`

Expected: FAIL because `archivePackage.ts` does not exist.

- [ ] **Step 4: Implement `openArchiveListing`**

`src/main/archivePackage.ts` key requirements:

```ts
import { basename, extname } from 'path'
import { statSync } from 'fs'
import { open as openZip, type Entry, type ZipFile } from 'yauzl'

export const ARCHIVE_LIMITS = {
  maxEntries: 20_000,
  maxImages: 10_000,
  maxPageBytes: 64 * 1024 * 1024,
  maxSessionBytes: 2 * 1024 * 1024 * 1024,
  maxConcurrentReads: 2
}
```

- `isSupportedArchivePath`: lowercased extension `.cbz` or `.zip`.
- `normalizeArchiveEntryName`: replace `\` with `/`, strip leading `./`, keep the rest.
- `isArchiveImagePath`: reject NUL; split on `/`; reject empty segments, `.`/`..`, any segment starting with `.`, any segment equal to `__MACOSX` case-insensitively; reject basenames `thumbs.db`/`desktop.ini`; accept lowercased extension in `.webp/.jpg/.jpeg/.png/.gif`.
- `archiveDisplayName`: `basename(path)`.
- `openArchiveListing`:
  - `statSync` for size/mtime.
  - `openZip(filePath, { lazyEntries: true, autoClose: false }, ...)`.
  - `for await (const entry of zip.eachEntry())`: count all entries; abort with `too-many-entries` after `maxEntries`.
  - Keep `mimetype` entry if `entry.fileName === 'mimetype'`.
  - For each image entry, if `entry.isEncrypted()` close and throw `encrypted`; push `{ entry, name, ext, index: 0 }`.
  - After iteration, read `mimetype` with `zip.openReadStreamPromise(entry)` capped at 64 bytes; if `application/epub+zip` -> close/throw `epub`.
  - If no images -> close/throw `no-images`.
  - If images > `maxImages` -> close/throw `too-many-entries`.
  - `entries.sort((a, b) => naturalCompare(a.name, b.name))`; assign `index`.
  - Return listing with the open `zip`.
  - On any error, close the zip before throwing; map open errors to `not-zip`, iteration errors to `corrupt`.

- [ ] **Step 5: Run the tests and typecheck**

Run: `npx vitest run tests/archivePackage.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/main/archivePackage.ts tests/helpers/zip.ts tests/archivePackage.test.ts tests/fixtures/encrypted.zip
git commit -m "feat: list and filter temporary comic archives"
```

---

### Task 3: Temporary archive session and page materialization

**Files:**
- Create: `src/main/archiveSession.ts`
- Create: `tests/archiveSession.test.ts`

**Interfaces:**
- Consumes: `openArchiveListing`, `ArchiveLimits`, `ARCHIVE_LIMITS`
- Produces: `ArchiveSessionManager`
- Produces: `ArchiveSessionInfo { id, archivePath, displayName, pageCount, size, mtimeMs, tempDir }`
- Produces: `open(filePath): Promise<ArchiveSessionInfo>`
- Produces: `materializePage(sessionId, pageIndex): Promise<string | null>`
- Produces: `hasPage(ref): boolean`, `getInfo(id)`, `setLastPageIndex(id, page)`, `getLastPageIndex(id)`
- Produces: `close(id): void`, `closeAll(): void`, `archiveTempPageName(index, ext): string`

- [ ] **Step 1: Write the failing session tests**

`tests/archiveSession.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync } from 'fs'
import { basename, join } from 'path'
import sharp from 'sharp'
import { archivePageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import { writeZip } from './helpers/zip'
import {
  ArchiveSessionManager,
  archiveTempPageName
} from '../src/main/archiveSession'

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

describe('ArchiveSessionManager', () => {
  it('opens and materializes pages in path-natural order', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: 'Chapter 10/001.png', data: await png(3, 3) },
      { name: 'Chapter 2/001.png', data: await png(2, 2) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    expect(info.pageCount).toBe(2)

    const first = await manager.materializePage(info.id, 0)
    expect(first).not.toBeNull()
    expect(basename(first!)).toBe('page-0.png')
    expect(await sharp(first!).metadata()).toMatchObject({
      width: 2,
      height: 2
    })
    manager.close(info.id)
  })

  it('scopes refs to the manager session', async () => {
    const root = makeTempRoot()
    const a = join(root, 'a.cbz')
    const b = join(root, 'b.cbz')
    await writeZip(a, [{ name: '1.png', data: await png(1, 1) }])
    await writeZip(b, [{ name: '1.png', data: await png(1, 1) }])
    const managerA = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions-a')
    })
    const managerB = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions-b')
    })
    const infoA = await managerA.open(a)
    const infoB = await managerB.open(b)

    expect(managerA.hasPage(archivePageRef(infoA.id, 0))).toBe(true)
    expect(managerA.hasPage(archivePageRef(infoB.id, 0))).toBe(false)
    expect(managerA.hasPage(archivePageRef(infoA.id, 1))).toBe(false)
    expect(await managerA.materializePage(infoA.id, 99)).toBeNull()
    managerA.closeAll()
    managerB.closeAll()
  })

  it('removes the temp dir on close and invalidates refs', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(2, 2) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    await manager.materializePage(info.id, 0)
    expect(existsSync(info.tempDir)).toBe(true)

    manager.close(info.id)
    expect(existsSync(info.tempDir)).toBe(false)
    expect(manager.hasPage(archivePageRef(info.id, 0))).toBe(false)
  })

  it('does not materialize pages above the per-page cap', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(20, 20) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions'),
      limits: { maxPageBytes: 8 }
    })
    const info = await manager.open(file)
    expect(await manager.materializePage(info.id, 0)).toBeNull()
    manager.close(info.id)
  })

  it('materializes only requested pages', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: '1.png', data: await png(2, 2) },
      { name: '2.png', data: await png(2, 2) },
      { name: '3.png', data: await png(2, 2) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    await manager.materializePage(info.id, 1)
    expect(readdirSync(info.tempDir)).toEqual(['page-1.png'])
    manager.close(info.id)
  })

  it('deduplicates concurrent materialization of the same page', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(2, 2) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    const [first, second] = await Promise.all([
      manager.materializePage(info.id, 0),
      manager.materializePage(info.id, 0)
    ])
    expect(first).toBe(second)
    expect(readdirSync(info.tempDir)).toEqual(['page-0.png'])
    manager.close(info.id)
  })

  it('builds temp names from page index only', () => {
    expect(archiveTempPageName(2, '.PNG')).toBe('page-2.png')
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/archiveSession.test.ts`

Expected: FAIL because `archiveSession.ts` does not exist.

- [ ] **Step 3: Implement `ArchiveSessionManager`**

`src/main/archiveSession.ts`:

```ts
import { randomUUID } from 'crypto'
import { createWriteStream, mkdirSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { parseAssetRef } from '@shared/pageRef'
import {
  ARCHIVE_LIMITS,
  openArchiveListing,
  type ArchiveImageEntry,
  type ArchiveLimits,
  type ArchiveListing
} from './archivePackage'

export interface ArchiveSessionInfo {
  id: string
  archivePath: string
  displayName: string
  pageCount: number
  size: number
  mtimeMs: number
  tempDir: string
}
```

Implementation requirements:

- Constructor options `{ tempRoot?: string; limits?: Partial<ArchiveLimits> }`; default temp root `join(tmpdir(), 'itsuka-archive')`; merge limits over `ARCHIVE_LIMITS`; `mkdirSync(tempRoot, { recursive: true })`.
- `open(filePath)`: `const listing = await openArchiveListing(filePath, this.limits)`; `id = randomUUID()`; `tempDir = join(tempRoot, id)`; `mkdirSync`; store `{ ...listing, id, tempDir, pages: new Map(), totalBytes: 0, closed: false, lastPageIndex: 0 }`; return info.
- `materializePage(sessionId, pageIndex)`:
  - Return `null` for unknown/closed session, non-integer/out-of-range page.
  - Reuse `session.pages.get(pageIndex)` if present.
  - Reject if `entry.uncompressedSize > maxPageBytes` or `session.totalBytes + entry.uncompressedSize > maxSessionBytes`.
  - Acquire a per-session read slot, limited by `limits.maxConcurrentReads` (2); release it after the pipeline finishes.
  - `const input = await session.zip.openReadStreamPromise(entry)`.
  - `const target = join(session.tempDir, archiveTempPageName(pageIndex, entry.ext))`.
  - Pipe through a `Transform` that counts bytes and errors above `maxPageBytes`.
  - `await pipeline(input, limiter, createWriteStream(target))`.
  - `session.totalBytes += bytes`; resolve target.
  - On error, delete the `pages` entry, remove the partial file, return `null`.
- `archiveTempPageName(index, ext)`: `page-${index}.${ext.replace(/^\./, '').toLowerCase()}`.
- `hasPage(ref)`: `parseAssetRef`; require `kind === 'archive'`; session exists; page in range.
- `getInfo(id)`: return a copy without `zip`/`pages` (include `tempDir`).
- `setLastPageIndex` clamps to `0..pageCount-1`; `getLastPageIndex`.
- `close(id)`: mark closed, delete from map, `zip.close()` in try/catch, `rmSync(tempDir, { recursive: true, force: true })`.
- `closeAll()`: close every session.
- Do not use entry names for filesystem paths.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/archiveSession.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/archiveSession.ts tests/archiveSession.test.ts
git commit -m "feat: add temporary archive sessions"
```

---

### Task 4: Recent temporary archive store

**Files:**
- Create: `src/main/recentArchives.ts`
- Create: `tests/recentArchives.test.ts`

**Interfaces:**
- Consumes: `RecentArchive` from `@shared/types`
- Produces: `RecentArchivesStore`
- Produces: `list(): RecentArchive[]` with computed `missing`
- Produces: `recordOpen(input): RecentArchiveEntry`
- Produces: `updateProgress(path, pageIndex)`, `remove(path)`, `clear()`, `flush()`, `dispose()`

- [ ] **Step 1: Write the failing recent-store tests**

`tests/recentArchives.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'
import { RecentArchivesStore } from '../src/main/recentArchives'

let root: string
let file: string
let clock: Date

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'recent-archives.json')
  clock = new Date('2026-11-29T10:00:00.000Z')
})

function store(): RecentArchivesStore {
  return new RecentArchivesStore({
    filePath: file,
    now: () => clock
  })
}

describe('RecentArchivesStore', () => {
  it('records opens, preserves page for the same stamp, and persists', () => {
    const archivePath = join(root, 'a.cbz')
    writeFileSync(archivePath, 'x')
    const s = store()
    const first = s.recordOpen({
      path: archivePath,
      displayName: 'a.cbz',
      pageCount: 100,
      size: 10,
      mtimeMs: 20
    })
    expect(first.lastPageIndex).toBe(0)
    s.updateProgress(archivePath, 42)
    s.flush()

    clock = new Date('2026-11-29T10:05:00.000Z')
    const again = s.recordOpen({
      path: archivePath,
      displayName: 'a.cbz',
      pageCount: 100,
      size: 10,
      mtimeMs: 20
    })
    expect(again.lastPageIndex).toBe(42)
    expect(s.list()[0]).toMatchObject({
      path: archivePath,
      lastPageIndex: 42,
      missing: false
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1)
  })

  it('resets the page when the file stamp changes', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 10,
      size: 1,
      mtimeMs: 2
    })
    s.updateProgress('/comics/a.cbz', 5)
    const changed = s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 12,
      size: 3,
      mtimeMs: 4
    })
    expect(changed.lastPageIndex).toBe(0)
    expect(changed.pageCount).toBe(12)
  })

  it('keeps at most 20 entries and moves the newest first', () => {
    const s = store()
    for (let i = 0; i < 21; i += 1) {
      clock = new Date(`2026-11-29T10:${String(i).padStart(2, '0')}:00.000Z`)
      s.recordOpen({
        path: `/comics/${i}.cbz`,
        displayName: `${i}.cbz`,
        pageCount: 1,
        size: 1,
        mtimeMs: 1
      })
    }
    const list = s.list()
    expect(list).toHaveLength(20)
    expect(list[0].path).toBe('/comics/20.cbz')
    expect(list.some(entry => entry.path === '/comics/0.cbz')).toBe(false)
  })

  it('marks missing files and supports remove/clear', () => {
    const s = store()
    s.recordOpen({
      path: '/comics/a.cbz',
      displayName: 'a.cbz',
      pageCount: 1,
      size: 1,
      mtimeMs: 1
    })
    expect(s.list()[0].missing).toBe(true)
    s.remove('/comics/a.cbz')
    expect(s.list()).toEqual([])

    s.recordOpen({
      path: '/comics/b.cbz',
      displayName: 'b.cbz',
      pageCount: 1,
      size: 1,
      mtimeMs: 1
    })
    s.clear()
    expect(s.list()).toEqual([])
  })

  it('backs up corrupt JSON and starts empty', () => {
    mkdirSync(root, { recursive: true })
    writeFileSync(file, '{not-json')
    const s = store()
    expect(s.list()).toEqual([])
    expect(readdirSync(root).some(name => name.includes('.corrupt-'))).toBe(true)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/recentArchives.test.ts`

Expected: FAIL because `recentArchives.ts` does not exist.

- [ ] **Step 3: Implement `RecentArchivesStore`**

`src/main/recentArchives.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { RecentArchive } from '@shared/types'

export type RecentArchiveEntry = Omit<RecentArchive, 'missing'>

export class RecentArchivesStore {
  constructor(options: {
    filePath: string
    maxEntries?: number
    now?: () => Date
  })
}
```

Implementation requirements:

- Load immediately in constructor; if missing, `[]`; if parse invalid, rename to `${filePath}.corrupt-${Date.now()}` and start empty.
- Sanitize entries: string `path`/`displayName`/`lastOpenedAt`, integer `pageCount`/`lastPageIndex`, number `size`/`mtimeMs`; clamp negative values; ignore invalid.
- `recordOpen`:
  - Find by exact path.
  - If existing and `size`/`mtimeMs` match, keep `lastPageIndex` clamped to the new `pageCount - 1`; otherwise `0`.
  - Update `displayName`, `pageCount`, `size`, `mtimeMs`, `lastOpenedAt = now().toISOString()`.
  - Move to front, prune to `maxEntries` (default 20), flush immediately, return entry.
- `updateProgress`: find by path; clamp page to `0..pageCount-1`; schedule a 2-second flush.
- `list`: return entries with `missing` computed by `statSync`; do not write.
- `remove`: filter; flush immediately.
- `clear`: empty; flush immediately.
- `flush`: write `{ version: 1, entries }` atomically (`tmp + rename`), `mkdirSync(dirname, { recursive: true })`; clear pending timer.
- `dispose`: clear timer, flush.
- Writing failures must not throw out of `recordOpen`/`updateProgress`; keep in-memory state.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/recentArchives.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/recentArchives.ts tests/recentArchives.test.ts
git commit -m "feat: store recent temporary archives"
```

---

### Task 5: Archive pageSource and protocol access

**Files:**
- Modify: `src/main/pageSource.ts`
- Create: `tests/pageSourceArchive.test.ts`
- Modify: `tests/comicProtocol.test.ts`
- Modify: `tests/comicRequest.test.ts`

**Interfaces:**
- Produces: `configureArchiveResolver(resolver: ((sessionId: string, page: number) => Promise<string | null>) | null): void`
- `resolveAsset`/`getAssetSize`/`getAssetSlice` accept `archive:` refs

- [ ] **Step 1: Write the failing pageSource tests**

`tests/pageSourceArchive.test.ts`:

```ts
import { describe, it, expect, afterEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { archivePageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import {
  configureArchiveResolver,
  getAssetSize,
  resolveAsset
} from '../src/main/pageSource'

afterEach(() => configureArchiveResolver(null))

describe('archive page source', () => {
  it('resolves an archive page through the configured resolver', async () => {
    const root = makeTempRoot()
    const image = join(root, 'page.png')
    await sharp({
      create: { width: 2, height: 3, channels: 3, background: '#9F4F48' }
    })
      .png()
      .toFile(image)
    configureArchiveResolver(async () => image)

    const ref = archivePageRef('session-1', 0)
    expect(await resolveAsset(ref)).toMatchObject({
      filePath: image,
      width: 2,
      height: 3
    })
    expect(await getAssetSize(ref)).toEqual({ width: 2, height: 3 })
  })

  it('returns null when the session resolver rejects', async () => {
    configureArchiveResolver(async () => null)
    expect(await resolveAsset(archivePageRef('closed', 0))).toBeNull()
  })
})
```

Add to `tests/comicProtocol.test.ts`:

```ts
import { archivePageRef } from '@shared/pageRef'

it('serves authorized archive refs through the document host', async () => {
  const ref = archivePageRef('session-1', 0)
  allowed.add(ref)
  const res = await request(`comic://d/${encodeURIComponent(ref)}`)
  expect(res.status).toBe(200)
  expect(mocks.resolveAsset).toHaveBeenCalledWith(ref, {})
})
```

Add to `tests/comicRequest.test.ts`:

```ts
import { archivePageRef } from '@shared/pageRef'

it('parses archive refs', () => {
  const ref = archivePageRef('session-1', 2)
  expect(parseComicRequest(`comic://d/${encodeURIComponent(ref)}`)).toEqual({
    kind: 'asset',
    ref
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/pageSourceArchive.test.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts`

Expected: FAIL because archive refs resolve to `null` and `configureArchiveResolver` is missing.

- [ ] **Step 3: Implement the resolver hook**

`src/main/pageSource.ts`:

```ts
export type ArchivePageResolver = (
  sessionId: string,
  page: number
) => Promise<string | null>

let archiveResolver: ArchivePageResolver | null = null

export function configureArchiveResolver(
  resolver: ArchivePageResolver | null
): void {
  archiveResolver = resolver
}
```

In `resolveAsset`, before the EPUB cover fallback:

```ts
if (parsed.kind === 'archive') {
  if (!archiveResolver) return null
  const filePath = await archiveResolver(parsed.sessionId, parsed.page)
  if (!filePath) return null
  try {
    const meta = await sharp(filePath).metadata()
    if (!meta.width || !meta.height) return null
    return { filePath, width: meta.width, height: meta.height }
  } catch {
    return null
  }
}
```

`getAssetSize` already calls `resolveAsset`; `getAssetSlice` already calls `resolveAsset` then `sliceImage`.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/pageSourceArchive.test.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/pageSource.ts tests/pageSourceArchive.test.ts tests/comicProtocol.test.ts tests/comicRequest.test.ts
git commit -m "feat: serve temporary archive pages through page source"
```

---

### Task 6: Archive IPC

**Files:**
- Create: `src/main/archiveIpc.ts`
- Create: `tests/archiveIpc.test.ts`

**Interfaces:**
- Consumes: `ArchiveSessionManager`, `RecentArchivesStore`, `ArchiveListError`, `archivePageRef`
- Produces: `registerArchiveIpc(deps: { archives; recent }): void`
- Produces: `toArchiveReaderDetail(info: ArchiveSessionInfo, resumePage: number): OpenComicResult`
- Channels: `archive:openDialog`, `archive:openPath`, `archive:saveProgress`, `archive:close`, `archive:recent:list`, `archive:recent:remove`, `archive:recent:clear`

- [ ] **Step 1: Write the failing IPC tests**

`tests/archiveIpc.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { archivePageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import { ArchiveListError } from '../src/main/archivePackage'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    showOpenDialog: vi.fn()
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: mocks.showOpenDialog }
}))

import { registerArchiveIpc, toArchiveReaderDetail } from '../src/main/archiveIpc'

function call(channel: string, ...args: unknown[]): unknown {
  return mocks.handlers.get(channel)!({}, ...args)
}

const info = {
  id: 'session-1',
  archivePath: '/comics/a.cbz',
  displayName: 'a.cbz',
  pageCount: 3,
  size: 10,
  mtimeMs: 20,
  tempDir: '/tmp/session-1'
}

const entry = {
  path: '/comics/a.cbz',
  displayName: 'a.cbz',
  pageCount: 3,
  lastPageIndex: 1,
  lastOpenedAt: '2026-11-29T10:00:00.000Z',
  size: 10,
  mtimeMs: 20
}

function mocksFor() {
  const archives = {
    open: vi.fn().mockResolvedValue(info),
    close: vi.fn(),
    getInfo: vi.fn(() => info),
    setLastPageIndex: vi.fn(),
    hasPage: vi.fn(() => true)
  }
  const recent = {
    recordOpen: vi.fn(() => entry),
    updateProgress: vi.fn(),
    list: vi.fn(() => []),
    remove: vi.fn(),
    clear: vi.fn(),
    flush: vi.fn()
  }
  return { archives, recent }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.showOpenDialog.mockReset()
})

describe('archive IPC', () => {
  it('opens a path and returns a temporary reader detail', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')

    const response = await call('archive:openPath', file)
    expect(response).toMatchObject({
      ok: true,
      detail: {
        kind: 'archive',
        reader: 'pages',
        temporary: true,
        sessionId: 'session-1',
        archivePath: '/comics/a.cbz',
        seriesTitle: '临时查看',
        volumeTitle: 'a.cbz',
        pageCount: 3,
        lastPageIndex: 1,
        imagePaths: [
          archivePageRef('session-1', 0),
          archivePageRef('session-1', 1),
          archivePageRef('session-1', 2)
        ],
        bookmarks: [],
        nextVolume: null
      }
    })
    expect(archives.open).toHaveBeenCalledWith(file)
    expect(recent.recordOpen).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/comics/a.cbz' })
    )
  })

  it('rejects unsupported and missing paths without opening', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    expect(await call('archive:openPath', '/comics/a.rar')).toEqual({
      ok: false,
      reason: 'unsupported'
    })
    expect(await call('archive:openPath', '/comics/missing.cbz')).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(archives.open).not.toHaveBeenCalled()
  })

  it('maps archive errors', async () => {
    const { archives, recent } = mocksFor()
    archives.open.mockRejectedValue(new ArchiveListError('encrypted'))
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')
    expect(await call('archive:openPath', file)).toEqual({
      ok: false,
      reason: 'encrypted'
    })
  })

  it('saves progress, closes, and manages the recent list', () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })

    call('archive:saveProgress', 'session-1', 2)
    expect(archives.setLastPageIndex).toHaveBeenCalledWith('session-1', 2)
    expect(recent.updateProgress).toHaveBeenCalledWith('/comics/a.cbz', 2)

    call('archive:close', 'session-1')
    expect(archives.close).toHaveBeenCalledWith('session-1')
    expect(recent.flush).toHaveBeenCalled()

    call('archive:recent:remove', '/comics/a.cbz')
    expect(recent.remove).toHaveBeenCalledWith('/comics/a.cbz')
    call('archive:recent:clear')
    expect(recent.clear).toHaveBeenCalled()
  })

  it('uses the open dialog and maps cancel', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    expect(await call('archive:openDialog')).toEqual({
      ok: false,
      reason: 'canceled'
    })

    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: [file]
    })
    expect(await call('archive:openDialog')).toMatchObject({ ok: true })
    expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        properties: ['openFile'],
        filters: [{ name: '漫画压缩包', extensions: ['cbz', 'zip'] }]
      })
    )
  })

  it('builds the detail with clamped resume page', () => {
    const detail = toArchiveReaderDetail(info, 99)
    expect(detail.lastPageIndex).toBe(2)
    expect(detail.progress).toBeCloseTo(2 / 3)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/archiveIpc.test.ts`

Expected: FAIL because `archiveIpc.ts` does not exist.

- [ ] **Step 3: Implement `archiveIpc.ts`**

`src/main/archiveIpc.ts`:

```ts
import { statSync } from 'fs'
import { dialog, ipcMain } from 'electron'
import { archivePageRef } from '@shared/pageRef'
import type { OpenArchiveResponse, OpenComicResult } from '@shared/types'
import { ArchiveListError } from './archivePackage'
import { isSupportedArchivePath } from './archivePackage'
import type { ArchiveSessionInfo, ArchiveSessionManager } from './archiveSession'
import type { RecentArchivesStore } from './recentArchives'

export function registerArchiveIpc(deps: {
  archives: ArchiveSessionManager
  recent: RecentArchivesStore
}): void
```

Implementation requirements:

- `toArchiveReaderDetail(info, resumePage)`:
  - `const lastPageIndex = Math.min(Math.max(resumePage, 0), Math.max(info.pageCount - 1, 0))`.
  - `title = info.displayName.replace(/\.[^.]+$/, '')`.
  - Return the full `OpenComicResult` with the fields from the spec.
- `openArchivePath(path)`:
  - Validate `typeof path === 'string'`, `isSupportedArchivePath(path)` -> `unsupported`.
  - `statSync(path).isFile()` -> else `missing`.
  - `try { const info = await deps.archives.open(path) }` catch:
    - `ArchiveListError` -> `{ ok: false, reason }`.
    - other -> `{ ok: false, reason: 'corrupt' }`.
  - `const entry = deps.recent.recordOpen({...info})`.
  - `deps.archives.setLastPageIndex(info.id, entry.lastPageIndex)`.
  - Return `{ ok: true, detail: toArchiveReaderDetail(info, entry.lastPageIndex) }`.
- `archive:openDialog`: `dialog.showOpenDialog({ properties: ['openFile'], filters: [...] })`; canceled -> `canceled`; else `openArchivePath(filePaths[0])`.
- `archive:openPath`: `openArchivePath(path)`.
- `archive:saveProgress`: validate strings/integer; `const info = deps.archives.getInfo(sessionId)`; if no info return; `setLastPageIndex`; `recent.updateProgress(info.archivePath, pageIndex)`.
- `archive:close`: validate string; `deps.archives.close(sessionId)`; `deps.recent.flush()` so the final page survives the session close.
- `archive:recent:list`: `deps.recent.list()`.
- `archive:recent:remove`: validate string; `deps.recent.remove(path)`.
- `archive:recent:clear`: `deps.recent.clear()`.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/archiveIpc.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/archiveIpc.ts tests/archiveIpc.test.ts
git commit -m "feat: add archive IPC"
```

---

### Task 7: Main process and preload wiring

**Files:**
- Modify: `src/shared/types.ts` (add `ComicApi` methods)
- Modify: `src/main/ipc.ts`
- Modify: `src/main/index.ts`
- Modify: `src/preload/index.ts`
- Modify: `tests/ipc.test.ts`

**Interfaces:**
- Consumes: `ArchiveSessionManager`, `RecentArchivesStore`, `registerArchiveIpc`, `configureArchiveResolver`, `installComicProtocol`
- Produces: `ComicApi.openArchiveDialog`, `openArchivePath`, `saveArchiveProgress`, `closeArchive`, `getRecentArchives`, `removeRecentArchive`, `clearRecentArchives`, `onArchiveCommand`, `getPathForFile`

- [ ] **Step 1: Write the failing `page:size` test**

In `tests/ipc.test.ts`, add `archives` to `makeCtx`:

```ts
const archives = { hasPage: vi.fn(() => false) }
return {
  ctx: { store: ..., watcher: ..., refreshAll: vi.fn(), archives },
  store,
  watcher,
  archives
}
```

Add to `page size IPC`:

```ts
it('allows archive refs through the archive session access', async () => {
  const { ctx, store, archives } = makeCtx(snapshot([]))
  registerIpc(ctx)
  const ref = archivePageRef('session-1', 0)
  store.hasPage.mockReturnValue(false)
  archives.hasPage.mockImplementation(value => value === ref)
  expect(await mocks.handlers.get('page:size')!({}, ref)).toEqual({
    width: 12,
    height: 34
  })
  expect(mocks.assetSize).toHaveBeenCalledWith(ref)
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/ipc.test.ts -t "archive refs"`

Expected: FAIL because `page:size` only checks `store.hasPage`.

- [ ] **Step 3: Implement `page:size` archive access**

`src/main/ipc.ts`:

```ts
export interface MainContext {
  store: LibraryStore
  watcher: WatcherService
  refreshAll(): Promise<void>
  archives?: { hasPage(ref: string): boolean }
}
```

Change the handler:

```ts
ipcMain.handle('page:size', async (_e, pageRef: string) => {
  if (typeof pageRef !== 'string') return null
  if (!ctx.store.hasPage(pageRef) && !ctx.archives?.hasPage(pageRef)) return null
  return getAssetSize(pageRef)
})
```

- [ ] **Step 4: Add `ComicApi` methods**

In `src/shared/types.ts`, add to `ComicApi`:

```ts
openArchiveDialog(): Promise<OpenArchiveResponse>
openArchivePath(path: string): Promise<OpenArchiveResponse>
saveArchiveProgress(sessionId: string, pageIndex: number): Promise<void>
closeArchive(sessionId: string): Promise<void>
getRecentArchives(): Promise<RecentArchive[]>
removeRecentArchive(path: string): Promise<void>
clearRecentArchives(): Promise<void>
onArchiveCommand(listener: (command: 'open' | 'recent') => void): () => void
getPathForFile(file: File): string
```

- [ ] **Step 5: Wire the main process**

`src/main/index.ts`:

```ts
import { ArchiveSessionManager } from './archiveSession'
import { RecentArchivesStore } from './recentArchives'
import { registerArchiveIpc } from './archiveIpc'
import { configureArchiveResolver } from './pageSource'
```

Declare module-level handles next to `store`/`watcher` so `will-quit` can reach them:

```ts
let archives: ArchiveSessionManager | undefined
let recentArchives: RecentArchivesStore | undefined
```

After `store` is created:

```ts
recentArchives = new RecentArchivesStore({
  filePath: join(app.getPath('userData'), 'recent-archives.json')
})
archives = new ArchiveSessionManager()
configureArchiveResolver((sessionId, page) =>
  archives!.materializePage(sessionId, page)
)
installComicProtocol({
  hasPage: ref => store.hasPage(ref) || archives!.hasPage(ref),
  hasCover: ref => store.hasCover(ref)
})
```

`registerIpc({ store, watcher, refreshAll, archives })`; `registerArchiveIpc({ archives, recent: recentArchives })`.

`will-quit`:

```ts
app.on('will-quit', () => {
  archives?.closeAll()
  recentArchives?.dispose()
  store?.close()
})
```

Add a File menu in `installApplicationMenu`:

```ts
{
  label: 'File',
  submenu: [
    {
      label: '打开压缩包…',
      accelerator: 'CmdOrCtrl+O',
      click: () => sendArchiveCommand('open')
    },
    {
      label: '最近临时打开…',
      click: () => sendArchiveCommand('recent')
    }
  ]
}
```

`sendArchiveCommand` uses the focused window or the first window:

```ts
function sendArchiveCommand(command: 'open' | 'recent'): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  win?.webContents.send('archive:command', command)
}
```

- [ ] **Step 6: Implement preload methods**

`src/preload/index.ts`:

```ts
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

const api: ComicApi = {
  // existing methods...
  openArchiveDialog: () => ipcRenderer.invoke('archive:openDialog'),
  openArchivePath: path => ipcRenderer.invoke('archive:openPath', path),
  saveArchiveProgress: (sessionId, pageIndex) =>
    ipcRenderer.invoke('archive:saveProgress', sessionId, pageIndex),
  closeArchive: sessionId => ipcRenderer.invoke('archive:close', sessionId),
  getRecentArchives: () => ipcRenderer.invoke('archive:recent:list'),
  removeRecentArchive: path => ipcRenderer.invoke('archive:recent:remove', path),
  clearRecentArchives: () => ipcRenderer.invoke('archive:recent:clear'),
  onArchiveCommand: listener => {
    const handler = (_e: IpcRendererEvent, command: 'open' | 'recent') =>
      listener(command)
    ipcRenderer.on('archive:command', handler)
    return () => ipcRenderer.removeListener('archive:command', handler)
  },
  getPathForFile: file => webUtils.getPathForFile(file)
}
```

- [ ] **Step 7: Run tests, typecheck, and build**

Run: `npm test && npm run typecheck && npm run build`

Expected: PASS. The build verifies `webUtils` and the new menu compile in the Electron target.

- [ ] **Step 8: Commit**

```bash
git add src/shared/types.ts src/main/ipc.ts src/main/index.ts src/preload/index.ts tests/ipc.test.ts
git commit -m "feat: wire temporary archive sessions into main and preload"
```

---

### Task 8: Reader temporary mode

**Files:**
- Create: `src/shared/readerPersistence.ts`
- Create: `tests/readerPersistence.test.ts`
- Modify: `src/renderer/src/components/ReaderView.tsx`

**Interfaces:**
- Produces: `saveReaderProgress(api, detail, pageIndex, progress, isFinished): Promise<void>`
- `ReaderView` hides cover/bookmark/next-volume and uses `saveArchiveProgress` for temporary details
- `Back`/`Esc` awaits the final save before `onExit`

- [ ] **Step 1: Write the failing persistence test**

`tests/readerPersistence.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest'
import { saveReaderProgress } from '@shared/readerPersistence'

function fakeApi() {
  return {
    saveProgress: vi.fn(async () => {}),
    saveArchiveProgress: vi.fn(async () => {})
  }
}

describe('saveReaderProgress', () => {
  it('uses archive progress for temporary details', async () => {
    const api = fakeApi()
    await saveReaderProgress(
      api,
      { folderPath: '/a.cbz', temporary: true, sessionId: 'session-1' },
      3,
      0.4,
      false
    )
    expect(api.saveArchiveProgress).toHaveBeenCalledWith('session-1', 3)
    expect(api.saveProgress).not.toHaveBeenCalled()
  })

  it('uses library progress for normal details', async () => {
    const api = fakeApi()
    await saveReaderProgress(
      api,
      { folderPath: '/comics/vol 1', temporary: false },
      3,
      0.4,
      true
    )
    expect(api.saveProgress).toHaveBeenCalledWith(
      '/comics/vol 1',
      3,
      0.4,
      true
    )
    expect(api.saveArchiveProgress).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/readerPersistence.test.ts`

Expected: FAIL because `readerPersistence.ts` does not exist.

- [ ] **Step 3: Implement the helper**

`src/shared/readerPersistence.ts`:

```ts
import type { ComicApi, OpenComicResult } from './types'

type ProgressApi = Pick<ComicApi, 'saveProgress' | 'saveArchiveProgress'>
type ProgressDetail = Pick<
  OpenComicResult,
  'folderPath' | 'temporary' | 'sessionId'
>

export function saveReaderProgress(
  api: ProgressApi,
  detail: ProgressDetail,
  pageIndex: number,
  progress: number,
  isFinished: boolean
): Promise<void> {
  if (detail.temporary && detail.sessionId) {
    return api.saveArchiveProgress(detail.sessionId, pageIndex)
  }
  return api.saveProgress(
    detail.folderPath,
    pageIndex,
    progress,
    isFinished
  )
}
```

- [ ] **Step 4: Modify `ReaderView`**

- Import `saveReaderProgress`.
- Add `const temporary = detail.temporary === true`.
- Replace the three progress calls (`flushSave`, unmount cleanup, and any direct save) with `saveReaderProgress(api, detail, index, progressRef.current, finished)`.
- Add an async exit path:

```ts
async function exitReader(): Promise<void> {
  if (saveTimerRef.current) {
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
  }
  try {
    if (scrolledRef.current) {
      const index =
        modeRef.current === 'double' ? endIndexRef.current : pageIndexRef.current
      const finished = isFinishedAt(
        endIndexRef.current,
        detail.imagePaths.length,
        progressRef.current
      )
      await saveReaderProgress(
        api,
        detail,
        index,
        progressRef.current,
        finished
      )
    }
  } finally {
    onExit()
  }
}
```

- Replace back-button, both `Escape` cases, and the empty-page exit with `void exitReader()`.
- Guard `setCover`, `toggleCurrentBookmark`, and `removeBookmark` with `if (temporary) { showNotice('临时查看不保存书签'); return }` (cover uses `临时查看不保存封面`).
- In the keyboard handler, make `B` a no-op with the same notice when `temporary`.
- Hide the cover button, bookmark toggle, bookmark list button, and next-volume button when `temporary`.
- In the header, add a small `临时` badge next to the title; `detail.seriesTitle` is already `临时查看`.
- Initialize `progress` from `detail.progress` instead of `0` so a resumed archive shows the right position immediately.
- Leave library behavior unchanged.

- [ ] **Step 5: Run tests, typecheck, and build**

Run: `npm test && npm run typecheck && npm run build`

Expected: PASS.

- [ ] **Step 6: Manual check**

Run `npm run dev`, open a CBZ, then:

- Scroll to page 5, press `Esc`, reopen from the recent list: page 5.
- Press `B`: notice says bookmarks are not saved; no library bookmark is created.
- The cover and next-volume buttons are absent.
- Open a normal image/PDF volume: bookmarks, cover, and progress still work.

- [ ] **Step 7: Commit**

```bash
git add src/shared/readerPersistence.ts tests/readerPersistence.test.ts src/renderer/src/components/ReaderView.tsx
git commit -m "feat: add temporary mode to the page reader"
```

---

### Task 9: Recent archives UI, rail entry, drag/drop, and menu command

**Files:**
- Create: `src/renderer/src/components/RecentArchivesDialog.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: `ComicApi` archive methods, `RecentArchive`, `OpenArchiveResponse`
- Produces: rail button `id="recent-archives-trigger"`, recent dialog, window drag/drop, `archive:command` listener

- [ ] **Step 1: Build `RecentArchivesDialog`**

Use Radix `Dialog` like `MetadataDialog`. Props:

```ts
export function RecentArchivesDialog(props: {
  onClose(): void
  onOpenArchive(path: string): void
  onOpenPicker(): void
})
```

Requirements:

- Load `api.getRecentArchives()` on mount; loading/empty/list states.
- Title `最近临时打开`; description `压缩包只在这里临时查看，不会加入书架。`
- Button `打开压缩包…` calls `onOpenPicker`.
- Each row: file icon, `displayName`, truncated path, `第 N / M 页`, `formatRelative(lastOpenedAt)`, optional `已丢失` badge.
- Click row calls `onOpenArchive(entry.path)`.
- Per-row remove button calls `api.removeRecentArchive(path)` and reloads; `stopPropagation`.
- Footer `清空最近临时打开` with inline confirm; calls `api.clearRecentArchives()` and reloads.
- Empty state: `还没有临时打开过压缩包。把 CBZ/ZIP 拖进窗口，或点上面的按钮。`
- `Dialog.Title`/`Description` for accessibility; `Esc`/overlay close.

- [ ] **Step 2: Add the rail entry**

In `LibraryView.tsx`:

- Import `History` from `lucide-react`.
- Add prop `onRecentArchives(): void`.
- Above the settings button in the rail:

```tsx
<div className="flex w-full flex-col items-center gap-[5px] pb-2">
  <RailButton
    id="recent-archives-trigger"
    label="临时"
    icon={History}
    onClick={onRecentArchives}
    ariaLabel="最近临时打开"
    ariaHasPopup="dialog"
  />
</div>
```

Keep the existing filter nav centered with `my-auto`.

- [ ] **Step 3: Wire `App.tsx`**

Add imports/types and state:

```ts
import type {
  ArchiveFailureReason,
  OpenArchiveResponse,
  OpenComicResult
} from '@shared/types'
import { RecentArchivesDialog } from './components/RecentArchivesDialog'

const ARCHIVE_MESSAGES: Record<Exclude<ArchiveFailureReason, 'canceled'>, string> = {
  missing: '文件已移动或删除。',
  unsupported: '只支持 CBZ/ZIP；CBR/RAR/7z 请先转成 CBZ。',
  'not-zip': '这个压缩包无法读取，可能已损坏。',
  corrupt: '这个压缩包无法读取，可能已损坏。',
  encrypted: '加密压缩包暂不支持。',
  'no-images': '压缩包里没有可读图片。',
  'too-many-entries': '压缩包条目过多，暂不支持。',
  epub: '这是 EPUB，请作为 EPUB 卷打开。'
}
```

Add state/refs:

```ts
const [recentOpen, setRecentOpen] = useState(false)
const [dropActive, setDropActive] = useState(false)
const archiveOpeningRef = useRef(false)
```

Add `openArchive`:

```ts
async function openArchive(response: Promise<OpenArchiveResponse>): Promise<void> {
  if (route.view === 'reader') {
    setOpenNotice('请先退出当前临时阅读。')
    return
  }
  if (archiveOpeningRef.current) return
  archiveOpeningRef.current = true
  setSettingsOpen(false)
  setRecentOpen(false)
  try {
    const result = await response
    if (!result.ok) {
      if (result.reason !== 'canceled') {
        setOpenNotice(ARCHIVE_MESSAGES[result.reason])
      }
      return
    }
    returnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setRoute({ view: 'reader', detail: result.detail })
  } finally {
    archiveOpeningRef.current = false
  }
}
```

Add `openArchivePath` and `openArchivePicker` wrappers. Both must check the route before opening a native dialog or IPC, so `Cmd+O`/drop while reading never shows a second picker:

```ts
async function openArchivePath(path: string): Promise<void> {
  if (route.view === 'reader') {
    setOpenNotice('请先退出当前临时阅读。')
    return
  }
  if (archiveOpeningRef.current) return
  await openArchive(api.openArchivePath(path))
}

async function openArchivePicker(): Promise<void> {
  if (route.view === 'reader') {
    setOpenNotice('请先退出当前临时阅读。')
    return
  }
  if (archiveOpeningRef.current) return
  await openArchive(api.openArchiveDialog())
}
```

`closeReader` should close the session:

```ts
function closeReader(): void {
  if (route.view === 'reader' && route.detail.temporary && route.detail.sessionId) {
    void api.closeArchive(route.detail.sessionId)
  }
  restoreFocusRef.current = returnFocusRef.current
  setRoute({ view: 'library' })
}
```

Add the `archive:command` listener:

```ts
useEffect(() => {
  return api.onArchiveCommand(command => {
    if (route.view === 'reader') {
      setOpenNotice('请先退出当前临时阅读。')
      return
    }
    if (command === 'open') void openArchivePicker()
    else setRecentOpen(true)
  })
}, [route])
```

Add window drag/drop in an effect:

```ts
useEffect(() => {
  const onDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    setDropActive(true)
  }
  const onDragLeave = (event: DragEvent): void => {
    if (event.relatedTarget === null) setDropActive(false)
  }
  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    setDropActive(false)
    if (route.view === 'reader') {
      setOpenNotice('请先退出当前临时阅读。')
      return
    }
    const files = event.dataTransfer?.files
    if (!files || files.length === 0) return
    if (files.length > 1) {
      setOpenNotice('一次只能打开一个压缩包。')
      return
    }
    const path = api.getPathForFile(files[0])
    void openArchivePath(path)
  }
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('dragleave', onDragLeave)
  window.addEventListener('drop', onDrop)
  return () => {
    window.removeEventListener('dragover', onDragOver)
    window.removeEventListener('dragleave', onDragLeave)
    window.removeEventListener('drop', onDrop)
  }
}, [route])
```

Add the drop overlay near `openNotice`:

```tsx
{dropActive && (
  <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-ink/60">
    <div className="rounded-[4px] border border-paper/30 bg-paper-2 px-10 py-8 text-center shadow-sheet">
      <div className="font-display text-[24px] text-ink">松开以临时查看压缩包</div>
      <div className="mt-2 text-[11px] text-muted">只支持 CBZ / ZIP，不会加入书架</div>
    </div>
  </div>
)}
```

Render the dialog and pass the rail prop:

```tsx
<LibraryView ... onRecentArchives={() => setRecentOpen(true)} />
{recentOpen && (
  <RecentArchivesDialog
    onClose={() => {
      setRecentOpen(false)
      requestAnimationFrame(() =>
        document.getElementById('recent-archives-trigger')?.focus()
      )
    }}
    onOpenArchive={path => {
      setRecentOpen(false)
      void openArchivePath(path)
    }}
    onOpenPicker={() => {
      setRecentOpen(false)
      void openArchivePicker()
    }}
  />
)}
```

- [ ] **Step 4: Run tests, typecheck, and build**

Run: `npm test && npm run typecheck && npm run build`

Expected: PASS.

- [ ] **Step 5: Manual check**

- Rail “临时” opens the dialog; empty state is correct.
- Drag a CBZ onto the library: overlay appears, drop opens the reader.
- Drag a `.rar`: notice says only CBZ/ZIP.
- Drop while reading: notice says exit first; no second session.
- Open from the dialog and from `Cmd+O`; `Esc` returns to the library.
- The archive does not appear in the shelf, search, or counts.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/src/components/RecentArchivesDialog.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/App.tsx
git commit -m "feat: add recent temporary archive UI and drop target"
```

---

### Task 10: Documentation and full verification

**Files:**
- Modify: `README.md`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Update the README**

- Add a bullet under `功能`:
  - `临时查看 CBZ/ZIP：拖入窗口或从「临时」入口打开，复用图片阅读器；不进入书架，最近记录单独保存。`
- Replace the old limitation `不直接读取 CBZ/ZIP/RAR/7z/TAR...` with:
  - `CBZ/ZIP 可临时查看，不会加入书架；CBR/RAR/7z/TAR 仍不支持。`
- Update `后续规划` if it mentions archive support.

- [ ] **Step 2: Update the changelog**

Add above `## [0.1.0]`:

```md
## [Unreleased]

### 临时查看

- 支持拖入或从「临时」入口打开 CBZ/ZIP，复用连续滚动、单页、双页、缩放和超高图切片。
- 压缩包不会进入书架、系列、卷、搜索或统计；页面写入系统临时目录，退出即清理。
- 记录最近临时打开和最后页码，可单条移除或清空。
- 拒绝加密、损坏、无图片和超限压缩包；CBR/RAR/7z/TAR 暂不支持。
```

- [ ] **Step 3: Run the full gate**

Run:

```bash
npm test
npm run typecheck
npm run build
npm run dist
```

Expected: all pass; `dist/mac-arm64/ItsukaComic.app` exists.

- [ ] **Step 4: Manual packaged-app check**

Open the packaged app and verify:

- A 1000-page CBZ opens to the first page in under 1 second.
- Multi-directory order is `Chapter 2` before `Chapter 10`; pages are not interleaved.
- `__MACOSX`, hidden files, `../` entries, and non-images do not become pages.
- Encrypted, corrupt, and no-image ZIPs show the specified errors.
- Recent list survives restart; max 20; clear removes the JSON and temp pages.
- `Esc` resumes exactly; `Cmd+Q` resumes within one page.
- The shelf, counts, search, and `library.sqlite` are unchanged.
- Existing image/PDF/EPUB reading still works.

- [ ] **Step 5: Commit**

```bash
git add README.md CHANGELOG.md docs/superpowers/specs/2026-11-29-temporary-archive-viewing-design.md docs/superpowers/plans/2026-11-29-temporary-archive-viewing.md
git commit -m "docs: document temporary archive viewing"
```

---

## Final Review Additions (implemented)

- Added `ArchivePageFailure` (`session-full` / `page-too-large` / `unavailable`) and the `archive:pageFailure` channel; `ReaderPage` now shows the session-cap message and the per-page-too-large message.
- `archive:recent:clear` now calls `archives.closeAll()` before clearing the JSON, so live session temp dirs are removed.
- Added absolute-path validation, a Chinese archive-picker title, reader-mode-specific blocked notices, recent-dialog error states, and the selected recent-store/session hardening.

## Self-Review Notes

- Spec coverage: refs/types (Task 1), listing/filtering/security (Task 2), sessions/temp pages (Task 3), recent store (Task 4), page protocol (Task 5), IPC (Task 6), main/preload (Task 7), reader (Task 8), UI (Task 9), docs/gates (Task 10).
- The 2 GB hard cap is implemented in Task 3; the one-session policy is enforced by the App in Task 9 (the manager can still hold multiple sessions for `closeAll` and tests). No LRU is added.
- Multi-directory order is pinned by the Task 2 test and reused by Task 3.
- Encrypted/corrupt/path-traversal failure modes are tested in Task 2; temp-path safety is tested in Task 3.
- UI component tests are manual because the repo has no renderer test harness; the critical persistence branch is unit-tested in Task 8.
