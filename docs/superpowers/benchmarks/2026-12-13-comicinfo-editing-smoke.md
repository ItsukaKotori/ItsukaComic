# 应用内编辑 ComicInfo.xml 冒烟记录 — 2026-12-13

- 对象：分支 `tauri-comicinfo-edit`（`7db5b49`）的 release 构建（`npm run tauri:build`，ad-hoc 签名，`.app` 33.97 MiB）。
- 隔离：临时样本库（1 系列：`vol-a`（带 ComicInfo）、`vol-b`（无 ComicInfo）、`vol-c`（带未知元素/注释/子树）+ 1 PDF + 1 EPUB）与独立 `ITSUKA_DATA_DIR`，不触碰用户真实书库与正式数据。
- 结论：**单卷编辑（替换/追加/新建/保留未知内容）与写入后自动元数据刷新在 release GUI 中通过；批量写入弹窗的 GUI 流程未驱动（见末节），由 Rust/TS 自动化覆盖。**

## 自动化

```text
cargo test --manifest-path src-tauri/Cargo.toml   358 passed（新增 XML 单测 20、集成 10）
npm test                                           16 files / 211 tests passed
npm run typecheck                                  exit 0
npm run build:web                                  exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- XML 改写：新建（声明 + 规范顺序）、替换首个同名元素并删除重复、删除元素连同前导空白、按现有缩进追加、单行文件保持单行、未知元素/属性/注释/CDATA/子树原样保留、自闭合根展开、非法 XML/非 UTF-8 声明/控制字符/非法年份拒绝、转义、空补丁不写、结果必须能被应用解析器读回。
- 文件写入：新建与大小写不敏感复用既有文件名、无 `.tmp` 残留、保留 BOM、出错时原文件不变。
- 预览/批量：单卷改动列表（旧 → 新）、值相同 → 无需修改、目录缺失 / 非图片卷 / XML 损坏 / 非 UTF-8 报错、按卷顺序自动编号且跳过 PDF、批量写入报告、单卷失败不影响其它卷、非法年份整批拒绝。
- 扫描线程 job：写入后自动元数据（作者/年份）即时更新并推送快照；监控根之外的卷（重新定位过）按数据库系列路径显式重扫。
- 渲染层：单卷 diff 只发送改动字段（清空 = 删除）、批量补丁只含非空字段、年份校验、错误码文案、桥接路由四个命令。

## release GUI 冒烟（后台窗口，可访问性树驱动）

- 图片卷卷信息弹窗底部出现「编辑」；EPUB 卷弹窗没有「编辑」。
- 进入编辑模式后表单加载**文件原值**（标题/系列/作者/年份/语言/类型/标签），空字段为空，状态下拉为「未设置」。
- `vol-a`：改标题、填出版社 → 保存后文件只有 `<Title>` 变化并追加 `  <Publisher>讲谈社</Publisher>`，声明、缩进与其它元素逐字节不变；弹窗回到查看模式并显示新标题/出版社和「已写入 ComicInfo.xml。」。
- `vol-b`（无文件）：填标题、作者 → 新建 `<?xml version="1.0" encoding="utf-8"?>` + `<ComicInfo>`，两个字段按规范顺序写入。
- `vol-c`：只改年份 2018 → 2019 → `<!-- keep this comment -->`、`<CustomInfo attr="1">`、`<Pages><Page Image="0" /></Pages>` 原样保留。
- 不手动重扫，SQLite 中 `vol-b.author_auto` 已是新作者、`vol-c.year_auto` 已是 2019，系列自动年份同步。
- 顺带确认平铺视图侧栏已按卷计数（`5 / 5 卷`、图片 3 / PDF 1 / EPUB 1、标签各 5）。

## 评审修复后的补充冒烟（`b40fd1e` release 构建）

- 损坏的 `ComicInfo.xml`（缺少闭标签）→ 点「编辑」不进入编辑模式，弹窗内显示「ComicInfo.xml 无法解析，未写入」。
- `<?xml encoding="Shift_JIS"?>` 声明 → 显示「ComicInfo.xml 不是 UTF-8，未写入」。
- 正常卷进入编辑模式且未改动任何字段 → 「保存」为禁用状态。
- 同一轮代码改动另含：预览状态改由 XML 层实际结果决定（重复/空白元素也会显示为待写入）、写后刷新统一按数据库 `series_path`（重新定位卷不再产生幽灵系列）、写盘加 `sync_all`、CRLF 文件追加保持 CRLF、自闭合根保留属性、简介保留首尾空白、预览不再在持有数据库锁时读文件。

## 未自动化 / 未测量

- 批量写入弹窗（表单 → 预览 → 写入 → 报告）的 GUI 流程：**not driven** — 入口按钮标题以省略号结尾，后台自动化按策略拒绝点击，且测试窗口在另一个 Space，键盘事件不可达；预览/编号/失败续跑/自动元数据刷新由 Rust 集成测试覆盖，批量补丁与桥接由 TS 测试覆盖。
- 状态下拉、年份非法时的错误展示、批量弹窗的布局：**未在真实窗口观察**。
- 非前台窗口的截图多为空白（WKWebView 在被遮挡/另一 Space 时不合成），本轮以可访问性树与磁盘/SQLite 结果为证据。

## 工具备注

- 对 React 受控输入，`set-value` 需先 `click` 该字段再写入，否则写入不生效或落到已聚焦字段。
- 窗口位于另一 Space 时 `press-key`/`hotkey`/`type-text`（无元素）均不可达，只能用元素级动作。
