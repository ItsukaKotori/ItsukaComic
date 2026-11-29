# ItsukaComic — 书架元数据与筛选设计（v0.3 A）

- 日期: 2026-11-29
- 状态: 已确认（2026-11-29）
- 范围: 系列元数据、自动提取、标签/年份/作者/状态/格式筛选、侧栏 UI、万卷级查找性能
- 前置: 现有系列/卷书架、SQLite v5、图片/PDF/EPUB 阅读器
- 后续: 阅读器页面管理（上/下卷、逻辑隐藏页）另立设计，不进入本期

## 1. 目标

书架从“按文件夹浏览 + 标题搜索”升级为“几千系列时仍能快速锁定想看的漫画”：

1. 系列可以有标签、年份、连载状态；作者继续保留。
2. 支持从 ComicInfo.xml、EPUB OPF、PDF 元数据和文件夹名自动提取，手动值优先且可恢复自动值。
3. 侧栏按标签、年份、阅读状态、格式、作者、系列状态逐层缩小；标签多选按“同时满足”。
4. 筛选与搜索、排序组合使用；结果即时更新。
5. 5,000 系列 / 20,000 卷规模下，筛选和滚动仍然可用。
6. 系列文件夹同盘改名/移动后，手动元数据、进度、书签保留；跨磁盘移动提供「重新关联系列」入口。

## 2. 用户已确认的决定

- 核心场景是“快速锁定想看的漫画”，不是批量整理。
- 先做 A（书架元数据与筛选），B（阅读器页面管理）另立设计。
- 筛选组：标签、年份区间、阅读状态、格式、作者、系列状态。
- 标签多选按 AND（同时满足）；不同筛选组之间也是 AND。
- 侧栏采用“可折叠筛选栏”（B 方案）：默认展开、记住展开状态；左侧 rail 精简为「书架 / 临时 / 设置」。
- 元数据策略：自动提取默认生效；手动编辑后该字段以手动值为准；提供“恢复自动值”。
- 系列年份取最早一卷的年份；标签取各卷并集；连载/完结状态只手动设置。
- v0.3 先做单系列编辑；批量编辑、标签全局重命名/合并延后。
- 系列身份：同磁盘改名/移动自动跟随；跨磁盘移动手动「重新关联系列」。不写隐藏 ID 文件。
- 不做合集/智能书架、去重、备份导出、全文搜索。

## 3. 非目标

- 阅读器上/下卷跳转、逻辑隐藏页、页面管理（B 期）。
- 用户自定义合集、智能书架、保存筛选条件。
- 批量选择系列并批量打标签/改年份。
- 标签全局重命名/合并/删除管理界面。
- 去重、重复文件检测、备份/恢复/导出。
- 卷级手动元数据编辑（本期只编辑系列级；卷级自动值参与聚合）。
- 多作者、评分、出版社、语言、阅读时长统计。
- 全文搜索、OCR、词典、批注。
- CBZ/ZIP 进入正式书架；压缩包仍是临时查看。
- 跨磁盘移动的自动识别；跨磁盘只提供手动重联。
- 往系列文件夹写隐藏 ID 文件；系列身份使用系统文件夹 ID。

## 4. 核心概念

### 4.1 有效值与自动值

每个可编辑字段都有“有效值”和“自动值”：

| 字段 | 自动来源 | 手动覆盖 | 有效值 |
|---|---|---|---|
| 标签 | 各卷元数据并集 | 有手动标签时完全替代自动标签 | 手动标签或自动标签 |
| 年份 | 各卷最早年份 / 文件夹年份 | 手动年份 | 手动年份，否则自动年份 |
| 作者 | 首卷非空作者 | 非空手动作者 | 手动作者，否则自动作者 |
| 系列状态 | 无 | 手动 | 手动状态，否则未知 |
| 系列名 | 文件夹名（现状） | 现有 `custom_title` | 现状不变 |

- 自动值只在扫描/重扫时更新，不覆盖手动值。
- “恢复自动值”清除手动覆盖，重新显示当前自动值。
- 手动标签为空表示“明确不要标签”，不回退到自动标签；需要单独记录 `tags_manual` 标志。
- 年份/作者清空表示回退到自动值；不额外记录“空手动值”。

