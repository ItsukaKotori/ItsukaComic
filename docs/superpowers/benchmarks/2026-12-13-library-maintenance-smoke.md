# 书库维护（备份/恢复与缓存上限）冒烟记录 — 2026-12-13

- 对象：分支 `tauri-library-maintenance` 的 release 构建（`npm run tauri:build`，ad-hoc 签名，`.app` 34.55 MiB）。
- 隔离：临时 `ITSUKA_DATA_DIR`（空书库 + 预置 2 个 `page-cache` 文件共 1.5 MB），不触碰用户真实书库与正式数据。
- 结论：**启动、创建备份、列表、恢复（含自动安全备份）与清空缓存均在 release GUI 中通过；缓存上限下拉在后台自动化下无法写入（工具限制），由 Rust 测试覆盖。**

## 自动化

```text
cargo test --manifest-path src-tauri/Cargo.toml   399 passed（新增 asset_cache 9、backup 16、recent 代际 1、maintenance 5）
npm test                                           17 files / 219 tests passed
npm run typecheck                                  exit 0
npm run build:web                                  exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- 缓存：上限校验与解析、统计只算常规 `.webp`、LRU 淘汰（最旧先删）、不限制模式、`in_flight` 与新鲜 `.tmp` 不被删除/清空、清空释放字节与计数、`set_limit_bytes` 立即淘汰、非 Tokio 线程 `prune_in_background`、`after_write` 阈值触发、命中刷新陈旧 mtime。
- 备份：WAL 未 checkpoint 的写入进入 `VACUUM INTO` 快照、manifest/统计/偏好数量、路径穿越/未知条目/符号链接/重复条目拒绝、篡改 SHA-256、清单统计与库不一致、损坏库、高版本 schema、旧版 schema（v7 → v8）恢复、删除与 Finder 定位只允许 `backups/` 内常规 `.zip`（含符号链接拒绝）、同名冲突自动后缀、dotfile 不列出、偏好过滤与 32 MiB 截断、恢复侧再次过滤非法偏好键。
- 恢复链路：扫描线程串行换库、自动生成 `-pre-restore` 安全备份、原始文件退化回滚（含 `-wal`/`-shm`）、失败时线上库不变且不产生安全备份、`AppState` 端到端（`recent-archives.json` 重载 + `cache.max-bytes` 同步到 `AssetCache`）。
- 最近临时打开：防抖刷盘的代际号使恢复后的 `reload()` 不会被旧列表覆盖。

## release GUI 冒烟

- 空书架点「添加第一个系列文件夹」进入设置；「备份与恢复」与「页面缓存」两个区块渲染正常。
- 「立即备份」→ 列表出现 `ItsukaComic-backup-20261213-152855.zip`，显示时间、4.7 KB、`0 系列 · 0 卷 · 0 书签 · v0.7.0`。
- 点「恢复」→ 确认卡片显示备份摘要与「替换前会自动备份当前书库」→ 确认后提示「已恢复备份；安全备份 ItsukaComic-backup-…-pre-restore.zip」，列表变为 2 份，`backups/` 下两个 zip 都在。
- 「清空缓存」→ 提示「已清理 2 个文件，释放 1.5 MB」，占用变为 `0 个文件 · 0 B / 512 MB`，`page-cache/` 清空。
- 启动即运行：修复前的 `tokio::task::spawn_blocking` 启动 panic 已消失（应用正常起窗并运行到冒烟结束）。

## 未自动化 / 未测量

- 缓存上限下拉（原生 `select`）在后台自动化下无法写入（`value_not_settable`）；上限校验、持久化与立即淘汰由 Rust 测试覆盖，GUI 只确认了默认 `512 MB` 的显示。
- 「从文件恢复…」的文件选择器与外部 zip 恢复：入口按钮以省略号结尾，后台自动化按策略拒点；`inspect_backup` / `prepare_restore` 与 `restore_backup_for` 由集成测试覆盖。
- 大书库（数百 MB）的备份耗时、`VACUUM INTO` 期间的界面阻塞：未测量。
- 恢复失败回滚的真实 GUI 提示：未构造损坏备份触发。
