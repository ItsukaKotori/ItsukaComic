# ItsukaComic — Tauri 重构设计

- 日期: 2026-12-06
- 状态: 草案（待确认）
- 范围: 把现有 Electron 应用整体迁移到 Tauri v2；功能与体验全量对齐；包体积与常驻内存显著下降；现有数据无缝迁移
- 前置: v0.5.1 已发布（Electron 45 + React 18 + electron-vite）；macOS arm64
- 后续: 本设计不包含 Windows / Linux、云同步、账号体系、CBR/RAR/7z/TAR 支持

## 1. 背景与意图

现有应用是 macOS 漫画与文档阅读器：一个系列一个文件夹，图片文件夹 / 单个 PDF / 单个 EPUB 各算一卷，书库、进度、标签、书签、隐藏页都留在本机。

用户要求换 Tauri 的两个直接原因：

1. **包太大**：Electron 45 自带 Chromium，`node_modules/electron/dist` 就有 258MB，打包产物同量级；而真正的业务代码（`out/`）只有 1.9MB。
2. **内存太吃**：主进程承担了 PDF 渲染（`pdfjs-dist` + `@napi-rs/canvas`）、图片处理（`sharp`）、目录监听（`chokidar`）等重活，再叠加 Chromium 多进程，常驻内存高。

同时用户明确：

3. **README 里的功能一个不落全部搬过去**，包括临时 CBZ/ZIP、隐藏页、文字 EPUB、更新器、启动失败窗口。
4. **所有功能的体验都不能折衷**：扫描、滚动、翻页、EPUB 排版、更新流程都不能比现在差。
5. **现有数据要无缝接上**：书库根目录、进度、标签、隐藏页、最近临时记录都要带过去；存储层内部可以重新设计。

## 2. 目标

1. 用 Tauri v2 替换 Electron：Rust 后端 + 系统 WebView（WKWebView），React 渲染层保持不变。
2. 功能与 README v0.5.1 描述完全一致，验收清单见 §9。
3. 体验不倒退：冷启动、扫描、滚动、翻页、PDF/EPUB 渲染、更新下载都不慢于现状（允许 10% 测量噪声，见 §8）。
4. 包体积与内存显著下降：dmg ≤ 30MB；空闲常驻内存 ≤ 现状的 50%；阅读峰值内存 ≤ 现状的 60%。
5. 现有用户数据（SQLite v7、`recent-archives.json`、`update-state.json`、页面缓存、阅读器偏好）在新应用首次启动时自动迁移，用户无感。
6. 现有 v0.5.1 用户的更新路径不中断：Release 资产名与更新器行为保持兼容。

## 3. 非目标 / 反目标

- 不支持 Windows / Linux / Intel Mac；仍只发 `ItsukaComic-mac-arm64.dmg`。
- 不新增 CBR / RAR / 7z / TAR 支持；不绕过加密或 DRM。
- 不引入账号、云同步、遥测。
- 不做自动安装更新；仍由用户退出应用后手动替换 dmg。
- 不保留 Electron 版本并行发布；对齐验收通过后删除 Electron 代码。
- 不用「Tauri + Node sidecar」折中：sidecar 会把 Electron 的体积和内存重新背回来，直接违背本次重构的目的。
- 不为了省内存牺牲渲染质量：PDF 仍按 1600px 宽渲染并缓存，长图仍按 8192px 切片，WebP 质量仍为 88。
- 不改变现有快捷键、菜单结构、窗口尺寸与背景色。
- 不改变「只访问 GitHub 检查/下载更新」的网络行为。

## 4. 约束与现状

### 4.1 环境

- 仓库：`/Users/itsuka/CodeSpace/ItsukaComic`，分支 `main`，干净（仅 `pnpm-lock.yaml`、`pnpm-workspace.yaml` 未跟踪）。
- 工具链：Node v22.21.0、npm（`package-lock.json` 为准）、Rust 1.100.1（Homebrew）、Xcode 已安装。
- 构建：`electron-vite`（main / preload / renderer 三段）、Vitest、TypeScript 7。
- CI：GitHub Actions，`electron-builder` 产出 dmg + SHA-256；支持 Developer ID 签名与公证，未配置时回退 ad-hoc。
- 应用标识：`appId: com.itsuka.comic`，`productName: ItsukaComic`。
- 最低系统：macOS 13.3（Tailwind 4 要求 Safari 16.4；现有渲染层实际已需要这个版本），`minimumSystemVersion` 按此设置。

### 4.2 现有代码结构

```text
src/main/       Electron 主进程，约 8,000 行
src/preload/    contextBridge，暴露 window.comic
src/renderer/   React 18 + Tailwind 4 + Radix + react-virtuoso + epubjs
src/shared/     纯 TS 共享逻辑（类型、排序、页引用、阅读数学、筛选、发布说明）
tests/          50 个 Vitest 文件，覆盖主进程与共享逻辑
build/          图标与 entitlements
docs/           发布说明、superpowers 设计与计划
```

主进程关键模块与职责：

