# ItsukaComic — 临时压缩包查看设计

- 日期: 2026-11-29
- 状态: 已确认（2026-11-29）
- 范围: CBZ/ZIP 临时会话、最近临时打开、页面读取、临时文件与安全边界
- 前置: 现有图片阅读器、`comic://` 协议、`pageSource`、SQLite v5 书架

## 1. 目标

让用户在不把压缩包导入书架的前提下，临时打开并阅读 CBZ/ZIP：

1. 拖入窗口、菜单打开或从「最近临时打开」重开。
2. 复用现有图片阅读器：连续滚动、单页、双页、缩放、跳页、超高图切片、阅读模式记忆。
3. 压缩包不生成系列/卷/章节记录，不进入书架快照、搜索、筛选、统计和续读。
4. 记录最近临时打开的文件和最后页码，方便下次继续；这份记录单独存储，可单独清空。
5. 对损坏、加密、路径穿越、zip bomb 等异常有明确边界，不静默失败。

## 2. 用户已确认的决定

- CBZ/ZIP **只做临时查看**，不放进书架、系列、卷或任何正式章节结构。
- 提供「最近临时打开」，跨应用重启保留；它不是书架数据。
- 不因为压缩包改变现有 `library.sqlite` 结构，不新增 `ComicKind` 值到正式库。
- 不做 CBZ 导入、转换、批量解压或「把压缩包变成一卷」。
- 不做 CBR/RAR/7z/TAR 直读，不做加密/密码压缩包。
- 不做压缩包封面缩略图、书签、元数据、搜索、统计（本期）。
- 复用现有图片阅读器和超高图切片，不另造阅读体验。

## 3. 非目标

- CBR、RAR、7z、TAR、ISO 等格式。
- 加密 ZIP、密码输入、AES ZIP。
- 嵌套压缩包（zip 里再套 zip）。
- 把压缩包内容写入书架数据库或触发书架扫描。
- 压缩包内 `ComicInfo.xml` 等元数据解析。
- 文件关联/双击 `.cbz` 直接启动（后续可加）。
- 压缩包内 PDF/EPUB 的文档阅读（没有图片就报错）。
- 压缩包封面缩略图、批量管理、导入导出。
- OCR、DRM 解密。

## 4. 概念与类型

### 4.1 正式卷 vs 临时会话

- 正式卷：`ComicKind = 'images' | 'pdf' | 'epub'`，来自 `scannerService`，写 `library.sqlite`。
- 临时会话：只存在于主进程内存和 `recent-archives.json`，有随机 `sessionId`，不写 `comics`/`comic_pages`/`bookmarks`。

```ts
// shared/types.ts
export type ReaderKind = ComicKind | 'archive'

export interface OpenComicResult {
  // 现有字段不变
  kind: ReaderKind
  // 仅临时会话出现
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
  missing: boolean // 读取列表时按磁盘状态计算，不落盘
}
```

`ComicSummary.kind` 保持 `ComicKind`，不扩大正式数据模型。

### 4.2 页面引用

新增第三种文档引用：

```ts
// pageRef.ts
export type DocRefKind = 'pdf' | 'epub' | 'archive'

interface ArchivePageRef {
  kind: 'archive'
  sessionId: string
  page: number
}

// archive:<sessionId>#<pageIndex>
export function archivePageRef(sessionId: string, page: number): string
```

- `isDocRef()` 加入 `archive:`，因此 `comicUrl()` 走 `comic://d/...`。
- `parseAssetRef()` 解析出 `{ kind: 'archive', sessionId, page }`。
- 引用里不出现压缩包路径和条目名，避免把文件系统路径暴露给渲染层；也避免条目名里的 `#`、`?`、`/` 造成解析歧义。
- `sessionId` 使用 `crypto.randomUUID()`，只对当前活跃会话有效。

### 4.3 临时会话描述

```ts
interface ArchiveSession {
  id: string
  archivePath: string
  displayName: string
  entries: ArchiveImageEntry[] // 已过滤、自然排序
  pageCount: number
  tempDir: string
  zip: ZipFile // yauzl，autoClose: false
  size: number
  mtimeMs: number
  pages: Map<number, Promise<string>> // 页码 -> 已落盘的临时文件
  lastPageIndex: number
}
```

