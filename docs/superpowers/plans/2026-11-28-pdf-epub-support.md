# PDF / EPUB 支持 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让系列文件夹直接接纳 `.pdf` 和 `.epub` 文件作为卷；PDF 与纯图片 EPUB 复用现有图片阅读器，文字/固定版式 EPUB 使用独立的 epub.js 阅读视图，并保留进度、书签、封面、下一卷和自定义卷顺序。

**Architecture:** 保留 `comics` 表作为卷身份，新增 `kind`、`epub_mode`、`locator`、`issue`；`comic_pages` 继续存页面引用。图片/PDF/EPUB 页图统一走 `comic://` 页面管线；文字 EPUB 通过 `comic:readEpub` 把整本 ArrayBuffer 交给渲染层的 epub.js。扫描时由 `documentScanner` 读取文档页数/模式/封面，主进程按需渲染并缓存页面。

**Tech Stack:** Electron 45、React 18、TypeScript、electron-vite、Tailwind CSS v4、node:sqlite、pdfjs-dist、@napi-rs/canvas、epubjs、yauzl、fast-xml-parser、sharp、Vitest。

**Spec:** `docs/superpowers/specs/2026-11-28-pdf-epub-support-design.md`

## Global Constraints

- 系列 = 文件夹；卷 = 图片文件夹、单个 `.pdf` 或单个 `.epub` 文件；文档卷 `folderPath` 就是文件路径。
- 纯图片 EPUB 走 `reader='pages'`；`fixed`/`reflowable` EPUB 走 `reader='epub'`。
- SQLite v5 必须从 v1/v2/v3/v4 迁移，现有进度、封面、书签、卷顺序、系列元数据不能丢。
- 加密/DRM 的 PDF/EPUB 标记为 `issue`，保留卷记录但不可打开；字体混淆不算 DRM。
- 不实现 PDF 文本选择/搜索、EPUB 批注/高亮/全文搜索/词典；不做 DRM 解密。
- 文字 EPUB 的进度用 0–1 的 `progress` 和 CFI `locator`；图片/PDF 仍用页索引。
- 缓存目录为 `app.getPath('userData')/page-cache`；删除缓存只导致重新渲染。
- 所有任务结束必须通过 `npm test`、`npm run typecheck`、`npm run build`；最终还要通过 `npm run dist`。
- 界面文案、README、设计文档保持中文。

## Review Focus

- 打开 1000 页 PDF 时不能预渲染整本；只有初始页、邻近页和实际滚动到的页会取尺寸/渲染。
- 高度超过 8192px 的 PDF 页和 EPUB 页仍按切片显示，封面不能因为原图过高而空白。
- 纯图片 EPUB 首尾有 title/nav/colophon 文字页时，`images` 模式不产生空白页；中间文字页或多图页必须转 `fixed`。
- 带 IDPF/Adobe 字体混淆的 EPUB 不能被误判为 DRM；正文加密才标记 `epub-drm`。
- 文字 EPUB 在字号/主题/窗口尺寸变化后仍能回到同一 CFI，书签跳转和目标页一致。
- 自定义卷顺序必须驱动快速续读、卷选择初始选中、“第 N 卷”和下一卷；缺失/issue 卷不能让「下一卷」变成死按钮。

---

### Task 1: 页面引用与 URL 构造

**Files:**
- Create: `src/shared/pageRef.ts`
- Modify: `src/renderer/src/api.ts:12-15`
- Test: `tests/pageRef.test.ts`

**Interfaces:**
- Produces:
  - `type DocRefKind = 'pdf' | 'epub'`
  - `interface DocPageRef { kind: DocRefKind; path: string; page: number }`
  - `interface EpubCoverRef { kind: 'epubcover'; path: string }`
  - `type AssetRef = DocPageRef | EpubCoverRef`
  - `pdfPageRef(path: string, page: number): string`
  - `epubPageRef(path: string, index: number): string`
  - `epubCoverRef(path: string): string`
  - `parseAssetRef(ref: string): AssetRef | null`
  - `isDocRef(ref: string): boolean`
  - `comicUrl(ref: string, opts?: number | { tile?: number; width?: number }): string`
- 引用格式：`pdf:<encodeURIComponent(path)>#<page>`、`epub:<encodeURIComponent(path)>#<index>`、`epubcover:<encodeURIComponent(path)>`。
- 图片引用是绝对路径（以 `/` 开头），不加前缀。

- [ ] **Step 1: 写失败测试**

在 `tests/pageRef.test.ts` 覆盖：

```ts
expect(parseAssetRef(pdfPageRef('/a b/漫画#1.pdf', 3))).toEqual({
  kind: 'pdf', path: '/a b/漫画#1.pdf', page: 3
})
expect(parseAssetRef(epubPageRef('/a.epub', 0))).toEqual({
  kind: 'epub', path: '/a.epub', page: 0
})
expect(parseAssetRef(epubCoverRef('/a.epub'))).toEqual({
  kind: 'epubcover', path: '/a.epub'
})
expect(parseAssetRef('/plain/image.webp')).toBeNull()
expect(parseAssetRef('pdf:%zz#0')).toBeNull()
expect(parseAssetRef('pdf:/a.pdf#-1')).toBeNull()
expect(isDocRef(pdfPageRef('/a.pdf', 0))).toBe(true)
expect(isDocRef('/a.webp')).toBe(false)
```

同时断言 `comicUrl`：

```ts
expect(comicUrl('/a.webp')).toBe('comic://f/%2Fa.webp')
expect(comicUrl('/a.webp', 2)).toBe('comic://f/%2Fa.webp?tile=2')
expect(comicUrl(pdfPageRef('/a b.pdf', 1))).toBe(
  `comic://d/${encodeURIComponent(pdfPageRef('/a b.pdf', 1))}`
)
expect(comicUrl(epubCoverRef('/a.epub'), { width: 480 })).toBe(
  `comic://d/${encodeURIComponent(epubCoverRef('/a.epub'))}?w=480`
)
```

Run: `npm test -- tests/pageRef.test.ts` → FAIL（模块不存在）。

- [ ] **Step 2: 实现 `src/shared/pageRef.ts`**

用 `encodeURIComponent` / `decodeURIComponent` 编解码路径；`parseAssetRef` 先按第一个 `:` 分 kind，再按最后一个 `#` 取 page。页码必须是大于等于 0 的整数。非法输入返回 null，不抛错。

- [ ] **Step 3: 修改 `comicUrl`**

保持旧的 `comicUrl(path, tileNumber)` 可用；新签名把数字归一化为 `{ tile }`。图片路径走 `comic://f`，文档/封面引用走 `comic://d`；只有文档/封面加 `w`。

- [ ] **Step 4: 运行测试**

Run: `npm test -- tests/pageRef.test.ts` → PASS。

- [ ] **Step 5: 提交**

```bash
git add src/shared/pageRef.ts src/renderer/src/api.ts tests/pageRef.test.ts
git commit -m "feat: add page refs for pdf and epub"
```

---

