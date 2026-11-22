# ItsukaComic Electron MVP 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建一期 macOS 漫画库应用:监控文件夹自动扫描 WebP/jpg/png/gif 图片文件夹,书架管理,连续滚动阅读器带进度记忆。

**Architecture:** Electron 三进程模型:主进程(Node TS)负责扫描/监控/JSON 持久化/`comic://` 图片协议;preload 经 contextBridge 暴露类型化 IPC API;渲染进程 React 18 渲染书架与 react-virtuoso 虚拟列表阅读器,图片由 Chromium 原生解码。shared 模块(纯 TS)被主/渲染共用并单元测试。

**Tech Stack:** Electron + electron-vite + TypeScript + React 18 + react-virtuoso + chokidar + electron-builder + Vitest

**Spec:** `docs/superpowers/specs/2026-11-22-itsukacomic-macos-comic-reader-design.md`

## Global Constraints

- UI 语言:简体中文,文案写在组件里,不引入 i18n 框架。
- 运行环境:macOS,Node ≥ 20(本机 22.21.0)。
- 业务依赖仅限:react、react-dom、react-virtuoso、chokidar;不得新增其他业务依赖(electron 工具链除外)。
- `contextIsolation: true`,渲染层不接触 Node API,图片只经 `comic://f/<encodeURIComponent(绝对路径)>` 访问。
- 支持扩展名(小写比较):`.webp .jpg .jpeg .png .gif`;排序为文件名自然排序(数字按值比较,`2.jpg` < `10.jpg`;数值相等时位数少者在前;不区分大小写)。
- 读完判定:`lastPageIndex === pageCount - 1` 且 `progress >= 0.99`。
- shared 与主进程逻辑必须 TDD(先写失败测试再实现);渲染组件保持薄,人工验收。
- 每个任务至少一次 commit,消息 `<type>: <中文描述>`,末尾附加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 测试:`npm run test`(Vitest,Node 环境);类型检查:`npm run typecheck`。
- 若 GUI 启动验证在当前环境不可行(无显示器/权限),该步骤标记为"人工验证项"并继续,不得伪造验证结论。

---

### Task 1: 项目骨架(可启动的空窗口)

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.node.json`, `tsconfig.web.json`, `electron.vite.config.ts`, `vitest.config.ts`, `.gitignore`
- Create: `src/shared/types.ts`
- Create: `src/main/index.ts`
- Create: `src/preload/index.ts`
- Create: `src/renderer/index.html`, `src/renderer/src/main.tsx`, `src/renderer/src/App.tsx`, `src/renderer/src/styles.css`

**Interfaces:**
- Produces: `src/shared/types.ts` 中的 IPC 契约类型,后续所有任务引用:

```ts
// src/shared/types.ts —— 全量内容,本任务即定稿
export interface ComicRecord {
  folderPath: string
  title: string
  coverPath: string | null
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
}

export interface LibrarySnapshot {
  watchedFolders: string[]
  comics: ComicRecord[]
}

export interface OpenComicResult {
  folderPath: string
  title: string
  imagePaths: string[]
  lastPageIndex: number
}

export interface ComicApi {
  getLibrary(): Promise<LibrarySnapshot>
  addWatchedFolder(): Promise<string | null>
  removeWatchedFolder(path: string): Promise<void>
  refreshAll(): Promise<void>
  openComic(folderPath: string): Promise<OpenComicResult | null>
  saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): Promise<void>
  onLibraryChanged(listener: (snapshot: LibrarySnapshot) => void): () => void
}
```

- [ ] **Step 1: 写 package.json(不含依赖,依赖由 Step 2 用 npm 写入)**

```json
{
  "name": "itsuka-comic",
  "version": "0.1.0",
  "description": "macOS 漫画阅读器",
  "private": true,
  "main": "out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "typecheck": "tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json",
    "test": "vitest run",
    "dist": "electron-vite build && electron-builder --mac dir"
  }
}
```

- [ ] **Step 2: 安装依赖**

```bash
npm install --save chokidar
npm install --save-dev electron electron-vite electron-builder typescript vitest @vitejs/plugin-react react react-dom react-virtuoso @types/react @types/react-dom @types/node
```

- [ ] **Step 3: 写三个 tsconfig 与构建配置**

`tsconfig.json`(solution 文件):

```json
{
  "files": [],
  "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.web.json" }]
}
```

`tsconfig.node.json`(main + preload + shared + tests):

```json
{
  "compilerOptions": {
    "composite": true,
    "module": "ESNext",
    "moduleResolution": "bundler",
    "target": "ES2022",
    "lib": ["ES2023"],
    "types": ["node"],
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "esModuleInterop": true
  },
  "include": ["src/main", "src/preload", "src/shared", "tests"]
}
```

`tsconfig.web.json`(renderer + shared):

```json
{
  "compilerOptions": {
    "composite": true,
    "module": "ESNext",
    "moduleResolution": "bundler",
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "useDefineForClassFields": true
  },
  "include": ["src/renderer/src", "src/shared"]
}
```

`electron.vite.config.ts`:

```ts
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ include: ['chokidar'] })],
    resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } }
  },
  renderer: {
    plugins: [react()],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    }
  }
})
```

`vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  test: { environment: 'node' },
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } }
})
```

`.gitignore`:

```
node_modules/
out/
dist/
*.local
.DS_Store
```

- [ ] **Step 4: 写最小可运行的三端代码**

`src/main/index.ts`:

```ts
import { app, BrowserWindow } from 'electron'
import { join } from 'path'

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 900,
    minHeight: 600,
    title: 'ItsukaComic',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

app.whenReady().then(() => {
  createWindow()
})

app.on('window-all-closed', () => {
  app.quit()
})
```

`src/preload/index.ts`:

```ts
import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('comic', {
  placeholder: true
})
```

`src/renderer/index.html`:

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' comic: data:"
    />
    <title>ItsukaComic</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/renderer/src/main.tsx`:

```tsx
import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
```

`src/renderer/src/App.tsx`:

```tsx
export function App() {
  return <div className="app">ItsukaComic</div>
}
```

`src/renderer/src/styles.css`:

```css
:root {
  color-scheme: dark;
  --bg: #141416;
  --panel: #1d1d21;
  --text: #e8e8ea;
  --muted: #8a8a92;
  --accent: #6c8cff;
}
* { box-sizing: border-box; }
html, body, #root { height: 100%; margin: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, 'PingFang SC', 'Helvetica Neue', sans-serif;
  font-size: 14px;
  user-select: none;
}
.app { height: 100%; display: flex; align-items: center; justify-content: center; color: var(--muted); }
```

同时创建 `src/shared/types.ts`(内容见上方 Interfaces)。

- [ ] **Step 5: 验证构建与类型**

Run: `npm run typecheck && npm run build`
Expected: 两个命令均 0 退出,`out/main/index.js`、`out/preload/index.js`、`out/renderer/` 生成。

- [ ] **Step 6: 手动冒烟(可标记人工验证项)**

Run: `npm run dev`
Expected: 弹出 1600x1000 深色窗口,居中显示灰字 "ItsukaComic",无 console 报错。关闭窗口进程退出。

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: Electron 项目骨架,空窗口可启动

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: shared/naturalSort(自然排序,TDD)

**Files:**
- Test: `tests/naturalSort.test.ts`
- Create: `src/shared/naturalSort.ts`

**Interfaces:**
- Produces(后续 Scanner/LibraryView 使用):
  - `naturalCompare(a: string, b: string): number` —— 负数/0/正数;逐字符比较,数字串按数值比较;数值相等时位数少者在前;字母不区分大小写。
  - `naturalSortStrings(items: string[]): string[]` —— 返回新数组,稳定排序。

- [ ] **Step 1: 写失败测试**

```ts
// tests/naturalSort.test.ts
import { describe, it, expect } from 'vitest'
import { naturalCompare, naturalSortStrings } from '@shared/naturalSort'

describe('naturalCompare', () => {
  it('数字按数值比较', () => {
    expect(naturalCompare('2.jpg', '10.jpg')).toBeLessThan(0)
    expect(naturalCompare('10.jpg', '2.jpg')).toBeGreaterThan(0)
  })
  it('页序典型用例', () => {
    const sorted = naturalSortStrings(['img10.jpg', 'img2.jpg', 'img1.jpg'])
    expect(sorted).toEqual(['img1.jpg', 'img2.jpg', 'img10.jpg'])
  })
  it('前导零:数值相等时位数少者在前', () => {
    expect(naturalCompare('a1.jpg', 'a01.jpg')).toBeLessThan(0)
  })
  it('多位数字', () => {
    const sorted = naturalSortStrings(['p9.jpg', 'p10.jpg', 'p100.jpg', 'p1.jpg'])
    expect(sorted).toEqual(['p1.jpg', 'p9.jpg', 'p10.jpg', 'p100.jpg'])
  })
  it('不区分大小写', () => {
    expect(naturalCompare('B.jpg', 'a.jpg')).toBeGreaterThan(0)
  })
  it('混合字母数字', () => {
    const sorted = naturalSortStrings(['ch2-3.jpg', 'ch2-10.jpg'])
    expect(sorted).toEqual(['ch2-3.jpg', 'ch2-10.jpg'])
  })
  it('相等返回 0', () => {
    expect(naturalCompare('same.jpg', 'same.jpg')).toBe(0)
  })
  it('前缀短的在前', () => {
    expect(naturalCompare('a.jpg', 'ab.jpg')).toBeLessThan(0)
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npm run test -- naturalSort`
Expected: FAIL(模块不存在)。