| 模块 | 职责 | 依赖 |
|---|---|---|
| `libraryStore.ts` | SQLite v7：系列、卷、页、书签、隐藏页、系列身份、卷顺序、重扫合并 | `node:sqlite` |
| `scannerService.ts` / `documentScanner.ts` | 目录扫描、卷识别、PDF/EPUB 检测、ComicInfo.xml/OPF/PDF 元数据 | `pdfjs-dist`、`epubPackage`、`volumeMetadata` |
| `watcherService.ts` | chokidar 监听，500ms 去抖，`awaitWriteFinish` 300/100，深度 12，忽略点开头 | `chokidar` |
| `pageSource.ts` / `assetCache.ts` | 页面资源解析、WebP 缓存（sha256 key、in-flight 去重） | `sharp` |
| `imageSlicer.ts` | 超高图 8192px 纵向切片，WebP q88 | `sharp` |
| `pdfDocument.ts` / `pdfRenderer.ts` / `pdfGlobals.ts` | pdf.js 按需渲染，默认宽 1600，20s 超时，缓存 | `pdfjs-dist`、`@napi-rs/canvas`、`sharp` |
| `epubPackage.ts` / `epubReader.ts` | EPUB 容器/OPF/spine 解析、纯图片/固定版式/文字识别、整页图与封面提取 | `zip`（yauzl）、`sharp`、`fast-xml-parser` |
| `archiveSession.ts` / `archivePackage.ts` | 临时 CBZ/ZIP 会话、按需解压到系统临时目录、失败原因 | `yauzl` |
| `comicProtocol.ts` / `comicRequest.ts` | `comic://f|d` 自定义协议，鉴权、切片、缓存头 | Electron `protocol` |
| `updateService.ts` / `updateState.ts` | GitHub Release 检查（24h）、下载 dmg + sha256 校验、Finder 显示、取消 | Electron `net`、`shell` |
| `startup*.ts` / `startupErrorWindow.ts` | 启动失败兜底界面、数据目录解析（`ITSUKA_DATA_DIR`、`-dev` 后缀） | Electron |
| `ipc.ts` / `archiveIpc.ts` / `updateIpc.ts` | 约 40 个 IPC 通道与 3 个事件广播 | Electron `ipcMain` |

渲染层与主进程的接触面很窄：

- 唯一入口是 `src/renderer/src/api.ts` 的 `window.comic`，类型为 `ComicApi`（`src/shared/types.ts`）。
- 图片/文档 URL 由 `src/shared/pageRef.ts` 的 `comicUrl()` 生成，形如 `comic://f/<encoded>` / `comic://d/<encoded>?tile=&w=`。
- 拖放通过 `window.comic.getPathForFile(file)` 取路径（`App.tsx` 的 `drop` 事件）。
- 阅读器偏好（模式、方向、缩放、EPUB 主题/字号/方向）与筛选/侧栏状态存在渲染层 `localStorage`。
- `comic:readEpub` 返回 EPUB 文件的 `ArrayBuffer`，`epubjs` 在渲染层 `ePub(data)` 渲染，不需要直接访问文件系统。

### 4.3 数据与存储

- 数据目录：打包版 `~/Library/Application Support/ItsukaComic`；开发版加 `-dev` 后缀；`ITSUKA_DATA_DIR` 优先。
- `library.sqlite`：`SCHEMA_VERSION = 7`，含旧版（v1 JSON 文件、v2–v6）迁移链。
- `recent-archives.json`：最近临时压缩包，最多 20 条。
- `update-state.json`：更新检查/下载状态。
- `page-cache/`：PDF/EPUB 渲染缓存（sha256 文件名）。
- 渲染层 `localStorage`：阅读器偏好、筛选、侧栏状态（Electron 的 LevelDB，位于数据目录下）。

### 4.4 功能基线（验收对照）

以 README v0.5.1 为准，逐条对照：

1. 书架：系列/卷识别（文件夹、PDF、EPUB 混合）、封面堆叠、系列进度、续读、排序（最近阅读/添加时间/标题/年份）。
2. 卷选择 coverflow：拖动/触摸板滑动、方向键、Enter、自定义卷顺序。
3. 丢失卷：显示「已丢失 / 部分缺失」、单卷重定位、整系列重新关联。
4. 同盘改名/移动自动保留标签、年份、状态、作者、进度、书签、封面、卷顺序。
5. 查找：系列名/作者/标签/卷名搜索；可折叠筛选栏；标签 AND、组内 OR；「年份未知/无标签/作者未知」；结果计数。
6. 筛选与侧栏状态持久化；超过 200 个结果只渲染视口附近卡片（5,000 系列 / 20,000 卷设计目标）。
7. 阅读：连续滚动、单页、双页（左开/右开、横图独占一屏）、单页缩放、超高图切片、页码/滑块跳页（`G`）、书签（`B`）、每卷记住模式/方向/缩放。
8. 卷首/卷末「上一卷 / 下一卷」提示卡：点击或聚焦后 Enter 才换卷；临时查看不显示。
9. 隐藏页（`H`）：双页隐藏当前跨页；最后一页不可隐藏；6 秒撤销；面板单页/全部恢复；不计入页数/进度/读完；书签与封面同步隐藏；仅图片/PDF/纯图片 EPUB。
10. 阅读进度防抖保存、退出即存、读完自动标记。
11. PDF：主进程按需渲染，不预渲染整本。
12. EPUB：纯图片 EPUB 走图片阅读器；文字 EPUB 独立视图（分页、目录 `T`、字号 80–160%、纸色/护眼/夜间）；CFI 书签、精确续读、百分比跳页；固定版式左右翻页；OPF 封面优先。
13. 加密/DRM 文档标记为无法打开。
14. 临时 CBZ/ZIP：拖入或侧栏「临时」入口；不入库；复用滚动/单页/双页/缩放/切片；最近记录单独保存；系统临时目录退出即清理。
15. 元数据：ComicInfo.xml、EPUB OPF、PDF 元数据、文件夹名年份；手动值优先；标签可切换自动/手动（每卷最多 30 个）。
16. 更新：启动 5s 后最多每 24 小时检查；提示点；应用内发布说明；下载 dmg + sha256 校验；Finder 显示；不自动安装；可关闭自动检查；手动检查。
17. 启动失败界面：显示错误与数据目录，可打开数据目录，退出码 1。
18. 快捷键：`⌘F`、`G`、`B`、`H`、`T`；`Cmd+O` 打开压缩包；View 菜单 reload/devtools/fullscreen。

