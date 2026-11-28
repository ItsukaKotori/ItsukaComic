# ItsukaComic — PDF / EPUB 支持设计

- 日期: 2026-11-28
- 状态: 已确认（2026-11-28，按实现验收修订）
- 范围: PDF 卷、固定版式 EPUB 卷、可重排文字 EPUB 卷、封面、进度、书签、下一卷
- 前置: 系列/卷书架、卷选择弹框、阅读器增强、超高图切片（分支 `feat/series-volumes`）

## 1. 目标

让现有“系列 = 文件夹，卷 = 图片文件夹”的模型直接接纳三种卷来源：

1. 图片文件夹（现状）。
2. 单个 `.pdf` 文件。
3. 单个 `.epub` 文件。

一个系列文件夹里可以同时放图片文件夹、PDF、EPUB；它们都是一卷，共同参与自然排序、自定义顺序、“第 N 卷”、快速续读、系列封面堆叠、下一卷和系列进度。

PDF 与纯图片 EPUB 继续使用现有图片阅读器（连续/单页/双页、缩放、超高图切片、书签、每卷记忆）；有文字或矢量排版的 EPUB 使用独立的 EPUB 阅读视图（分页、目录、字号、主题、CFI 书签）。

## 2. 用户已确认的决定

- PDF/EPUB 文件直接放在系列文件夹里，一个文件就是一卷；不为每个文件再套一个文件夹。
- PDF 先做，EPUB 固定版式和可重排文字都需要。
- 漫画阅读器现有的手感优先：纯图片的固定版式 EPUB 不强行走 EPUB 引擎，而是按 spine 提取整页图，继续用图片阅读器。
- 文字 EPUB 需要真正的重排阅读体验：分页、目录、字号、主题、进度、书签。
- 不做批注、高亮、全文搜索、词典。
- 加密/DRM 的 PDF/EPUB 不支持，但要在卷上明确标记“无法打开”，不能静默消失。

## 3. 非目标

- PDF 文本选择、复制、搜索、OCR。
- EPUB 批注、高亮、全文搜索、词典、翻译、朗读。
- EPUB 音视频、脚本、远程资源。
- DRM 解密（Adobe ADEPT、Apple FairPlay、Readium LCP 等）。
- Windows/Linux 打包。
- 改变现有图片卷的行为、排序规则或阅读器默认值。

## 4. 卷来源与阅读路径

```ts
type ComicKind = 'images' | 'pdf' | 'epub'
type EpubMode = 'images' | 'fixed' | 'reflowable'
type ComicReader = 'pages' | 'epub'
```

| 卷来源 | `kind` | `epubMode` | 阅读器 | 页单位 |
|---|---|---|---|---|
| 图片文件夹 | `images` | `null` | `pages` | 图片文件 |
| PDF | `pdf` | `null` | `pages` | PDF 页 |
| 纯图片 EPUB | `epub` | `images` | `pages` | spine 页图 |
| 固定版式但有文字/矢量 | `epub` | `fixed` | `epub` | EPUB CFI |
| 可重排文字 EPUB | `epub` | `reflowable` | `epub` | EPUB CFI |

`ComicSummary` 增加：

```ts
kind: ComicKind
epubMode: EpubMode | null
issue: string | null   // 无法打开的原因代码；正常为 null
```

`OpenComicResult` 增加：

```ts
kind: ComicKind
epubMode: EpubMode | null
reader: ComicReader
locator: string | null          // EPUB 续读 CFI；图片/PDF 为 null
pageCount: number               // EPUB 阅读器也需要显示/校验
progress: number                // 0–1，EPUB 无 locator 时用它恢复百分比
isFinished: boolean
```

`OpenComicResult.imagePaths` 在 `reader === 'pages'` 时是页面引用数组；`reader === 'epub'` 时为空数组。`pageCount` 对 `reader === 'epub'` 是 spine 长度，用于书签校验和进度显示。