`ArchiveImageEntry` 至少包含 `entry: yauzl.Entry`、`index`、`ext`。条目不进入渲染层。

同一时间最多一个活跃临时会话；阅读器退出前，新的打开请求不会创建第二个会话。

## 5. 存储

### 5.1 最近临时打开

文件：`app.getPath('userData')/recent-archives.json`

```json
{
  "version": 1,
  "entries": [
    {
      "path": "/Users/me/Comics/foo.cbz",
      "displayName": "foo.cbz",
      "pageCount": 128,
      "lastPageIndex": 41,
      "lastOpenedAt": "2026-11-29T10:30:00.000Z",
      "size": 104857600,
      "mtimeMs": 1764412200000
    }
  ]
}
```

规则：

- 最多 20 条，按 `lastOpenedAt` 从新到旧；超出淘汰最旧。
- 同一路径只保留一条；再次打开时更新并置顶。
- `lastOpenedAt` 只在打开时更新；阅读中只更新 `lastPageIndex`，避免列表在阅读时反复重排。
- 文件大小或 `mtimeMs` 变化时，视为新内容，下次打开页码归零。
- 读取时逐条 `stat`，计算 `missing`；不自动删除，交给用户移除。
- JSON 损坏时改名为 `recent-archives.json.corrupt-<timestamp>`，从空列表开始，不阻塞启动。
- 写入用「临时文件 + rename」原子替换；进度更新在内存中合并，约 2 秒防抖落盘，关闭会话/退出应用时强制 flush。
- 清空只写空列表并删除临时页目录，不碰 `library.sqlite`。

### 5.2 临时页面

- 每个会话一个目录：`os.tmpdir()/itsuka-archive/<sessionId>/`。
- 页面文件按索引命名：`page-<index>.<ext>`，**绝不使用压缩包条目名拼路径**。
- 只落盘被访问过的页面；不做整包解压。
- 会话关闭、应用退出时递归删除目录；崩溃遗留交给系统临时目录清理。
- 本期不做持久页面缓存；需要重复读取的页面由 `pages` Map 复用同一个 Promise/文件。
- 每个会话限制临时页总大小（本期定为 2 GB，硬上限，不做 LRU 淘汰）；超过后新页面返回加载失败，提示「临时页缓存已满，退出后重新打开可继续」。
- 达到上限后的恢复动作：退出阅读器（`Esc`/返回）→ 会话关闭并删除临时页 → 从最近临时打开重开；最近记录保留页码，重新打开会从该页继续。阅读器内不提供清缓存按钮。

## 6. 打开流程

### 6.1 入口

1. 书架侧栏「临时」按钮 → 最近临时打开弹框 → 「打开压缩包…」。
2. 直接把 `.cbz`/`.zip` 拖进窗口。
3. 菜单「文件 → 打开压缩包…」（`Cmd+O`，可选但建议）。
4. 最近列表点击某条记录。

### 6.2 校验与打开

主进程统一处理，渲染层传入的路径不可信：

1. 路径必须是绝对路径、存在、是普通文件。
2. 扩展名小写后必须是 `.cbz` 或 `.zip`；其他扩展名返回 `unsupported`。
3. 用 `yauzl.open(path, { lazyEntries: true, autoClose: false })` 打开。
4. 先检查 `mimetype` 条目：如果是 `application/epub+zip`，返回 `epub`，提示这是 EPUB，不走临时压缩包查看。
5. 用 `eachEntry()` 收集条目；目录条目跳过。
6. 过滤：
   - 任一路径段以 `.` 开头，或等于 `__MACOSX`，跳过。
   - `Thumbs.db`、`desktop.ini`、`.DS_Store` 跳过。
   - 扩展名不在 `.webp/.jpg/.jpeg/.png/.gif` 的跳过。
7. 对图片条目做自然排序，排序键是**规范化后的完整相对路径**（统一为 `/` 分隔，复用 `naturalCompare`），不是 basename。这样 `Chapter 2/...` 的全部页面排在 `Chapter 10/...` 之前，多目录压缩包不会交错。
8. 如果图片条目为 0，返回 `no-images`。
9. 如果任一惊图片条目 `isEncrypted()`，返回 `encrypted`；不做部分可读。
10. 建立会话、临时目录，写入最近列表，返回 `OpenComicResult`。