## 5. 总体架构

```text
┌────────────────────────────────────────────────────────────┐
│ Tauri v2（macOS, WKWebView）                               │
│                                                            │
│  React 18 渲染层（基本原样）                                │
│  src/renderer + src/shared                                 │
│    │ invoke / event                 │ comic://f|d          │
│    ▼                                ▼                      │
│  ComicApi 适配层（api.ts）      URI scheme 协议处理器       │
│    │                                │                      │
└────┼────────────────────────────────┼──────────────────────┘
     ▼                                ▼
┌────────────────────────────────────────────────────────────┐
│ Rust 后端（src-tauri）                                      │
│  commands / state / events                                  │
│  ├─ library（rusqlite, schema v8 + 迁移）                   │
│  ├─ scanner + watcher（walkdir/rayon + notify-debouncer）   │
│  ├─ images（image + fast_image_resize + webp）              │
│  ├─ pdf（pdfium-render + libpdfium.dylib）                  │
│  ├─ epub（zip + quick-xml）                                 │
│  ├─ archives（zip + 临时目录会话）                          │
│  ├─ asset cache（sha256 + in-flight 去重）                  │
│  ├─ updater（reqwest + sha2 + opener）                      │
│  └─ startup / data dir / 错误窗口                           │
└────────────────────────────────────────────────────────────┘
```

### 5.1 分层原则

- **渲染层不改业务逻辑**：组件、样式、快捷键、阅读数学、筛选逻辑保持原样；只替换 `api.ts` 的传输实现和拖放入口。
- **ComicApi 是契约**：`src/shared/types.ts` 的 `ComicApi` 方法签名不变；`api.ts` 用 Tauri `invoke` / `listen` 实现同名方法。组件不感知 Tauri。
- **所有重活在 Rust**：扫描、图片解码/缩放/切片、PDF 渲染、EPUB 解析、ZIP、SQLite、下载校验都在 Rust 侧，渲染层只做布局与交互。
- **URL 契约不变**：`comic://f|d` 的 ref 编码、`tile` / `w` 参数语义不变；只把主机名改为 Tauri 在 macOS 上的规范形式 `comic://localhost/{f|d}/...`（见 §6.2）。
- **CPU 密集任务不阻塞 UI**：Tauri 异步命令 + `spawn_blocking`；SQLite 连接用互斥锁短临界区；PDF 用专用工作线程串行化（pdfium 非线程安全）。

### 5.2 目录布局

```text
src-tauri/
  Cargo.toml
  build.rs                 # 仅在需要时复制/签名 pdfium dylib
  tauri.conf.json
  capabilities/default.json
  icons/                   # 由 build/icon.svg/icns 生成
  resources/
    libpdfium.dylib        # bblanchon/pdfium-binaries mac-arm64
  src/
    main.rs
    lib.rs
    commands/              # 与 ComicApi 一一对应
    library/               # schema、迁移、查询、隐藏页、书签、重联
    scanner/               # 目录扫描、卷识别、文档检测、元数据
    watcher/
    images/                # 解码、缩放、切片、WebP 编码
    pdf/                   # pdfium 封装、缓存键
    epub/                  # container/OPF/spine、图片提取
    archives/              # 会话、解压、最近记录
    protocol/              # comic:// 解析、鉴权、响应
    updater/
    startup/               # 数据目录、错误窗口
    util/                  # 自然排序、时间、路径、sha256
src/renderer/              # 保持
src/shared/                # 保持
tests/                     # Vitest（shared/renderer）+ Rust 集成测试
docs/superpowers/          # 设计、计划
```

Electron 相关文件（`src/main`、`src/preload`、`electron.vite.config.ts`、`electron-builder.yml`、`tsconfig.node.json`）在验收通过后删除；过渡期保留作为行为参考与 golden 数据来源。

## 6. 关键设计决策

### 6.1 前端桥接：`ComicApi` 不变，传输层替换

