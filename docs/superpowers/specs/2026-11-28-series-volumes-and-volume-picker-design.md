# ItsukaComic — 系列/卷书架与卷选择弹框设计

- 日期: 2026-11-28
- 状态: 已确认（书架 A 方案与卷选择弹框的交互草图经用户确认）
- 范围: 系列/卷组织、书架、卷选择弹框、移除压缩包直读
- 后续: PDF/EPUB 放在路线图最后，本期不实现

## 1. 目标

把现有的“一本漫画 = 一个文件夹”升级为“一个系列 = 一个文件夹，系列下每个直接含图片的子文件夹 = 一卷”：

- 书架先看到系列：封面堆叠、系列名、总进度、快速续读。
- 点“全部 N 卷”从系列卡位置打开卷选择弹框；弹框内用 coverflow 展示所有卷，鼠标左右拖动换卷，点中间封面打开。
- 阅读进度仍按卷保存；系列进度由各卷汇总。
- 不再直接读取 CBZ/ZIP；漫画以解压后的图片文件夹进入书架。

## 2. 用户已确认的决定

- 书架上先看到系列，点进系列看卷。
- 每张系列卡的主按钮是快速续读，直接回到该系列上次读的那卷那页；不需要先打开弹框。
- 次按钮“全部 N 卷”打开弹框，弹框从这本书的位置展开。
- 弹框是 coverflow；按住封面左右拖动，松手吸附到最近一卷；点中间封面打开；支持边缘箭头和键盘 ←/→。
- 弹框支持 Esc、点背景、右上角关闭；关闭后焦点回到触发按钮。
- 移除 CBZ/ZIP 直读，原计划的 RAR/7z/TAR 不再做。
- PDF/EPUB 需要，但放在最后，本期不做。
- 现有 4 本漫画属于同一个系列；迁移时合并为一个系列，默认系列名取共同父目录名“漫画”，可编辑。

## 3. 数据模型

保留现有 SQLite 的 `comics` 表作为“卷”，新增 `series` 表；不重写卷表，降低迁移风险。

```ts
interface ComicSummary {          // 卷（沿用现有名称，减少改动）
  folderPath: string              // 卷文件夹，记录身份
  seriesPath: string              // 所属系列文件夹
  title: string                   // 文件夹名
  customTitle?: string | null     // 旧的卷级自定义名；新 UI 不编辑，但迁移保留
  author?: string
  coverPath: string | null
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
}

interface SeriesMeta {
  seriesPath: string
  title: string                   // 文件夹名
  customTitle?: string | null     // 系列名，可编辑
  author?: string
}

interface SeriesSummary extends SeriesMeta {
  volumes: ComicSummary[]         // 自然排序
}
```

`series` 表：

```sql
CREATE TABLE series (
  series_path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  custom_title TEXT,
  author TEXT NOT NULL DEFAULT ''
);
```

`comics` 增加 `series_path TEXT NOT NULL DEFAULT ''`、`sort_order INTEGER NOT NULL DEFAULT 0` 和 `idx_comics_series`。`comic_pages`、`watched_folders` 不变。`sort_order` 保存系列内的自定义卷顺序。

系列归属在扫描时写入卷记录，之后不随监控目录变化而重新推断；卷移动/重定位保留原 `series_path`。

## 4. 系列归属规则

- 一个卷 = 一个直接包含支持图片的目录（WebP/JPG/JPEG/PNG/GIF）。
- 卷的父目录 = 系列目录；`series_path = dirname(volumePath)`。
- 如果卷目录本身就是被监控的根目录，则它是单卷系列：`series_path = volumePath`。
- 示例：监控 `~/漫画`，其下有 `529142/` 等四个图片文件夹 → 一个系列 `~/漫画`，四个卷。
- 示例：监控 `~/漫画/SeriesA`，其下有 `Vol1/`、`Vol2/` → 系列 `SeriesA`，两卷。
- 示例：监控 `~/漫画/Foo`，Foo 直接含图片 → 单卷系列 Foo。
- 卷显示标题为 `customTitle ?? “第 N 卷”`，N 为系列内顺序位置；初始顺序按文件夹名自然排序，之后可在弹框里自定义。
- 新扫描到的卷追加到系列末尾；已有卷的 `sort_order` 在重扫和重定位时保持不变。
- 系列显示名为 `customTitle ?? 文件夹名`。系列作者可编辑，参与搜索。