- [ ] **Step 3: 实现**

```ts
// src/shared/naturalSort.ts
export function naturalCompare(a: string, b: string): number {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  let i = 0
  let j = 0
  while (i < la.length && j < lb.length) {
    const ca = la[i]
    const cb = lb[j]
    if (isDigit(ca) && isDigit(cb)) {
      let i2 = i
      let j2 = j
      while (i2 < la.length && isDigit(la[i2])) i2++
      while (j2 < lb.length && isDigit(lb[j2])) j2++
      const na = stripZeros(la.slice(i, i2))
      const nb = stripZeros(lb.slice(j, j2))
      if (na.length !== nb.length) return na.length < nb.length ? -1 : 1
      if (na !== nb) return na < nb ? -1 : 1
      // 数值相等:位数少(前导零多)者排后
      const rawA = i2 - i
      const rawB = j2 - j
      if (rawA !== rawB) return rawA < rawB ? -1 : 1
      i = i2
      j = j2
    } else if (ca !== cb) {
      return ca < cb ? -1 : 1
    } else {
      i++
      j++
    }
  }
  const restA = la.length - i
  const restB = lb.length - j
  if (restA === restB) return 0
  return restA < restB ? -1 : 1
}

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9'
}

function stripZeros(s: string): string {
  let k = 0
  while (k < s.length - 1 && s[k] === '0') k++
  return s.slice(k)
}

export function naturalSortStrings(items: string[]): string[] {
  return [...items].sort(naturalCompare)
}
```

注意:`stripZeros` 保留最后一位以表示"全零数字"(如 `'00'` → `'0'`),保证空串不出现。

- [ ] **Step 4: 运行确认通过**

Run: `npm run test`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/shared/naturalSort.ts tests/naturalSort.test.ts
git commit -m "feat: 自然排序 naturalCompare/naturalSortStrings

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: shared/readerMath(阅读器数学,TDD)

**Files:**
- Test: `tests/readerMath.test.ts`
- Create: `src/shared/readerMath.ts`

**Interfaces:**
- Produces(ReaderView 使用):
  - `FALLBACK_PAGE_ASPECT: number` —— 常量 `4 / 3`(宽/高),尺寸未探测到时的占位比例。
  - `pageProgress(scrollTop: number, scrollHeight: number, clientHeight: number): number` —— 0..1,分母 ≤ 0 时返回 0,结果 clamp 到 [0,1]。

- [ ] **Step 1: 写失败测试**

```ts
// tests/readerMath.test.ts
import { describe, it, expect } from 'vitest'
import { pageProgress, FALLBACK_PAGE_ASPECT } from '@shared/readerMath'

describe('pageProgress', () => {
  it('顶部为 0', () => {
    expect(pageProgress(0, 5000, 1000)).toBe(0)
  })
  it('中间为比例', () => {
    expect(pageProgress(1000, 5000, 1000)).toBeCloseTo(0.25)
  })
  it('到底为 1', () => {
    expect(pageProgress(4000, 5000, 1000)).toBe(1)
  })
  it('超界 clamp 到 1,负值 clamp 到 0', () => {
    expect(pageProgress(99999, 5000, 1000)).toBe(1)
    expect(pageProgress(-5, 5000, 1000)).toBe(0)
  })
  it('无滚动空间返回 0', () => {
    expect(pageProgress(0, 1000, 1000)).toBe(0)
    expect(pageProgress(100, 0, 1000)).toBe(0)
  })
})

it('FALLBACK_PAGE_ASPECT 是 4:3 宽高比', () => {
  expect(FALLBACK_PAGE_ASPECT).toBeCloseTo(4 / 3)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npm run test -- readerMath`
Expected: FAIL。

- [ ] **Step 3: 实现**

```ts
// src/shared/readerMath.ts
export const FALLBACK_PAGE_ASPECT = 4 / 3

export function pageProgress(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const denom = scrollHeight - clientHeight
  if (denom <= 0) return 0
  const p = scrollTop / denom
  return Math.min(Math.max(p, 0), 1)
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npm run test`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/shared/readerMath.ts tests/readerMath.test.ts
git commit -m "feat: 阅读器进度换算 pageProgress/isAtBottom

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 主进程扫描 ScannerService(TDD)

**Files:**
- Test: `tests/helpers/fixtures.ts`, `tests/scannerService.test.ts`
- Create: `src/main/scannerService.ts`

**Interfaces:**
- Produces(LibraryStore / ipc 使用):
  - `SUPPORTED_EXTENSIONS: ReadonlySet<string>`
  - `isSupportedImageFile(path: string): boolean` —— 按扩展名,大小写不敏感。
  - `interface ScannedComic { folderPath: string; title: string; imagePaths: string[] }`
  - `scanWatchedRoot(root: string): ScannedComic[]` —— 深度优先;**直接**含 ≥1 支持图片的目录记为漫画(允许嵌套);跳过点开头条目与符号链接。
  - `rescanDirs(dirs: string[]): ScannedComic[]` —— 对每个目录及其祖先链做单层判定,按 folderPath 去重,目录不存在则跳过。

- [ ] **Step 1: 写夹具工具**

```ts
// tests/helpers/fixtures.ts
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

export function makeTempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'itsuka-test-'))
}

export function makeDir(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** files 为文件名数组;内容为 1 字节占位(扫描不解码内容) */
export function makeComicDir(root: string, name: string, files: string[]): string {
  const dir = makeDir(root, name)
  for (const f of files) writeFileSync(join(dir, f), 'x')
  return dir
}

export function pathsOf(comics: { folderPath: string }[]): string[] {
  return comics.map(c => c.folderPath)
}
```

- [ ] **Step 2: 写失败测试**

```ts
// tests/scannerService.test.ts
import { describe, it, expect } from 'vitest'
import { mkdirSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  scanWatchedRoot,
  rescanDirs,
  isSupportedImageFile,
  SUPPORTED_EXTENSIONS
} from '../src/main/scannerService'
import { makeTempRoot, makeComicDir, makeDir, pathsOf } from './helpers/fixtures'

describe('isSupportedImageFile', () => {
  it('支持五种扩展名', () => {
    for (const ext of ['.webp', '.jpg', '.jpeg', '.png', '.gif']) {
      expect(isSupportedImageFile(`x${ext}`)).toBe(true)
      expect(SUPPORTED_EXTENSIONS.has(ext)).toBe(true)
    }
  })
  it('大小写不敏感', () => {
    expect(isSupportedImageFile('X.JPG')).toBe(true)
    expect(isSupportedImageFile('X.WebP')).toBe(true)
  })
  it('非图片扩展名与伪装名不支持', () => {
    expect(isSupportedImageFile('x.txt')).toBe(false)
    expect(isSupportedImageFile('x.webpx')).toBe(false)
    expect(isSupportedImageFile('webp')).toBe(false)
  })
})

describe('scanWatchedRoot', () => {
  it('发现直接含图片的目录,自然排序,标题为目录名', () => {
    const root = makeTempRoot()
    makeComicDir(root, 'ComicB', ['1.webp'])
    makeComicDir(root, 'ComicA', ['10.webp', '2.webp'])
    const comics = scanWatchedRoot(root)
    expect(comics).toHaveLength(2)
    const a = comics.find(c => c.title === 'ComicA')!
    expect(a.imagePaths.map(p => p.split('/').pop())).toEqual(['2.webp', '10.webp'])
  })
  it('空目录与纯文本目录不入库', () => {
    const root = makeTempRoot()
    makeDir(root, 'Empty')
    makeComicDir(root, 'OnlyTxt', ['a.txt', 'b.pdf'])
    expect(scanWatchedRoot(root)).toHaveLength(0)
  })
  it('嵌套:祖先含图片时各自成书', () => {
    const root = makeTempRoot()
    const author = makeComicDir(root, 'Author', ['cover.jpg'])
    const series = makeDir(author, 'Series')
    writeFileSync(join(series, '01.webp'), 'x')
    const comics = scanWatchedRoot(root)
    expect(pathsOf(comics).sort()).toEqual([author, series].sort())
  })
  it('跳过隐藏文件与隐藏目录', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    writeFileSync(join(comic, '.DS_Store'), 'x')
    const hidden = makeDir(root, '.hidden')
    writeFileSync(join(hidden, '1.webp'), 'x')
    const comics = scanWatchedRoot(root)
    expect(pathsOf(comics)).toEqual([comic])
  })
  it('跳过符号链接,避免环', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    symlinkSync(root, join(comic, 'loop'))
    expect(scanWatchedRoot(root)).toHaveLength(1)
  })
  it('目录不存在或不可读返回空数组不抛错', () => {
    expect(scanWatchedRoot('/nonexistent-itsuka-xyz')).toEqual([])
  })
})

describe('rescanDirs', () => {
  it('对目录及祖先链做单层判定并去重', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    const sub = makeComicDir(comic, 'sub', ['2.webp'])
    const deep = join(sub, 'x.webp')
    const results = rescanDirs([deep])
    expect(pathsOf(results).sort()).toEqual([comic, sub].sort())
  })
  it('祖先无直接图片则不产出', () => {
    const root = makeTempRoot()
    const author = makeDir(root, 'Author')
    const series = makeComicDir(author, 'Series', ['1.webp'])
    const results = rescanDirs([join(series, '1.webp')])
    expect(pathsOf(results)).toEqual([series])
  })
  it('目录已删除则无产出不抛错', () => {
    const root = makeTempRoot()
    mkdirSync(root, { recursive: true })
    expect(rescanDirs([join(root, 'gone', 'x.webp')])).toEqual([])
  })
})
```

