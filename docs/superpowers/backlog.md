# 待办清理批次

记录当前已确认、未排期的改进项。每一项都有明确动机；动手前按 superpowers 流程立设计/计划。

## 1. 2026-12-06 批次已清（待发版写入 CHANGELOG）

- 启动失败必须可见：启动失败弹「ItsukaComic 无法启动」（含错误原因与数据目录），释放已建资源后以退出码 1 退出；`LibraryStore` 遇到更高 schema 版本给出升级指引且不改动库文件。
- 开发模式强制隔离数据目录：`npm run dev` 默认使用 `<userData>-dev`，`ITSUKA_DATA_DIR` 可显式指定（正式包同样生效），目录不存在自动创建。
- 阅读器页面管理遗留：隐藏页 DDL 单一来源、隐藏行按 `page_ref` 读取（冲突幸存者可预期）、扫描按隐藏数量清理、`getPageState` 不再重复查询、损坏书签读取时丢弃而非夹紧、无可见页的卷不再被写入进度、卷边界提示卡补 `role="group"`/`aria-label`/标题 tooltip 且不再吞滚轮、跳到卷末立即显示边界卡、隐藏页面板单行恢复后焦点留在面板内。
- 更新检查器遗留：HTTPS 校验改为解析 URL（`https://` 前缀不再算数）、未读取的响应体一律取消、取消下载要等写入流关闭才删 `.part`、preload 与主进程通道契约测试、设置界面进度条 `progressbar` 语义与单一只读区域、已下载版本号展示、取消/重试后焦点接管、自动检查开关 pending 态。
- 启动失败界面：启动失败时用应用同款窗口说明原因、数据目录，并提供「打开数据目录」「退出」，不再弹系统框；退出码仍为 1，窗口出不来时才退回系统框。
- 内置发布说明：设置里可直接查看新版本的发布说明和内置的更新日志，不再只能跳转 GitHub。

实现细节见 `docs/superpowers/plans/2026-12-06-startup-failure-and-dev-data-dir.md`、`…-reader-page-management-polish.md`、`…-update-checker-polish.md`、`…-startup-error-window.md`、`…-in-app-release-notes.md`。

## 2. 核对后确认无需再动的项

- 「对话框恢复后撤销 toast 残留最多 6 秒」：已由 `3e8bbc0` 修复（面板恢复成功时清空撤销提示）。
- 「`undoHide` busyRef 判断顺序」：已由 `3e8bbc0` 修复（先判 busy 再清提示，忙碌时保留提示）。
- 「`reentrant check()` 可双请求」：已由 `fcfe414` 修复（in-flight 记账），本批次补了回归测试。

## 3. 本批次新发现（待排期）

- 退出时不关闭 `WatcherService`：正常退出后 watcher 仍可能向已关闭的 store 写入，直到进程结束。
- 隐藏页面板关闭后焦点回到 `body`：面板没有 `Dialog.Trigger`，Radix 无处归还焦点（Esc 与关闭按钮同样如此）。
- 撤销提示条的「撤销」按钮仍吞掉滚轮事件（卷边界卡已不再吞）。
- 测试输出噪声：`ExperimentalWarning: SQLite is an experimental feature` 与 Vite 的 `configLoader: 'native'` 提示。
- `runDownload` 里 `createWriteStream(partPath)` 写在 `try` 之外（同步抛错路径实际不可达）。
- 更新区焦点接管的两个边角：空白点击后记录仍在；下载零进度失败时不归还焦点。
- `src/main/libraryStore.ts` 已约 2755 行，本批次净增 24 行，审查负担上升。

## 4. 路线图（另行排期）

- 文档阅读深度：PDF 文本搜索；EPUB 批注/搜索（已知限制另含选择/OCR/词典/朗读）。
- 分发：Developer ID 签名 + 公证；拿到后评估 electron-updater 自动安装。
- 书库维护：去重、备份/恢复、缓存清理策略。
