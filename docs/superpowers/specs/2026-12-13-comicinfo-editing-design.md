# 应用内编辑 ComicInfo.xml — 设计

## 意图

用户的书库全部是带 `ComicInfo.xml` 的图片卷。0.7.0 已经能**查看** ComicInfo 详情、能按 `<Title>` **重命名**卷目录，但修改内容仍要靠外部脚本（上一批 5 个文件就是脚本生成的）。这一版把元数据闭环补齐：在应用里看 → 改 → 存 → 书库自动更新，并可一次把系列级字段写进该系列的每一卷。

## 目标

- 卷信息弹窗可切换为编辑模式，修改后写回该卷的 `ComicInfo.xml`；文件不存在时新建。
- 系列编辑弹窗可把系列级字段一次写进该系列全部图片卷，执行前逐卷预览改动；可选按卷顺序自动写 `Number` / `Count`。
- 写入只改已知字段，文件里其它元素、属性、注释原样保留。
- 写入是原子替换；写入失败时原文件不变。
- 写入后书库立即刷新自动元数据（作者/年份/标签），不覆盖手动值。
- PDF/EPUB 卷不提供编辑（内嵌元数据不可写）。

## 非目标

- 不编辑 `PageCount`（以实际页数为准，弹窗继续只读显示）。
- 不修改 EPUB OPF / PDF 内嵌元数据。
- 不把重命名扩展到 PDF/EPUB：它们没有 `ComicInfo.xml`，`<Title>` 来源不成立；用户当前书库也没有 PDF/EPUB。
- 不做撤销/历史；不做 ComicInfo 校验（必填项、枚举值）。
- 不改写非 UTF-8 文件（如 Shift_JIS）：报错并保持原样。
- 不备份旧文件（原子替换 + 保留未知元素已覆盖主要风险）。

## 字段语义

可写字段（与解析器一致）：`Title`、`Series`、`Number`、`Count`、`Volume`、`Writer`、`Penciller`、`Publisher`、`Year`、`Summary`、`Genre`、`Tags`、`LanguageISO`、`Status`、`Format`。

补丁（patch）每个字段三态：

| 取值 | 含义 |
|---|---|
| `null` | 保持不变（不碰该元素） |
| `""` / `[]` | 删除该元素（含重复出现的同名元素） |
| 文本 / 非空数组 | 设为该值（替换首个同名元素，删除其余同名元素；不存在则在根元素末尾追加） |

- 单卷编辑：表单初始值取自当前文件；保存时只发送**改动过**的字段，未改动的字段为 `null`，文件对应位置字节不变。
- 批量写入：只发送非空输入；空输入为 `null`（保持各卷原值）。因此批量不能清空字段，清空在单卷编辑里做。
- `Genre` / `Tags` 以逗号数组传入；写入时逐项去首尾空白、丢弃空项、按大小写不敏感去重，以 `, ` 连接成一个元素文本。
- `Year` 非空时必须含 1900–2100 之间的 4 位年份，否则整卷报 `invalid-year`，不写入。
- 任意字段含 `\t\n\r` 以外的控制字符 → `invalid-character`，不写入。

## XML 改写规则

1. 把现有文件解析为保留原文的节点树（元素记录原始开/闭标签文本；文本、CDATA、注释、PI、声明、DOCTYPE 原样保留）。
2. 根元素必须是 `ComicInfo`（大小写不敏感），只能有一个；否则 `malformed-xml`，不写入。
3. 对每个要改的字段，在根元素的直接子节点里按标签名（大小写不敏感）查找：
   - 设值：首个同名元素替换为 `<Name>转义后的文本</Name>`，其余同名元素删除；没有则追加到根元素末尾，缩进跟随现有子元素（检测首个子元素前的空白；单行文件则不换行）。
   - 删除：删除全部同名元素及其紧邻的前导空白文本。
   - 保持：原样输出。
4. 文本转义 `& < >`；CDATA 原样保留在未改动的元素里。
5. 生成结果必须能被现有 `parse_comic_info_xml` 解析，否则视为 `malformed-xml`，不写入（自检，防止写出应用读不回的文件）。
6. 新建文件：`<?xml version="1.0" encoding="utf-8"?>` + 2 空格缩进的 `<ComicInfo>`，字段顺序 Title、Series、Number、Count、Volume、Writer、Penciller、Publisher、Year、Summary、Genre、Tags、LanguageISO、Status、Format。
7. 现有文件带 BOM 则保留 BOM；声明里的 `encoding` 不是 UTF-8（或缺失但内容不是合法 UTF-8）→ `unsupported-encoding`。
8. 结果超过 256 KiB → `too-large`。