## 5. 扫描与监控

- 扫描逻辑沿用现有的“递归找直接含图片的目录”，移除压缩包分支。
- `ScannedComic` 增加 `seriesPath`、`seriesTitle`；`scanWatchedRoot` 与 `rescanDirs` 按第 4 节写入系列归属。
- `applyScan` 同时 upsert `series` 行（保留已有自定义系列名/作者），更新卷的 `series_path`。
- 缺失标记仍按卷：受影响范围内没有图片的卷置 `is_missing = 1`，记录保留；系列没有任何卷时清理系列行。
- 重扫继续使用现有 watcher + 防抖；主进程按受影响的目录/系列重扫。实现可先按监控根全量重扫，保证正确性；后续再优化增量。

## 6. 书架

- 顶部继续阅读条：最近在读的系列 + 续读卷 + 页码/进度。
- 系列卡：
  - 最多 3 个卷封面堆叠；封面取自然排序靠前的卷，第一张为自定义封面或第一页。
  - 系列名、`N 卷 · 已读 X 卷`、当前卷进度、分段进度条（每卷一段）。
  - 主按钮：`接着看 · 第 N 卷` / `开始阅读` / `重读`，直接打开目标卷。
  - 次按钮：`全部 N 卷` 打开卷选择弹框。
  - 编辑铅笔：编辑系列名/作者。
  - 缺失：部分卷丢失显示“部分缺失”；全部丢失显示“已丢失”；已丢失系列不可打开。
- 筛选/排序/搜索：
  - 在读 = 系列未读完且至少有一卷读过/读过一部分。
  - 读完 = 所有卷已读完（丢失的卷不算读完）。
  - 搜索匹配系列名、系列自定义名、作者、卷文件夹名。
  - 排序：最近阅读（系列内最新 `last_read_at`）、添加时间（系列内最早 `added_at`）、标题。
- 统计以系列为单位；设置页显示每个监控文件夹下的系列数。

## 7. 卷选择弹框

- 触发：系列卡的“全部 N 卷”。
- 结构：
  - 顶部：系列名、`N 卷 · 已读 X 卷`、分段进度条；右上角关闭。
  - 中部：coverflow；中间卷放大、两侧旋转后退；左右箭头。
  - 底部：当前选中的卷标题/状态/`N / 总数`；主按钮。
- 交互：
  - 鼠标按住任意封面左右拖动，松手吸附到最近一卷；支持触摸板水平滑动（pointer events）。
  - 点中间封面打开；点两侧封面先转到中间；箭头和键盘 ←/→ 换卷；Enter 打开。
  - 主按钮文案随选中卷变化：当前卷是“接着看 · 第 N 卷”/“开始阅读”/“重读”；其他卷是“打开第 N 卷”。
  - 打开后关闭弹框并进入阅读器。
  - Esc、点背景、关闭按钮均可关闭；焦点回到触发按钮。
  - 弹框打开时锁定书架滚动。
- 缺失卷：coverflow 中置灰并标注“已丢失”；选中时主按钮禁用，显示“重新定位”/“移除记录”操作。
- 实现使用 Radix Dialog 负责焦点/键盘语义；coverflow 用 pointer events + CSS 3D transform；transform-origin 从触发系列卡的封面位置计算，做出“从书上展开”的进入效果。

## 7.1 自定义卷顺序

- 数据：`comics.sort_order`；SQLite v3 迁移为已有数据按文件夹名自然排序初始化。
- 新系列首次扫描时按文件夹名自然排序分配 0..n-1；后续新增卷追加到当前最大值之后。
- 弹框内「调整顺序」进入列表模式：每行显示封面、位置标题、状态；支持拖动行、上下箭头；保存调用 `series:reorderVolumes`。
- 保存前校验提交的路径恰好是当前系列的全部卷（无重复、无缺失、无额外路径）；不合法时拒绝且不改动。
- 顺序会影响：卷位置标题「第 N 卷」、继续阅读目标、系列封面堆叠、弹框 coverflow、阅读器标题。
- 重定位保留原 `sort_order`；删除卷不重排剩余卷（允许空号，新增卷按最大值追加）。
- 失败或取消不改变已保存顺序；保存成功后关闭弹框并通过书架通知反馈。

## 8. 阅读器与进度

