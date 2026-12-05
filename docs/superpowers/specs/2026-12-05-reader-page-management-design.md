# ItsukaComic — 阅读器页面管理设计（B 期）

- 日期: 2026-12-05
- 状态: 已确认（2026-12-05）
- 范围: 阅读器「上一卷 / 下一卷」边界提示；当前页逻辑隐藏、即时撤销、隐藏页恢复；页数/进度/书签/封面重映射
- 前置: v0.3.1 已发布；当前图片/PDF/纯图片 EPUB（`epubMode=images`）共用图片阅读器，`fixed/reflowable` EPUB 使用 epub.js 视图
- 后续: 本设计不包含页面排序、物理删除、文字 EPUB 章节隐藏

## 1. 目标

让读者在卷边界明确地选择是否切换卷，并能把封面、广告、重复页等从阅读序列中隐藏；隐藏页不进入页数、进度、书签和封面。

1. 卷末显示「下一卷」，卷首显示「上一卷」；点击或回车才切换，不自动跳。
2. 隐藏当前页（双页模式为当前跨页）；隐藏后立即离开阅读序列。
3. 隐藏页不影响可见页数、阅读进度、读完状态、书签列表和封面。
4. 隐藏后 6 秒内可撤销；之后可从「隐藏页」面板恢复单页或全部。
5. 隐藏状态跟随同盘系列移动和跨盘重联；扫描时清理已不存在的页引用。
6. 不新增运行时依赖。

## 2. 用户已确认的行为

- 卷边界由用户决定，不自动进入下一卷。
- 卷末/卷首用非阻塞提示卡，点击才切换。
- 「上一卷 / 下一卷」和「隐藏页」两个功能都做。
- 隐藏页即时撤销 + 隐藏页恢复。
- 隐藏页从页数、进度、书签、封面中完全消失（UI 层）。

## 3. 非目标 / 反目标

- 不删除磁盘图片、PDF 页或 EPUB 条目。
- 不做页面拖动排序、插入空白页、拆分/合并卷。
- 不做文字 EPUB 的章节隐藏；文字 EPUB 只有上一卷/下一卷。
- 不做 `epubMode === 'fixed'` / `'reflowable'` 的隐藏页；它们走 epub.js，没有稳定页 ref。只有 `epubMode === 'images'` 的纯图片 EPUB 走页式隐藏。
- 不做自动进入下一卷、自动连续阅读、跨系列跳转。
- 不做隐藏页的同步、导出或跨设备。
- 不改变临时 CBZ/ZIP 的阅读行为；临时查看不显示隐藏页/上下卷入口。
- 不把隐藏页做成“删除后不可恢复”。

## 4. 约束与现状

- 图片页 ref 是绝对路径；PDF 页 ref 形如 `pdf:<encoded path>#<index>`；纯图片 EPUB 页 ref 形如 `epub:<encoded path>#<spineIndex>`。
- `comic_pages(folder_path, page_index, path)` 保存完整页序列；扫描时整卷删除后重插。
- `comics.page_count`、`last_page_index`、`progress`、`cover_path` 当前都按完整页序列存储。
- `bookmarks.page_index` 是完整页序列索引；文字 EPUB 用 `locator`。
- `epubMode === 'fixed'` 和 `'reflowable'` 都走 `EpubReaderView`，`documentScanner` 对它们返回 `pageRefs: []`；只有 `epubMode === 'images'` 走 `ReaderView` 并有 `comic_pages`。
- `OpenComicResult` 已有 `nextVolume`，无 `previousVolume`。
- `ReaderView` 和 `EpubReaderView` 顶部目前都有常驻「下一卷」按钮；没有「上一卷」。
- `saveProgress` 接收阅读器传回的页索引和进度；`toggleBookmark` 接收页索引。
- 同盘移动/跨盘重联已有 `rewritePageRef` 和系列路径重写逻辑。

## 5. 总体行为

### 5.1 上一卷 / 下一卷