- [ ] **Step 3: 运行确认失败**

Run: `npm run test -- scannerService`
Expected: FAIL(模块不存在)。

- [ ] **Step 4: 实现**

```ts
// src/main/scannerService.ts
import { readdirSync, statSync, existsSync, type Stats } from 'fs'
import { join, basename, dirname } from 'path'
import { naturalCompare } from '@shared/naturalSort'

export const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.webp',
  '.jpg',
  '.jpeg',
  '.png',
  '.gif'
])

export interface ScannedComic {
  folderPath: string
  title: string
  imagePaths: string[]
}

export function isSupportedImageFile(path: string): boolean {
  const lower = basename(path).toLowerCase()
  for (const ext of SUPPORTED_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

interface DirListing {
  images: string[]
  subdirs: string[]
}

function listDir(dir: string): DirListing {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return { images: [], subdirs: [] }
  }
  const images: string[] = []
  const subdirs: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    let st: Stats
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) subdirs.push(full)
    else if (st.isFile() && isSupportedImageFile(name)) images.push(full)
  }
  return { images, subdirs }
}

function comicForDir(dir: string, images: string[]): ScannedComic {
  const sorted = [...images].sort(
    (a, b) => naturalCompare(basename(a), basename(b)) || (a < b ? -1 : 1)
  )
  return { folderPath: dir, title: basename(dir), imagePaths: sorted }
}

export function scanWatchedRoot(root: string): ScannedComic[] {
  const out: ScannedComic[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    const { images, subdirs } = listDir(dir)
    if (images.length > 0) out.push(comicForDir(dir, images))
    stack.push(...subdirs)
  }
  return out
}

export function rescanDirs(dirs: string[]): ScannedComic[] {
  const toVisit = new Set<string>()
  for (const dir of dirs) {
    let cur = dir
    // 逐级向上收集祖先链
    while (true) {
      toVisit.add(cur)
      const parent = dirname(cur)
      if (parent === cur || parent.length < 2) break
      cur = parent
    }
  }
  const out: ScannedComic[] = []
  const seen = new Set<string>()
  for (const dir of [...toVisit].sort()) {
    if (!existsSync(dir)) continue
    const { images } = listDir(dir)
    if (images.length === 0) continue
    const comic = comicForDir(dir, images)
    if (!seen.has(comic.folderPath)) {
      seen.add(comic.folderPath)
      out.push(comic)
    }
  }
  return out
}
```

实现说明:`statSync` 跟随符号链接,故先用 `st.isSymbolicLink()` 丢弃链接项;祖先链用 `dirname` 逐级上溯,到根目录(`/`)时 `parent === cur` 停止。

- [ ] **Step 5: 运行确认通过**

Run: `npm run test`
Expected: 全部 PASS。

- [ ] **Step 6: Commit**

```bash
git add src/main/scannerService.ts tests/scannerService.test.ts tests/helpers/fixtures.ts
git commit -m "feat: 目录扫描 scanWatchedRoot/rescanDirs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 主进程持久化 LibraryStore(TDD)

**Files:**
- Test: `tests/libraryStore.test.ts`
- Create: `src/main/libraryStore.ts`

**Interfaces:**
- Consumes: `ScannedComic`(Task 4)
- Produces(ipc/main 使用):
  - `isInside(path: string, directory: string): boolean` —— path 等于 directory 或位于其下。
  - `class LibraryStore`:
    - `constructor(filePath: string)` —— 读取;损坏则把原文件改名为 `<path>.corrupt-<Date.now()>` 并以空库启动。
    - `getSnapshot(): LibrarySnapshot` —— 深拷贝返回。
    - `addWatchedFolder(path: string) / removeWatchedFolder(path: string)` —— 去重,立即落盘。
    - `applyScan(partial: ScannedComic[], affectedDirectories: string[]): void` —— 按 folderPath upsert(更新 title/cover/imagePaths/pageCount,清 isMissing);不在 partial 中、且 folderPath 落在任一 affectedDirectory 内的既有记录置 `isMissing = true`;落盘。
    - `saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): void` —— progress clamp [0,1],写 lastReadAt,落盘;记录不存在则无操作。

- [ ] **Step 1: 写失败测试**

```ts
// tests/libraryStore.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { LibraryStore, isInside } from '../src/main/libraryStore'
import type { ScannedComic } from '../src/main/scannerService'
import { makeTempRoot } from './helpers/fixtures'

let root: string
let file: string

function scanned(folderPath: string, images: string[]): ScannedComic {
  return { folderPath, title: folderPath.split('/').pop()!, imagePaths: images }
}

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'library.json')
})

describe('加载', () => {
  it('文件不存在时为空库', () => {
    const store = new LibraryStore(file)
    expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [] })
  })
  it('损坏文件被移为 .corrupt-* 并空库启动', () => {
    writeFileSync(file, '{not json')
    const store = new LibraryStore(file)
    expect(store.getSnapshot().comics).toEqual([])
    expect(existsSync(file)).toBe(false)
    const files = readdirSync(root)
    expect(files.some(f => f.startsWith('library.json.corrupt-'))).toBe(true)
  })
  it('合法数据正常读回', () => {
    const ok = { version: 1, watchedFolders: ['/a'], comics: [] }
    writeFileSync(file, JSON.stringify(ok))
    const store = new LibraryStore(file)
    expect(store.getSnapshot().watchedFolders).toEqual(['/a'])
  })
})

describe('监控文件夹', () => {
  it('添加去重、移除生效、持久化到磁盘', () => {
    const store = new LibraryStore(file)
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/more')
    expect(store.getSnapshot().watchedFolders).toEqual(['/comics', '/more'])
    store.removeWatchedFolder('/comics')
    const reloaded = new LibraryStore(file)
    expect(reloaded.getSnapshot().watchedFolders).toEqual(['/more'])
  })
})

describe('applyScan', () => {
  it('新漫画入库且封面为第一张图', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/2.webp', '/r/A/1.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.title).toBe('A')
    expect(comic.coverPath).toBe('/r/A/2.webp')
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
    expect(comic.addedAt).toBeTruthy()
  })
  it('重复扫描按路径 upsert,不清空进度', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 5, 0.5, false)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(5)
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
  })
  it('受影响范围内缺席的记录置 isMissing,记录保留', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.isMissing).toBe(true)
    expect(store.getSnapshot().comics).toHaveLength(1)
  })
  it('其他根目录下的记录不受影响', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([scanned('/other/B', ['/other/B/1.webp'])], ['/other'])
    const a = store.getSnapshot().comics.find(c => c.title === 'A')!
    expect(a.isMissing).toBe(false)
  })
  it('文件夹恢复后清 isMissing', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.getSnapshot().comics[0].isMissing).toBe(false)
  })
})

describe('saveProgress', () => {
  it('写入进度并 clamp、更新 lastReadAt、落盘', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 3, 1.5, true)
    const reloaded = new LibraryStore(file)
    const [comic] = reloaded.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(3)
    expect(comic.progress).toBe(1)
    expect(comic.isFinished).toBe(true)
    expect(comic.lastReadAt).not.toBeNull()
  })
  it('未知文件夹无操作不抛错', () => {
    const store = new LibraryStore(file)
    expect(() => store.saveProgress('/none', 1, 0.5, false)).not.toThrow()
  })
})