## 5. 页面引用

现有 `imagePaths` 字段名保留，但元素从“图片绝对路径”升级为“页面引用”：

- 图片：绝对路径，保持原样，向后兼容。
- PDF：`pdf:<encodeURIComponent(绝对路径)>#<页索引>`。
- EPUB 页：`epub:<encodeURIComponent(绝对路径)>#<spine 索引>`。
- EPUB 封面：`epubcover:<encodeURIComponent(绝对路径)>`。

新增 `src/shared/pageRef.ts`：构造、解析、判断引用类型。图片路径一定以 `/` 开头，文档引用一定以 `pdf:`、`epub:` 或 `epubcover:` 开头，不会歧义。

`comicUrl(ref, opts?)` 统一生成：

- 图片：`comic://f/<encodeURIComponent(path)>?tile=N`
- 文档 / 封面：`comic://d/<encodeURIComponent(ref)>?tile=N&w=480`
- `opts.width` 用于封面缩略图；`opts.tile` 用于超高图切片。

## 6. 数据模型（SQLite v5）

`comics` 增加：

```sql
ALTER TABLE comics ADD COLUMN kind TEXT NOT NULL DEFAULT 'images';
ALTER TABLE comics ADD COLUMN epub_mode TEXT;
ALTER TABLE comics ADD COLUMN locator TEXT;
ALTER TABLE comics ADD COLUMN issue TEXT;
```

`bookmarks` 改为支持两种定位：

```sql
CREATE TABLE bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  page_index INTEGER NOT NULL,
  locator TEXT,
  label TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_bookmarks_page
  ON bookmarks(volume_path, page_index) WHERE locator IS NULL;
CREATE UNIQUE INDEX idx_bookmarks_locator
  ON bookmarks(volume_path, locator) WHERE locator IS NOT NULL;
CREATE INDEX idx_bookmarks_volume ON bookmarks(volume_path);
```

- 图片/PDF：`page_index` 为页索引，`locator` 和 `label` 为 null。
- EPUB：`page_index` 为 spine 索引（用于进度/兼容），`locator` 为 CFI，`label` 为章节名或“位置 42%”。
- v4 迁移时把旧书签原样复制，`locator`/`label` 置 null。
- v1/v2/v3 依次走已有迁移，再走 v5。

`Bookmark` 类型：

```ts
interface Bookmark {
  id: number
  pageIndex: number
  locator: string | null
  label: string | null
  createdAt: string
}
```

`saveProgress(folderPath, pageIndex, progress, isFinished, locator?)`：

- 图片/PDF：`locator` 传 null，写 `last_page_index`、`progress`、`is_finished`。
- EPUB：`pageIndex` 为 spine 索引，`progress` 为 0–1，`locator` 为当前 CFI。
- 继续用 `progress` 驱动系列进度和读完状态；EPUB 的读完由 `location.atEnd` 或 `progress >= 0.995` 判定。

`toggleBookmark(folderPath, pageIndex, locator?, label?)`：

- 有 `locator` 时按 `(volume_path, locator)` 查找/删除。
- 无 `locator` 时按 `(volume_path, page_index)` 查找/删除。
- 校验 `pageIndex` 在 `0..page_count-1`。

`LibraryStore` 增加：

- `hasPage(ref)`：页面引用在 `comic_pages` 中。
- `hasCover(ref)`：引用是某卷的 `cover_path`。
- `hasEpub(path)`：该路径是库内 EPUB 卷文件（用于 IPC 读取）。
- 旧的 `hasImage` 保留为 `hasPage` 的别名，避免大范围改测试。

## 7. 扫描

### 7.1 识别