- `src/renderer/src/api.ts` 改为用 `@tauri-apps/api/core` 的 `invoke` 与 `@tauri-apps/api/event` 的 `listen` 实现同一份 `ComicApi`。
- 事件通道保持三个语义：`library:changed`、`archive:command`、`update:changed`；事件名与 payload 结构不变。
- `getPathForFile` 删除；改为监听 Tauri 原生拖放事件（`getCurrentWebviewWindow().onDragDropEvent`），拿到绝对路径后调用现有 `openArchivePath` / 重联逻辑。
- `window.comic` 类型声明保留（`env.d.ts`），值在 Tauri 环境下由 `api.ts` 构造。
- 开发模式用 Vite dev server（`localhost:1420`），生产用 `tauri://localhost`；`@shared` / `@renderer` alias 保留。

### 6.2 `comic://` 协议

- 用 `Builder::register_asynchronous_uri_scheme_protocol("comic", ...)` 注册；macOS 上 WKWebView 会把请求规范成 `comic://localhost/<path>`。
- `comicUrl()` 改为生成 `comic://localhost/{f|d}/<encoded>`；`parseComicRequest` 的 Rust 版本按 host/path 解析，兼容 `f` / `d` 两个前缀。
- 鉴权与现状一致：只服务 `store.hasPage(ref)` / `store.hasCover(ref)` 命中的资源，以及活跃压缩包会话页、`page-cache` 内已生成的文件；其余 403/404。路径不做任意文件读取。
- 响应：文件字节 + 正确 `content-type`；切片与文档资产带 `cache-control: public, max-age=3600`；普通文件按扩展名返回。
- 在异步处理器中执行渲染/切片，避免阻塞主线程；同一 key 的并发请求共享 in-flight 任务（对应现有 `assetCache` 行为）。

### 6.3 PDF：pdfium 在 Rust 侧渲染

选择 pdfium 而不是把 pdf.js 搬进 WebView：

- 现有实现就是「pdf.js 渲染到 canvas → sharp 转 WebP」，pdfium 是 Chrome 的 PDF 引擎，输出质量与性能不低于 pdf.js，且不占渲染层内存、不需要 `@napi-rs/canvas`。
- pdfium 是 BSD/Apache 许可，与应用 MIT 兼容；mupdf 是 AGPL，排除。
- 使用 `pdfium-render`（MIT/Apache）动态绑定 `libpdfium.dylib`（bblanchon/pdfium-binaries 的 mac-arm64 构建），dylib 随应用打包并在启动时按绝对路径绑定；开启 `thread_safe` 特性，并用单一工作线程串行化所有 PDF 调用。
- 渲染参数对齐现状：默认宽 1600，按 `fitPageSize` 等比缩放，白色背景，输出 WebP q88；缓存键沿用 `[pdf, path, mtimeMs, size, pageIndex, width]` 的语义，但加 `tauri-v1` 命名空间，避免复用旧引擎产物。
- 20 秒渲染超时保留：调用方等待超时即返回 `null`，工作线程中的任务允许自然结束；不取消 C 调用（pdfium 不支持）。
- 页数、页面尺寸、PDF 元数据（标题/作者/年份等）与 `getPdfIssue` 的失败分类都要对齐；加密/损坏文档标记为不可打开。
- **PDF 元数据对齐**：现有实现同时读取 Info 字典与 XMP（`dc:creator`、`pdf:keywords`、`dc:subject`、`pdf:createdate` 等，Info 优先、XMP 兜底）。pdfium 的公开 API 只暴露 Info 字典，因此 Rust 侧额外用 `lopdf` 抽取文档目录里的 XMP 流并用 `quick-xml` 解析，保证仅含 XMP 的 PDF 也能拿到作者/年份/标签。Spike B 必须包含元数据对齐，不能只测渲染。
- **打开超时**：保留 `PDF_TIMEOUT_MS = 15000` 与 `pdf-timeout` 分类。pdfium 的 `FPDF_LoadDocument` 是不可中断的同步调用，因此超时后把该文件在本会话内标记为 `pdf-timeout`（不再重试），工作线程允许自然结束；极端情况下原生解析卡死会阻塞后续 PDF 渲染直到重启，这是已知限制，用 poisoned 标记把影响限制在单个文件。
- **排序兜底**：`libraryStore` 在 `naturalCompare` 打平后用 `folder_path.localeCompare(...)` 兜底，依赖系统区域设置。Rust 侧用 ICU collation（`icu_collator` + `sys-locale` 取系统 locale）对齐，避免中文路径在标题打平时顺序变化。
- **风险与退出通道**：若 pdfium 在 spike 中无法满足质量/内存/签名/元数据门槛，回退方案是把 `pdfjs-dist` 放回渲染层（OffscreenCanvas 渲染 + 现有切片逻辑），仍不引入 Node sidecar。该决定在阶段 0 结束时做，见 §10。

### 6.4 图片管线

- 解码：`image` crate，覆盖 `webp/jpg/jpeg/png/gif`（GIF 取第一帧，与现状一致）。
- 缩放：优先 `fast_image_resize`（CatmullRom），与 sharp 的 lanczos3 做视觉对比；不达标则对小尺寸输出改用 `image` 的 Lanczos3。
- 编码：`webp` crate（libwebp），质量 88，与现状一致。
- EXIF：文件夹图片不烘焙旋转（WKWebView 与 Chromium 一样默认按 EXIF 显示）；EPUB 提取沿用在 `epubReader` 中 `.rotate()` 的行为。
- 切片：8192px 高度，WebP q88；`tile` 越界返回 404。
- 并发：缩放/编码用 `rayon` 或 `spawn_blocking`；限制并发数（建议 2–4），避免解码大图时内存尖峰。
- 封面：沿用现有尺寸与缓存策略；不额外生成多档缩略图（现状没有）。