- 主进程按系列当前 `sort_order` 计算相邻卷，跳过 `isMissing`、`issue` 和不可读卷。
- `OpenComicResult` 增加 `previousVolume: { folderPath, title } | null`，与 `nextVolume` 对称。
- 图片 / PDF / 纯图片 EPUB（`epubMode=images`）：
  - 到达最后一页或最后一组跨页时，底部出现窄提示卡「下一卷：<标题>」。
  - 到达第一页或第一组跨页时，出现「上一卷：<标题>」。
  - 单页卷同时有上下卷时，同一张卡显示两个方向。
  - 卡片不遮挡正文关键区域，可关闭；关闭后离开边界再回来会重新出现。
  - 点击卡片按钮才切换；切换前 flush 当前进度。
- `epubMode=fixed/reflowable` 的 EPUB（epub.js 视图）：
  - 0% 时显示上一卷卡片；100% 时显示下一卷卡片。
  - 判断方式沿用现有进度：`location.start.index === 0 && displayed.page === 1` 视为开头；现有 `percentage >= 0.995` 视为结尾。
- 常驻工具栏「下一卷」按钮移除；边界卡片成为唯一入口。临时查看不显示卡片。
- 不引入“按 PageDown 自动打开下一卷”；边界卡片获取焦点后回车才打开。

### 5.2 隐藏页

- 仅图片、PDF、纯图片 EPUB（`epubMode === 'images'`）；`epubMode === 'fixed'` / `'reflowable'` 的 EPUB 使用 epub.js，没有稳定页 ref，只显示上下卷卡片，不显示隐藏页入口；临时压缩包也不显示。
- 阅读器工具栏增加「隐藏此页」按钮，快捷键 `H`（输入框/弹窗打开时不触发）。
- 单页/滚动模式隐藏当前页；双页模式隐藏当前跨页的两页。
- 隐藏后：
  - 当前页从阅读序列立即消失。
  - 若当前页被隐藏，停在下一张可见页；没有下一张则停到上一张。
  - 若隐藏后没有可见页，拒绝操作并提示「至少保留一页」。
- 隐藏后 6 秒内显示「已隐藏第 N 页 · 撤销」；撤销恢复刚隐藏的页。再次隐藏会替换上一条撤销提示。
- 工具栏在有隐藏页时显示「隐藏页 N」；打开面板可查看隐藏页、单页恢复、全部恢复。
- 隐藏页面板显示原始页码/文件名，不显示在正常阅读流中；不预渲染大图，使用轻量列表项即可。
- 隐藏页的书签：数据库保留，书签列表和计数中不显示；恢复页面后书签回到列表。隐藏页本身不能新增书签。
- 封面：如果当前封面页被隐藏，书架和系列卡使用第一张可见页；恢复后回到原封面。
- 进度/页数/读完：
  - 书架卡片、筛选、阅读器页码和进度都只按可见页计算。
  - 隐藏当前页后重新计算进度；停在新的当前可见页。
  - 隐藏后若当前页是最后一页，读完状态按新的最后一页重算。
- 隐藏页不参与上一卷/下一卷判断；卷本身仍有可见页即可继续。

## 6. 数据模型

### 6.1 SQLite v7

新增表：

```sql
CREATE TABLE hidden_pages (
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  page_ref TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (volume_path, page_ref)
);
CREATE INDEX idx_hidden_pages_page ON hidden_pages(page_ref);
```

- `comic_pages` 保留完整页序列，不物理删除隐藏页。
- `hidden_pages` 以稳定 page ref 标识隐藏页，不依赖当前可见索引。
- `SCHEMA_VERSION = 7`；v6→v7 迁移只建表，不改已有数据。
- v6→v7 前尽力备份为 `library.sqlite.v6.bak`；备份失败不阻塞迁移。
- 旧 v1–v6 自动迁移到 v7。

### 6.2 扫描与引用维护