### 4.2 系列状态

```ts
type SeriesStatus = 'ongoing' | 'completed' | null
```

- `ongoing` = 连载中，`completed` = 已完结，`null` = 未知。
- 只手动设置；不从 ComicInfo/EPUB/PDF 推断。

### 4.3 计算值

- **阅读状态**：沿用现有 `seriesIsReading` / `seriesIsFinished`；未读 = 可用卷都未开始。全部卷丢失的系列不进入阅读状态筛选；部分丢失只按可用卷判断。
- **格式**：系列内所有卷（含丢失卷）的 `kind` 集合；多于一种时为“混合”。
- **标签**：统一 trim、折叠空白、大小写不敏感去重；显示保留用户输入形式。

### 4.4 系列身份

- `series_path` 仍是当前路径，但不再唯一决定身份。
- 每个系列有一个稳定的 `series_id`（UUID），用于跨路径引用和未来功能。
- `folder_id` = `statSync(seriesPath, { bigint: true }).dev + ':' + ino`，用于识别同磁盘改名/移动；用 bigint 避免大 inode 精度丢失。
- 扫描时的匹配顺序：
  1. `series_path` 完全相同：更新 `folder_id` / `last_seen_at`。
  2. 路径不同但 `folder_id` 相同：判定为同盘改名/移动，执行路径重写。
  3. 都不匹配：创建新系列。
- 同盘改名/移动在同一个事务里重写：
  - `series.series_path`
  - `comics.series_path`、`comics.folder_path`
  - `comic_pages.volume_path`、`comic_pages.page_ref`
  - `comics.cover_path`
  - `bookmarks.volume_path`
  - `series_tags` / `comic_tags` 的路径引用
- 重写按“系列内相对路径”匹配卷；相对路径相同的卷保留进度、书签、封面和手动元数据。
- 跨磁盘移动（`dev` 不同）无法自动匹配：旧系列保留为丢失状态，新路径先作为新系列；提供「重新关联系列」把旧系列元数据/进度/书签迁移到新路径。
- 系列文件夹仍在但没有可读卷：保留已有 `series` 行但不进入书架快照；卷恢复后按路径/folder_id 重新匹配。不会为全新的空文件夹创建系列。
- 系列文件夹消失：保留 `series` 行和手动元数据，标记为丢失，供重联或手动清理；不自动删除。

## 5. 数据模型（SQLite v6）

### 5.1 series 增加

```sql
ALTER TABLE series ADD COLUMN series_id TEXT;
ALTER TABLE series ADD COLUMN folder_id TEXT;
ALTER TABLE series ADD COLUMN last_seen_at TEXT;
ALTER TABLE series ADD COLUMN year INTEGER;
ALTER TABLE series ADD COLUMN year_auto INTEGER;
ALTER TABLE series ADD COLUMN status TEXT;
ALTER TABLE series ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';
ALTER TABLE series ADD COLUMN tags_manual INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX idx_series_identity ON series(series_id);
CREATE INDEX idx_series_folder ON series(folder_id);
```

- `series_id`：稳定 UUID；迁移时生成，新建系列时生成。
- `folder_id`：`dev:ino`，同盘改名/移动的识别键；迁移后首次扫描填充。
- `last_seen_at`：最近一次扫描看到该系列的时间；用于丢失/清理判断。
- `year`：手动年份；`year_auto`：自动年份。
- `author`：现有手动作者；`author_auto`：自动作者。
- `status`：`ongoing` / `completed` / null。
- `tags_manual`：0 = 使用自动标签，1 = 使用手动标签（即使手动标签为空）。

### 5.2 标签表

```sql
CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TABLE series_tags (
  series_path TEXT NOT NULL REFERENCES series(series_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('manual', 'auto')),
  PRIMARY KEY (series_path, tag_id, source)
);

CREATE INDEX idx_series_tags_tag ON series_tags(tag_id);
```