### 6.5 EPUB

- 用 `zip` + `quick-xml` 重写 `epubPackage.ts` / `epubReader.ts`：
  - `META-INF/container.xml` → OPF 路径；解析 metadata、manifest、spine、guide/cover。
  - `TEXT_OVERLAY_LIMIT = 20` 判定纯图片 EPUB；固定版式/文字 EPUB 分类与现状一致。
  - 整页图提取（spine 条目是图片，或 markup 中第一个 `<img>`）、OPF 封面提取、路径解析（`resolveEpubPath`）。
  - 图片最大边 16383px 的限制保留。
- `comic:readEpub` 返回 `Vec<u8>`，渲染层 `ePub(data)` 不变；epub.js 仍在渲染层运行。
- 固定版式/文字 EPUB 的分页、目录、CFI 书签、主题、字号全部由现有 React 组件与 epub.js 负责，不迁移到 Rust。
- 加密 EPUB（encryption.xml）标记为不可打开，不尝试绕过。

### 6.6 临时 CBZ/ZIP

- `zip` crate 实现 `archivePackage.ts` 的列表、加密检测、限制（`ARCHIVE_LIMITS`）与失败原因；只支持 CBZ/ZIP。
- 会话管理对齐 `archiveSession.ts`：`itsuka-archive/<pid>/<session>/page-N.<ext>`，按需解压，并发请求共享同一结果，关闭/退出清理临时目录。
- `recent-archives.json` 结构与写入时机（2 秒防抖、最多 20 条、missing 标记）不变。
- 拖入窗口、侧栏「临时」入口、`Cmd+O`、「最近临时打开…」菜单项都保留。

### 6.7 扫描与监听

- 扫描逻辑逐行移植 `scannerService.ts` / `documentScanner.ts` / `volumeMetadata.ts` / `seriesIdentity.ts`：
  - 支持扩展名、系列/卷识别、自然排序、文件夹名年份、ComicInfo.xml、PDF/EPUB 元数据、单卷系列、丢失/重联、同盘改名识别。
  - 文档扫描缓存按 `mtimeMs + size` 命中，避免重复解析。
  - 并行化只用于 I/O 与解码，结果排序必须确定；不能因并行改变卷顺序。
- 监听：`notify` + `notify-debouncer-full`，对齐 chokidar 配置：
  - 去抖 500ms；写入稳定阈值 300ms / 轮询 100ms；忽略点开头文件与目录；深度 12。
  - `addDir` / `unlinkDir` 按目录去抖，其余按父目录去抖；异常静默，窗口聚焦时全量重扫兜底。
  - **监听粒度**：只对目录建立原生 watch（macOS 上用目录级 FSEvents），绝不为每个文件各开一个 watch；必须有描述符预算与降级路径，并用 5,000 系列 fixture 验证 CPU/RSS 稳定。Electron 版的 chokidar 逐文件监听在 5,000 系列上触发 `EMFILE` 重试风暴（基线文档 §5），这是本次必须修掉的缺陷。
- 扫描队列串行（`enqueueScan` 语义），避免重扫与增量扫描互相覆盖。

### 6.8 存储与迁移

**Schema v8 = v7 + 设置表**

- 保留现有全部表、列、索引与外键，数据不需要搬家；新增：