### Task 2: SQLite v5 数据模型、书签 locator、进度 locator

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/main/libraryStore.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/ipc.ts`（只改签名/参数转发，reader 选择留给 Task 8）
- Modify: `src/renderer/src/components/ReaderView.tsx`（只改 API 调用参数）
- Modify: `tests/helpers/fixtures.ts`、`tests/seriesView.test.ts`、`tests/ipc.test.ts`
- Test: `tests/libraryStore.test.ts`

**Interfaces:**
- Produces:
  - `type ComicKind = 'images' | 'pdf' | 'epub'`
  - `type EpubMode = 'images' | 'fixed' | 'reflowable'`
  - `type ComicReader = 'pages' | 'epub'`
  - `ComicSummary` 增加 `kind: ComicKind`、`epubMode: EpubMode | null`、`issue: string | null`
  - `ComicRecord` 增加 `locator: string | null`
  - `OpenComicResult` 增加 `kind`、`epubMode`、`reader`、`pageCount`、`progress`、`isFinished`、`locator`
  - `Bookmark { id: number; pageIndex: number; locator: string | null; label: string | null; createdAt: string }`
  - `ComicApi.toggleBookmark(folderPath, pageIndex, locator?, label?)`
  - `ComicApi.saveProgress(folderPath, pageIndex, progress, isFinished, locator?)`
  - `ComicApi.readEpub(folderPath: string): Promise<ArrayBuffer | null>`
  - `LibraryStore.hasPage(ref: string): boolean`
  - `LibraryStore.hasCover(ref: string): boolean`
  - `LibraryStore.hasEpub(path: string): boolean`
  - `LibraryStore.hasImage(ref: string): boolean`（`hasPage` 的别名）
- SQL v5：`comics.kind TEXT NOT NULL DEFAULT 'images'`、`comics.epub_mode TEXT`、`comics.locator TEXT`、`comics.issue TEXT`；`bookmarks` 重建为含 `id/page_index/locator/label/created_at` 的表和两个部分唯一索引。
- `SCHEMA_VERSION = 5`；v4→v5 复制旧书签（locator/label 为 null），v1/v2/v3 先走已有迁移链。

- [ ] **Step 1: 写失败测试**

在 `tests/libraryStore.test.ts` 增加：

- `v4 migration rebuilds bookmarks and keeps page indexes`：手工建 v4 库（`comics` 有 `sort_order`，`bookmarks(volume_path,page_index,created_at)`，`PRAGMA user_version=4`），插一条书签；用 `LibraryStore` 打开后 `getBookmarks` 返回 `id` 为数字、`locator === null`、`label === null`、`pageIndex` 不变。
- `new volumes default to images source`：新库 `applyScan` 后 `kind === 'images'`、`epubMode === null`、`issue === null`、`locator === null`。
- `saveProgress stores and clears locator`：`saveProgress('/r/A', 2, 0.3, false, 'epubcfi(/6/4)')` 后 `getComic('/r/A')?.locator` 正确；再传 null 清空。
- `bookmarks distinguish page and locator`：同一卷加页书签 `2`，再加 EPUB 书签 `pageIndex=1, locator='epubcfi(/6/2)'` 和 `pageIndex=1, locator='epubcfi(/6/4)'`，三条都存在；再次传同一 locator 删除该条；页书签仍按页索引去重。
- `bookmarks reject out-of-range page`：`pageIndex < 0` 或 `>= page_count` 返回原列表。
- `hasPage and hasCover`：页面引用可查，`cover_path` 可查，库外不可查。

Run: `npm test -- tests/libraryStore.test.ts` → FAIL。

- [ ] **Step 2: 改 `src/shared/types.ts`**

按 Interfaces 增加类型和字段。`ComicSummary` 的新字段设为必填；同步更新所有构造 `ComicSummary` 的测试工厂和 `ipc.test.ts` 的 `comicRecord`，默认 `kind:'images'`、`epubMode:null`、`issue:null`。旧 `library.json` 的记录没有这些字段：给 `LegacyLibraryFile` 定义独立的旧记录类型（或让导入路径使用 `Omit<ComicRecord, 'locator' | 'kind' | 'epubMode' | 'issue'>`），不要让旧 JSON 的类型和 v5 记录混在一起。

- [ ] **Step 3: 改 `libraryStore.ts` 的 schema 与迁移**

`createSchema` 直接创建 v5 表；新增 `migrateV5()`：

```sql
ALTER TABLE comics ADD COLUMN kind TEXT NOT NULL DEFAULT 'images';
ALTER TABLE comics ADD COLUMN epub_mode TEXT;
ALTER TABLE comics ADD COLUMN locator TEXT;
ALTER TABLE comics ADD COLUMN issue TEXT;
```

`bookmarks` 用临时表复制、删除旧表、改名，再建：

```sql
CREATE UNIQUE INDEX idx_bookmarks_page
  ON bookmarks(volume_path, page_index) WHERE locator IS NULL;
CREATE UNIQUE INDEX idx_bookmarks_locator
  ON bookmarks(volume_path, locator) WHERE locator IS NOT NULL;
```

`initSchema` 对所有版本在最后调用 `migrateV5`（version 0 走 `createSchema`，不重复）。

- [ ] **Step 4: 实现 store 读写**

- `ComicRow`、`rowToSummary`、`getSnapshot`、`getComic` 增加新字段。
- `saveProgress` 增加 `locator: string | null = null`，SQL 同时更新 `locator`。
- `getBookmarks` 返回 `id/locator/label`，排序：`ORDER BY CASE WHEN locator IS NULL THEN page_index ELSE 0 END, created_at`。
- `toggleBookmark(folderPath, pageIndex, locator = null, label = null)`：有 locator 按 `(volume_path, locator)`，否则按 `(volume_path, page_index, locator IS NULL)`；校验页数用 `comics.page_count`。
- `rebuildKnownImages` 同时收集 `cover_path` 为非空的 cover 集合；`hasPage` 查页面集合，`hasCover` 查封面集合，`hasEpub` 查 `kind='epub'` 且路径匹配。
- `applyScan` 的新增字段可以先写默认值（`kind='images'`、`epub_mode=NULL`、`issue=NULL`），Task 5 再接入 `ScannedComic`。

- [ ] **Step 5: 更新调用点让 typecheck 通过**

- `preload`：`toggleBookmark` 传 4 个参数，`saveProgress` 传 5 个参数，新增 `readEpub` invoke。
- `ipc`：`bookmarks:toggle` 接收 locator/label，`progress:save` 接收 locator。
- `ipc.ts` 的 `comic:open` 先返回占位：`kind: comic.kind`、`epubMode: comic.epubMode`、`reader: 'pages'`、`pageCount: comic.pageCount`、`progress: comic.progress`、`isFinished: comic.isFinished`、`locator: comic.locator`。
- `ReaderView` 的 `api.toggleBookmark`/`saveProgress` 调用可保持原参数（可选参数）。
- `ipc.test.ts` 的 store mock 增加 `hasPage`/`hasCover`/`hasEpub`，保留 `hasImage`。

- [ ] **Step 6: 运行测试与类型检查**

Run: `npm test -- tests/libraryStore.test.ts tests/ipc.test.ts tests/seriesView.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 7: 提交**

```bash
git add src/shared/types.ts src/main/libraryStore.ts src/preload/index.ts src/main/ipc.ts src/renderer/src/components/ReaderView.tsx tests
git commit -m "feat: add sqlite v5 volume sources and locator bookmarks"
```

---

### Task 3: EPUB 包解析

**Files:**
- Create: `src/main/epubPackage.ts`
- Create: `tests/helpers/epub.ts`
- Test: `tests/epubPackage.test.ts`