- 自动标签和手动标签都保留；有效标签 = `tags_manual=1` 时的 manual 行，否则 auto 行。
- 这样“恢复自动值”不需要重新解析文件，直接切换 source。
- 标签名唯一（大小写不敏感）；后续标签重命名/合并可以复用这张表。

### 5.3 卷级自动元数据

```sql
ALTER TABLE comics ADD COLUMN year_auto INTEGER;
ALTER TABLE comics ADD COLUMN author_auto TEXT NOT NULL DEFAULT '';

CREATE TABLE comic_tags (
  volume_path TEXT NOT NULL REFERENCES comics(folder_path)
    ON DELETE CASCADE ON UPDATE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (volume_path, tag_id)
);

CREATE INDEX idx_comic_tags_tag ON comic_tags(tag_id);
```

- 卷级只存自动值；本期不提供卷级手动编辑。
- 重新扫描时按卷更新；系列自动值由卷级自动值聚合。
- 卷被移除时，级联删除其 `comic_tags`；系列自动值在下一次扫描/聚合时更新。

### 5.4 聚合规则

- `year_auto` = 所有卷 `year_auto` 中最早的非空年份；没有则尝试系列文件夹名年份；仍没有则为 null。
- `author_auto` = 按卷顺序第一个非空的“卷有效作者”；卷有效作者 = `comics.author`（旧数据/手动卷作者）非空时用它，否则用 `comics.author_auto`。
- 自动标签 = 所有卷 `comic_tags` 的并集（大小写不敏感去重）。
- 重算系列自动标签前，先删除该系列的 `source='auto'` 行，再写入新聚合；卷级 `comic_tags` 同理按卷先删后写。
- 手动标签、手动年份、手动作者、状态不被聚合覆盖。
- 丢失卷仍保留其已存自动元数据，继续参与年份/作者/标签和格式聚合；卷从库中移除时级联删除其自动元数据。
- 系列没有任何卷时，自动值为空；保留手动值；零卷系列不进入书架快照。

### 5.5 迁移与备份

- `SCHEMA_VERSION = 6`。
- v5 → v6：加列、建表、建索引；现有 `title` / `custom_title` / `author` / 进度 / 书签 / 卷顺序不变。
- 为现有每个 `series` 行生成 `series_id`（UUID），`folder_id` 先为 null，`last_seen_at` 为迁移时间；下一次扫描填充 `folder_id`。
- 现有非空 `series.author` 一律视为手动值，迁移不覆盖；`author_auto` 从空开始，下一次扫描填充。
- 迁移前 best-effort 备份：`library.sqlite.v5.bak`；备份失败不阻塞迁移，但记录日志。
- v1–v5 走现有迁移链，最后到 v6。
- 迁移后首次后台扫描会填充 `year_auto` / `author_auto` / `comic_tags`；不阻塞窗口显示。
- `deleteEmptySeries()` 改为：零卷系列保留行，但不进入快照；丢失系列保留行和手动元数据，供重联或手动清理。
- 迁移测试覆盖 v5→v6、空库、旧数据保留、UUID 唯一、备份文件存在。

### 5.6 路径重写与重新关联

同盘改名/移动：

- 扫描结果先做身份匹配，再执行常规 `applyScan`；避免先把新路径当新系列插入。
- 扫描时对已有 `series` 行做 `stat`/`folder_id`/`last_seen_at` 更新；不新发现空文件夹，因此不会为零卷新目录创建系列。
- `folder_id` 匹配成功后，在一个事务里按系列内相对路径建立“旧卷路径 → 新卷路径”映射。
- 重写 `comics.folder_path`、`comics.series_path`、`comic_pages.volume_path`、`comic_pages.page_ref`、`comics.cover_path`、`bookmarks.volume_path`，并更新 `series.series_path`。
- 页面引用按类型重写：
  - 图片：绝对路径前缀替换。
  - PDF：`pdf:<encoded path>#page` 中的路径部分替换。
  - EPUB 页/封面：`epub:<encoded path>#...` / `epubcover:<encoded path>` 中的路径部分替换。
- 相对路径找不到对应旧卷时，该卷按新增/丢失处理；不阻断整次重写。
- 重写后清理旧路径的 `series_tags` / `comic_tags` 悬空行。

跨磁盘手动重联：