- 图片卷：目录直接含 `.webp/.jpg/.jpeg/.png/.gif`，规则不变。
- 文档卷：目录直接含 `.pdf` 或 `.epub` 文件，每个文件一卷。
- 文档卷的 `folderPath` 就是文件路径；`seriesPath = dirname(file)`。
- 文档卷标题 = 文件名去掉扩展名；`customTitle` 仍可为空，显示仍是“第 N 卷”。
- 图片卷和文档卷可以在同一系列混合；自然排序按 `title`。
- 如果文档放在某个图片卷文件夹内部，它会形成该文件夹下的子系列（与现有嵌套文件夹规则一致）；不特殊处理。

### 7.2 `ScannedComic`

```ts
interface ScannedComic {
  folderPath: string
  seriesPath: string
  title: string
  imagePaths: string[]      // 页面引用；EPUB 阅读器卷为空
  pageCount: number         // 图片卷/PDF/图片 EPUB = imagePaths.length；EPUB 阅读器 = spine 长度
  kind: ComicKind
  epubMode: EpubMode | null
  coverPath: string | null
  issue: string | null
}
```

`applyScan` 的 `page_count` 用显式的 `pageCount`，不再只依赖 `imagePaths.length`。这样固定版式/可重排 EPUB 不需要伪造页引用，也能通过 `comic:open` 的页数校验和书签校验。`reader === 'epub'` 的卷不写 `comic_pages`；图片、PDF、`epubMode=images` 的卷照常写页面引用。

### 7.3 文档元数据

新增 `src/main/documentScanner.ts`：

- `inspectDocument(filePath)` 返回页数、页引用、封面引用、EPUB 模式、issue。
- 按 `path + mtimeMs + size` 做进程内缓存，窗口聚焦触发的全量重扫不重复解析未变化的文件。
- PDF：
  - 用 pdf.js 打开，`numPages` 为页数。
  - 页引用 `pdf:...:i`。
  - 封面引用第一页；首页缩略图由协议层按 `w=480` 渲染。
  - 密码/损坏 → `issue = 'pdf-password' | 'pdf-invalid'`，页数为 0。
- EPUB：
  - 用 `yauzl` 读取 zip，解析 `META-INF/container.xml` → OPF。
  - 读 `manifest`、`spine`、`metadata`、`guide`。
  - 检测 `META-INF/encryption.xml`：只把真正的内容加密视为 DRM。若所有 `EncryptedData` 的算法是 IDPF/Adobe 字体混淆（`http://www.idpf.org/2008/embedding`、`http://ns.adobe.com/pdf/enc#RC`），忽略并继续；有 XHTML/图片/OPF 等内容条目被加密才置 `issue = 'epub-drm'`。
  - spine 每一项：
    - media-type 是图片 → 页图就是该条目，图片数 1，文字数 0。
    - XHTML/SVG → 提取所有 `<img src>` / `<image href>`；同时去掉标签、实体和空白后判断可见文字。
  - 模式判定（按顺序）：
    1. 去掉首尾连续的纯文字/非图片项（cover、nav、toc、title-page、colophon 等前后件），只在两端跳过，不跳过中间页。
    2. 剩余每一项都恰好 1 张图片、且没有实质可见文字 → `images`。少量短文字覆盖（如页码/拟声词）允许，但超过约 20 个可见字符视为有排版内容，转 `fixed`。
    3. 剩余项里有一项多图、中间项纯文字、或图片页有实质文字：
       - OPF 声明 `rendition:layout=pre-paginated`（或 `fixed-layout`） → `fixed`。
       - 否则 → `reflowable`。
    4. 没有任何可读 spine 项 → `issue = 'epub-empty'`。
  - `images` 模式的页引用只包含第 1 步之后保留的图片页，页数等于这些页的数量；前后件不进入阅读器，避免出现空白页。
  - 封面：`meta[name=cover]` → manifest item；否则 `properties` 含 `cover-image`；否则第一页图；都没有则 null。
  - `epubMode=images` 时封面优先用 OPF cover，没有则第一张保留页图。
  - 解析失败/空 spine → `issue = 'epub-invalid' | 'epub-empty'`。