**Interfaces:**
- Produces:
  - `interface EpubManifestItem { id; href; mediaType; properties; path }`
  - `interface EpubSpineItem { index; idref; item: EpubManifestItem }`
  - `interface EpubPackage { filePath; opfPath; opfDir; manifest: EpubManifestItem[]; spine: EpubSpineItem[]; coverPath: string | null; direction: 'rtl' | 'ltr' | null; layout: 'pre-paginated' | 'reflowable' | null; contentEncrypted: boolean }`
  - `readEpubPackage(filePath: string): Promise<EpubPackage>`
  - `readEpubEntry(filePath: string, entryPath: string): Promise<Buffer | null>`
  - `resolveEpubPath(baseDir: string, href: string): string`
  - `extractImageHrefs(markup: string): string[]`
  - `visibleText(markup: string): string`
  - `clearEpubPackageCache(): void`
- 依赖：`yauzl`、`fast-xml-parser`；dev：`yazl`、`@types/yauzl`、`@types/yazl`。

- [ ] **Step 1: 安装依赖**

Run: `npm install yauzl fast-xml-parser && npm install -D yazl @types/yauzl @types/yazl`
Expected: install succeeds.

- [ ] **Step 2: 写失败测试**

`tests/helpers/epub.ts` 用 `yazl` 生成最小 EPUB：

```ts
writeEpub(filePath, {
  mimetype: 'application/epub+zip',
  'META-INF/container.xml': containerXml('OEBPS/content.opf'),
  'OEBPS/content.opf': opf({ spine: ['page1.xhtml', 'page2.xhtml'], cover: 'cover.jpg' }),
  'OEBPS/page1.xhtml': '<html><body><img src="images/1.jpg"/></body></html>',
  'OEBPS/page2.xhtml': '<html><body><img src="images/2.jpg"/></body></html>',
  'OEBPS/images/1.jpg': pngBuffer,
  'OEBPS/images/2.jpg': pngBuffer,
  'OEBPS/cover.jpg': pngBuffer
})
```

`tests/epubPackage.test.ts` 断言：

- `readEpubPackage` 解析 `opfPath/opfDir`、manifest、spine 顺序、`coverPath`、`direction`、`layout`。
- `resolveEpubPath('OEBPS', '../Images/a.jpg')` 归一化为 `Images/a.jpg`；拒绝逃出 zip 根的 `../../etc`。
- `extractImageHrefs` 同时识别 `<img src>`、`<image href>`、`<image xlink:href>`；`visibleText` 去掉标签/script/style/实体后返回正文。
- `encryption.xml` 只有 IDPF/Adobe 字体混淆算法时 `contentEncrypted === false`；加密 XHTML 时为 true。
- 缺失 container/OPF 时抛错。
- `clearEpubPackageCache` 后再次读取仍正确。

Run: `npm test -- tests/epubPackage.test.ts` → FAIL。

- [ ] **Step 3: 实现 `epubPackage.ts`**

`yauzl.open` 用 Promise 包装；`readEpubEntry` 每次打开 zip、找到 entry、读流、关闭。`readEpubPackage` 缓存 `path + mtimeMs + size`。`fast-xml-parser` 配置 `ignoreAttributes: false`、`attributeNamePrefix: ''`，兼容 `@_href`/`href` 两种读法。OPF 路径相对 zip 根，manifest href 相对 OPF 目录；`resolveEpubPath` 用 `posix.normalize` 并拒绝 `..` 越界。

- [ ] **Step 4: 运行测试**

Run: `npm test -- tests/epubPackage.test.ts` → PASS。

- [ ] **Step 5: 提交**

```bash
git add src/main/epubPackage.ts tests/helpers/epub.ts tests/epubPackage.test.ts package.json package-lock.json
git commit -m "feat: parse epub packages"
```

---

### Task 4: PDF 元数据 + documentScanner

**Files:**
- Create: `src/main/pdfGlobals.ts`
- Create: `src/main/pdfDocument.ts`
- Create: `src/main/documentScanner.ts`
- Create: `tests/helpers/pdf.ts`
- Test: `tests/pdfDocument.test.ts`
- Test: `tests/documentScanner.test.ts`

**Interfaces:**
- Produces:
  - `getPdfPageCount(filePath: string): Promise<number | null>`
  - `getPdfPageSize(filePath: string, pageIndex: number, width = 1600): Promise<PageSize | null>`
  - `clearPdfDocumentCache(): void`
  - `interface DocumentScan { kind: 'pdf' | 'epub'; pageCount: number; pageRefs: string[]; coverPath: string | null; epubMode: EpubMode | null; issue: string | null }`
  - `inspectDocument(filePath: string): Promise<DocumentScan>`
  - `clearDocumentScanCache(): void`
- PDF 页尺寸：viewport 宽高按 `width` 缩放，高度上限 `MAX_DOCUMENT_HEIGHT = 16383`；只算尺寸，不栅格化。
- EPUB `images` 模式：去掉首尾连续非图片/纯文字项，剩余每项恰好 1 张图且可见文字 ≤ 20 字符；页引用只包含保留页。`fixed`/`reflowable` 的 `pageRefs` 为空，`pageCount` 为完整 spine 长度。
- issue 代码：`pdf-password`、`pdf-invalid`、`epub-drm`、`epub-invalid`、`epub-empty`。

- [ ] **Step 1: 安装依赖**

Run: `npm install pdfjs-dist @napi-rs/canvas && npm install -D pdf-lib`
Expected: install succeeds.

- [ ] **Step 2: 写失败 PDF 元数据测试**

`tests/helpers/pdf.ts`：

```ts
export async function writePdf(
  filePath: string,
  pages: { width: number; height: number }[]
): Promise<void>
```

用 `pdf-lib` 的 `PDFDocument.create()`、`addPage([w,h])`、`save()`。

`tests/pdfDocument.test.ts` 断言：

- 2 页 PDF `getPdfPageCount === 2`。
- 200×300 页 `getPdfPageSize(path, 0, 1000)` 返回 `{ width: 1000, height: 1500 }`。
- 300×9000 页在默认宽度下高度被限制为 16383 以内，宽高比保持。
- 越界页、损坏 PDF 返回 null。
- `clearPdfDocumentCache` 后重新读取仍正确。

Run: `npm test -- tests/pdfDocument.test.ts` → FAIL。

- [ ] **Step 3: 实现 `pdfGlobals.ts` 与 `pdfDocument.ts`**

`pdfGlobals.ts` 在导入 pdfjs 前把 `@napi-rs/canvas` 的 `DOMMatrix`、`ImageData`、`Path2D` 挂到 `globalThis`（只在缺失时）。`pdfDocument.ts` 用 `import('pdfjs-dist/legacy/build/pdf.mjs')`，`getDocument({ data, isEvalSupported: false, useSystemFonts: true })`；按 `path + mtimeMs + size` 缓存 document，重新打开前 `destroy()` 旧文档。捕获 `PasswordException` 映射 issue。

- [ ] **Step 4: 写失败 documentScanner 测试**

`tests/documentScanner.test.ts` 断言：