- 新增 `series:relink`：旧系列路径 + 新系列文件夹。
- 扫描新文件夹，按相对路径匹配旧卷；至少一个匹配才允许重联。
- 匹配的卷迁移进度、书签、封面、手动元数据；不匹配的旧卷保留为丢失。
- 成功后刷新快照；失败返回明确原因（无匹配卷、目标已是其他系列、路径不可读等）。
- UI 入口：丢失系列卡片/设置中的“重新关联系列”。本期只做最小流程，不做批量重联。

## 6. 自动提取

### 6.1 来源与优先级

按卷类型：

| 卷类型 | 年份 | 作者 | 标签 |
|---|---|---|---|
| 图片文件夹 | ComicInfo `Year` > 文件夹/卷名年份 | ComicInfo `Writer` | ComicInfo `Genre` + `Tags` |
| PDF | PDF `CreationDate` / XMP 日期 | PDF `Author` | PDF `Keywords` + `Subject` |
| EPUB | OPF `dc:date` | OPF `dc:creator` | OPF `dc:subject` |

- 优先级：ComicInfo/OPF/PDF 结构化元数据 > 文件夹名年份。
- 只读取本地文件，不联网。
- 解析失败按“无自动值”处理，不阻塞扫描。

### 6.2 ComicInfo.xml

- 图片卷文件夹根部的 `ComicInfo.xml`；大小写不敏感匹配文件名。
- 解析 `ComicInfo.Series`、`Writer`、`Year`、`Genre`、`Tags`。
- `Genre` 和 `Tags` 都按逗号/分号拆分；忽略空项。
- 只读取元数据，不改变卷标题、封面或阅读顺序。
- 文件缺失/XML 损坏：该卷无自动元数据，不报错。

### 6.3 PDF

- 使用现有 `pdfjs-dist` 的 metadata 接口；只读 metadata，不渲染页面。
- `CreationDate` / `ModDate` 解析 `D:YYYY...`；年份范围 1900–2100。
- `Keywords` / `Subject` 按逗号/分号拆标签；`Author` 作为作者。
- 结果按 `path + mtime + size` 缓存；文件变化才重新读取。

### 6.4 EPUB

- 复用现有 `epubPackage` 的 OPF 解析；补充 `dc:creator`、`dc:subject`、`dc:date`。
- `dc:date` 取第一个 4 位年份。
- 多个 `dc:subject` 全部作为标签。
- 结果复用现有 package cache。

### 6.5 归一化

- 标签：trim、内部连续空白折叠为一个空格、去掉首尾标点、大小写不敏感去重；单标签最长 32 字符；每卷最多 30 个。
- 年份：整数 1900–2100；超出范围忽略。
- 作者：trim、折叠空白；最长 120 字符。
- 文件夹年份：匹配 `(19|20)\d{2}`；多个时取第一个；仅在没有结构化年份时使用。

## 7. 筛选与搜索

### 7.1 状态

```ts
interface SeriesFilterState {
  query: string
  tags: string[]            // AND
  yearMin: number | null
  yearMax: number | null
  includeUnknownYear: boolean
  includeUntagged: boolean
  reading: ('unread' | 'reading' | 'finished')[] // OR
  formats: ('images' | 'pdf' | 'epub' | 'mixed')[] // OR
  authors: string[]         // OR
  includeUnknownAuthor: boolean
  statuses: ('ongoing' | 'completed' | 'unknown')[] // OR
}
```

### 7.2 组合规则

- 不同筛选组之间 AND。
- 标签组内 AND：必须包含所有选中标签。
- 年份、阅读状态、格式、作者、系列状态组内 OR。
- 搜索词与所有筛选组 AND。
- 搜索匹配：系列名、系列标题、有效作者、有效标签、卷标题（沿用现有卷标题匹配）。
- 空筛选 = 全部系列。

### 7.3 未知值