- 文档 issue 卷仍然进书架，`pageCount=0`，封面尽量保留；卷选择弹框显示“无法打开”，不进入阅读器。

### 7.4 扫描流程

- `listDir` 同时返回 `images`、`documents`、`subdirs`。
- `scanWatchedRoot` 对每个目录：有图片 → 图片卷；有文档 → 每个文档一卷；继续递归子目录。
- `rescanDirs` 同样处理文档；watcher 文件事件已把父目录加入待扫集合。
- `scanComicFolder` 升级为 `scanVolumePath`：路径是文档文件时走文档扫描，是目录时走图片扫描。重定位对话框根据丢失卷的类型允许选文件或文件夹。
- `applyScan` 写入 `kind`、`epub_mode`、`issue`、`cover_path`、`page_count`、页引用。
- 缺失标记：路径不存在，或目录不再含支持来源，置 `is_missing=1`；文档 issue 不算缺失。
- `relinkComic` 保留进度、书签、`sort_order` 和系列归属；更新 `kind`/`epub_mode`。

## 8. PDF 渲染

新增 `src/main/pdfRenderer.ts`：

- 使用 `pdfjs-dist`（legacy build，Node 环境）+ `@napi-rs/canvas`。
- 不启用 worker；主进程内渲染。
- 默认渲染宽度 1600px；高度上限 16383px，超过则等比缩小，保证内存可控。
- 页面尺寸：pdf.js `getPage` 的 viewport 计算宽高，不栅格化；`getPageSize` 对 PDF 走这条快路径。
- 渲染结果 PNG → `sharp` 转 WebP（质量 88），写入缓存；返回缓存路径/尺寸。
- 密码、损坏、超时返回 null，阅读器显示“这一页无法加载”。
- 同一页并发请求用 in-flight Promise 去重。
- 缓存键包含：文件 mtime + size + 页码 + 宽度。
- 超高 PDF 页：先按上限渲染整页，再由现有 `sliceImage` 按 8192px 切片；详情可接受轻微降采样。

## 9. EPUB 页图

新增 `src/main/epubReader.ts`：

- 用 `yauzl` 随机读取 zip 条目，不整本解压。
- `epub:<path>#<spine>`：读 spine 项 XHTML/SVG，找第一个图片引用，解析相对路径，读图片，`sharp` 转 WebP 缓存。
- `epubcover:<path>`：读 OPF 封面图，缩放到宽 480px，WebP 缓存。
- 支持 jpg/png/gif/webp/svg；不支持的图片类型返回 null。
- 缓存键包含：EPUB mtime + size + spine 索引 / cover。
- 图片页如果是超高图，继续走 `sliceImage` 切片。
- `epubMode=fixed|reflowable` 的卷不写 `comic_pages`，也不走页图协议；只有 `images` 模式使用。`comic://d` 对未知 `epub:` 页引用返回 403/404，不会尝试为文字书伪造页面。

## 10. 协议与缓存

`src/main/comicProtocol.ts` 支持三种 host：

- `comic://f/<path>`：图片文件，保持现状；`?tile=N` 用 sharp 切片。
- `comic://d/<ref>`：文档页面/封面；`?tile=N`、`?w=480`；按 ref 的类型调用 PDF 或 EPUB 读取器。
- `comic://e/<path>`：不再需要；EPUB 阅读器通过 IPC 拿整本 ArrayBuffer，避免自定义协议 CORS 问题。

`parseComicRequest` 返回带 `kind` 的联合类型，分别校验：

- `f`：`store.hasPage(path)`。
- `d`：`store.hasPage(ref) || store.hasCover(ref)`。
- 非法 tile/w 返回 400；越界 tile 返回 404。

回调从 `installComicProtocol(isAllowed)` 改为 `installComicProtocol(access)`，由主进程注入 store 的 `hasPage/hasCover`。

缓存目录：`app.getPath('userData')/page-cache`。