### 6.3 返回给渲染层

```ts
{
  folderPath: archivePath,
  seriesPath: '',
  title: displayNameWithoutExt,
  seriesTitle: '临时查看',
  volumeTitle: displayName,
  author: '',
  kind: 'archive',
  epubMode: null,
  reader: 'pages',
  imagePaths: [archivePageRef(sessionId, 0), ...],
  pageCount,
  lastPageIndex,
  progress: pageCount > 0 ? lastPageIndex / pageCount : 0,
  isFinished: false,
  locator: null,
  bookmarks: [],
  nextVolume: null,
  temporary: true,
  sessionId,
  archivePath
}
```

- `lastPageIndex`：如果最近列表里有同路径且 `size`/`mtimeMs` 一致，用记录的页码；否则 0。
- `folderPath` 用压缩包路径，仅供阅读器 localStorage 偏好键使用；不写库。
- `imagePaths.length` 必须等于 `pageCount`，阅读器用前者算总页数。
- 不调用 `broadcastLibraryChanged`。

## 7. ZIP 读取与限制

### 7.1 读取方式

- 用 `yauzl` 的 `eachEntry()` 建立条目索引；`autoClose: false` 保持 zip 打开。
- 页面按需调用 `openReadStream(entry)`，流式写入临时文件；不把整包或整页读进内存。
- 每个会话限制并发解压数（建议 2），其余请求排队；同一页并发请求共用同一个 Promise。
- 条目压缩方式不是 store/deflate 且无法解码时，返回该页加载失败；不尝试第三方解压器。
- ZIP64 由 `yauzl` 处理。

### 7.2 限制

| 限制 | 建议值 | 超限行为 |
|---|---|---|
| 条目总数 | 20,000 | `too-many-entries` |
| 图片条目数 | 10,000 | `too-many-entries` |
| 单页解压后大小 | 64 MB | 该页失败；不写超限文件 |
| 单会话临时页总量 | 2 GB | 新页面失败，提示清理/关闭 |
| 单边像素 | 16,383 | 沿用现有阅读器上限；超出时该页按现有图片逻辑处理/失败 |
| 图片解码像素 | 268,402,689 | 解码失败，返回空 |

- 写入临时文件时边写边计数，不能只信 `entry.uncompressedSize`。
- `yauzl` 的 `validateEntrySizes` 保持开启。
- 加密条目、损坏 zip、无法解码的压缩方式都归入明确错误，不静默返回空书架。

### 7.3 安全

- 临时文件名由页码和受控扩展名组成，不使用条目路径，天然避免 zip slip；条目名里的 `.`/`..`/隐藏段在过滤阶段直接忽略。含 `..` 条目的 zip 也可能被 yauzl 在打开/遍历时整体判为损坏而拒绝，安全优先于部分可读。
- 不创建符号链接，不执行压缩包内的 HTML/JS/脚本。
- 只把图片字节交给 `sharp` 和 Chromium；不把条目名当文件路径、URL 或命令参数。
- `archive:` 页面引用必须属于活跃会话且页码在范围内；未知/已关闭会话返回 403/404。
- 渲染层不能通过 `archive:openPath` 打开非 `.cbz/.zip` 文件；主进程再次校验。
- 最近列表只存路径和显示名，不存文件内容；清空不删除磁盘文件。

## 8. 页面协议与尺寸

现有链路需要三处接入：

1. `parseAssetRef()` 识别 `archive:`。
2. `pageSource.resolveAsset()` 遇到 `archive:` 时调用 `archiveSessions.materializePage(sessionId, page)`，返回临时文件路径和尺寸。
3. `comicProtocol` 的 `access.hasPage(ref)` 同时检查 `store.hasPage(ref)` 和 `archiveSessions.hasPage(ref)`。

`page:size` IPC 也要放行临时会话：

```ts
if (!ctx.store.hasPage(pageRef) && !archiveSessions.hasPage(pageRef)) return null
return getAssetSize(pageRef)
```

`ReaderPage` 已经通过 `isDocRef()` 走 `getPageSize` + `comic://d`；只要上面三处接好，超高图切片、尺寸探测、失败回退都能复用。