- 年份为 null：只有勾选“年份未知”才出现。
- 作者为空：只有勾选“作者未知”才出现。
- 状态为 null：选择“未知”时出现。
- 没有任何标签的系列：标签组提供“无标签”选项，等价于“有效标签为空”；`includeUntagged` 控制。
- 全部卷丢失：不进入“未读 / 在读 / 读完”任何一组；未选择阅读状态时仍可见，标签/年份/作者/格式筛选照常。
- 部分卷丢失：阅读状态只按可用卷判断；“读完”要求所有卷都存在且已读完（沿用现有 `seriesIsFinished`）。
- 格式筛选使用所有卷的 `kind`（包括丢失卷），避免挂载盘离线时格式跳变。

### 7.4 计数

- 侧栏选项旁显示当前可见结果中的数量（例如“奇幻 12”）。
- 计数从当前筛选后的系列集合计算，不额外查询数据库。
- 选中项即使计数为 0 仍保留在已选 chips 中，便于取消。

### 7.5 排序

- 保留现有：最近阅读、添加时间、标题。
- 增加“年份（新→旧）”；年份为空的排在最后。
- 排序在筛选之后执行。

## 8. 侧栏与编辑 UI

### 8.1 布局

采用可折叠筛选栏：

```text
┌──────┬────────────────┬─────────────────────────────┐
│ rail │ 筛选栏 240px   │ 内容区                      │
│ 书架 │ 已选 chips     │ 书架标题 / 搜索 / 排序      │
│ 临时 │ 标签           │ 系列网格                    │
│ 设置 │ 年份           │                             │
│      │ 阅读状态       │                             │
│      │ 格式           │                             │
│      │ 作者           │                             │
│      │ 系列状态       │                             │
└──────┴────────────────┴─────────────────────────────┘
```

- rail 精简为「书架 / 临时 / 设置」；阅读状态移入筛选栏。
- 筛选栏默认展开；可收起；展开状态写入 localStorage。
- 宽度 ≥ 1100px 时筛选栏挤压内容区；< 1100px 时改为覆盖式抽屉 + 背景遮罩。
- 筛选栏可滚动；标签/作者列表内部可滚动，避免整栏无限长。
- 内容区顶部保留搜索框、排序、刷新。

### 8.2 筛选栏

- 顶部：标题「筛选」、已选数量、收起按钮、`清空全部`。
- 已选 chips：标签、年份区间、阅读状态、格式、作者、状态；每个可单独移除。
- 标签：
  - 多选，AND；选中标签固定在顶部。
  - 按当前可见数量降序，最多显示 12 个；`显示全部` 展开。
  - 标签超过 20 个时提供标签搜索框。
  - 提供「无标签」。
- 年份：
  - 快捷段：全部、2020s、2010s、2000s、1990s、更早。
  - 自定义起止年份输入；允许只填一端。
  - 「年份未知」开关。
- 阅读状态：未读 / 在读 / 读完，多选 OR。
- 格式：图片 / PDF / EPUB / 混合，多选 OR。
- 作者：可搜索列表，多选 OR；提供「作者未知」。
- 系列状态：连载 / 完结 / 未知，多选 OR。
- 空结果：显示「没有符合条件的系列」+ `清空筛选`。
- 筛选栏状态（选中的条件）写入 localStorage；应用重启后恢复；提供一键清空。
- 继续阅读卡只在目标系列符合当前完整筛选（含搜索）时显示；不符合时隐藏；空结果不显示。

### 8.3 系列编辑弹框

在现有 `MetadataDialog` 上扩展：

- 字段：系列名、作者、年份、系列状态、标签。
- 输入框只显示手动值；自动值作为 placeholder/提示显示，不直接写进输入框。这样只改年份不会把自动作者/自动标签冻结成手动值。
- 标签输入：chip 输入，Enter/逗号添加，Backspace 删除；自动补全已有标签；不允许空标签。
- 标签区有「使用自动标签」开关：
  - 开启时只读展示自动标签；保存时 `tagsMode: 'auto'`。
  - 关闭时把当前自动标签复制成可编辑 chips；保存时 `tagsMode: 'manual'`（即使清空，也表示明确不要标签）。
- 自动值提示：显示“自动：2018 · 作者名 · 奇幻, 冒险”。
- 年份/作者清空 = 回退自动值；标签通过开关恢复自动。
- 保存手动值后，后续扫描不覆盖。
- 保存后立即更新书架快照和筛选结果，不需要重启。
- 单系列编辑；本期不做批量。