- PDF：`kind='pdf'`、`pageCount=3`、`pageRefs` 是 3 个 `pdf:` 引用、`coverPath` 是第 0 页、`issue=null`。
- 损坏 PDF：`kind='pdf'`、`pageCount=0`、`issue='pdf-invalid'`。
- EPUB 图片：spine 为 `title.xhtml`（纯文字）、`p1.xhtml`、`p2.xhtml`、`colophon.xhtml`（纯文字），两张图 → `epubMode='images'`、`pageCount=2`、页引用指向 p1/p2、封面是 OPF cover。
- EPUB reflowable：spine 全是文字 → `epubMode='reflowable'`、`pageCount=spine 长度`、`pageRefs=[]`。
- EPUB fixed：OPF `rendition:layout=pre-paginated`，中间页有文字/多图 → `epubMode='fixed'`、`pageRefs=[]`。
- 字体混淆 encryption.xml → `issue=null`；内容加密 → `issue='epub-drm'`。
- 空 spine → `issue='epub-empty'`；损坏 zip → `issue='epub-invalid'`。
- 同一文件连续调用命中缓存（用 `clearDocumentScanCache` 对比）。

Run: `npm test -- tests/documentScanner.test.ts` → FAIL。

- [ ] **Step 5: 实现 `documentScanner.ts`**

PDF 分支用 `getPdfPageCount` 和 `pdfPageRef`；EPUB 分支用 `readEpubPackage`、`readEpubEntry`、`extractImageHrefs`、`visibleText`。模式判定按设计第 7.3 节。`coverPath`：PDF 第 0 页；EPUB 优先 `epubCoverRef(file)`（OPF 有 cover），`images` 模式无 OPF cover 时用第一张保留页图，`fixed/reflowable` 无 cover 时为 null。

- [ ] **Step 6: 运行测试**

Run: `npm test -- tests/pdfDocument.test.ts tests/documentScanner.test.ts tests/epubPackage.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 7: 提交**

```bash
git add src/main/pdfGlobals.ts src/main/pdfDocument.ts src/main/documentScanner.ts tests/helpers/pdf.ts tests/pdfDocument.test.ts tests/documentScanner.test.ts package.json package-lock.json
git commit -m "feat: inspect pdf and epub volumes"
```

---

### Task 5: 扫描器接入文档卷 + store 持久化来源字段

**Files:**
- Modify: `src/main/scannerService.ts`
- Modify: `src/main/libraryStore.ts`
- Modify: `tests/scannerService.test.ts`
- Modify: `tests/libraryStore.test.ts`

**Interfaces:**
- Produces:
  - `ScannedComic` 增加 `pageCount: number`、`kind: ComicKind`、`epubMode: EpubMode | null`、`coverPath: string | null`、`issue: string | null`
  - `SUPPORTED_DOCUMENT_EXTENSIONS: ReadonlySet<string>`、`isSupportedDocumentFile(path: string): boolean`
  - `scanVolumePath(path: string): Promise<ScannedComic | null>`
  - `hasSupportedVolumeSource(path: string): boolean`
  - `scanComicFolder(dir: string): ScannedComic | null` 保留给图片目录（同步）
- `applyScan` 使用 `scanned.pageCount` 写 `page_count`，写 `kind/epub_mode/issue/cover_path`；`reader='epub'` 卷没有页引用也保留非 0 页数。
- `relinkComic` 更新来源字段；EPUB 阅读器卷保留原 `progress`/`locator`，图片/PDF 仍按页数重算进度。

- [ ] **Step 1: 写失败扫描器测试**

在 `tests/scannerService.test.ts`：

- `isSupportedDocumentFile` 支持 `.pdf`/`.epub`（大小写不敏感），拒绝 `.txt`/`.pdfx`。
- 混合系列：`SeriesA/Vol1` 图片、`SeriesA/第01卷.pdf`、`SeriesA/第02卷.epub` → 3 卷，`seriesPath` 都是 `SeriesA`；PDF/EPUB 的 `kind`、`pageCount`、`pageRefs` 正确。
- 监控根直接放 PDF → 单卷系列，`seriesPath === root`。
- 文档标题为文件名去扩展名；自然排序与图片卷混排。
- `scanVolumePath('/path/a.pdf')` 返回文档卷；`scanVolumePath` 对图片目录仍返回图片卷。
- 删除 PDF 后全量扫描不再产出；`hasSupportedVolumeSource('/path/a.pdf')` 在存在时为 true、删除后 false。
- 把原“`OnlyTxt` 含 `b.pdf` 不入库”的测试改为只含 `a.txt`；无效 PDF 另测为 issue 卷。

Run: `npm test -- tests/scannerService.test.ts` → FAIL。

- [ ] **Step 2: 实现扫描器**

`listDir` 增加 `documents`（`.pdf`/`.epub`，大小写不敏感，跳过隐藏/符号链接）。`scanWatchedRoot` 对每个目录先生成图片卷，再 `for (doc of documents) out.push(await docComicForFile(doc))`。`docComicForFile` 调 `inspectDocument`，`seriesPath = dirname(file)`。`rescanDirs` 同样处理并去重。`scanVolumePath` 对文件判断文档扩展名，对目录走 `scanComicFolder`。`hasSupportedVolumeSource` 对文件判断文档扩展名且存在，对目录判断 `hasSupportedImages`。

- [ ] **Step 3: 写失败 store 测试**

在 `tests/libraryStore.test.ts`：

- `applyScan` 写入 `kind='pdf'`、`epubMode=null`、`pageCount=3`、`issue=null`，页面引用是 `pdf:`。
- EPUB 阅读器卷：`scanned('/r/Series/Book.epub', [], ...)` 显式 `pageCount=10`、`kind='epub'`、`epubMode='reflowable'`；快照 `pageCount===10`，`getComic().imagePaths===[]`，`hasPage` 为 false。
- issue 卷：`pageCount=0`、`issue='pdf-invalid'`，`isMissing=false`。
- 缺失文档：先扫 PDF，再 `applyScan([], ['/r'])` → `isMissing=true`；EPUB issue 卷仍存在时不会被误标缺失。
- 重定位 PDF：旧路径缺失后 `relinkComic` 到新 PDF，保留 `sort_order`/书签/系列归属，更新 page refs/kind。
- 重定位 EPUB 阅读器卷：保留 `progress`/`locator`，不按页数重算。
- 更新 `scanned()` 测试 helper，默认补 `pageCount: images.length`、`kind:'images'`、`epubMode:null`、`coverPath: images[0] ?? null`、`issue:null`。

Run: `npm test -- tests/libraryStore.test.ts` → FAIL。

- [ ] **Step 4: 实现 store**

`ComicRow` 已含新列；`applyScan` 的 `update`/`insert` 写 `kind/epub_mode/issue/page_count`。封面选择：旧封面仍在新 `imagePaths` 中则保留，否则 `scanned.coverPath ?? imagePaths[0] ?? null`。`deletePages` 后只在 `imagePaths` 非空时插入。缺失判定用 `hasSupportedVolumeSource`。

`relinkComic` 按设计更新字段；把原来 `scanned.imagePaths.length === 0` 的拒绝改成 `scanned.pageCount === 0`，否则 EPUB 阅读器卷永远无法重定位。EPUB 阅读器卷保留原 `progress`/`locator`，只把 `lastPageIndex` clamp 到新 `pageCount - 1`；图片/PDF 仍按页数重算。`RelinkFailureReason` 的 `no-images` 文案同步改成“所选位置没有可读页面”。

- [ ] **Step 5: 运行测试与类型检查**

Run: `npm test -- tests/scannerService.test.ts tests/libraryStore.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 6: 提交**

```bash
git add src/main/scannerService.ts src/main/libraryStore.ts tests/scannerService.test.ts tests/libraryStore.test.ts
git commit -m "feat: scan pdf and epub volumes"
```