- `openComic` 保持按卷路径打开；返回值增加 `seriesPath`、`seriesTitle`、`volumeTitle`。
- 阅读器标题显示“系列名 · 第 N 卷”；进度保存仍按卷路径。
- 读完判定不变；系列完成度由各卷汇总。
- 阅读器内“设为封面”仍设置当前卷封面；系列卡使用排序靠前卷的封面。

## 8.1 阅读器增强（v4）

- 快速跳页：点击底部页码或按 `G`，打开页码输入 + 滑块；在滚动/单页/双页模式下跳到目标页。
- 书签：`bookmarks` 表按卷保存页码；顶部书签按钮或 `B` 切换当前页；底部书签数打开列表，可跳转或移除。
- 每卷阅读记忆：模式、双页方向、缩放按卷存入 localStorage；再次打开该卷沿用，未设置的卷回退到全局默认。
- 下一卷：`openComic` 返回系列顺序中的下一个非缺失卷；阅读器顶部提供「下一卷」，打开时保留返回书架的焦点目标。
- 迁移：SQLite v4 新增书签表；v1/v2/v3 数据自动迁移。

## 8.2 超高图切片

- 单张图片高度超过 `MAX_TILE_HEIGHT = 8192px` 时，渲染层按纵向切片显示；每张切片由 `comic://f/<path>?tile=N` 从主进程按需裁切。
- 主进程用 `sharp` 读取尺寸和裁切，输出 WebP；单张切片不超过 8192px，避开 Chromium 的单纹理上限。
- 渲染层仍先尝试浏览器尺寸探测；探测失败时通过 `page:size` IPC 回退到主进程读取尺寸。
- 普通图片仍走原来的单文件 `comic://` 直传；切片只在超高页触发。封面/封面流解码失败时回退到 `?tile=0` 的第一片。
- sharp 作为生产依赖打包；原生模块通过 `asarUnpack` 解包。

## 9. 缺失、重定位、清理

- 卷文件夹丢失：卷置 `is_missing`；系列卡显示部分/全部缺失；弹框内可重新定位到新文件夹或移除记录。
- 重新定位保留该卷的进度、封面、读完状态；`series_path` 保持不变。
- 全部卷丢失的系列保留记录，显示“已丢失”；设置页可清理全部丢失卷。
- 移除监控文件夹时，删除其下未被其他监控根覆盖的卷；清理没有卷的系列。

## 10. 移除压缩包

- 删除 `src/shared/archive.ts`、`src/main/archiveReader.ts`、压缩包相关测试/夹具。
- 扫描、协议、IPC、渲染层移除 archive 分支；`comic://` 只服务库内文件。
- 移除 `yauzl`、`yazl` 及相关类型依赖。
- 设置页文案改为“每个直接包含图片的子文件夹会被识别为一卷；一个系列文件夹包含多卷”。

## 11. 迁移

- SQLite `user_version` 从 1 升到 2。
- 新增 `series` 表、`comics.series_path` 列和索引。
- 现有卷迁移：
  - 按 `dirname(folderPath)` 分组；同一父目录下有多卷的，合并为一个系列，`series_path = 父目录`。
  - 只有一卷的，视为单卷系列，`series_path = 该卷文件夹`，并把旧自定义名/作者迁移到系列。
  - 现有 4 本在 `~/漫画` 下 → 一个系列 `~/漫画`，标题“漫画”，四卷；监控文件夹从四个卷目录换成 `~/漫画`。
  - 保留每卷的进度、封面、读完状态、添加时间；卷显示为第 1–4 卷（按文件夹名自然排序）。
- 旧 `library.json` 导入路径同样走这个分组迁移。

## 12. 非目标

- PDF/EPUB（后续）。
- 在线漫画源、云同步、多窗口。
- 卷级自定义标题的新编辑入口（旧数据保留；新 UI 只编辑系列名/作者）。
- Windows/Linux 打包。

## 13. 测试

- shared：系列汇总/续读目标/筛选排序/搜索/分段进度；coverflow 数学（最近卷、位置 clamp、transform 参数）。
- 主进程：扫描系列归属、自然排序、缺失；store 迁移、series upsert、进度/封面/重定位、清理空系列；IPC 参数校验。
- 渲染层：coverflow 交互手测；书架/弹框用开发夹具 `ITSUKA_FIXTURE_ROOT` 人工验收。
- 全部通过 `npm test`、`npm run typecheck`、`npm run build`。