- 写入临时文件后 rename，避免读到半截文件。
- 缓存不参与同步；删除目录只会导致重新渲染。
- 不自动清理旧文件；后续可加 LRU/按时间清理，本期不做。

## 11. 打开卷

`comic:open` 逻辑：

1. 取 `ComicRecord`；缺失、issue、`pageCount === 0` → null。
2. 计算 `reader`：
   - `images` / `pdf` → `pages`
   - `epub` + `epubMode=images` → `pages`
   - `epub` + `fixed|reflowable` → `epub`
3. `pages` 返回页面引用；`epub` 返回空 `imagePaths`，并带 `pageCount`、`locator`、`progress`、`isFinished`。
4. 返回 `nextVolume`、`bookmarks`、`seriesTitle`、`volumeTitle`、作者。`nextVolume` 跳过 `isMissing` 和 `issue` 卷，与续读目标一致。
5. 新增 `comic:readEpub` IPC：参数为卷路径；校验 `store.hasEpub(path)`，返回 `ArrayBuffer`；失败返回 null。

## 12. 图片阅读器改造

- `ReaderPage` 接受页面引用；`comicUrl` 决定走图片还是文档协议。
- 超高图切片逻辑不变。
- 封面组件统一用 `useImageFallback(path, { width: 480 })`，文档封面走缩略图渲染。
- 尺寸探测分两种：
  - 图片卷：保持现有“初始页 + 邻居 + 全量分批”探测。
  - PDF/EPUB 页：只探测初始页和前后各 2 页；其余页在 `ReaderPage` 图片加载完成后通过 `onSize` 回填宽高，避免打开 1000 页 PDF 时预渲染整本。
- 双页 spread 在未知宽高时使用 `FALLBACK_PAGE_ASPECT`，宽高回填后重算。
- 页码、书签、进度、每卷模式/方向/缩放、下一卷行为不变。
- “设为封面”对 PDF/EPUB 页仍生效：存页面引用，封面协议按 `w=480` 渲染。

## 13. EPUB 阅读视图

新增 `src/renderer/src/components/EpubReaderView.tsx`，与 `ReaderView` 平级；`App.tsx` 根据 `detail.reader` 选择。

### 13.1 加载

- `api.readEpub(detail.folderPath)` 取整本 ArrayBuffer。
- `ePub()` → `book.open(buffer)` → `await book.ready`。
- 失败显示“这本 EPUB 无法打开”，提供返回按钮。
- `book.destroy()` 在卸载时调用。

### 13.2 渲染

- `book.renderTo(container, { width: '100%', height: '100%', flow: 'paginated', spread: 'auto', layout: 'pre-paginated' | 'reflowable', allowScriptedContent: false })`。
- `epubMode=fixed`：`layout: 'pre-paginated'`；方向优先级为「本卷 localStorage 覆盖 → OPF `page-progression-direction` → 右开（rtl）」；不覆盖书内字号/主题。固定版式视图提供「右开/左开」控制，写入与图片阅读器相同的 per-volume direction 键。
- `epubMode=reflowable`：`layout: 'reflowable'`；`rendition.direction = 'ltr'`；应用字号和主题；不显示方向控制。
- 目录：`book.loaded.navigation` 的 `toc` 展平；点击 `rendition.display(href)`。
- 初始位置：
  - 有 `detail.locator` → `rendition.display(locator)`。
  - 否则 `book.locations.generate(1600)` 后 `cfiFromPercentage(detail.progress)`；progress 为 0 时显示开头。
- 位置变化：`relocated` 里取 `location.start.cfi`、`book.locations.percentageFromCfi(cfi)`、`location.start.index`、`location.atEnd`，更新进度条并节流保存。

### 13.3 文字设置

- 字号：80%–160%，步进 10%；按卷存 localStorage；仅 reflowable。
- 主题：纸色 / 护眼 / 夜间；按卷存 localStorage；仅 reflowable。
- 主题只覆盖 `body` 背景/文字色、链接色和图片最大宽度，不整体重置排版。
- 固定版式不提供字号/主题控制，沿用阅读器深色背景，不改书内样式；只提供方向控制。