---

### Task 6: 资源缓存 + PDF 渲染

**Files:**
- Create: `src/main/assetCache.ts`
- Create: `src/main/pdfRenderer.ts`
- Test: `tests/assetCache.test.ts`
- Test: `tests/pdfRenderer.test.ts`

**Interfaces:**
- Produces:
  - `configureAssetCache(dir: string): void`
  - `assetCacheDir(): string`
  - `cachedWebp(keyParts: Array<string | number>, produce: () => Promise<Buffer>): Promise<string>`（返回缓存文件绝对路径）
  - `clearAssetCache(): void`
  - `renderPdfPage(filePath: string, pageIndex: number, width = 1600): Promise<{ filePath: string; width: number; height: number } | null>`
- 缓存键：`sha256(keyParts.join('\0'))`；写入临时文件后 rename；同键并发用 Map<string, Promise<string>> 去重。
- PDF 渲染：`MAX_DOCUMENT_HEIGHT = 16383`，PNG → `sharp(...).webp({ quality: 88 })`；输出尺寸取 canvas 宽高。

- [ ] **Step 1: 写失败缓存测试**

`tests/assetCache.test.ts`：

- `cachedWebp(['a', 1], produce)` 只调用 `produce` 一次；第二次直接返回同一路径。
- 并发两次调用只执行一次 `produce`。
- `clearAssetCache` 后文件删除，再调用重新生成。
- 写入的是合法 WebP（`sharp(path).metadata().format === 'webp'`）。

Run: `npm test -- tests/assetCache.test.ts` → FAIL。

- [ ] **Step 2: 实现 `assetCache.ts`**

默认目录用 `join(tmpdir(), 'itsuka-asset-cache')`，主进程启动时覆盖。`mkdirSync(..., { recursive: true })`；临时名加 `process.pid + random`；`renameSync`。读缓存前 `existsSync`。

- [ ] **Step 3: 写失败 PDF 渲染测试**

`tests/pdfRenderer.test.ts`：

- 2 页 PDF 第 0/1 页都能渲染，返回 WebP、尺寸与 `getPdfPageSize` 一致。
- 300×9000 页返回高度 ≤ 16383，宽高比误差 < 1px。
- 越界页、损坏 PDF 返回 null。
- 同一页第二次调用命中缓存（文件 mtime 不变，返回同一路径）。
- 渲染结果不是空白（读取中心像素不是纯白/透明；可用 `sharp(...).stats()`）。

Run: `npm test -- tests/pdfRenderer.test.ts` → FAIL。

- [ ] **Step 4: 实现 `pdfRenderer.ts`**

用 `getPdfDocument` 取页；`page.getViewport({ scale })`；`createCanvas(Math.ceil(vw), Math.ceil(vh))`；`page.render({ canvasContext: ctx, viewport })`；`canvas.toBuffer('image/png')`。`scale = min(width / viewport.width, MAX_HEIGHT / viewport.height)`。`cachedWebp` 的 key 包含文件 `mtimeMs/size/page/width`。

- [ ] **Step 5: 运行测试**

Run: `npm test -- tests/assetCache.test.ts tests/pdfRenderer.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 6: 提交**

```bash
git add src/main/assetCache.ts src/main/pdfRenderer.ts tests/assetCache.test.ts tests/pdfRenderer.test.ts
git commit -m "feat: render and cache pdf pages"
```

---

### Task 7: EPUB 页图/封面提取 + 页面源 + 协议

**Files:**
- Create: `src/main/epubReader.ts`
- Create: `src/main/pageSource.ts`
- Modify: `src/main/comicRequest.ts`
- Modify: `src/main/comicProtocol.ts`
- Modify: `src/main/index.ts`
- Test: `tests/epubReader.test.ts`
- Test: `tests/pageSource.test.ts`
- Modify: `tests/comicRequest.test.ts`
- Modify: `tests/comicProtocol.test.ts`

**Interfaces:**
- Produces:
  - `extractEpubPage(filePath: string, spineIndex: number): Promise<{ data: Buffer; width: number; height: number } | null>`
  - `extractEpubCover(filePath: string): Promise<{ data: Buffer; width: number; height: number } | null>`
  - `resolveAsset(ref: string, opts?: { width?: number }): Promise<{ filePath: string; width: number; height: number } | null>`
  - `getAssetSize(ref: string): Promise<PageSize | null>`
  - `getAssetSlice(ref: string, tile: number): Promise<{ data: Buffer; contentType: string } | null>`
  - `parseComicRequest(rawUrl): { kind:'file'; filePath; tile? } | { kind:'asset'; ref; tile?; width? } | { status: number }`
  - `interface ComicAccess { hasPage(ref: string): boolean; hasCover(ref: string): boolean }`
  - `installComicProtocol(access: ComicAccess): void`
- `comic://f` 仍服务图片；`comic://d` 服务文档/封面，支持 `?tile=N` 和 `?w=480`；`?w` 范围 1–4096。
- 主进程启动时 `configureAssetCache(join(app.getPath('userData'), 'page-cache'))`，`installComicProtocol({ hasPage: p => store.hasPage(p), hasCover: p => store.hasCover(p) })`。

- [ ] **Step 1: 写失败 EPUB 提取测试**

`tests/epubReader.test.ts`：

- 图片 EPUB 的 page 0/1 返回 `{ data, width, height }`，data 是 WebP，尺寸与源图一致（或等比）。
- SVG 页能转成 WebP。
- 封面返回宽度 480 的 WebP 和尺寸；无 cover 返回 null。
- 越界 spine、缺失图片、损坏 zip 返回 null。

Run: `npm test -- tests/epubReader.test.ts` → FAIL。

- [ ] **Step 2: 实现 `epubReader.ts`**

用 `readEpubPackage` + `readEpubEntry`。spine item 是图片直接读；XHTML/SVG 用 `extractImageHrefs` 取第一个，按 spine 项目录解析。`sharp(buffer, { density: 150 }).rotate().webp({ quality: 88 }).toBuffer()`，用 `sharp(...).metadata()` 返回宽高；封面 `resize({ width: 480, withoutEnlargement: true })`。函数只返回 WebP data + 尺寸，缓存由 `pageSource` 调 `cachedWebp` 做，避免两处重复缓存。

- [ ] **Step 3: 写失败 pageSource 测试**

`tests/pageSource.test.ts`：

- 图片路径 `getAssetSize` 返回 sharp 尺寸。
- PDF 页 ref `getAssetSize` 返回 `getPdfPageSize`；`resolveAsset` 返回缓存的 WebP。
- EPUB 页 ref `getAssetSize`/`resolveAsset` 返回图片尺寸/文件；同一 ref 第二次 `resolveAsset` 返回同一缓存路径。
- `epubcover` ref `resolveAsset({width:480})` 返回 480 宽。
- `getAssetSlice(ref, 0)` 对超高 PDF/EPUB 页返回 `image/webp` 且高度 ≤ 8192；越界返回 null。
- 未知 ref/不存在文件返回 null。

Run: `npm test -- tests/pageSource.test.ts` → FAIL。

- [ ] **Step 4: 实现 `pageSource.ts`**