```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

- 把渲染层 `localStorage` 的偏好迁到 `settings` 表（阅读器模式/方向/缩放、EPUB 主题/字号/方向、筛选、侧栏状态），通过 `getSetting` / `setSetting` 命令读写；渲染层改用一个薄适配层，组件接口尽量不变。
- 旧版迁移链（v1 JSON → v2 … → v7）全部移植，保证老用户直接升级。
- SQLite 参数对齐现状（WAL/ busy_timeout 等以现有代码为准）；时间戳继续用带毫秒的 ISO 8601 字符串。

**首次启动迁移**

1. 解析数据目录（规则与 `userDataDir.ts` 完全一致：`ITSUKA_DATA_DIR` > 开发版 `-dev` 后缀 > `~/Library/Application Support/ItsukaComic`）。
2. 打开现有 `library.sqlite`，跑迁移链到 v8；迁移前尽力备份。
3. 读取 `recent-archives.json` / `update-state.json`，结构不变则直接沿用。
4. **尽力读取 Electron 的 `Local Storage/leveldb`**，把已知键写入 `settings`；解析失败不阻塞启动，退回默认值并记录日志。
5. `page-cache/` 保留；新引擎产物用新命名空间，旧文件可被清理任务按时间淘汰（可选）。
6. 迁移只跑一次；完成标记写入 `settings`。

### 6.9 更新与分发

- 行为完全对齐 `updateService.ts`：启动 5 秒后自动检查（可关闭）、24 小时节流、提示点、应用内发布说明、下载 dmg + `.sha256`、校验、Finder 显示、取消、不自动安装。
- 网络用 `reqwest`（rustls，不引 OpenSSL）；校验用 `sha2`；Finder 显示用 `tauri-plugin-opener` 的 `reveal_item_in_dir`；打开 Release 页面用 opener。
- **资产名保持不变**：`ItsukaComic-mac-arm64.dmg` 与 `ItsukaComic-mac-arm64.dmg.sha256`。Tauri 默认产物带版本号，CI 在发布前重命名，保证 v0.5.1 的旧更新器仍能找到新版本。
- 签名/公证：Tauri 的 macOS 环境变量（`APPLE_SIGNING_IDENTITY` / `APPLE_CERTIFICATE` / `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID`）；未配置时回退 ad-hoc 签名（`codesign --force --deep --sign -`）。`hardenedRuntime` 与 entitlements 对齐现状；pdfium dylib 必须一并签名，ad-hoc 构建需要 `com.apple.security.cs.disable-library-validation`。
- 版本号：本次发布为 0.6.0；`CHANGELOG.md` 与 `docs/releases/v0.6.0.md` 记录迁移说明（数据自动迁移、手动替换 dmg 一次）。

### 6.10 窗口、菜单、快捷键、拖放、对话框

- 窗口：1600×1000，最小 900×600，标题 `ItsukaComic`，`titleBarStyle: Overlay`，`trafficLightPosition {x:16,y:16}`，背景色 `#F5EEE2`。
- 菜单：用 Tauri menu API 构建 app / File / Edit / View / Window；File 含「打开压缩包…」（`Cmd+O`）与「最近临时打开…」；View 含 reload / devtools / fullscreen；不保留网页缩放加速键，保证 `Cmd +/-` 归阅读器。
- 快捷键：渲染层现有 keydown 逻辑不变（`⌘F`、`G`、`B`、`H`、`T`、`Escape`）。
- 拖放：启用 Tauri 原生拖放（`dragDropEnabled: true`），监听 `tauri://drag-enter/over/drop/leave`；`drop` 拿到绝对路径后走现有逻辑——窗口级文件拖放只打开 CBZ/ZIP（`openArchivePath`），与现状一致。`SeriesVolumesDialog` 里的拖动是页内 HTML5 卷顺序调整，不是文件拖放，保持不变；**不新增「拖文件夹重联」行为**。
- 对话框：`tauri-plugin-dialog` 选择文件夹/文件；打开外部链接与 Finder 用 `tauri-plugin-opener`。
- 启动失败窗口：第二个 Tauri 窗口加载本地错误页，显示错误信息与数据目录，提供「打开数据目录」按钮（opener），关闭后以 1 退出；对齐 `startupErrorWindow.ts`。
- 开发模式：`ITSUKA_DATA_DIR`、`-dev` 后缀、`ITSUKA_FIXTURE_ROOT`、`ITSUKA_UPDATE_CURRENT_VERSION` 全部保留。

### 6.11 安全与权限

- `capabilities/default.json` 只授予：`core:default`、`dialog:allow-open`、`opener:allow-open-url` / `allow-reveal-item-in-dir`、事件监听/发射所需权限；不启用 fs / asset protocol 插件。
- CSP：`default-src 'self'; img-src 'self' comic: blob: data:; connect-src ipc: http://ipc.localhost comic:; style-src 'self' 'unsafe-inline'`；epub.js 需要的 blob/data 在白名单内。若 epub.js 需要 worker，再单独放开 `worker-src blob:`。
- 所有文件访问都经 Rust 命令与 `comic://` 处理器，前端不拿任意路径读取权限；`comic://` 只服务已登记页面/封面/会话页。
- 更新下载只允许 `https://github.com/ItsukaKotori/ItsukaComic/...`，校验 sha256 后才揭示文件。

## 7. 性能与体积目标

先测量，再设门槛。阶段 0 在同一台机器、同一份书库 fixture 上记录 Electron 基线：

**样本来源**：先用脚本生成（5,000 系列 / 20,000 卷规模库；200 页 PDF；500 页长条；文字/固定版式/纯图片 EPUB），保证可重复。合成样本能测流程、内存、启动与扫描，但 PDF 字体/透明度/合成保真和主观滚动手感只能部分覆盖；阶段 10 验收时用用户自己的书库补一轮人工对照。若后续提供真实样本，优先替换 PDF 与长图基准。

| 指标 | 测量方法 |
|---|---|
| dmg 体积 | `ls -l` 发布产物 |
| .app 体积 | `du -sh ItsukaComic.app` |
| 冷启动 | 启动到书库快照渲染完成，5 次取中位数 |
| 空闲常驻内存 | 启动 60 秒后的 RSS / footprint |
| 阅读峰值内存 | 打开 200 页 1600px PDF，翻完后的峰值 |
| 长图滚动峰值 | 500 页 WebP 卷连续滚动 60 秒 |
| 扫描耗时 | 5,000 系列 / 20,000 卷 fixture 全量扫描 |
| 关闭阅读器后内存 | 退出阅读视图 30 秒后 |

**基线修正（2026-12-06 实测）**：Electron 在 5,000 系列书库上因 chokidar 逐文件监听触发 `EMFILE` 重试风暴，主进程无法进入稳态（RSS 1.5→3.8 GiB、CPU 约 20%、一次 IPC 104 秒），所以相对门槛使用 22/502 系列的稳态数字；详见 `docs/superpowers/benchmarks/2026-12-06-electron-baseline.md`。5,000 系列单独作为稳定性门槛：Tauri 必须 CPU 接近 0、RSS 不随时间上涨、无 `EMFILE`/重试风暴。Electron 基线：dmg 152.5 MiB、.app 385 MiB。