- 扫描替换某卷 `comic_pages` 后，删除该卷中 page ref 已不存在的 `hidden_pages` 行。
- **扫描清理等同于隐式恢复**：被清理的 page ref 如果在替换前是隐藏页，删除后立即用 §10 的规则重算该卷的 `last_page_index` / `progress` / `is_finished`，避免书架显示旧页数。
- 同盘移动、系列改名、跨盘重联（无目标系列）：
  - `hidden_pages.volume_path` 随卷路径重写。
  - `hidden_pages.page_ref` 用现有 `rewritePageRef` 重写。
  - 与书签、封面、`comic_pages` 使用同一事务。
- 跨盘重联到已存在的目标系列（`relinkSeriesOntoExisting`）：
  - 匹配到的卷：按原始页索引把旧卷隐藏页映射到目标卷同索引页，写入目标卷的 `hidden_pages`；目标卷自己的隐藏页保留，两边做并集。
  - 未匹配的卷：随卷移动到目标相对路径，并重写 page ref。
  - 合并后对目标卷执行一次 §6.2 的清理 + §10 重算。
- `relinkComic`（单卷重定位）同样按原始页索引把旧隐藏页映射到新扫描页；映射不到则丢弃，然后清理 + 重算。
- 删除卷/清理丢失卷：靠外键级联删除隐藏页；若外键未开启，显式删除。
- 临时压缩包不写 `hidden_pages`。

## 7. 可见页映射

新增 `src/shared/hiddenPages.ts` 纯函数，主进程和测试共用：

```ts
export interface HiddenPage {
  pageRef: string
  label: string
  originalIndex: number
  hiddenAt: string
}

export function visiblePageRefs(
  pages: { path: string }[],
  hiddenRefs: ReadonlySet<string>
): string[]

export function visibleIndexForRaw(
  pages: { path: string }[],
  hiddenRefs: ReadonlySet<string>,
  rawIndex: number
): number

export function rawIndexForVisible(
  pages: { path: string }[],
  hiddenRefs: ReadonlySet<string>,
  visibleIndex: number
): number
```

规则：

- `visibleIndexForRaw`：原始页可见时返回它前面可见页数量；原始页被隐藏时优先返回其后第一张可见页，没有则返回前一张可见页。
- `rawIndexForVisible`：返回第 N 张可见页的原始索引；越界时夹到有效范围。
- 所有映射必须集中在这组函数，禁止在组件里各自计算。

### 7.1 公开数据

`ComicSummary` / `OpenComicResult` 暴露可见值：

- `pageCount` = 完整页数 - 隐藏页数。
- `lastPageIndex` = 当前原始页映射后的可见索引。
- `progress` = 现有进度；隐藏/恢复时按可见页重算。
- `bookmarks` = 原始书签映射到可见索引；隐藏页书签跳过。
- `coverPath` = 原始封面可见则用原封面；否则第一张可见页；没有可见页时为 null。
- `imagePaths` = 可见页 refs。
- `previousVolume` / `nextVolume` 照常。

内部 `ComicRecord` 保持完整页序列，供映射和恢复使用。

### 7.2 写入映射

- `saveProgress(folderPath, visibleIndex, progress, isFinished)`：主进程把可见索引映射回原始索引，写入 `last_page_index`；`progress` 和 `isFinished` 按阅读器传入的可见进度保存。
- `toggleBookmark(folderPath, visibleIndex)`：映射回原始索引后写入；`getBookmarks` 输出前映射到可见索引并过滤隐藏页。
- `setCover(folderPath, pageRef)`：只接受当前可见页。
- `hidePages` / `restorePages` 接收**当前可见页索引**作为锚点，不依赖可能滞后的 `last_page_index`；返回重算后的可见状态，阅读器据此更新本地页序列。
- 锚点无效时回退到存储的 `last_page_index` 映射结果。

## 8. API / IPC

`ComicApi` 新增：

```ts
getHiddenPages(folderPath: string): Promise<HiddenPage[]>
hidePages(
  folderPath: string,
  pageRefs: string[],
  currentVisibleIndex: number
): Promise<PageVisibilityResult>
restorePages(
  folderPath: string,
  pageRefs: string[],
  currentVisibleIndex: number
): Promise<PageVisibilityResult>
restoreAllHiddenPages(
  folderPath: string,
  currentVisibleIndex: number
): Promise<PageVisibilityResult>
```

