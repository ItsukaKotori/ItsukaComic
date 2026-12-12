# Tauri 书库交互冒烟记录 — 2026-12-12

- 对象：Plan 3（书库交互）分支 `tauri-interactions`，基线 `3363282` + 桥接提交。
- 结论：**通过**（服务层与桥接层自动化验证；GUI 点击未自动化）。
- 覆盖：元数据/标签/卷顺序、书签/进度、隐藏页与可见快照、重联/删除/封面、`openComic` 与相邻卷、全部交互命令与 React 桥接。

## 自动化结果

```text
cargo test --manifest-path src-tauri/Cargo.toml   194 passed
npm test                                           49 files / 712 tests passed
npm run typecheck                                  exit 0
npm run build                                      exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

新增/更新的关键用例：

- `library_metadata`：missing vs null、越界年份/状态、手动标签在 auto 重算后保留、`tagsMode` 切换、卷顺序精确集合校验。
- `library_bookmarks`：可见序↔原始序、隐藏书签过滤、locator 书签、进度夹取与 `last_read_at`。
- `library_hidden`：最后可见页拒绝、快照可见值、恢复幂等、封面回退、隐藏书签恢复。
- `library_relink`：重联保留进度/书签/隐藏引用、拒绝 not-missing/duplicate/no-images、删除仅目标卷与空系列。
- `open_comic`：拒绝缺失/issue/空页、EPUB 阅读器、相邻卷跳过缺失/issue。
- `tauriBridge`：9 个代表性交互方法按参数路由到对应命令（未覆盖全部 17 个）。

## 未自动化

- 原生文件夹对话框（添加/重联）与实际窗口点击未自动化；对应逻辑由 `LibraryService`/命令层测试覆盖。
- `comic://` 图片、PDF/EPUB 渲染、`readEpub`、压缩包、更新器属于 Plan 4–5，未验证。

## 与 Electron 的已知差异

- 快照现在按隐藏页折算可见页数/续读索引/封面（Plan 3 目标行为），因此 Plan 2 中若干断言从原始值改为可见值。
- `relinkSeries` 的“重联到已存在系列”合并路径未实现，返回 `duplicate`；Electron 会执行合并。留待后续补齐。