### 13.4 进度与书签

- 底部进度条按 `percentage`；顶部/底部显示“文字 EPUB · 42%”或“固定版式 EPUB · 42%”。
- 书签：`B` 或按钮切换当前 CFI；列表显示 `label` + 百分比，点击 `rendition.display(locator)`。
- 保存：`api.saveProgress(folderPath, spineIndex, percentage, atEnd, cfi)`。
- 卸载、窗口隐藏、`beforeunload` 时 flush。
- 下一卷：flush 后 `onOpenVolume`，与图片阅读器一致。

### 13.5 键盘

- `←/→`、`PageUp/PageDown`、`Space`：上一页/下一页（固定版式按方向反转）。
- `T`：目录。
- `B`：书签。
- `G`：百分比跳转（输入 0–100）。
- `Esc`：退出并保存。
- 输入框/目录打开时，方向键不翻页。

### 13.6 视觉

- 复用现有阅读器的深色底、茶色强调、顶部/底部渐变、进度条、按钮样式。
- 顶部：返回、系列名 · 第 N 卷、类型/百分比、目录、书签、下一卷、`Esc`；固定版式另有「右开/左开」。
- 底部：目录按钮、书签数、字号/主题（仅 reflowable）、百分比。
- 不新造一套设计语言。

## 14. 书架与卷选择

- `ComicSummary.kind` 用于在卷选择弹框和系列卡上显示小标签：`PDF` / `EPUB`；图片卷不显示。
- 续读目标过滤 `isMissing` 和 `issue`；全部不可用时系列卡主按钮禁用。
- `continueTarget` 直接使用 store 返回的 `sort_order` 顺序，不再按标题重新排序；这样自定义卷顺序会真正驱动快速续读、卷选择初始选中和「第 N 卷」。这是对现有行为的一处修正，图片卷同样受益。
- 继续阅读条：
  - 图片/PDF：保持“第 x / y 页”。
  - EPUB 阅读器卷：显示“已读 42%”。
- 卷选择弹框：
  - `issue` 卷显示“无法打开”及原因，主按钮禁用。
  - 状态行对 EPUB 保持百分比。
  - 缺失卷的“重新定位”根据类型允许选文件/文件夹。
- 系列进度条按 `progress`，对 EPUB 同样适用。
- 搜索仍匹配卷标题（PDF/EPUB 文件名去扩展名）。

## 15. 迁移与兼容

- `SCHEMA_VERSION = 5`。
- v4 → v5：加 `comics.kind/epub_mode/locator/issue`；重建 `bookmarks`。
- v3 → v4 → v5；v2/v1 走既有迁移链。
- 老图片卷 `kind='images'`、`epub_mode=NULL`、`locator=NULL`、`issue=NULL`，进度/封面/书签/顺序不变。
- 旧书签获得自增 id，`locator/label` 为 null，排序和跳转不变。
- 迁移测试覆盖 v1/v2/v3/v4 → v5，以及空库/新库。
- 实机迁移前建议备份 `~/Library/Application Support/ItsukaComic/library.sqlite`。

## 16. 依赖与打包

新增生产依赖：

- `pdfjs-dist`
- `@napi-rs/canvas`
- `epubjs`
- `yauzl`
- `fast-xml-parser`

测试/夹具依赖：

- `pdf-lib`（生成测试 PDF）
- `yazl`（生成测试 EPUB）

打包配置：

- `asarUnpack` 增加 `node_modules/@napi-rs/**`、`node_modules/pdfjs-dist/cmaps/**`、`node_modules/pdfjs-dist/standard_fonts/**`。
- `epubjs`/`jszip`/`yauzl`/`fast-xml-parser` 为纯 JS，随 asar 正常打包。
- `pdfjs-dist` 的 cmaps/standard_fonts 路径通过 `app.getAppPath()` 定位，开发与打包都用同一套逻辑。
- 打包后必须实测 PDF 渲染、EPUB 图片提取、EPUB 文字渲染和封面。