## 9. 阅读器集成

`ReaderView` 增加临时模式，不复制一份阅读器：

- `detail.temporary === true` 时：
  - 顶部显示「临时查看 · <文件名>」，不显示作者/系列。
  - 隐藏「设为封面」「书签」「下一卷」按钮。
  - `B` 快捷键不生效；可以提示「临时查看不保存书签」。
  - 进度只写 `archive:saveProgress(sessionId, pageIndex)`，不调用 `saveProgress` 到书架。
  - 退出时先等待最后一次进度写入，再 `onExit()`；App 再调用 `archive:close`。
- 连续/单页/双页、缩放、跳页、超高图切片、阅读模式/方向/缩放记忆保持不变。
- 阅读模式/方向/缩放的 localStorage 键沿用现有 `readerPrefKey`，键里是压缩包路径；不写数据库。
- `detail.kind = 'archive'` 让现有尺寸探测把它当文档页，只探测初始页和邻近页，不预取 1000 页。
- `detail.bookmarks = []`、`nextVolume = null`、`isFinished = false`；书架进度条/读完状态不受影响。
- 同一时间只允许一个临时会话。阅读器打开期间，`Cmd+O`、拖拽压缩包、最近列表打开新压缩包都被忽略，并提示「请先退出当前临时阅读」；避免旧会话泄漏、临时目录残留和进度串写。
- 退出语义：
  - 返回按钮/`Esc`/关闭阅读器：等待最后一次 `archive:saveProgress` 完成，再关闭会话；这是精确恢复路径。
  - `Cmd+Q`/关闭窗口：不做阻塞式 renderer 握手；主进程使用最后收到的页码落盘，最多约 1 秒偏差；`will-quit` 只负责关闭会话和清理临时目录。
  - 组件卸载兜底保存：会话已关闭时静默忽略，避免关闭后再次写入。

## 10. 最近临时打开 UI

- 书架左侧栏新增「临时」按钮（历史/时钟图标），位置在筛选与设置之间或设置上方；始终可见，即使书架为空。
- 点击打开 `RecentArchivesDialog`：
  - 标题「最近临时打开」，副标题说明「压缩包只在这里临时查看，不会加入书架」。
  - 「打开压缩包…」按钮；空状态提示可拖入 CBZ/ZIP。
  - 列表项：文件名、路径（截断）、页数、上次页码、相对时间。
  - 丢失文件显示「已丢失」，提供单条移除；不自动删除。
  - 底部「清空最近临时打开」，二次确认；只清历史和临时页目录。
- 拖拽：
  - 窗口级 `dragover` 显示「松开以临时查看压缩包」。
  - `drop` 用 `webUtils.getPathForFile(file)` 取路径（Electron 45 不再依赖 `File.path`）。
  - 非 `.cbz/.zip` 显示明确提示，不静默忽略。
- 菜单：
  - 「文件 → 打开压缩包…」`Cmd+O`。
  - 「文件 → 最近临时打开…」打开弹框。
  - 菜单通过 `archive:command` 事件通知渲染层，不直接在 main 里操作 React 状态。

## 11. IPC / preload

新增通道：

| 通道 | 参数 | 返回 |
|---|---|---|
| `archive:openDialog` | 无 | `OpenArchiveResponse` |
| `archive:openPath` | `path: string` | `OpenArchiveResponse` |
| `archive:saveProgress` | `sessionId: string, pageIndex: number` | `void` |
| `archive:close` | `sessionId: string` | `void` |
| `archive:pageFailure` | `pageRef: string` | `ArchivePageFailure \| null` |
| `archive:recent:list` | 无 | `RecentArchive[]` |
| `archive:recent:remove` | `path: string` | `void` |
| `archive:recent:clear` | 无 | `void` |
| `archive:command`（main → renderer） | `'open' \| 'recent'` | 事件 |

```ts
type ArchiveFailureReason =
  | 'canceled'
  | 'missing'
  | 'unsupported'
  | 'not-zip'
  | 'corrupt'
  | 'encrypted'
  | 'no-images'
  | 'too-many-entries'
  | 'epub'

type ArchivePageFailure = 'session-full' | 'page-too-large' | 'unavailable'

type OpenArchiveResponse =
  | { ok: true; detail: OpenComicResult }
  | { ok: false; reason: ArchiveFailureReason }
```