describe('isInside', () => {
  it('相等、子路径、兄弟路径', () => {
    expect(isInside('/r/A', '/r')).toBe(true)
    expect(isInside('/r', '/r')).toBe(true)
    expect(isInside('/rA', '/r')).toBe(false)
    expect(isInside('/other/A', '/r')).toBe(false)
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npm run test -- libraryStore`
Expected: FAIL。

- [ ] **Step 3: 实现**

```ts
// src/main/libraryStore.ts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import type { ComicRecord, LibrarySnapshot } from '@shared/types'
import type { ScannedComic } from './scannerService'

export interface LibraryFile {
  version: 1
  watchedFolders: string[]
  comics: ComicRecord[]
}

export function isInside(path: string, directory: string): boolean {
  if (path === directory) return true
  const d = directory.endsWith('/') ? directory : directory + '/'
  return path.startsWith(d)
}

function freshLibrary(): LibraryFile {
  return { version: 1, watchedFolders: [], comics: [] }
}

export class LibraryStore {
  private data: LibraryFile

  constructor(readonly filePath: string) {
    this.data = this.load()
  }

  private load(): LibraryFile {
    let parsed: LibraryFile | null = null
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const obj = JSON.parse(raw) as LibraryFile
      if (obj && obj.version === 1 && Array.isArray(obj.comics) && Array.isArray(obj.watchedFolders)) {
        parsed = obj
      }
    } catch {
      parsed = null
    }
    if (parsed) return parsed
    try {
      if (existsSync(this.filePath)) {
        renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
      }
    } catch {
      // 重命名失败也继续,空库兜底
    }
    return freshLibrary()
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    renameSync(tmp, this.filePath)
  }

  getSnapshot(): LibrarySnapshot {
    return {
      watchedFolders: [...this.data.watchedFolders],
      comics: this.data.comics.map(c => ({ ...c, imagePaths: [...c.imagePaths] }))
    }
  }

  addWatchedFolder(path: string): void {
    if (!this.data.watchedFolders.includes(path)) this.data.watchedFolders.push(path)
    this.save()
  }

  removeWatchedFolder(path: string): void {
    this.data.watchedFolders = this.data.watchedFolders.filter(p => p !== path)
    this.save()
  }

  applyScan(partial: ScannedComic[], affectedDirectories: string[]): void {
    const scannedPaths = new Set(partial.map(s => s.folderPath))
    const affected = affectedDirectories.map(d => resolve(d))
    for (const scanned of partial) {
      const existing = this.data.comics.find(c => c.folderPath === scanned.folderPath)
      if (existing) {
        existing.title = scanned.title
        existing.coverPath = scanned.imagePaths[0] ?? null
        existing.imagePaths = [...scanned.imagePaths]
        existing.pageCount = scanned.imagePaths.length
        existing.isMissing = false
      } else {
        const record: ComicRecord = {
          folderPath: scanned.folderPath,
          title: scanned.title,
          coverPath: scanned.imagePaths[0] ?? null,
          imagePaths: [...scanned.imagePaths],
          pageCount: scanned.imagePaths.length,
          lastPageIndex: 0,
          progress: 0,
          lastReadAt: null,
          isFinished: false,
          isMissing: false,
          addedAt: new Date().toISOString()
        }
        this.data.comics.push(record)
      }
    }
    for (const comic of this.data.comics) {
      if (scannedPaths.has(comic.folderPath)) continue
      const resolved = resolve(comic.folderPath)
      if (affected.some(dir => isInside(resolved, dir))) comic.isMissing = true
    }
    this.save()
  }

  saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): void {
    const comic = this.data.comics.find(c => c.folderPath === folderPath)
    if (!comic) return
    comic.lastPageIndex = pageIndex
    comic.progress = Math.min(Math.max(progress, 0), 1)
    comic.isFinished = isFinished
    comic.lastReadAt = new Date().toISOString()
    this.save()
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npm run test`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/main/libraryStore.ts tests/libraryStore.test.ts
git commit -m "feat: library.json 原子持久化 LibraryStore

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 主进程监控 WatcherService(TDD)

**Files:**
- Test: `tests/watcherService.test.ts`
- Create: `src/main/watcherService.ts`

**Interfaces:**
- Produces(main/index.ts 使用):
  - `parentDirsOf(paths: string[]): Set<string>` —— 每个路径的父目录集合。
  - `createDebouncedCollector(debounceMs: number, onChange: (dirs: Set<string>) => void): { add(paths: string[]): void; flushNow(): void }` —— add 合并父目录并重置防抖计时;flushNow 立即触发。
  - `class WatcherService`:
    - `constructor(onChange: (dirs: Set<string>) => void, debounceMs = 500)`
    - `watch(paths: string[]): void` —— 关闭旧实例,以新路径集重启;空数组则只关闭。
    - `close(): Promise<void>`

- [ ] **Step 1: 写失败测试**

```ts
// tests/watcherService.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { join } from 'path'
import { parentDirsOf, createDebouncedCollector, WatcherService } from '../src/main/watcherService'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

afterEach(() => {
  vi.useRealTimers()
})

describe('parentDirsOf', () => {
  it('取父目录去重', () => {
    expect(parentDirsOf(['/a/b/c.jpg', '/a/b/d/e.jpg', '/a/b/f.jpg'])).toEqual(
      new Set(['/a/b', '/a/b/d'])
    )
  })
})

describe('createDebouncedCollector', () => {
  it('窗口内多次 add 合并为一次触发', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/b/1.jpg'])
    collector.add(['/a/c/2.jpg', '/a/b/3.jpg'])
    vi.advanceTimersByTime(499)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(new Set(['/a/b', '/a/c']))
  })
  it('新 add 重置计时', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/1.jpg'])
    vi.advanceTimersByTime(300)
    collector.add(['/a/2.jpg'])
    vi.advanceTimersByTime(300)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
  it('flushNow 立即触发', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/1.jpg'])
    collector.flushNow()
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe('WatcherService 集成(真实文件系统)', () => {
  it('新增文件后防抖触发 onChange', async () => {
    const root = makeTempRoot()
    makeComicDir(root, 'Comic', ['1.webp'])
    const received: Set<string>[] = []
    const watcher = new WatcherService(dirs => received.push(dirs), 300)
    watcher.watch([root])
    // chokidar 初始扫描就绪需要一点时间
    await new Promise(r => setTimeout(r, 1000))
    const { writeFileSync } = await import('fs')
    writeFileSync(join(root, 'Comic', '2.webp'), 'x')
    const deadline = Date.now() + 10_000
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200))
    }
    await watcher.close()
    expect(received.length).toBeGreaterThan(0)
    expect([...received[0]].some(d => d.includes('Comic'))).toBe(true)
  }, 20_000)

  it('watch([]) 后事件不再触发', async () => {
    const root = makeTempRoot()
    const watcher = new WatcherService(() => {})
    watcher.watch([root])
    await new Promise(r => setTimeout(r, 500))
    watcher.watch([])
    await expect(watcher.close()).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npm run test -- watcherService`
Expected: FAIL(模块不存在)。

- [ ] **Step 3: 实现**

```ts
// src/main/watcherService.ts
import chokidar from 'chokidar'
import { dirname } from 'path'

export type ChangeHandler = (dirs: Set<string>) => void

export function parentDirsOf(paths: string[]): Set<string> {
  const out = new Set<string>()
  for (const p of paths) out.add(dirname(p))
  return out
}

export interface DebouncedCollector {
  add(paths: string[]): void
  flushNow(): void
}

export function createDebouncedCollector(debounceMs: number, onChange: ChangeHandler): DebouncedCollector {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = new Set<string>()
  const fire = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (pending.size === 0) return
    const dirs = pending
    pending = new Set()
    onChange(dirs)
  }
  return {
    add(paths: string[]): void {
      for (const d of parentDirsOf(paths)) pending.add(d)
      if (timer) clearTimeout(timer)
      timer = setTimeout(fire, debounceMs)
    },
    flushNow(): void {
      fire()
    }
  }
}

export class WatcherService {
  private watcher: chokidar.FSWatcher | null = null
  private collector: DebouncedCollector

  constructor(
    private onChange: ChangeHandler,
    private debounceMs = 500
  ) {
    this.collector = createDebouncedCollector(debounceMs, onChange)
  }

  watch(paths: string[]): void {
    void this.close()
    if (paths.length === 0) return
    this.collector = createDebouncedCollector(this.debounceMs, this.onChange)
    this.watcher = chokidar.watch(paths, {
      ignoreInitial: true,
      ignored: /(^|[/\\])\../, // 跳过点开头文件/目录
      depth: 12,
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 }
    })
    this.watcher.on('all', (_event, path) => this.collector.add([path]))
    this.watcher.on('error', () => {
      // watcher 异常:静默,窗口聚焦时 refreshAll 兜底(见主进程装配)
    })
  }

  async close(): Promise<void> {
    if (this.watcher) {
      const w = this.watcher
      this.watcher = null
      await w.close().catch(() => {})
    }
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npm run test`
Expected: 全部 PASS(集成用例 <20s)。

- [ ] **Step 5: Commit**

```bash
git add src/main/watcherService.ts tests/watcherService.test.ts
git commit -m "feat: chokidar 监控与防抖收集 WatcherService

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: comic:// 协议 + 主进程完整装配

**Files:**
- Create: `src/main/comicProtocol.ts`
- Create: `src/main/ipc.ts`
- Modify: `src/main/index.ts`(完整替换)

**Interfaces:**
- Consumes: `LibraryStore`(Task 5)、`WatcherService`(Task 6)、`scanWatchedRoot`/`rescanDirs`(Task 4)、`LibrarySnapshot`(Task 1 types)
- Produces(ipcMain 通道,preload Task 8 调用):
  - `library:get` → `LibrarySnapshot`
  - `library:addWatchedFolder` → `string | null`(主进程弹目录选择框;取消返回 null;成功后重启 watcher 并全量刷新该根)
  - `library:removeWatchedFolder(path: string)` → `void`(重启 watcher;记录保留)
  - `library:refresh` → `void`(全量重扫所有监控根)
  - `comic:open(folderPath)` → `OpenComicResult | null`(isMissing 或不存在返回 null)
  - `progress:save(folderPath, pageIndex, progress, isFinished)` → `void`
  - 主动推送事件 `library:changed`(payload `LibrarySnapshot`)
- Produces: `comic://f/<encodeURIComponent(绝对路径)>` 协议流式回源;非绝对路径返回 400,文件不存在返回 404。

- [ ] **Step 1: 实现 comicProtocol**

```ts
// src/main/comicProtocol.ts
import { existsSync } from 'fs'
import { protocol, net } from 'electron'
import { pathToFileURL } from 'url'

const SCHEME = 'comic'

/** 必须在 app ready 之前调用 */
export function registerComicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { stream: true, supportFetchAPI: true } }
  ])
}

/** app ready 之后调用 */
export function installComicProtocol(): void {
  protocol.handle(SCHEME, async req => {
    const u = new URL(req.url)
    if (u.host !== 'f') return new Response('bad request', { status: 400 })
    const filePath = decodeURIComponent(u.pathname.slice(1))
    if (!filePath.startsWith('/') || filePath.includes('\0')) {
      return new Response('bad path', { status: 400 })
    }
    if (!existsSync(filePath)) return new Response('not found', { status: 404 })
    return net.fetch(pathToFileURL(filePath).toString())
  })
}
```

- [ ] **Step 2: 实现 ipc**

```ts
// src/main/ipc.ts
import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { LibrarySnapshot } from '@shared/types'
import type { LibraryStore } from './libraryStore'
import type { WatcherService } from './watcherService'
import { scanWatchedRoot } from './scannerService'

export interface MainContext {
  store: LibraryStore
  watcher: WatcherService
  refreshAll(): void
}

export function registerIpc(ctx: MainContext): void {
  ipcMain.handle('library:get', () => ctx.store.getSnapshot())

  ipcMain.handle('library:addWatchedFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择漫画根文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    ctx.store.addWatchedFolder(path)
    ctx.watcher.watch(ctx.store.getSnapshot().watchedFolders)
    ctx.store.applyScan(scanWatchedRoot(path), [path])
    broadcastLibraryChanged(ctx.store.getSnapshot())
    return path
  })

  ipcMain.handle('library:removeWatchedFolder', (_e, path: string) => {
    ctx.store.removeWatchedFolder(path)
    ctx.watcher.watch(ctx.store.getSnapshot().watchedFolders)
  })

  ipcMain.handle('library:refresh', () => {
    ctx.refreshAll()
  })

  ipcMain.handle('comic:open', (_e, folderPath: string) => {
    const comic = ctx.store.getSnapshot().comics.find(c => c.folderPath === folderPath)
    if (!comic || comic.isMissing || comic.imagePaths.length === 0) return null
    return {
      folderPath: comic.folderPath,
      title: comic.title,
      imagePaths: comic.imagePaths,
      lastPageIndex: comic.lastPageIndex
    }
  })

  ipcMain.handle('progress:save', (_e, folderPath: string, pageIndex: number, progress: number, isFinished: boolean) => {
    ctx.store.saveProgress(folderPath, pageIndex, progress, isFinished)
  })
}

export function broadcastLibraryChanged(snapshot: LibrarySnapshot): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('library:changed', snapshot)
  }
}
```

- [ ] **Step 3: 完整替换 main/index.ts**

```ts
// src/main/index.ts
import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { registerComicScheme, installComicProtocol } from './comicProtocol'
import { LibraryStore } from './libraryStore'
import { WatcherService } from './watcherService'
import { scanWatchedRoot, rescanDirs } from './scannerService'
import { registerIpc, broadcastLibraryChanged } from './ipc'

registerComicScheme()

let store: LibraryStore
let watcher: WatcherService

function refreshAll(): void {
  for (const root of store.getSnapshot().watchedFolders) {
    store.applyScan(scanWatchedRoot(root), [root])
  }
  broadcastLibraryChanged(store.getSnapshot())
}

/** 开发辅助:ITSUKA_FIXTURE_ROOT 指向的目录自动加入监控(仅当尚未加入) */
function seedFixtureRoot(): void {
  const fixture = process.env.ITSUKA_FIXTURE_ROOT
  if (!fixture) return
  if (!store.getSnapshot().watchedFolders.includes(fixture)) {
    store.addWatchedFolder(fixture)
    refreshAll()
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 900,
    minHeight: 600,
    title: 'ItsukaComic',
    backgroundColor: '#141416',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

app.whenReady().then(() => {
  installComicProtocol()
  store = new LibraryStore(join(app.getPath('userData'), 'library.json'))
  watcher = new WatcherService(dirs => {
    const dirList = [...dirs]
    const results = rescanDirs(dirList)
    store.applyScan(results, dirList)
    broadcastLibraryChanged(store.getSnapshot())
  })
  registerIpc({ store, watcher, refreshAll })
  seedFixtureRoot()
  watcher.watch(store.getSnapshot().watchedFolders)
  refreshAll()
  const win = createWindow()
  // watcher 异常时的兜底:窗口聚焦即全量重扫
  win.on('focus', () => refreshAll())
})

app.on('window-all-closed', () => {
  app.quit()
})
```

- [ ] **Step 4: 验证**

Run: `npm run typecheck && npm run test`
Expected: typecheck 0 退出;测试全 PASS。

Run: `npm run dev`(可标记人工验证项)
Expected: 窗口正常弹出;首次启动 console 无未捕获异常;`~/Library/Application Support/ItsukaComic/library.json` 已生成,内容为 `{"version":1,"watchedFolders":[],"comics":[]}`(或含 fixture)。

- [ ] **Step 5: Commit**

```bash
git add src/main/comicProtocol.ts src/main/ipc.ts src/main/index.ts
git commit -m "feat: comic:// 协议与主进程 IPC 装配

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: preload 完整 API + 渲染层数据层 + App 骨架

**Files:**
- Modify: `src/preload/index.ts`(完整替换)
- Create: `src/renderer/src/api.ts`
- Modify: `src/renderer/src/App.tsx`(完整替换)

**Interfaces:**
- Consumes: `ComicApi`(Task 1 types)
- Produces(后续视图组件使用):
  - `api: ComicApi` —— `window.comic` 的类型化引用。
  - `comicUrl(path: string): string` —— `comic://f/${encodeURIComponent(path)}`。
  - `useLibrary(): { snapshot: LibrarySnapshot | null }` —— 初次拉取 + 订阅 `library:changed`。

- [ ] **Step 1: 完整替换 preload**

```ts
// src/preload/index.ts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

const api: ComicApi = {
  getLibrary: () => ipcRenderer.invoke('library:get'),
  addWatchedFolder: () => ipcRenderer.invoke('library:addWatchedFolder'),
  removeWatchedFolder: path => ipcRenderer.invoke('library:removeWatchedFolder', path),
  refreshAll: () => ipcRenderer.invoke('library:refresh'),
  openComic: folderPath => ipcRenderer.invoke('comic:open', folderPath),
  saveProgress: (folderPath, pageIndex, progress, isFinished) =>
    ipcRenderer.invoke('progress:save', folderPath, pageIndex, progress, isFinished),
  onLibraryChanged: listener => {
    const handler = (_e: IpcRendererEvent, snapshot: LibrarySnapshot) => listener(snapshot)
    ipcRenderer.on('library:changed', handler)
    return () => {
      ipcRenderer.removeListener('library:changed', handler)
    }
  }
}

contextBridge.exposeInMainWorld('comic', api)
```

- [ ] **Step 2: 写渲染层数据层**

```ts
// src/renderer/src/api.ts
import { useEffect, useState } from 'react'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

declare global {
  interface Window {
    comic: ComicApi
  }
}

export const api: ComicApi = window.comic

export function comicUrl(path: string): string {
  return `comic://f/${encodeURIComponent(path)}`
}

export function useLibrary(): { snapshot: LibrarySnapshot | null } {
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null)
  useEffect(() => {
    let mounted = true
    void api.getLibrary().then(s => {
      if (mounted) setSnapshot(s)
    })
    const off = api.onLibraryChanged(s => setSnapshot(s))
    return () => {
      mounted = false
      off()
    }
  }, [])
  return { snapshot }
}
```

- [ ] **Step 3: 替换 App 骨架(路由 + 设置入口占位)**

```tsx
// src/renderer/src/App.tsx
import { useState } from 'react'
import { useLibrary, api } from './api'
import type { OpenComicResult } from '@shared/types'
import { LibraryView } from './components/LibraryView'
import { ReaderView } from './components/ReaderView'
import { SettingsView } from './components/SettingsView'

type Route = { view: 'library' } | { view: 'reader'; detail: OpenComicResult }

export function App() {
  const { snapshot } = useLibrary()
  const [route, setRoute] = useState<Route>({ view: 'library' })
  const [settingsOpen, setSettingsOpen] = useState(false)

  if (route.view === 'reader') {
    return <ReaderView detail={route.detail} onExit={() => setRoute({ view: 'library' })} />
  }

  return (
    <div className="app">
      <LibraryView
        comics={snapshot?.comics ?? []}
        onSettings={() => setSettingsOpen(true)}
        onOpen={async folderPath => {
          const detail = await api.openComic(folderPath)
          if (detail) setRoute({ view: 'reader', detail })
        }}
      />
      {settingsOpen && (
        <SettingsView snapshot={snapshot} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  )
}
```

同时创建三个占位组件(后续任务替换):

```tsx
// src/renderer/src/components/LibraryView.tsx
export function LibraryView(_props: {
  comics: import('@shared/types').ComicRecord[]
  onSettings(): void
  onOpen(folderPath: string): void
}) {
  return <div className="library">书架(待实现)</div>
}
```

```tsx
// src/renderer/src/components/ReaderView.tsx
export function ReaderView(_props: {
  detail: import('@shared/types').OpenComicResult
  onExit(): void
}) {
  return <div className="reader">阅读器(待实现)</div>
}
```

```tsx
// src/renderer/src/components/SettingsView.tsx
export function SettingsView(_props: {
  snapshot: import('@shared/types').LibrarySnapshot | null
  onClose(): void
}) {
  return null
}
```

`styles.css` 追加:

```css
.library { height: 100%; display: flex; flex-direction: column; }
.reader { height: 100vh; background: #000; }
```

- [ ] **Step 4: 验证**

Run: `npm run typecheck && npm run build`
Expected: 均通过。

Run: `npm run dev`(可标记人工验证项)
Expected: 窗口显示"书架(待实现)";DevTools console 中 `window.comic.getLibrary()` 返回 snapshot。

- [ ] **Step 5: Commit**

```bash
git add src/preload/index.ts src/renderer/src
git commit -m "feat: preload 类型化 API 与渲染层数据层

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 设置视图(监控文件夹管理)

**Files:**
- Modify: `src/renderer/src/components/SettingsView.tsx`(完整替换)
- Modify: `src/renderer/src/styles.css`(追加)

**Interfaces:**
- Consumes: `api`(Task 8)、`LibrarySnapshot`(types)、`useLibrary` 的 snapshot prop(App 传入,刷新靠 `library:changed` 推送自动到达)。
- Produces: 模态面板;添加/移除监控文件夹;每个根显示其下漫画数。

- [ ] **Step 1: 实现组件**

```tsx
// src/renderer/src/components/SettingsView.tsx
import { useMemo } from 'react'
import type { LibrarySnapshot } from '@shared/types'
import { api } from '../api'

export function SettingsView(props: {
  snapshot: LibrarySnapshot | null
  onClose(): void
}) {
  const { snapshot, onClose } = props

  const counts = useMemo(() => {
    const map = new Map<string, number>()
    const folders = snapshot?.watchedFolders ?? []
    for (const folder of folders) map.set(folder, 0)
    for (const comic of snapshot?.comics ?? []) {
      for (const folder of folders) {
        if (comic.folderPath === folder || comic.folderPath.startsWith(folder.endsWith('/') ? folder : folder + '/')) {
          map.set(folder, (map.get(folder) ?? 0) + 1)
          break
        }
      }
    }
    return map
  }, [snapshot])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>监控文件夹</h2>
        <p className="modal-hint">每个监控文件夹下的子文件夹(直接含图片)会被识别为一部漫画。</p>
        <ul className="folder-list">
          {(snapshot?.watchedFolders ?? []).map(folder => (
            <li key={folder}>
              <span className="folder-path" title={folder}>{folder}</span>
              <span className="folder-count">{counts.get(folder) ?? 0} 部</span>
              <button className="btn-danger" onClick={() => void api.removeWatchedFolder(folder)}>
                移除
              </button>
            </li>
          ))}
          {(snapshot?.watchedFolders.length ?? 0) === 0 && (
            <li className="folder-empty">还没有监控文件夹</li>
          )}
        </ul>
        <div className="modal-actions">
          <button className="btn-primary" onClick={() => void api.addWatchedFolder()}>
            添加文件夹…
          </button>
          <button onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 2: styles.css 追加**

```css
.modal-backdrop {
  position: fixed; inset: 0; background: rgba(0,0,0,.55);
  display: flex; align-items: center; justify-content: center; z-index: 100;
}
.modal {
  width: 560px; max-width: 90vw; background: var(--panel);
  border-radius: 12px; padding: 20px 24px; box-shadow: 0 12px 40px rgba(0,0,0,.5);
}
.modal h2 { margin: 0 0 4px; font-size: 17px; }
.modal-hint { margin: 0 0 14px; color: var(--muted); font-size: 12px; }
.folder-list { list-style: none; margin: 0 0 16px; padding: 0; max-height: 320px; overflow: auto; }
.folder-list li {
  display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border-radius: 8px; background: rgba(255,255,255,.04); margin-bottom: 6px;
}
.folder-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.folder-count { color: var(--muted); font-size: 12px; }
.folder-empty { color: var(--muted); justify-content: center; }
.modal-actions { display: flex; gap: 10px; justify-content: flex-end; }
button {
  background: rgba(255,255,255,.08); color: var(--text); border: none;
  border-radius: 7px; padding: 6px 14px; font-size: 13px; cursor: pointer;
}
button:hover { background: rgba(255,255,255,.14); }
.btn-primary { background: var(--accent); color: #fff; }
.btn-primary:hover { background: #7d9aff; }
.btn-danger { color: #ff7a7a; }
```

- [ ] **Step 3: 验证**

Run: `npm run typecheck && npm run build`
Expected: 通过。

Run: `ITSUKA_FIXTURE_ROOT=/tmp/itsuka-fixture npm run dev`(人工验证项;fixture 可先手工建几个含 webp 的子文件夹)
Expected: 设置面板可打开;添加文件夹弹出系统目录选择框;添加后列表出现并显示漫画数;移除生效。

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/SettingsView.tsx src/renderer/src/styles.css
git commit -m "feat: 监控文件夹设置面板

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: 书架 LibraryView + ComicCard

**Files:**
- Modify: `src/renderer/src/components/LibraryView.tsx`(完整替换)
- Create: `src/renderer/src/components/ComicCard.tsx`
- Modify: `src/renderer/src/styles.css`(追加)

**Interfaces:**
- Consumes: `ComicApi`(props 传入 comics)、`naturalCompare`(shared)、`comicUrl`(api.ts)。
- Produces: `LibraryView({ comics, onSettings, onOpen })` —— 工具栏(搜索/排序/刷新/设置)+ 网格;`ComicCard({ comic, onOpen })` —— 封面、标题、进度条、角标(已读完/百分比/已丢失)。
- App.tsx 调用处已在 Task 8 就位,无需改动。

- [ ] **Step 1: 实现 LibraryView**

```tsx
// src/renderer/src/components/LibraryView.tsx
import { useMemo, useState } from 'react'
import type { ComicRecord } from '@shared/types'
import { naturalCompare } from '@shared/naturalSort'
import { api } from '../api'
import { ComicCard } from './ComicCard'

type SortKey = 'lastRead' | 'addedAt' | 'title'

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'lastRead', label: '最近阅读' },
  { key: 'addedAt', label: '添加时间' },
  { key: 'title', label: '标题' }
]

export function LibraryView(props: {
  comics: ComicRecord[]
  onSettings(): void
  onOpen(folderPath: string): void
}) {
  const { comics, onSettings, onOpen } = props
  const [sort, setSort] = useState<SortKey>('lastRead')
  const [search, setSearch] = useState('')

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = comics.filter(c => !q || c.title.toLowerCase().includes(q))
    const sorted = [...list]
    if (sort === 'title') {
      sorted.sort((a, b) => naturalCompare(a.title, b.title))
    } else if (sort === 'addedAt') {
      sorted.sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    } else {
      sorted.sort(
        (a, b) =>
          (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? '') ||
          b.addedAt.localeCompare(a.addedAt)
      )
    }
    return sorted
  }, [comics, sort, search])

  return (
    <div className="library">
      <div className="toolbar">
        <input
          className="search"
          placeholder="搜索标题"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select value={sort} onChange={e => setSort(e.target.value as SortKey)}>
          {SORT_OPTIONS.map(o => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>
        <div className="toolbar-spacer" />
        <button onClick={() => void api.refreshAll()}>刷新</button>
        <button onClick={onSettings}>设置</button>
      </div>
      {visible.length === 0 ? (
        <div className="empty-state">
          {comics.length === 0 ? '还没有漫画,先在设置里添加监控文件夹' : '没有匹配的漫画'}
        </div>
      ) : (
        <div className="grid">
          {visible.map(comic => (
            <ComicCard key={comic.folderPath} comic={comic} onOpen={() => onOpen(comic.folderPath)} />
          ))}
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 2: 实现 ComicCard**

```tsx
// src/renderer/src/components/ComicCard.tsx
import type { ComicRecord } from '@shared/types'
import { comicUrl } from '../api'

export function ComicCard(props: { comic: ComicRecord; onOpen(): void }) {
  const { comic, onOpen } = props
  const percent = Math.round(comic.progress * 100)
  return (
    <div className="card" onClick={onOpen} title={comic.title}>
      <div className={`cover${comic.isMissing ? ' cover-missing' : ''}`}>
        {comic.coverPath && !comic.isMissing && (
          <img src={comicUrl(comic.coverPath)} loading="lazy" alt={comic.title} />
        )}
        {comic.isMissing && <div className="badge badge-missing">已丢失</div>}
        {!comic.isMissing && comic.isFinished && <div className="badge badge-done">已读完</div>}
        {!comic.isMissing && !comic.isFinished && comic.progress > 0 && (
          <div className="badge badge-progress">{percent}%</div>
        )}
        <div className="cover-bar">
          <div className="cover-bar-fill" style={{ width: `${comic.progress * 100}%` }} />
        </div>
      </div>
      <div className="card-title">{comic.title}</div>
    </div>
  )
}
```

- [ ] **Step 3: styles.css 追加**

```css
.toolbar { display: flex; gap: 10px; padding: 14px 20px; align-items: center; }
.toolbar-spacer { flex: 1; }
.search {
  width: 220px; background: rgba(255,255,255,.06); border: none; border-radius: 7px;
  padding: 7px 12px; color: var(--text); font-size: 13px; outline: none;
}
.search:focus { background: rgba(255,255,255,.1); }
select { background: rgba(255,255,255,.06); color: var(--text); border: none; border-radius: 7px; padding: 7px 10px; }
.empty-state { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--muted); }
.grid {
  flex: 1; overflow-y: auto; padding: 4px 20px 28px;
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 18px;
  align-content: start;
}
.card { cursor: pointer; }
.cover {
  position: relative; aspect-ratio: 3 / 4; border-radius: 10px; overflow: hidden;
  background: var(--panel); display: flex; align-items: center; justify-content: center;
}
.cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cover-missing img { filter: grayscale(1) brightness(.45); }
.cover-missing { border: 1px dashed rgba(255,255,255,.2); }
.badge {
  position: absolute; top: 8px; right: 8px; font-size: 11px; padding: 2px 8px;
  border-radius: 999px; background: rgba(0,0,0,.65); color: #fff;
}
.badge-done { background: #2e9e5b; }
.badge-missing { background: #b3462e; }
.cover-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgba(255,255,255,.15); }
.cover-bar-fill { height: 100%; background: var(--accent); }
.card-title {
  margin-top: 8px; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
```

- [ ] **Step 4: 验证**

Run: `npm run typecheck && npm run build`
Expected: 通过。

Run: `ITSUKA_FIXTURE_ROOT=<手工创建的 fixture 目录> npm run dev`(人工验证项;fixture:两个子文件夹各放 2-3 张 webp,其中一部读过几页)
Expected: 书架显示封面网格;进度角标与底部进度条正确;排序/搜索即时生效;刷新按钮可用;把某文件夹改名后点刷新出现"已丢失"置灰。

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/LibraryView.tsx src/renderer/src/components/ComicCard.tsx src/renderer/src/styles.css
git commit -m "feat: 书架网格与封面卡片

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: 阅读器渲染(虚拟列表 + 尺寸探测 + 进度恢复)

**Files:**
- Modify: `src/renderer/src/components/ReaderView.tsx`(完整替换)

**Interfaces:**
- Consumes: `comicUrl`/`api`(Task 8)、`FALLBACK_PAGE_ASPECT`/`pageProgress`/`isAtBottom`(shared readerMath)、`OpenComicResult`(types)。
- Produces: `ReaderView({ detail, onExit })` —— 本任务完成:虚拟列表渲染、尺寸探测(`new Image()` 读 naturalWidth/Height,目标页优先,其余每批 8 张)、打开时恢复到 `lastPageIndex`、`onRangeChanged` 维护当前页、`<img onError>` 占位。进度保存/键盘/chrome 在 Task 12。
- 实现说明:`aspectRatio` CSS 预留高度防止探测后跳动;探测在后台分批进行避免瞬时几十个请求。

- [ ] **Step 1: 实现 ReaderView(基础渲染)**

```tsx
// src/renderer/src/components/ReaderView.tsx
import { useEffect, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { FALLBACK_PAGE_ASPECT } from '@shared/readerMath'
import type { OpenComicResult } from '@shared/types'
import { api, comicUrl } from '../api'

export function ReaderView(props: { detail: OpenComicResult; onExit(): void }) {
  const { detail, onExit } = props
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [aspects, setAspects] = useState<(number | null)[]>(
    () => detail.imagePaths.map(() => null)
  )
  const [pageIndex, setPageIndex] = useState(0)

  // 尺寸探测:恢复页优先,其余每批 8 张
  useEffect(() => {
    if (detail.imagePaths.length === 0) return
    let cancelled = false
    let restored = false
    const target = Math.min(Math.max(detail.lastPageIndex, 0), detail.imagePaths.length - 1)

    const probe = (index: number) =>
      new Promise<void>(resolve => {
        const img = new Image()
        img.onload = () => {
          if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
            setAspects(prev => {
              const next = [...prev]
              next[index] = img.naturalWidth / img.naturalHeight
              return next
            })
          }
          resolve()
        }
        img.onerror = () => resolve()
        img.src = comicUrl(detail.imagePaths[index])
      })

    void (async () => {
      await probe(target)
      if (cancelled || restored) return
      restored = true
      virtuosoRef.current?.scrollToIndex({ index: target, align: 'start' })
      const rest = detail.imagePaths.map((_, i) => i).filter(i => i !== target)
      for (let k = 0; k < rest.length; k += 8) {
        if (cancelled) return
        await Promise.all(rest.slice(k, k + 8).map(probe))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [detail])

  if (detail.imagePaths.length === 0) {
    void onExit()
    return null
  }

  return (
    <div className="reader">
      <Virtuoso
        ref={virtuosoRef}
        data={detail.imagePaths}
        style={{ height: '100%' }}
        itemContent={(index, path) => (
          <div
            className="page"
            style={{ aspectRatio: String(aspects[index] ?? FALLBACK_PAGE_ASPECT) }}
          >
            <img
              src={comicUrl(path)}
              loading="lazy"
              alt={`第 ${index + 1} 页`}
              draggable={false}
              onError={e => {
                const el = e.currentTarget
                el.style.display = 'none'
                el.parentElement?.classList.add('page-error')
              }}
            />
          </div>
        )}
        onRangeChanged={range => setPageIndex(range.startIndex)}
      />
      <div className="reader-hint">阅读器(交互待下一任务)</div>
    </div>
  )
}
```

- [ ] **Step 2: styles.css 追加**

```css
.reader { position: relative; height: 100vh; background: #000; }
.page { width: 100%; display: flex; align-items: center; justify-content: center; background: #101012; }
.page img { width: 100%; height: auto; display: block; }
.page-error {
  min-height: 220px;
  background: repeating-linear-gradient(45deg, #1a1a1e, #1a1a1e 12px, #151518 12px, #151518 24px);
}
.reader-hint {
  position: fixed; bottom: 10px; right: 14px; color: var(--muted); font-size: 11px; opacity: .6;
}
```

- [ ] **Step 3: 验证**

Run: `npm run typecheck && npm run build`
Expected: 通过。

Run: `ITSUKA_FIXTURE_ROOT=<fixture> npm run dev`(人工验证项)
Expected: 点开一部漫画进入阅读器;图片按宽度铺满、顺序正确、可流畅滚动;长条图整页显示;刷新页面后重进阅读器定位到上次页附近;损毁图片显示条纹占位块;返回书架按钮暂缺(下任务加 Esc)。

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/ReaderView.tsx src/renderer/src/styles.css
git commit -m "feat: 连续滚动阅读器渲染与进度恢复

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12: 阅读器交互(进度保存 / 键盘 / chrome / 读完判定)

**Files:**
- Modify: `src/renderer/src/components/ReaderView.tsx`(在 Task 11 基础上扩展)

**Interfaces:**
- Consumes: 同 Task 11,另用 `pageProgress`/`isAtBottom`、`ComicApi.saveProgress`。
- Produces(最终形态):
  - 滚动 → `onScroll` 计算 progress(节流 200ms 更新显示)→ 当前页变化时防抖 1s 保存。
  - 退出(Esc / 组件卸载)立即保存最新页与进度。
  - 读完判定:当前页为最后一页且 progress ≥ 0.99 → `isFinished: true`。
  - 键盘:↓/→/PageDown/空格 下滚 0.9 屏(smooth);↑/←/PageUp 上滚;Home/End 首尾;Esc 退出。
  - chrome:顶部条(标题 + 百分比)与底部页码,点击画面切换显隐(200ms 过渡动画)。

- [ ] **Step 1: 扩展 ReaderView**

在 Task 11 文件基础上:

新增 refs 与 state(组件顶部):

```tsx
const [chromeVisible, setChromeVisible] = useState(true)
const [progress, setProgress] = useState(0)
const pageIndexRef = useRef(0)
const progressRef = useRef(0)
const lastPaintRef = useRef(0)
const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
```

`onRangeChanged` 同步 ref 并调度保存:

```tsx
onRangeChanged={range => {
  setPageIndex(range.startIndex)
  pageIndexRef.current = range.startIndex
  scheduleSave()
}}
```

新增函数(组件内):

```tsx
function scheduleSave(): void {
  if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
  saveTimerRef.current = setTimeout(flushSave, 1000)
}

function flushSave(): void {
  if (saveTimerRef.current) {
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
  }
  const index = pageIndexRef.current
  const finished = index >= detail.imagePaths.length - 1 && progressRef.current >= 0.99
  void api.saveProgress(detail.folderPath, index, progressRef.current, finished)
}

function handleScroll(e: React.UIEvent<HTMLElement>): void {
  const el = e.currentTarget
  const p = pageProgress(el.scrollTop, el.scrollHeight, el.clientHeight)
  progressRef.current = p
  const now = Date.now()
  if (now - lastPaintRef.current > 200) {
    lastPaintRef.current = now
    setProgress(p)
  }
}
```

键盘(新增 useEffect):

```tsx
useEffect(() => {
  const onKey = (e: KeyboardEvent): void => {
    const screen = window.innerHeight * 0.9
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowRight':
      case 'PageDown':
      case ' ':
        e.preventDefault()
        virtuosoRef.current?.scrollBy({ top: screen, behavior: 'smooth' })
        break
      case 'ArrowUp':
      case 'ArrowLeft':
      case 'PageUp':
        e.preventDefault()
        virtuosoRef.current?.scrollBy({ top: -screen, behavior: 'smooth' })
        break
      case 'Home':
        virtuosoRef.current?.scrollToIndex({ index: 0, align: 'start' })
        break
      case 'End':
        virtuosoRef.current?.scrollToIndex({ index: detail.imagePaths.length - 1, align: 'end' })
        break
      case 'Escape':
        flushSave()
        onExit()
        break
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}, [detail, onExit])
```

卸载兜底保存(新增 useEffect):

```tsx
useEffect(() => {
  return () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    const index = pageIndexRef.current
    const finished = index >= detail.imagePaths.length - 1 && progressRef.current >= 0.99
    void api.saveProgress(detail.folderPath, index, progressRef.current, finished)
  }
}, [detail])
```

Virtuoso 增加两个 prop:

```tsx
onScroll={handleScroll}
```

JSX 尾部替换 `reader-hint` 为 chrome:

```tsx
<button
  className="reader-hit"
  aria-label="切换界面元素"
  onClick={() => setChromeVisible(v => !v)}
/>
{chromeVisible && (
  <>
    <div className="reader-top">
      <span className="reader-title">{detail.title}</span>
      <span className="reader-progress">{Math.round(progress * 100)}%</span>
    </div>
    <div className="reader-bottom">
      第 {pageIndex + 1} / {detail.imagePaths.length} 页
    </div>
  </>
)}
```

- [ ] **Step 2: styles.css 追加**

```css
.reader-hit { position: absolute; inset: 0; background: transparent; border: none; cursor: default; padding: 0; }
.reader-hit:hover { background: transparent; }
.reader-top, .reader-bottom {
  position: absolute; left: 0; right: 0; z-index: 10; display: flex; align-items: center;
  justify-content: space-between; padding: 10px 18px; pointer-events: none;
  background: linear-gradient(rgba(0,0,0,.65), transparent);
  animation: chrome-in .2s ease;
}
.reader-bottom { bottom: 0; top: auto; justify-content: center; background: linear-gradient(transparent, rgba(0,0,0,.65)); font-size: 12px; color: var(--muted); }
.reader-title { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reader-progress { font-size: 12px; color: var(--muted); margin-left: 12px; }
@keyframes chrome-in { from { opacity: 0 } to { opacity: 1 } }
```

- [ ] **Step 3: 验证**

Run: `npm run typecheck && npm run build && npm run test`
Expected: 全部通过。

Run: `ITSUKA_FIXTURE_ROOT=<fixture> npm run dev`(人工验证项)
Expected:
1. 滚动到中部退出(Esc)→ 回书架,卡片显示新百分比;重进恢复到退出页。
2. 键盘翻滚/首尾跳转正常,空格不触发页面滚动副作用。
3. 点击画面 chrome 消隐;顶部百分比随滚动更新。
4. 读到最后一页 → 返回书架该卡片显示"已读完"。

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/ReaderView.tsx src/renderer/src/styles.css
git commit -m "feat: 阅读器进度保存、键盘导航与 chrome

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 13: 打包、README 与端到端验收

**Files:**
- Create: `electron-builder.yml`
- Create: `README.md`

**Interfaces:** 无代码接口;产出可分发的 `ItsukaComic.app` 与验收文档。

- [ ] **Step 1: 写打包配置**

```yaml
# electron-builder.yml
appId: com.itsuka.comic
productName: ItsukaComic
directories:
  output: dist
  buildResources: build
files:
  - out/**
  - package.json
mac:
  category: public.app-category.books
  target:
    - target: dir
      arch: [arm64]
  identity: null
npmRebuild: false
```

- [ ] **Step 2: 写 README**

```markdown
# ItsukaComic

macOS 桌面漫画阅读器(Electron + React)。监控文件夹自动扫描,连续滚动阅读,进度自动记忆。

## 功能(一期)

- 监控文件夹自动扫描:子文件夹直接含图片(webp/jpg/jpeg/png/gif)即识别为一部漫画
- 书架:封面网格、阅读进度、按最近阅读/添加时间/标题排序、标题搜索
- 阅读器:连续滚动(条漫式)、尺寸探测防跳动、键盘导航(↑↓←→/PageUp/Down/空格/Home/End/Esc)
- 进度记忆:防抖保存,退出即存,重进恢复;读完自动标记
- 文件夹变更实时增量重扫(chokidar);文件夹移走显示"已丢失",恢复自动找回

## 开发

需 Node ≥ 20。

​```bash
npm install
npm run dev        # 开发模式
npm test           # Vitest 单元测试
npm run typecheck  # TypeScript 类型检查
npm run dist       # 产出 dist/mac-arm64/ItsukaComic.app
​```

### 开发辅助

环境变量 `ITSUKA_FIXTURE_ROOT=/path/to/dir`:启动时自动把该目录加入监控(用于快速联调)。

数据文件:`~/Library/Application Support/ItsukaComic/library.json`。

## 后续规划

翻页模式(右开本/双页)、压缩包/PDF/EPUB 格式、章节子文件夹、超高图切片渲染、SQLite 持久化。
```

(注意:README 中代码围栏使用真实的三个反引号。)

- [ ] **Step 3: 构建分发产物**

Run: `npm run dist`
Expected: `dist/mac-arm64/ItsukaComic.app` 生成。

Run: `open dist/mac-arm64/ItsukaComic.app`(人工验证项)
Expected: 双击可用;书架/阅读/设置全流程可用。

- [ ] **Step 4: 端到端人工验收清单(逐项核对)**

1. 首次启动空库,提示添加监控文件夹
2. 添加含 webp 子文件夹的目录 → 书架渐进出现漫画
3. 打开漫画连续滚动,长条图正常
4. 中途退出 → 进度正确恢复
5. 读到末页 → "已读完"标记
6. 文件夹改名/删除 → 刷新后"已丢失"置灰,进度保留;恢复原名 → 自动找回
7. 监控文件夹内新增/删除图片 → 无需手动刷新自动更新(或点刷新后更新)
8. 损坏图片显示占位,不白屏
9. `npm run test` 与 `npm run typecheck` 全绿

- [ ] **Step 5: Commit**

```bash
git add electron-builder.yml README.md
git commit -m "docs: 打包配置与 README

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 计划外注意(执行者须知)

- 遇到 electron-vite/electron-builder 版本 API 与本计划代码不兼容时,以官方模板结构为准调整配置文件,并在该任务的 commit message 中注明偏差。
- Vitest 对 chokidar 集成用例在 CI/无 FS 通知环境下可能不稳定:该用例失败时先本地重跑一次,仍失败则在测试名前加 `// FIXME` 注明并跳过,不得静默删除断言。
- 任何"人工验证项"若当前环境无法执行 GUI,记录到最终报告的"待人工验证"清单,不要当作已通过。