## 17. 测试

### 17.1 单元/集成

- `pageRef`：构造/解析/异常输入/含空格与 `#` 的路径。
- `documentScanner`：
  - PDF 页数、封面引用、损坏/密码 issue。
  - EPUB fixed/images/reflowable 判定、首尾文字件跳过、中间文字页转 fixed、多图页转 fixed、spine 顺序、OPF cover。
  - 字体混淆 encryption.xml 不误判 DRM；内容加密才判 DRM。
  - `path+mtime+size` 缓存命中。
- `pdfRenderer`：2 页 PDF 的尺寸、渲染输出、超大页高度上限、缓存命中、越界页。
- `epubReader`：整页图提取、封面提取、缺失条目、损坏 zip。
- `scannerService`：混合图片/PDF/EPUB 的系列归属、自然排序、缺失、重定位。
- `libraryStore`：
  - v4→v5 书签重建、旧数据保留。
  - `kind/epub_mode/locator/issue/page_count` 写入与读取；EPUB 阅读器卷 `comic_pages` 为空但 `page_count` 非 0。
  - EPUB 书签按 locator 去重；图片/PDF 书签按页索引。
  - `hasPage/hasCover/hasEpub`。
- `seriesView`：`continueTarget` 遵守自定义顺序、跳过 `issue` 卷；`nextVolume` 跳过 `issue` 卷。
- `comicRequest`/`comicProtocol`：三种 host、非法参数、越界、tile、w。
- IPC：`comic:open` 的 reader 选择、`comic:readEpub` 校验、`page:size` 文档快路径、参数校验。

### 17.2 手工验收

在 `ITSUKA_FIXTURE_ROOT` 里建一个混合系列：

- 2 个图片卷。
- 1 个 3 页 PDF（含一页超长图）。
- 1 个纯图片固定版式 EPUB。
- 1 个带目录/封面的文字 EPUB。
- 1 个加密 PDF 或损坏 EPUB。

验收：

- 书架封面、PDF/EPUB 标签、续读、卷顺序、下一卷。
- PDF：连续/单页/双页、缩放、书签、进度恢复、设封面、超高页切片。
- 纯图片 EPUB：同上。
- 文字 EPUB：目录、字号、三主题、进度恢复、书签跳转、下一卷。
- 固定版式 EPUB（文字/矢量）：分页、方向、进度、书签。
- 打包版 `.app` 重复 PDF/EPUB 主要路径。

### 17.3 门禁

- `npm test` 全绿。
- `npm run typecheck`。
- `npm run build`。
- `npm run dist`。
- 实机验证后再合并/推送。

## 18. 风险与取舍

- `pdfjs-dist` + `@napi-rs/canvas` 在 Electron 主进程的兼容性是最大技术风险；先做最小渲染验证，再铺开。若 canvas 路线不可行，退路是 `pdf-to-img`（同样基于 pdf.js）。
- EPUB 版式复杂，epub.js 不能保证所有书完美；先保证正文、目录、图片、基础 CSS。
- EPUB 整本通过 IPC 传给渲染层，超大文件会占内存；个人漫画库可接受，后续可改流式。
- PDF 页在滚动模式下按需渲染，快速滚动可能出现短暂占位；用缓存和宽高回填缓解。
- 书签表重建是 v5 迁移的主要风险；先写迁移测试，再动实机库。
- 不在本期做缓存上限/清理；缓存目录可手动删除。

## 19. 构建顺序

1. 数据层 v5：类型、迁移、store、书签 locator、IPC 签名。
2. 页面引用 + 协议 `d` + 缓存骨架。
3. PDF 元数据 + 渲染，接入图片阅读器。
4. EPUB 元数据 + 纯图片页提取，接入图片阅读器。
5. 文字/固定版式 EPUB 阅读视图 + 进度/书签。
6. 书架/卷选择 UI 标签、issue、封面缩略图。
7. 测试、打包、实机验收。