```ts
export interface ComicPageState {
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  isFinished: boolean
  bookmarks: Bookmark[]
  hiddenPages: HiddenPage[]
}

export type PageVisibilityResult =
  | { ok: true; state: ComicPageState }
  | { ok: false; reason: 'invalid' | 'not-found' | 'last-page' }
```

通道：

- `comic:hiddenPages`
- `comic:hidePages`
- `comic:restorePages`
- `comic:restoreAllHiddenPages`

主进程再次校验参数：路径是字符串且属于可读卷；pageRefs 是非空字符串数组、去重、都属于该卷；`currentVisibleIndex` 是整数，越界时夹到 `[0, visiblePageCount - 1]`；隐藏后至少保留 1 张可见页；临时卷和非页式 EPUB 拒绝。

## 9. 阅读器 UI

### 9.1 边界提示卡

新增共享组件 `VolumeBoundaryPrompt`：

```ts
{
  previous: { folderPath: string; title: string } | null
  next: { folderPath: string; title: string } | null
  visible: boolean
  onOpen(folderPath: string): void
  onDismiss(): void
}
```

- 底部居中，位于底部工具栏之上；深色半透明卡片，茶杯色强调。
- 文案：`上一卷：<标题>` / `下一卷：<标题>`。
- 点击按钮：flush 当前进度后 `onOpenVolume`。
- 关闭按钮或 `Esc` 隐藏；不自动消失。
- `temporary` 卷不渲染。

### 9.2 图片 / PDF / 纯图片 EPUB（`epubMode=images`）

- `ReaderView` 把 `detail.imagePaths` 改为本地 `pages` 状态；`total`、spreads、页码、进度、书签都基于 `pages`。
- 工具栏新增：
  - 「隐藏此页」按钮（眼睛关闭图标），双页模式 aria-label 为「隐藏这两页」。
  - 有隐藏页时显示「隐藏页 N」按钮。
- `H` 隐藏当前页/跨页；隐藏前确认至少保留一页。
- 调用 `hidePages` 时传入当前实际可见索引（双页模式用跨页起始页），不要依赖未 flush 的进度。
- 隐藏成功后调用返回的 `state` 更新 `pages`、`pageCount`、`progress`、`bookmarks`、`hiddenPages`；滚动模式滚到新的 `lastPageIndex`。
- 撤销 toast 固定在底部工具栏上方，6 秒后消失；包含「撤销」按钮。
- 隐藏页面板使用现有 Dialog 样式；列表项显示 `第 N 页 · <文件名>` 和「恢复」；底部「全部恢复」。

### 9.3 文字 EPUB

- 不渲染隐藏页按钮/面板。
- 用现有 `percentage` 和 `location` 判断开头/结尾，渲染边界提示卡。
- 切换卷前 flush 保存。

## 10. 进度、书签、封面的重算

- 隐藏/恢复后，主进程：
  1. 读取完整页序列和隐藏集合。
  2. 用调用方传入的 `currentVisibleIndex` 映射到原始索引作为锚点；锚点无效时回退到存储的 `last_page_index`。若锚点页被隐藏，取下一张可见页，没有则上一张。
  3. `progress = pageStepProgress(visibleIndex, visiblePageCount)`；`isFinished = visibleIndex >= visibleCount - 1 && progress >= 0.99`。
  4. 写回 `last_page_index` 为映射后的原始索引、`progress`、`is_finished`；封面不写回，读取时回退。
- 扫描清理隐藏引用、`relinkComic`、`relinkSeries` 的重算使用存储的 `last_page_index` 作为锚点（没有阅读器当前页可用）。
- 恢复隐藏页时，若当前原始页在恢复页之后，可见索引增加；重新计算并写回。
- 书签保留原始索引；读取时映射/过滤，不做批量删除。
- 封面保留原始路径；读取时若隐藏则回退到第一张可见页。

## 11. 边界与错误