`parseAssetRef` 分派：pdf → `renderPdfPage` / `getPdfPageSize`；epub → `extractEpubPage` + `cachedWebp`（宽度参数用 sharp resize）；epubcover → `extractEpubCover`。切片用现有 `sliceImage(filePath, tile)`。图片路径走 `getImageSize`。

- [ ] **Step 5: 写失败协议测试**

`tests/comicRequest.test.ts`：

- `comic://d/<encoded pdf ref>` → `kind:'asset'`，ref/page 正确。
- `?tile=2`、`?w=480` 解析；`tile=-1`、`tile=1.5`、`w=0`、`w=99999` → 400。
- 非法 ref → 400；`comic://other` → 400。

`tests/comicProtocol.test.ts`：

- `f` host 图片仍 200/403/404。
- `d` host 未授权 403；授权后 mock `resolveAsset` 返回缓存文件，200 且 `content-type: image/webp`。
- `d` + `tile` 调 `getAssetSlice`，不调 `net.fetch`。
- 越界 tile 404。

Run: `npm test -- tests/comicRequest.test.ts tests/comicProtocol.test.ts` → FAIL。

- [ ] **Step 6: 实现协议与主进程接线**

`comicProtocol` 的 `f` 分支保持现状但用 `access.hasPage`；`d` 分支校验 `hasPage || hasCover`，tile 走 `getAssetSlice`，否则 `resolveAsset` 后用 `net.fetch(pathToFileURL(filePath))`。`parseComicRequest` 用 `URL` + `decodeURIComponent`，非法编码返回 400。

- [ ] **Step 7: 运行测试**

Run: `npm test -- tests/epubReader.test.ts tests/pageSource.test.ts tests/comicRequest.test.ts tests/comicProtocol.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 8: 提交**

```bash
git add src/main/epubReader.ts src/main/pageSource.ts src/main/comicRequest.ts src/main/comicProtocol.ts src/main/index.ts tests
git commit -m "feat: serve pdf and epub pages through comic protocol"
```

---

### Task 8: IPC 打开卷、读取 EPUB、书签/进度/重定位

**Files:**
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/index.ts`
- Modify: `tests/ipc.test.ts`

**Interfaces:**
- `comic:open` 返回 `OpenComicResult`：
  - `reader = pages` 当 `kind` 是 `images`/`pdf`，或 `epubMode === 'images'`。
  - `reader = epub` 当 `kind === 'epub'` 且 `epubMode` 是 `fixed`/`reflowable`；`imagePaths=[]`。
  - `pageCount` 来自 `comic.pageCount`；`progress`/`isFinished`/`locator` 来自卷记录。
  - `nextVolume` 跳过 `isMissing` 和 `issue`。
  - `issue` 非空、`isMissing`、`pageCount===0` → null。
- `comic:readEpub(folderPath)`：校验 `store.hasEpub(path)`，`readFile` 后返回 `ArrayBuffer`；失败 null。
- `comic:relink`：PDF/EPUB 卷用 `openFile` + 类型过滤器，图片卷用 `openDirectory`；调用 `scanVolumePath`。
- `page:size` 接受页面引用，`store.hasPage(ref)` 后调 `getAssetSize`。
- `bookmarks:toggle`/`progress:save` 传 locator/label。

- [ ] **Step 1: 写失败 IPC 测试**

在 `tests/ipc.test.ts` 增加：

- 图片卷 `openComic` 返回 `reader:'pages'`、`kind:'images'`、`imagePaths`。
- PDF 卷返回 `reader:'pages'`、`kind:'pdf'`、`imagePaths` 以 `pdf:` 开头。
- EPUB images 返回 `reader:'pages'`、`kind:'epub'`、`epubMode:'images'`。
- EPUB reflowable 返回 `reader:'epub'`、`imagePaths:[]`、`pageCount=10`、`progress=0.42`、`locator='epubcfi(...)'`。
- issue/缺失/`pageCount=0` 返回 null。
- `nextVolume` 跳过 missing 和 issue，返回之后第一个可用卷。
- `readEpub` 对有效 EPUB 返回 ArrayBuffer，对非 EPUB/库外路径返回 null。
- `page:size` 对 PDF ref 调 `getAssetSize`；库外 ref 返回 null。
- `bookmarks:toggle` 把 locator/label 传给 store；`progress:save` 把 locator 传给 store。
- `comic:relink` 对 PDF 卷使用 `openFile` 属性；对图片卷使用 `openDirectory`。

Run: `npm test -- tests/ipc.test.ts` → FAIL。

- [ ] **Step 2: 实现 `ipc.ts`**

`comic:open` 先取 `comic`，按上表算 reader；`nextVolume` 用 `series.volumes.slice(index+1).find(v => !v.isMissing && !v.issue)`。`comic:readEpub` 用 `readFile`；`Buffer` 转 `ArrayBuffer` 时按 `byteOffset/byteLength` 切片。`comic:relink` 通过快照找 missing 卷的 `kind` 决定 dialog 属性。`page:size` 用 `getAssetSize`。`toggleBookmark`/`saveProgress` 校验 locator 是 string 或 null。

- [ ] **Step 3: 更新 preload 与主进程**

`preload` 的 `readEpub`、`toggleBookmark`、`saveProgress` 参数与 IPC 对齐。`main/index.ts` 无需额外处理（Task 7 已接线缓存/协议）。

- [ ] **Step 4: 运行测试**

Run: `npm test -- tests/ipc.test.ts` → PASS。
Run: `npm run typecheck` → PASS。

- [ ] **Step 5: 提交**

```bash
git add src/main/ipc.ts src/preload/index.ts src/main/index.ts tests/ipc.test.ts
git commit -m "feat: open pdf and epub volumes"
```

---

### Task 9: 图片阅读器适配文档页

**Files:**
- Modify: `src/renderer/src/components/ReaderPage.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx:249-311`
- Modify: `src/renderer/src/lib/useImageFallback.ts`
- Modify: `src/renderer/src/components/SeriesCard.tsx`
- Modify: `src/renderer/src/components/Coverflow.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/components/SeriesVolumesDialog.tsx`
- Modify: `src/renderer/src/api.ts`（Task 1 已改；这里只确认调用）

**Interfaces:**
- `ReaderPage` 增加 `onSize?(size: PageSize): void`；当 `size` 为空且 `isDocRef(path)` 时，挂载后调 `api.getPageSize(path)`，本地保存尺寸；加载普通图片成功后也调 `onSize`。
- `ReaderView` 的尺寸探测：`detail.kind === 'images'` 时保留现有全量分批；否则只探测初始页和前后各 2 页，其余交给 `ReaderPage.onSize`。
- `useImageFallback(path, opts?: { width?: number })`：第一次 `comicUrl(path, { width })`，失败后 `comicUrl(path, { tile: 0, width })`。
- 所有封面使用 `useImageFallback(path, { width: 480 })` 或 `comicUrl(path, { width: 480 })`。

- [ ] **Step 1: 改 `ReaderPage`**

用 `comicUrl(path, { tile })`；增加 `localSize` 和 `effectiveSize = size ?? localSize`；`tall` 用 `effectiveSize`。普通（非切片）图片 `onLoad` 取 `naturalWidth/naturalHeight` 调 `onSize`；切片分支不调 `onSize`，否则会把整页高度覆盖成 8192。`onError` 保持失败占位。对于 `isDocRef(path)` 且无 `size`，`useEffect` 调 `api.getPageSize(path)`，成功后 `setLocalSize` + `onSize`。