门槛：

- dmg ≤ 30MB；.app ≤ 80MB。
- 空闲常驻内存 ≤ 基线 50%；阅读峰值 ≤ 基线 60%。
- 冷启动、扫描耗时 ≤ 基线 110%（不倒退）。
- 滚动/翻页主观流畅度不低于现状；用帧时间采样辅助判断，不以牺牲渲染质量换内存。
- 任一门槛不达标，不得删除 Electron 代码；先修，修不好则按 §6.3 的退出通道调整 PDF 方案。

## 8. 测试与验收

### 8.1 自动化

- **保留** `src/shared` 与渲染层的 Vitest 测试（排序、筛选、页引用、阅读数学、发布说明、组件逻辑）。
- **移植** 主进程测试到 Rust（`cargo test`）：扫描、文档检测、EPUB 解析、PDF 页数/元数据、压缩包、协议解析、缓存、更新状态、数据目录、隐藏页、书签、重联、卷顺序。
  - **移植深度：行为等价，不逐行 1:1**（已确认）。保留每个用户可见边界用例（改名/移动、丢失/重联、隐藏页索引重映射、进度/读完、去抖、更新取消等），删掉只测 Electron 管道与 mock 的用例（`ipcChannels`、`startupErrorWindow` 等），同一行为的多个 Vitest 断言合并为组。目标是把约 12,000 行主进程测试压到可维护的 Rust 测试集，而不是把 Electron 形状抄一遍。
- **Golden 对齐**：在删除 Electron 代码前，用现有实现对 `tests/fixtures` 生成 JSON 快照（扫描结果、文档分类、页数、EPUB 结构、压缩包列表、协议 URL 解析），提交到 `tests/golden/`；Rust 测试必须逐字段一致。
- **迁移测试**：构造 v7 数据库 + JSON + 页面缓存 + localStorage 样本，跑一次迁移，断言数据、进度、隐藏页、最近记录、偏好全部一致；再跑一次确认幂等。
- **构建验证**：`npm run typecheck`、`npm run test`、`cargo test`、`cargo clippy -- -D warnings`、`tauri build --debug` 全绿。

### 8.2 人工验收矩阵

按 §4.4 的 18 条逐项在 Electron 0.5.1 与 Tauri 0.6.0 上对照操作，记录差异；任何一条「不如现在」都算失败。重点场景：

- 5,000 系列 / 20,000 卷书库：首屏、滚动、筛选、搜索、排序。
- 500 页 WebP 长条漫画：连续滚动、单页、双页、缩放、跳页、切片。
- 200 页 PDF：打开速度、翻页、缩放、书签、上下卷。
- 文字 EPUB：分页、目录、字号、主题、CFI 续读。
- 固定版式 EPUB：左右翻页。
- 纯图片 EPUB：图片阅读器、隐藏页、封面。
- 临时 CBZ：拖入、最近记录、退出清理。
- 同盘改名/移动、丢失卷、重联、跨盘重联。
- 更新：检查、发布说明、下载、校验、取消、Finder 显示。
- 启动失败：损坏数据目录、权限错误。
- 菜单与快捷键全套。

## 9. 实施阶段

每个阶段结束都要能运行、能演示；Electron 代码在阶段 9 之前不删除。

0. **基线与 spike（2–3 天）**
   - 准备样本：脚本生成 5,000 系列规模库、200 页 PDF、500 页长条、文字/固定版式/纯图片 EPUB。
   - 测量 Electron 基线（§7 表）。
   - Spike A：Tauri v2 + WKWebView 跑现有渲染层，验证 `comic://`、图片/长图滚动、epub.js、拖放、对话框。
   - Spike B：pdfium 渲染 200 页 PDF 到 WebP，测质量/耗时/内存/签名，并对照 Info + XMP 元数据。
   - 产出：基线数字、spike 结论、PDF 方案拍板。
1. **脚手架（1 天）**：`src-tauri`、Vite、`tauri.conf.json`、capabilities、图标；应用能启动并显示书架壳子（数据先用假快照）。
2. **存储与迁移（2–3 天）**：rusqlite、schema v8、迁移链、设置表、首次迁移、数据目录。
3. **扫描与监听（3–4 天）**：scanner、documentScanner、元数据、watcher、library 命令与事件。
4. **图片管线与协议（2–3 天）**：解码/缩放/切片/WebP、`comic://`、页面解析、缓存。
5. **PDF（3–4 天）**：pdfium 封装、按需渲染、缓存、Info + XMP 元数据、超时 poisoned、失败分类。
6. **EPUB（2–3 天）**：容器/OPF/spine、分类、整页图/封面、`readEpub`。
7. **临时压缩包（1–2 天）**：会话、解压、最近记录、拖放/菜单/侧栏入口。
8. **元数据、隐藏页、书签、重联、封面（2–3 天）**：补齐 library 命令与边界行为。
9. **更新、签名、CI（1–2 天）**：updater、资产名、签名/公证/ad-hoc、release 流程。
10. **对齐验收与收尾（2–3 天）**：跑 §8 全量矩阵与性能门槛；删除 Electron 代码；更新 README / CHANGELOG / 发布说明；发布 0.6.0。