## 20. 留给构建者的决定

- `pdfjs-dist` 具体版本、worker 关闭方式和 canvas polyfill 细节。
- EPUB XHTML 图片提取的正则/解析容错程度；“实质文字”的具体阈值可在 20 字符上下微调。
- EPUB 目录面板、字号/主题面板的具体布局和动画。
- 缓存文件命名和并发去重实现。
- 是否在后续补充缓存清理策略。
- 测试夹具的具体生成方式（`pdf-lib`/`yazl` 或静态二进制）。


## 21. 实现记录与差异

- PDF 渲染高度上限实际为 16383px：sharp/WebP 单边上限是 16383px，16384px 会写不出缓存。
- 固定版式 EPUB 使用 `spread: 'none'`：`spread: 'auto'` 下 epub.js 的首张 pre-paginated 页面可能把 `next()`/location 卡在空白跨页；单页模式更可靠，宽跨页仍可作为一张宽图显示。
- 固定版式 EPUB 不生成 `book.locations`：locations 处理会 unload section，破坏固定版式的翻页；固定版式使用目录和上一页/下一页，`G` 显示提示。
- 文字 EPUB 的进度用「spine 索引 + 当前章内页比例 / spine 总数」计算；小书用 `locations.percentageFromCfi` 会把最后一章开头算成 100%。CFI 仍是精确续读定位。
- PDF 尺寸与渲染共用 `fitPageSize`，四舍五入并夹紧到 16383px；避免 `Math.ceil` 把上限算成 16384 导致 WebP 编码失败。
- EPUB 图片模式只在图片范围外没有实质文字时启用；`visibleText` 会去掉 `<head>`，避免标题文字把纯图片页误判成排版页。
- PDF/EPUB 缓存把整个渲染/提取过程放进 `cachedWebp` 的 producer，缓存命中时不再做重活；并发请求共用同一个 in-flight Promise。
- pdf.js 的 CMaps/标准字体通过 `configurePdfjsAssets` 配置：开发指向 `node_modules/pdfjs-dist`，打包指向 `app.asar.unpacked`。
- CSP 的 `style-src` 也允许 `blob:`，避免 epub.js 重写的外部 CSS 被拦截。
- 固定版式无 locator 时按 `lastPageIndex` 映射 spine href，不生成 locations；卸载时 flush 进度并销毁晚创建的 book。
- epub.js 阅读器的键盘事件同时监听窗口和 rendition iframe；另外提供可见的上一页/下一页按钮，避免焦点落在 iframe 时无法翻页。
- `page-progression-direction` 作为固定版式方向的第一优先级；本卷 localStorage 覆盖其后；epub.js 元数据未暴露方向时回退右开。
- CSP 增加 `blob:`/`data:` 的 frame/connect/font 来源，供 epub.js 的 blob iframe 与位置索引请求使用；内容仍来自本地 EPUB。
- `continueTarget` 改为遵守 store 的 `sort_order`，并跳过 `issue` 卷；`nextVolume` 同样跳过 `issue`。
- 纯图片 EPUB 模式会跳过首尾连续的纯文字/非图片 spine 项；中间文字页、多图页或实质文字会转 `fixed`/`reflowable`。
- EPUB 字体混淆（IDPF/Adobe）不算 DRM；只有正文/图片/OPF 等内容加密才标记 `epub-drm`。
- 复核后的次要项也已处理：EPUB 书签标签带百分比、文字主题限制图片宽度、系列卡显示 PDF/EPUB 标签、issue 状态优先于缺失、PDF 打开/渲染超时、切片请求透传 `w`、CSS `background-image` 页识别、窗口先显示再扫描、EPUB 扫描单次打开 zip 读取所有 spine 文本。