- [ ] **Step 2: 改 `ReaderView` 探测**

在尺寸探测 effect 里读取 `detail.kind`：

```ts
const isDocumentVolume = detail.kind !== 'images'
const near = isDocumentVolume
  ? [-2, -1, 1, 2]
  : [-1, 1]
```

文档卷只 `probe(target)` 和 `near`，不做 `rest` 全量循环；图片卷保持现有逻辑。`probe` 对 `isDocRef(index)` 直接 `await api.getPageSize(ref)` 并 `apply`，不创建 `<img>`；图片卷仍用 `<img>` 探测。`ReaderPage` 的 `onSize` 更新 `aspects`/`pageSizes`。

- [ ] **Step 3: 改封面组件**

`SeriesCard`、`Coverflow`、`LibraryView` 的 ContinueCard、`SeriesVolumesDialog` 的 VolumeThumb 都改用 `useImageFallback(path, { width: 480 })` 或 `comicUrl(path, { width: 480 })`。删除各自的 `failed` state/`useEffect`（保留 `useImageFallback` 的失败占位）。

- [ ] **Step 4: 类型检查与构建**

Run: `npm run typecheck` → PASS。
Run: `npm run build` → PASS。
手动打开图片卷确认封面、滚动、双页、超高图未回退。

- [ ] **Step 5: 提交**

```bash
git add src/renderer/src/components/ReaderPage.tsx src/renderer/src/components/ReaderView.tsx src/renderer/src/lib/useImageFallback.ts src/renderer/src/components/SeriesCard.tsx src/renderer/src/components/Coverflow.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/components/SeriesVolumesDialog.tsx
git commit -m "feat: adapt page reader for document refs"
```

---

### Task 10: EPUB 阅读视图与 App 路由

**Files:**
- Create: `src/renderer/src/components/EpubReaderView.tsx`
- Modify: `src/renderer/src/App.tsx`
- Modify: `electron.vite.config.ts`（如 epubjs 需要 `global`）
- Modify: `src/renderer/src/api.ts`（如需要类型导出）
- Modify: `package.json` / `package-lock.json`

**Interfaces:**
- `EpubReaderView({ detail, onExit, onOpenVolume }: { detail: OpenComicResult; onExit(): void; onOpenVolume(volumePath: string): void })`
- 加载：`api.readEpub(detail.folderPath)` → `const book = ePub(buffer)` → `await book.ready`；不要再手动 `book.open` 一次。
- 渲染：`book.renderTo(container, { width:'100%', height:'100%', flow:'paginated', spread:'auto', layout: detail.epubMode === 'fixed' ? 'pre-paginated' : 'reflowable', allowScriptedContent:false })`。
- 固定版式：`layout:'pre-paginated'`，方向优先级「localStorage → OPF → rtl」，顶部提供右开/左开。
- 可重排：`layout:'reflowable'`，`direction='ltr'`，字号 80–160%、纸色/护眼/夜间三主题；按卷存 localStorage。
- 进度：`relocated` 取 `cfi`、`location.start.index`、`location.atEnd`，`book.locations.percentageFromCfi(cfi)`；节流 1s 调 `api.saveProgress(folderPath, index, percentage, atEnd, cfi)`。
- 初始位置：`detail.locator` 优先；否则 `book.locations.generate(1600)` 后 `cfiFromPercentage(detail.progress)`。
- 目录：`book.loaded.navigation` 的 `toc`；`T` 打开，点击 `rendition.display(href)`。
- 书签：`B` 切换当前 CFI；列表显示 `label` + 百分比，点击 `rendition.display(locator)`。
- 键盘：`←/→`、`PageUp/PageDown`、`Space` 翻页；`G` 百分比跳转（locations 未就绪时禁用）；`T` 目录；`B` 书签；`Esc` 退出并 flush。
- 视觉：复用阅读器深色底/茶色/顶部底部渐变/进度条；chrome 常显，内容区避开顶部 98px/底部 84px。
- `App.tsx`：`detail.reader === 'epub'` 渲染 `EpubReaderView`，否则 `ReaderView`；`openVolume` 返回 null 时设置一条短暂提示。

- [ ] **Step 1: 安装 epubjs**

Run: `npm install epubjs`
Expected: install succeeds；若包不带类型，安装 `@types/epubjs`。

- [ ] **Step 2: 写最小加载/渲染**

先实现 loading/error、`book.open`、`renderTo`、初始 `display`、`book.destroy()`。用文字 EPUB fixture 手动确认能显示正文。

- [ ] **Step 3: 加进度、目录、书签**

实现 `relocated`、locations、TOC 面板、书签切换/列表、`saveProgress` flush。手动确认刷新后回到同一位置。

- [ ] **Step 4: 加字号、主题、方向、跳转**

实现 reflowable 字号/主题、fixed 方向、`G` 百分比跳转、键盘。fixed 不显示字号/主题。

- [ ] **Step 5: 接入 App**

`App.tsx` 根据 `detail.reader` 分支；`EpubReaderView` 的 `onExit` 回到书架并恢复焦点；`onOpenVolume` 与图片阅读器一致。

- [ ] **Step 6: 类型检查与构建**

Run: `npm run typecheck` → PASS。
Run: `npm run build` → PASS。
手动用文字 EPUB/固定版式 EPUB 验证目录、字号、主题、方向、书签、下一卷、刷新恢复。

- [ ] **Step 7: 提交**

```bash
git add src/renderer/src/components/EpubReaderView.tsx src/renderer/src/App.tsx electron.vite.config.ts src/renderer/src/api.ts package.json package-lock.json
git commit -m "feat: add reflowable epub reader"
```

---

### Task 11: 书架/卷选择标签、issue 状态、续读顺序

**Files:**
- Modify: `src/shared/seriesView.ts`
- Modify: `src/shared/comicMeta.ts`
- Modify: `src/renderer/src/components/SeriesCard.tsx`
- Modify: `src/renderer/src/components/LibraryView.tsx`
- Modify: `src/renderer/src/components/SeriesVolumesDialog.tsx`
- Modify: `src/renderer/src/components/Coverflow.tsx`
- Modify: `src/renderer/src/components/SettingsView.tsx`
- Test: `tests/seriesView.test.ts`

**Interfaces:**
- `continueTarget(series)` 直接使用 `series.volumes` 的数组顺序（store 已按 `sort_order` 返回），过滤 `isMissing` 和 `issue`；不再按标题重排。
- `seriesHasIssue(series): boolean`。
- `issueDisplayLabel(issue: string | null): string`：`pdf-password` → `PDF 已加密`，`pdf-invalid` → `PDF 无法读取`，`epub-drm` → `EPUB 有 DRM 保护`，`epub-invalid` → `EPUB 无法解析`，`epub-empty` → `EPUB 没有可读页面`，其他 → `无法打开`。
- `volumeStatus`：issue 优先返回 `无法打开`；否则保持已丢失/已读完/百分比/未读。
- `SeriesCard`：无 target 时区分 `全部卷已丢失` 与 `暂无可用卷`；`someIssue` 时 meta 加 `· 部分无法打开`。
- `LibraryView` ContinueCard：`kind==='epub' && epubMode !== 'images'` 时 meta 用 `已读 N%`，不显示页码；图片/PDF 保持页码。
- `SeriesVolumesDialog`：issue 卷显示类型标签 + `无法打开`，主按钮禁用；`handleOpen` 检查 `isMissing || issue`；缺失卷重定位仍可用；封面走 480 宽。
- `Coverflow`：issue 卷置灰但可选中；中间封面点击不打开。

