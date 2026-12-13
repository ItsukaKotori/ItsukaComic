# 卷目录按 ComicInfo 重命名冒烟记录 — 2026-12-13

- 对象：按 ComicInfo `<Title>` 批量重命名卷目录，分支 `tauri-volume-rename`，基线 `a53216c`。
- 结论：**预览、执行、数据库路径迁移、冲突/非法名报错、DB 失败回滚与扫描线程串行均通过自动化验证；GUI 预览弹窗与真实书库未做人工点击。**
- 不触碰用户真实书库；全部样本在 `tempfile` 临时目录中生成。

## 自动化

```text
cargo test --manifest-path src-tauri/Cargo.toml   325 passed
npm test                                           13 files / 189 tests passed
npm run typecheck                                  exit 0
npm run build:web                                  exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- `previews_titles_and_errors`：成功、缺少 ComicInfo、Title 为空、`/`、以 `.` 开头、超过 255 字节。
- `unchanged_and_case_only_names`：字节相同 → 无需改名；仅大小写不同 → 可重命名。
- `rejects_existing_and_duplicate_targets`：目标已存在、两卷同名、仅大小写重复。
- `renames_and_updates_all_path_refs`：`comics.folder_path/title/cover_path`、`comic_pages`、`bookmarks`、`comic_tags`、`hidden_pages` 全部迁移；进度、排序、书签、隐藏页、标签保留。
- `partial_failure_keeps_other_volumes`：失败卷保持原样，成功卷不受影响。
- `rollback_when_database_update_fails`：数据库触发器失败后目录名回滚，错误为 `database-failed`。
- `apply_runs_on_scan_worker`：真实注册监控根、扫描落库、改名、再 `refresh_all`；最终快照只有新路径、无旧路径幽灵卷，并验证 `library:changed` 事件触发。
- `applies_case_only_and_unchanged_names`：APFS 上大小写改名实际生效，无需改名的卷不执行。
- `preview_and_apply_commands_round_trip`：命令层预览/执行。
- `tauriBridge`：`previewVolumeRenames` / `applyVolumeRenames` 路由。

## 临时库冒烟

集成测试在 `tempfile` 中创建系列、卷目录、`ComicInfo.xml`、页文件、书签、标签和隐藏页，再执行预览与改名；测试结束后临时目录自动删除。验证了磁盘目录名与数据库引用同步，未使用真实书库。

## 未自动化 / 未测量

- 真实窗口里的「编辑系列 → 全部卷按 ComicInfo 重命名…」点击、预览列表滚动与结果视图：**not measured — 未做 GUI 自动化**。
- 用户真实书库（包含 5 个卷目录）上的实际重命名：**not measured — 按约定不触碰用户数据**。
- 改名过程中真实 FSEvents 重扫的时序（测试用监控根扫描 + `refresh_all` 串行验证）：**not measured at OS-event level**。
- 网络盘/只读卷的 IO 错误文案：**not measured**。

## 已知限制

- 只处理 `kind = 'images'` 的卷；PDF/EPUB 不参与。
- 新目录名严格等于 `<Title>`，不做字符清洗、不加序号；冲突/非法名直接报错。
- 目录名显示为 `folderPath` 最后一段；PDF/EPUB 显示文件名。
- 失败卷不回滚其他成功卷；DB 更新失败时尽力把该卷目录名改回，回滚失败会显示 `rollback-failed`。
- 系列根目录、监控根目录、包含其他卷/系列的父目录会被拒绝重命名；目标为符号链接也按“目标已存在”拒绝。