## 写入与刷新

- 文件写入：在卷目录内写 `ComicInfo.xml.<uuid>.tmp`，`fs::rename` 覆盖目标；任何一步失败都删除临时文件并返回 `write-failed`，原文件不变。
- 文件名沿用现有大小写不敏感匹配；新建时用 `ComicInfo.xml`。
- 写入作为扫描工作线程上的一个串行 job 执行（与目录监听触发的重扫互斥），流程：逐卷写文件 → 刷新写过的卷 → 推送书库快照。
- 监控根内的卷走增量重扫（等价于监听到文件变化）；监控根之外的卷（曾重新定位到别处）按数据库里的 `series_path` 显式重扫，避免把卷目录当成新的系列根。
- 重扫只更新 `year_auto` / `author_auto` / 自动标签并重算系列自动元数据；手动值不动。
- 监听器随后收到的同一路径事件是幂等的空操作。

## 命令与契约

- `read_comic_info_form(folderPath)` → 表单原值（`present` / `error` + 15 个文本字段）。
- `write_comic_info(folderPath, patch)` → 单卷结果（report 里只有一条）。
- `preview_series_comic_info(seriesPath, patch, autoNumber)` → 每卷预览（改动字段列表 / 无需修改 / 错误）。
- `write_series_comic_info(seriesPath, patch, autoNumber)` → 报告（成功 / 无需修改 / 失败三组）。
- 批量范围：该系列 `kind = 'images'` 的卷，按 `sort_order` 排序；目录缺失 → `volume-missing`；非图片卷不参与。
- `autoNumber` 开启时，第 i 卷写 `Number = i`、`Count = 总卷数`（含之后写入失败的卷，按当前顺序编号）。
- 预览的每卷 `changes` 只列出实际变化的字段（`field`、`from`、`to`）；补丁后文件与原文件字节相同 → `unchanged`。

错误枚举：`invalid-value`、`invalid-year`、`invalid-character`、`malformed-xml`、`unsupported-encoding`、`too-large`、`volume-missing`、`not-image-volume`、`write-failed`。

## 用户体验

### 卷信息弹窗

- 图片卷弹窗底部增加「编辑」；PDF/EPUB 不显示。
- 进入编辑模式时通过 `read_comic_info_form` 读取**文件原值**（未经规范化/回退；多出的同名元素以逗号连接；带子元素的简介显示为空），文件缺失时表单为空；文件无法解析或非 UTF-8 时显示原因且不进入编辑。
- 编辑模式：两列表单（标题/系列通栏；编号/总数/卷号；作者/作画；出版社/年份；语言/状态/格式；类型/标签逗号文本；简介多行），底部「取消 / 保存」。
- 状态下拉：未设置、Unknown、Ongoing、Completed、Hiatus、Cancelled。
- 保存成功回到查看模式并刷新；失败在弹窗内显示原因，不离开编辑模式。
- 没有任何改动时「保存」不可用。

### 系列编辑弹窗

- 「卷目录」区块增加「把元数据写入全部卷…」。
- 弹窗两步：先填系列级字段（空 = 保持各卷原值）与「按卷顺序写入卷号」勾选 → 「预览改动」列出每卷的字段级旧 → 新 / 无需修改 / 错误 → 「写入 N 卷」→ 结果视图（成功 / 失败 / 无需修改，失败原因逐卷列出）。
- 可从预览返回修改；执行期间禁止关闭。

## 验收

- Rust 单元测试覆盖 XML 改写：新建、替换、删除、追加、重复元素、未知元素/属性/注释保留、CDATA 保留、BOM 保留、自闭合根、单行文件、非法输入、非 UTF-8。
- 集成测试覆盖：单卷写入后文件内容与解析结果；批量预览的改动/错误/自动编号；批量执行后自动元数据更新且手动值保留；写入 job 与重扫串行并推送快照。
- `tauriBridge` 路由测试覆盖三个新方法。
- 渲染层：弹窗表单 diff 只发送改动字段；年份校验；错误展示。
- README、CHANGELOG 同步。

## 留给实现决定

- 表单控件的具体布局与样式（沿用现有 `Button`/`inputClass` 风格）。
- 节点树数据结构的具体形态。
- 错误文案。