- 隐藏最后一页：返回 `last-page`，阅读器提示「至少保留一页」。
- 重复隐藏/恢复：幂等，不报错。
- 未知 page ref：忽略或返回 `invalid`；不崩溃。
- 卷变缺失/不可读：不显示边界卡和隐藏入口。
- `epubMode=fixed/reflowable` 没有隐藏页 API 入口；主进程仍拒绝非页式卷的隐藏请求。
- 扫描后 page ref 不存在：隐藏记录被清理，页重新可见。
- 数据库迁移失败：事务回滚，旧库保留；`.v6.bak` 尽力生成。

## 12. 测试

### 12.1 自动化

- `hiddenPages` 纯函数：可见序列、原始↔可见映射、隐藏首/中/尾、恢复后映射。
- `libraryStore`：
  - v6→v7 迁移、重复打开、备份文件；
  - 隐藏/恢复/全部恢复、最后一页拒绝、幂等；
  - 书架 `pageCount` / `lastPageIndex` / `progress` / `isFinished` / `coverPath` / `bookmarks` 可见值；
  - 同盘移动、系列改名、跨盘重联后隐藏引用跟随；
  - `relinkSeriesOntoExisting` 匹配卷的隐藏页并集、未匹配卷的移动；
  - `relinkComic` 按页索引映射隐藏页；
  - 扫描后不存在的 page ref 被清理，并同步重算进度/读完；
  - 删除卷级联删除隐藏页；
  - `epubMode=fixed/reflowable` 拒绝隐藏请求。
- `ipc`：
  - `previousVolume`/`nextVolume` 跳过缺失、issue、不可读卷；
  - 隐藏/恢复 API 参数校验、结果映射、临时卷拒绝。
- `ReaderView`/`EpubReaderView`：手动验收（项目没有 renderer 自动化测试环境）。
- 全量 `npm test`、`npm run typecheck`、`npm run build`。

### 12.2 手工验收

- 图片卷：卷首上一卷卡、卷末下一卷卡；点击切换；不自动跳。
- PDF / 纯图片 EPUB：同样边界卡；隐藏页可用。
- 固定版式 / 文字 EPUB：0%/100% 边界卡；不显示隐藏页入口。
- 隐藏单页、双页跨页、滚动模式当前页；撤销；隐藏页面板单页/全部恢复。
- 隐藏当前页后停到下一张可见页；隐藏最后一页后读完状态正确。
- 隐藏页书签消失、恢复后回来；隐藏封面后书架用第一张可见页。
- 同盘移动/重联后隐藏状态保留；扫描后不存在的隐藏引用清理。
- 临时压缩包无上下卷/隐藏页入口。
- 至少保留一页的拒绝提示。

## 13. 风险与取舍

- 页索引映射是本期最大风险；所有映射集中在 `hiddenPages.ts` 并覆盖测试。
- `comic_pages` 保留完整页序列，DB 会比物理删除稍大；换取可恢复和书签/封面保留。
- 隐藏页书签保留但不可见，恢复后回来；这比删除更安全，但“完全消失”是 UI 语义。
- `epubMode=fixed/reflowable` 不支持隐藏页；它们通过 epub.js 使用 CFI/章节定位，没有稳定页序列，强行做会破坏书签和进度。只有 `epubMode=images` 的纯图片 EPUB 走页式隐藏。
- 书架快照需要为有隐藏页的卷计算可见值；隐藏页通常很少，按隐藏卷集合做增量查询即可。
- 扫描更换 page ref 会让隐藏记录失效；这是有意取舍，避免隐藏记录指向错误页面。

## 14. 留给构建者的决定

- 边界卡片的具体尺寸、动画和出现/消失时机。
- 隐藏页面板的列表密度、是否显示缩略图。
- `H` 快捷键是否与未来快捷键冲突；如需可换成 `⌥H`。
- undo toast 的精确文案和 6 秒是否合适。
- `hidePages` / `restorePages` 的具体 SQL 和事务拆分。
- v6→v7 备份命名与清理策略。
- `EpubReaderView` 开头/结尾判断的 epub.js 细节。
- 可见值计算的缓存/查询优化。