preload：

- 把上述方法加入 `ComicApi`。
- 额外暴露 `getPathForFile(file: File): string`，内部用 `webUtils.getPathForFile`，只用于拖拽。
- 参数校验全部在主进程再做一遍，不能只信渲染层类型。

## 12. 错误与提示

| reason | 用户提示 |
|---|---|
| `missing` | 文件已移动或删除 |
| `unsupported` | 只支持 CBZ/ZIP；CBR/RAR/7z 请先转成 CBZ |
| `not-zip` / `corrupt` | 这个压缩包无法读取，可能已损坏 |
| `encrypted` | 加密压缩包暂不支持 |
| `no-images` | 压缩包里没有可读图片 |
| `too-many-entries` | 压缩包条目过多，暂不支持 |
| `epub` | 这是 EPUB，请作为 EPUB 卷打开 |
| `canceled` | 不提示 |

页面级失败通过 `archive:pageFailure` 返回：

| 页面失败 | 用户提示 |
|---|---|
| `session-full` | 临时页缓存已满，退出后重新打开可继续 |
| `page-too-large` | 这一页过大，无法显示 |
| `unavailable` | 这一页无法加载 |

这些都是页面级错误，不关闭当前阅读，也不弹全局错误。

## 13. 测试

### 13.1 单元 / 集成

- `pageRef`：`archive:` 构造/解析、非法 sessionId/页码、`isDocRef`、`comicUrl`。
- `archivePackage`：
  - 条目过滤：`__MACOSX`、隐藏文件、`Thumbs.db`、目录、非图片。
  - 自然排序：`1.jpg`、`2.jpg`、`10.jpg`。
  - 嵌套根目录、多个子目录。
  - EPUB mimetype 识别。
  - 条目数/图片数上限。
  - 加密条目、损坏 zip、无图片。
- `archiveSession`：
  - 打开、页码映射、按需落盘、重复请求复用、并发队列。
  - 单页/总量上限。
  - 关闭后临时目录删除、`hasPage` 失效。
  - 会话隔离：A 会话的引用不能读 B。
- `recentArchives`：
  - 新增/置顶/最多 20 条/淘汰。
  - 同路径同 stamp 恢复页码；stamp 变化归零。
  - 丢失文件标记、移除、清空。
  - 损坏 JSON 回退、原子写。
- `pageSource` / `comicProtocol` / `ipc`：
  - `archive:` 页面允许访问，未知会话 403/404。
  - `page:size` 放行临时引用。
  - `archive:openPath` 参数校验；不触发 `library:changed`。
- 书架回归：打开压缩包前后 `library:get` 返回的系列/卷/计数完全一致。

### 13.2 手工验收

- 1000 页 CBZ：拖入，首屏 < 1 秒；滚到第 500 页，用 `Esc`/返回退出，从最近列表重开回到第 500 页。
- 多目录 CBZ（`Chapter 2/`、`Chapter 10/`）：页顺序按完整相对路径自然排序，章节不交错。
- `Cmd+Q` 退出：允许最后页码有约 1 页偏差；重新打开后从主进程最后保存的页码恢复。
- 阅读器打开时再拖入/打开另一个压缩包：被忽略并提示先退出，不产生第二个会话。
- 含 `__MACOSX`、`.DS_Store`、嵌套目录、非图片文件的 CBZ：页数正确。
- 路径穿越条目（`../../evil.jpg`）：过滤阶段会忽略 `.`/`..`/隐藏段；但 yauzl 也可能把含 `..` 条目的 zip 整体判为损坏而拒绝。两种情况都不会写到临时目录外，安全优先于部分可读，其余页面索引不变。
- 加密 zip、损坏 zip、无图片 zip：提示明确。
- 文件移动/删除：最近列表显示「已丢失」，可移除。
- 文件被替换：页码归零，页数更新。
- 超高图 CBZ：切片正常。
- 最近列表超过 20 条：最旧淘汰。
- 清空最近列表：JSON 清空、临时目录删除、书架不变。
- 应用退出/强制关闭：临时目录清理；下次启动最近列表可用。
- `npm test`、`npm run typecheck`、`npm run build`、`npm run dist` 全绿；打包版重复主要路径。