## 9. 类型与 IPC

### 9.1 类型

```ts
type SeriesStatus = 'ongoing' | 'completed' | null

interface SeriesSummary {
  // 现有字段...
  year: number | null        // 有效年份
  status: SeriesStatus
  tags: string[]             // 有效标签
}

interface SeriesMetadataDetail {
  seriesPath: string
  customTitle: string | null
  author: string             // 手动作者（空 = 使用自动）
  year: number | null        // 手动年份（null = 使用自动）
  status: SeriesStatus
  tags: string[]             // 仅手动标签；tagsManual=false 时为空
  tagsManual: boolean
  autoYear: number | null
  autoAuthor: string
  autoTags: string[]
}

interface SeriesMetadataUpdate {
  customTitle: string | null
  author: string
  year: number | null
  status: SeriesStatus
  tags: string[]
  tagsMode: 'manual' | 'auto'
}

type SeriesRelinkFailure =
  | 'canceled'
  | 'missing'
  | 'not-found'
  | 'duplicate'
  | 'no-matching-volumes'

type SeriesRelinkResult =
  | { ok: true; movedVolumes: number }
  | { ok: false; reason: SeriesRelinkFailure }
```

- `SeriesSummary.author` 继续表示有效作者。
- 自动值详情只在打开编辑弹框时读取，避免快照膨胀。
- `SeriesSummary` 不需要暴露 `series_id`；UI 用 `seriesPath` 定位。

### 9.2 IPC

- `series:metadata`：读取 `SeriesMetadataDetail`。
- `series:update`：扩展现有更新，接收 `SeriesMetadataUpdate`：
  - `tagsMode: 'auto'` 表示恢复自动标签；`tags` 忽略。
  - `year: null` / `author: ''` 表示回退自动值。
  - 更新后广播 `library:changed`。
- `series:relink`：旧系列路径 + 新系列文件夹；返回 `SeriesRelinkResult`。
  - 目标已是其他系列、无匹配卷、路径不可读时拒绝。
  - 成功后广播 `library:changed`。
- 现有 `series:update` 调用方（MetadataDialog）同步升级。
- `library:get` 返回的快照包含有效元数据；不包含自动值详情。

## 10. 性能

- 目标：5,000 系列 / 20,000 卷；筛选纯计算 < 50ms；侧栏交互无阻塞。
- 系列网格在可见数量 > 200 时虚拟化；只渲染视口附近卡片。
- 筛选纯函数放在 `src/shared`，用 memoized 输入；避免每次渲染重建标签集合。
- 自动元数据按 `path + mtime + size` 缓存；窗口聚焦触发的全量扫描只解析变化的卷。
- 快照只带有效元数据和标签数组；自动值详情按需读取。
- SQLite 索引覆盖 `series_tags(tag_id)`、`comic_tags(tag_id)`、`comics(series_path)`、`series(folder_id)`。
- 系列身份匹配只对系列文件夹做一次 `statSync`，不额外遍历卷文件；路径重写用单事务。
- 迁移和首次元数据填充在后台完成；窗口先显示。

## 11. 测试与验收

### 11.1 单元/集成

- 元数据解析：ComicInfo、EPUB OPF、PDF metadata、文件夹年份、损坏/缺失文件。
- 归一化：trim、空白折叠、大小写去重、长度/数量上限、年份范围。
- 聚合：并集标签、最早年份、首卷作者、缺失卷、空系列、丢失卷元数据保留。
- 迁移：v5→v6、v1–v4 链、旧数据保留、UUID 唯一、备份文件。
- 系列身份：同盘改名/移动、跨盘无匹配、零卷保留、路径冲突、folder_id 更新。
- 路径重写：图片/PDF/EPUB 页面引用、封面、书签、进度、手动元数据、标签引用。
- 跨盘重联：相对路径匹配、部分缺失、目标已是其他系列、无匹配卷。
- 筛选：标签 AND、组间 AND、组内 OR、年份区间、未知年份/作者/状态、无标签、阅读状态、格式、搜索匹配标签、全丢失系列。
- 计数：当前结果数量；选中项计数为 0 仍保留。
- IPC：读取详情、更新手动值、恢复自动标签、重联、广播快照。
- 编辑契约：只改年份不冻结自动作者/标签；标签自动/手动开关。
- 性能：5,000 系列合成数据筛选 < 50ms。