- [ ] **Step 1: 写失败 `continueTarget` 测试**

在 `tests/seriesView.test.ts`：

```ts
const custom = series('/lib/custom', 'Custom', [
  volume('/lib/custom', 'Vol B', { progress: 0.4, lastReadAt: at(1) }),
  volume('/lib/custom', 'Vol A', { progress: 0, lastReadAt: null })
])
expect(continueTarget(custom)?.volume.folderPath).toBe('/lib/custom/Vol B')
expect(continueTarget(custom)?.index).toBe(0)
```

再加 `issue` 卷：`[{ issue:'pdf-invalid' }, { progress:0.5 }]` 只返回后者；全部 issue 返回 null。

Run: `npm test -- tests/seriesView.test.ts` → FAIL。

- [ ] **Step 2: 改 `seriesView.ts`**

删除 `sortedVolumes` 的标题排序，直接用 `series.volumes.map((volume,index)=>...)`。`available` 过滤 `!isMissing && !issue`。其余逻辑不变。

- [ ] **Step 3: 加 `issueDisplayLabel` / `seriesHasIssue`**

放在 `src/shared/comicMeta.ts` 或 `seriesView.ts`（保持现有导出风格；`issueDisplayLabel` 放 `comicMeta`，`seriesHasIssue` 放 `seriesView`）。

- [ ] **Step 4: 改 UI**

按 Interfaces 修改 `SeriesCard`、`LibraryView`、`SeriesVolumesDialog`、`Coverflow`。所有封面宽度 480；`aria-label` 包含类型/无法打开状态。

同时更新设置页和空书架文案：“一个系列文件夹下，每个直接包含图片的子文件夹、单个 PDF 或单个 EPUB 都会被识别为一卷；文件夹本身直接包含这些内容时视为单卷系列。” 把 `RELINK_MESSAGES['no-images']` 改成“所选位置没有可读页面。”

- [ ] **Step 5: 运行测试与类型检查**

Run: `npm test -- tests/seriesView.test.ts` → PASS。
Run: `npm run typecheck` → PASS。
Run: `npm run build` → PASS。

- [ ] **Step 6: 提交**

```bash
git add src/shared/seriesView.ts src/shared/comicMeta.ts src/renderer/src/components/SeriesCard.tsx src/renderer/src/components/LibraryView.tsx src/renderer/src/components/SeriesVolumesDialog.tsx src/renderer/src/components/Coverflow.tsx src/renderer/src/components/SettingsView.tsx tests/seriesView.test.ts
git commit -m "feat: surface pdf and epub volume states"
```

---

### Task 12: 打包、文档、全量验收

**Files:**
- Modify: `electron-builder.yml`
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-11-28-pdf-epub-support-design.md`（状态改为已确认，记录实现差异）
- Test: 手工验收 + 命令门禁

**Interfaces:**
- `asarUnpack` 增加 `node_modules/@napi-rs/**`、`node_modules/pdfjs-dist/cmaps/**`、`node_modules/pdfjs-dist/standard_fonts/**`。
- README 增加 PDF/EPUB、混合卷、文字阅读器、缓存位置、DRM/重排限制。

- [ ] **Step 1: 打包配置**

修改 `electron-builder.yml`：

```yaml
asarUnpack:
  - node_modules/sharp/**
  - node_modules/@img/**
  - node_modules/@napi-rs/**
  - node_modules/pdfjs-dist/cmaps/**
  - node_modules/pdfjs-dist/standard_fonts/**
```

- [ ] **Step 2: 建验收夹具**

在 `ITSUKA_FIXTURE_ROOT` 下建混合系列：

- 2 个图片卷。
- 3 页 PDF，其中一页 300×9000。
- 纯图片固定版式 EPUB（首尾各一个文字页）。
- 文字 EPUB（目录、封面、多章）。
- 固定版式但含文字/矢量排版的 EPUB。
- 一个损坏 PDF 或加密 EPUB。

- [ ] **Step 3: 开发模式手工验收**

逐项检查：

- 书架：封面、PDF/EPUB 标签、续读、卷顺序、下一卷。
- PDF：连续/单页/双页、缩放、书签、进度恢复、设封面、超高页切片。
- 纯图片 EPUB：同上。
- 文字 EPUB：目录、字号、三主题、进度恢复、书签跳转、下一卷。
- 固定版式 EPUB：方向、分页、进度、书签。
- issue 卷：显示无法打开，主按钮禁用，下一卷跳过。
- 打开 1000 页 PDF 时首屏不预渲染整本（观察 CPU/内存/网络请求）。

- [ ] **Step 4: 命令门禁**

Run: `npm test` → 全部通过。
Run: `npm run typecheck` → 通过。
Run: `npm run build` → 通过。
Run: `npm run dist` → 成功。

- [ ] **Step 5: 打包版验收**

用 `dist/mac-arm64/ItsukaComic.app/Contents/MacOS/ItsukaComic` + 独立 `ITSUKA_DATA_DIR` 启动，重复 Step 3 的 PDF/EPUB 主路径；确认 `app.asar.unpacked` 下有 `@napi-rs`、`sharp`、`pdfjs-dist` 资源。

- [ ] **Step 6: README 与设计文档**

README 增加：

```markdown
- 卷可以是图片文件夹、单个 PDF 或单个 EPUB；同一系列可混合。
- PDF 与纯图片 EPUB 走图片阅读器；文字/固定版式 EPUB 使用独立阅读视图。
- 文字 EPUB 支持目录、字号、主题、进度、书签。
- 加密/DRM 文档会标记为无法打开；缓存位于 userData/page-cache。
```

设计文档状态改为“已确认”，记录与实现的差异（如固定版式方向控制、continueTarget 修正）。

- [ ] **Step 7: 提交**

```bash
git add electron-builder.yml README.md docs/superpowers/specs/2026-11-28-pdf-epub-support-design.md
git commit -m "docs: package and document pdf epub support"
```

---

## 计划自审

- **Spec coverage:** 第 4–5 节由 Task 1/2 覆盖；第 6 节由 Task 2 覆盖；第 7 节由 Task 3/4/5 覆盖；第 8 节由 Task 4/6 覆盖；第 9 节由 Task 7 覆盖；第 10 节由 Task 7 覆盖；第 11 节由 Task 8 覆盖；第 12 节由 Task 9 覆盖；第 13 节由 Task 10 覆盖；第 14 节由 Task 11 覆盖；第 15 节由 Task 2 覆盖；第 16 节由 Task 12 覆盖；第 17 节由各任务测试 + Task 12 验收覆盖。
- **Type consistency:** `ScannedComic.pageCount/kind/epubMode/coverPath/issue` 在 Task 4/5 定义并在 Task 5 store 使用；`resolveAsset/getAssetSize/getAssetSlice` 在 Task 7 定义并在 Task 8 IPC 使用；`comicUrl` 在 Task 1 定义并在 Task 9 使用。
- **Review Focus:** 1000 页 PDF 懒加载（Task 9 + Task 12 手工）、超高图切片（Task 6/7 + Task 12）、EPUB 首尾文字页（Task 4）、字体混淆（Task 3/4）、CFI 恢复（Task 10/12）、自定义顺序（Task 11）、issue 下一卷（Task 8/11）。
