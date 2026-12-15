# 阅读统计冒烟记录 — 2026-12-15

- 对象：分支 `tauri-reading-stats` 的 release 构建（ad-hoc 签名，`.app` 34.54 MiB）。
- 隔离：临时书库（1 系列 1 卷，读完种子会话后清空书架保留历史）与独立 `ITSUKA_DATA_DIR`，不触碰用户真实书库与正式数据。
- 结论：**schema 升到 v9、设置面板「阅读统计」区块渲染与汇总（今日 / 本周 / 累计 / 读完卷数 / 14 天图表 / 最近记录）在 release GUI 中通过；实时计时与上报因后台窗口无法获得焦点未在 GUI 中触发，由自动化测试覆盖。**

## 自动化

```text
cargo test --manifest-path src-tauri/Cargo.toml   403 passed（新增 reading_log 3、v8→v9 迁移与库结构断言）
npm test                                           19 files / 241 tests passed（新增 readingStats 10）
npm run typecheck                                  exit 0
npm run build:web                                  exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- `record_session` 校验：秒数须在 1–86400、时间戳格式合法、结束不早于开始、卷必须在库；写入的 `series_path` 取自数据库而非前端。
- 会话按开始时间倒序、`started_at >= since` 过滤、累计时长；删除卷后历史时长仍保留（无外键）。
- 迁移链：全新库建 v9（含 `reading_sessions` 与一个索引）；v7 → v9、v8 → v9；v8 迁移前写 `library.sqlite.v8.bak`；v1–v8 每个入口版本都链到同一套 v9 表/索引；高版本（v10）仍拒绝打开；`hidden_pages`/`settings`/`reading_sessions` 步骤可重复执行。
- 计时器：只在活跃采样时累计、暂停不计、单次采样封顶 60 秒、累计满 5 秒才成段并重置窗口、整秒取整。
- 汇总：按本地日历日切分今日/最近 7 天/14 天补零柱状数据；`formatDuration` 中文格式；桥接路由 `record_reading_time` 与 `get_reading_stats`。

## release GUI 冒烟（后台窗口，可访问性树驱动）

- 首次启动后 `PRAGMA user_version` = 9，`reading_sessions` 表已建。
- 向临时库种入 4 条会话（今日 10 分钟、昨天 30 分钟、8 天前 20 分钟、更早 15 分钟），重启并打开设置面板：
  - 「今日 10 分钟」「本周 40 分钟 · 累计 1 小时 15 分 · 读完 0 卷」，与预期一致（8 天前和更早的只计入累计）。
  - 14 天图表有 14 根柱，横轴标 `12-02` 与 `今天`。
  - 最近记录列出 3 条（14 天窗口内）：`vol-1 今天 · 10 分钟 / 今天 · 30 分钟 / 1 周前 · 20 分钟`；卷已从书架清空时仍按路径最后一段显示名称。
- 书架为空时仍可通过空书架按钮进入设置并查看统计。

## 未自动化 / 未测量

- 真实阅读 10 秒以上触发 `record_reading_time`：后台窗口 `document.hasFocus()` 为 false，计时器不会累计；需要前置窗口的真实阅读才能端到端观察。计时逻辑与写入由单测/集成测试覆盖。
- 「读完 N 卷」在真实读完卷后的变化：本次种子书架被清空（`读完 0 卷`）；由快照字段直接计算，无单独测试。
- 14 天柱状图在 14 天全是零或全部满格时的视觉效果：未观察。