## 14. 构建顺序

1. `shared/types` 增加 `ReaderKind`/临时字段；`pageRef` 增加 `archive:` 与测试。
2. `archivePackage.ts`：打开 zip、过滤、自然排序、限制、EPUB 检测。
3. `archiveSession.ts`：会话、临时目录、按需落盘、关闭清理、`hasPage`。
4. `recentArchives.ts`：JSON 读写、防抖、淘汰、丢失标记。
5. 接线 `pageSource`、`comicProtocol`、`page:size`、IPC/preload。
6. `ReaderView` 临时模式与退出保存顺序；`App` 路由/关闭会话。
7. 侧栏按钮、最近弹框、拖拽、菜单。
8. 测试、文档、打包版手工验收。

## 15. 风险与取舍

- **yauzl 随机读取**：`autoClose: false` 下可以在条目遍历结束后继续 `openReadStream`；并发限制为 2。若实测不稳定，退路是 `unzipper` 的随机访问 API，不改上层会话接口。
- **临时磁盘占用**：只落盘访问过的页，仍有 2 GB 会话上限；关闭即清理。崩溃遗留依赖系统临时目录。
- **拖拽路径**：Electron 45 用 `webUtils.getPathForFile`；需在真实打包环境验证。
- **.zip 与 EPUB 歧义**：按 `mimetype` 识别为 EPUB 并提示；不把 EPUB 当图片压缩包。
- **用户预期**：必须明确「临时查看不会加入书架」；如果以后要做导入，另立设计。
- **无缩略图**：最近列表是文本列表；后续可加，但不属于本期。
- **多目录排序**：按完整相对路径自然排序；如果未来需要 `ComicInfo.xml` 的章节顺序，另立设计。
- **关闭竞态**：Back/Esc 退出前必须等待最后一次进度写入，不能依赖 IPC 到达顺序；`Cmd+Q` 走 best-effort，最多约 1 秒偏差。
- **临时页上限**：2 GB 硬上限，不做 LRU；达到后退出重开恢复，避免 eviction 引发现页 404。
- **不公证**：本期不处理签名/公证/自动更新；沿用现有分发方式。

## 16. 留给构建者的决定

- `yauzl` 还是 `unzipper` 的最终选择（先做最小随机读取 spike）。
- 临时目录的具体命名、清理时机和并发数（建议 2）。
- 上限数值可在实测后微调（条目、图片数、单页、会话总量）；「2 GB 硬上限、不做 LRU」的策略不变。
- 最近弹框的具体布局、图标和「清空」确认方式。
- 阅读模式/方向/缩放是否按压缩包路径分别记忆，还是临时会话共用一组偏好。
- 是否为「打开压缩包」增加菜单项和 `Cmd+O`（建议加）。
- 加密 zip 测试夹具的生成方式（`yazl` 不支持加密，可用静态夹具）。
- 是否为最近列表增加缩略图（本期建议不加）。

## 17. 验收标准

- 压缩包不出现在任何书架、系列、卷接口的返回里。
- 重启应用后最近临时打开列表还在；清空后 JSON 和临时页目录都不留。
- 1000 页 CBZ 首屏 < 1 秒；不会整包解压或预取全部页。
- 路径穿越、zip bomb、加密包、损坏包测试通过。
- 退出/关闭会话后临时目录清理；未知会话引用返回 403/404。
- `library.sqlite` 不升版，书架数据在压缩包打开前后完全一致。
- 现有图片/PDF/EPUB 阅读路径无回归。

## 18. 评审后的取舍

以下四项是构建者按现有产品约束做出的决定，不需要用户再确认：

1. **同一时间一个临时会话**：阅读器打开期间忽略新的打开请求并提示先退出；退出时关闭旧会话。避免临时目录、zip handle 泄漏和进度串写。
2. **多目录页序**：按完整相对路径自然排序，章节目录保持连续；不按 basename 交错。
3. **退出精确度**：Back/Esc 精确保存；`Cmd+Q`/关窗 best-effort，最多约 1 秒偏差；不做阻塞式 quit handshake。
4. **2 GB 上限**：硬上限，不做 LRU；达到后退出重开，最近记录恢复页码。