### 11.2 手工验收

- 5,000 系列合成书架：侧栏筛选即时；滚动流畅。
- 标签多选 AND；年份区间；组合筛选；清空。
- 筛选栏展开/收起/重启后状态保留。
- 自动提取：ComicInfo、EPUB、PDF、文件夹年份各一例。
- 手动改标签/年份/作者/状态后重扫不覆盖；“恢复自动值”生效。
- 编辑后书架和筛选立即更新。
- 同盘重命名系列文件夹：标签/年份/状态/进度/书签/封面仍在；卷顺序不变。
- 跨盘移动系列文件夹：旧系列标记丢失；使用“重新关联系列”后元数据和进度恢复。
- 零卷系列不显示；卷恢复后元数据还在。
- 既有图片/PDF/EPUB 阅读、书签、进度、卷顺序无回归。
- 迁移前备份存在；旧数据可打开。

## 12. 构建顺序（高层）

1. 系列身份：`series_id` / `folder_id`、同盘路径重写、跨盘重联骨架、测试。
2. SQLite v6 迁移 + 备份 + store 查询/更新 + 测试。
3. 卷级元数据提取（ComicInfo/PDF/EPUB/文件夹）+ 聚合 + 测试。
4. 共享筛选类型 + 纯函数 + 测试。
5. IPC/快照/编辑弹框。
6. 侧栏 UI + 筛选状态 + 虚拟化网格。
7. 手工验收、文档、打包。

## 13. 风险与取舍

- 自动标签可能噪声大；用“自动默认 + 手动覆盖 + 恢复自动”兜底。
- PDF 元数据解析成本高；按文件戳缓存，只在变化时读取。
- 标签会膨胀；v0.3 用自动补全和归一化控制，全局重命名/合并延后。
- 5,000 系列网格虚拟化会改动现有书架布局；先做纯筛选，再接入虚拟化。
- 快照变大；只带有效值，自动详情按需读取。
- 迁移是不可逆的；迁移前备份，测试覆盖旧库。
- 年份“最早一卷”对长篇系列可能偏早；筛选按系列起始年，符合“从哪年开始”的直觉。
- `dev + inode` 只在同一文件系统可靠；跨盘移动需要手动重联，复制文件夹会被视为新系列。
- 路径重写涉及页面引用、书签、封面和标签引用；必须单事务、可测试，避免半更新。
- 零卷/丢失系列保留行会让 DB 变大；提供手动清理，不做自动删除。
- 旧 `series.author` 全部视为手动，已有库可能不会用自动作者覆盖；这是保守选择，避免误删用户数据。

## 14. 留给构建者的决定

- 标签计数是全局还是当前筛选结果（本期建议当前结果）。
- 年份用快捷段 + 输入还是双滑块。
- 虚拟化用 `VirtuosoGrid` 还是分页/分批渲染。
- 标签输入的具体交互和自动补全排序。
- PDF metadata/XMP 的解析深度。
- 系列作者多卷不一致时的选择（本期建议首卷非空）。
- 是否增加“年份（新→旧）”排序之外的年份展示格式。
- “重新关联系列”入口放在系列卡、设置页还是丢失系列列表。
- 零卷/丢失系列的清理入口和保留时长。
- 路径重写遇到旧/新卷相对路径冲突时的具体处理。

## 15. 与 B 期的边界

B 期（阅读器页面管理）另立设计，包含：

- 上/下卷快速跳转（图片/PDF/EPUB 阅读器）。
- 当前页逻辑隐藏、即时撤销、已隐藏页恢复。
- 隐藏页从页数/进度/书签/封面中完全消失。
- 稳定 page ref、隐藏页表、进度/书签重映射。

本期 A 不修改阅读器页面序列、不新增隐藏页表；B 期再做 schema 变更。
