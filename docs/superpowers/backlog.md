# 待办清理批次

记录当前已确认、未排期的改进项。每一项都有明确动机；动手前按 superpowers 流程立设计/计划。

## 1. 核对后确认无需再动的项

- 「对话框恢复后撤销 toast 残留最多 6 秒」：已由 `3e8bbc0` 修复（面板恢复成功时清空撤销提示）。
- 「`undoHide` busyRef 判断顺序」：已由 `3e8bbc0` 修复（先判 busy 再清提示，忙碌时保留提示）。
- 「`reentrant check()` 可双请求」：已由 `fcfe414` 修复（in-flight 记账），并补了回归测试。

## 2. 2026-12-06 批次新发现（待排期）

- 退出时不关闭 `WatcherService`：正常退出后 watcher 仍可能向已关闭的 store 写入，直到进程结束。
- 隐藏页面板关闭后焦点回到 `body`：面板没有 `Dialog.Trigger`，Radix 无处归还焦点（Esc 与关闭按钮同样如此）。
- 撤销提示条的「撤销」按钮仍吞掉滚轮事件（卷边界卡已不再吞）。
- 测试输出噪声：`ExperimentalWarning: SQLite is an experimental feature` 与 Vite 的 `configLoader: 'native'` 提示。
- `runDownload` 里 `createWriteStream(partPath)` 写在 `try` 之外（同步抛错路径实际不可达）。
- 更新区焦点接管的两个边角：空白点击后记录仍在；下载零进度失败时不归还焦点。
- `src/main/libraryStore.ts` 已约 2755 行，2026-12-06 批次净增 24 行，审查负担上升。
- `libraryFilters` 的 50 ms 计时测试与 `imageSlicer`/`pageSource` 在机器高负载下偶发失败（与代码无关，隔离运行通过）。

## 3. 路线图（另行排期）

- 文档阅读深度：PDF 文本搜索；EPUB 批注/搜索（已知限制另含选择/OCR/词典/朗读）。
- 分发：Developer ID 签名 + 公证；拿到后评估 electron-updater 自动安装。
- 书库维护：去重、备份/恢复、缓存清理策略。