总计约 3.5–4.5 周（单人、全职折算，按「行为等价」测试移植估算）；若测试要求逐行 1:1 移植，约 6 周。

## 10. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| pdfium 输出质量/性能/签名不达标 | PDF 体验倒退 | 阶段 0 spike 先验证；退出通道是渲染层 pdf.js（§6.3） |
| WKWebView 与 Chromium 渲染差异（字体、滚动条、模糊、canvas 内存） | 视觉/手感不一致 | Spike A 覆盖核心页面；逐项对照；必要时用 CSS/渲染参数修正 |
| 长图内存上限 | 500 页长条卡顿 | 保持 8192px 切片与按需加载；限制并发解码；测峰值 |
| notify 与 chokidar 行为差异（改名、移动、稳定性） | 书库不刷新或误刷 | 移植去抖/稳定阈值；golden 与手工场景对照；保留聚焦全量重扫兜底 |
| epub.js 在 WKWebView 的兼容性（blob、worker、iframe） | 文字 EPUB 打不开 | Spike A 验证；必要时调整 CSP/worker 配置 |
| LevelDB 偏好迁移失败 | 阅读器偏好重置一次 | 尽力读取 + 静默回退；不影响书库/进度/标签 |
| dylib 签名/公证 | 分发失败 | dylib 一并签名；ad-hoc 加 disable-library-validation；CI 验证 |
| 更新资产名变化 | 旧版用户无法更新 | CI 重命名为固定资产名；发布前核对 `.sha256` |
| 迁移链遗漏旧版本 | 老用户数据丢失 | 移植 v1–v7 全链；迁移测试覆盖每个版本 |
| Rust 图片缩放质量不如 sharp | 封面/缩放略糊 | 对比采样；必要时换 Lanczos3 或调参 |
| 合成 PDF/EPUB 样本覆盖不足 | spike 误判保真与手感 | 生成时覆盖 CJK 字体、透明图层、彩色封面；阶段 10 用真实书库补人工对照 |

## 11. 我替你做的决定（请确认）

以下是我在你未明确表态处做的选择，都可以改：

1. **Tauri v2 最新稳定版**，只发 macOS arm64；identifier 沿用 `com.itsuka.comic`；版本号 0.6.0。
2. **React 渲染层原样保留**，Vite 构建；`ComicApi` 契约不变，只换传输层与拖放入口。
3. **Rust 后端，不带 Node sidecar**。
4. **PDF 用 pdfium**（dylib 随应用打包），不用 pdf.js、不用 mupdf；spike 不达标才回退。
5. **`comic://localhost/{f|d}/...`** 作为规范 URL；`comicUrl()` 与测试同步调整。
6. **Schema v8 = v7 + settings 表**；偏好从 localStorage 迁到 SQLite；LevelDB 迁移尽力而为。
7. **Release 资产名不变**（`ItsukaComic-mac-arm64.dmg` + `.sha256`），CI 重命名；更新器语义不变。
8. **数据目录规则不变**（`ITSUKA_DATA_DIR` / `-dev` / Application Support/ItsukaComic）；页面缓存换新命名空间。
9. **同一仓库开 `tauri` 分支**；对齐验收通过后删除 Electron 代码，不并行发布。
10. **测试策略**：保留 Vitest + 移植 Rust 测试 + golden 对齐 + 人工矩阵；不引入 Playwright。
11. **图片缩放**先用 `fast_image_resize`，与 sharp 对比后再定参数。
12. **不新增功能**：这次只做等价迁移，顺手改进一律另开需求。窗口级文件拖放仍只打开 CBZ/ZIP，不加拖文件夹重联。
13. **最低 macOS 13.3**（已确认）：与 Tailwind 4 / Safari 16.4 的现有实际要求一致；不为 11/12 维护渲染层兼容。
14. **PDF 元数据用 Info + XMP**：pdfium 只给 Info，XMP 由 `lopdf` + `quick-xml` 补；超时文件按 `pdf-timeout` poisoned；路径排序兜底用 ICU collation 对齐系统 locale。
15. **测试移植按行为等价**（已确认）：保留用户可见边界用例，删 Electron 管道/mock 测试；不逐行抄 12,000 行。
16. **阶段 0 先用合成样本**（已确认）：脚本生成规模库、PDF、长条与三类 EPUB；阶段 10 用用户自己的书库补人工对照。

## 12. 留给实现者的内容

- 具体 crate 版本、模块文件划分、错误类型设计。
- `fitPageSize`、`ARCHIVE_LIMITS`、`MAX_TAGS`、`TEXT_OVERLAY_LIMIT`、去抖参数等常量按现有代码精确移植，不重新发明。
- 缩放算法与 WebP 编码参数的调优（目标：与 sharp 输出肉眼无差）。
- notify 的去抖/稳定阈值实现细节，如何逼近 chokidar 的 `awaitWriteFinish`。
- CSP 的最终指令（以 epub.js 实测为准）。
- pdfium dylib 的打包位置、rpath、签名顺序。
- CI YAML 的具体改动与发布脚本。
- 迁移代码组织与备份策略。
- 错误文案沿用 `startupErrorPage.ts`，不重新措辞。
