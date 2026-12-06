# 待办清理批次

记录当前已确认、未排期的改进项。每一项都有明确动机；动手前按 superpowers 流程立设计/计划。

## 1. 启动失败必须可见

- 现状：`app.whenReady()` 内抛错（例如库版本比应用新：`unsupported database version 7`）只会变成未处理的 Promise 拒绝，应用留在 Dock、无窗口、无任何提示。2026-12-06 用户从 0.4.0 回开 0.3.1 时复现。
- 期望：启动失败时弹 `dialog.showErrorBox`（或等价 UI）说明原因，然后 `app.quit()`；退出码非 0。
- 顺带：`LibraryStore` 遇到更高 schema 版本时，错误文案应包含「请升级应用」的指引。

## 2. 开发模式强制隔离数据目录

- 现状：`npm run dev` 默认使用真实 `userData`；功能分支 dev 曾把用户真实书库迁移到更高 schema（2026-12-05，已由 0.4.0 兜住）。
- 期望：开发模式（`!app.isPackaged`）默认使用独立数据目录（如 `userData` 改指 `ItsukaComic-dev`），显式设置 `ITSUKA_DATA_DIR` 时用该值；文档同步说明。

## 3. deferred minors（两期功能累计）

阅读器页面管理（v0.4.0）：

- 跳页直达卷末时边界卡需一次滚动事件才出现（滚动位置判定 atEnd 的代价）。
- 隐藏页面板单行恢复后键盘焦点落回 body；对话框恢复后撤销 toast 残留最多 6 秒；`undoHide` busyRef 判断顺序。
- 边界卡 a11y：无 `role="group"`/`aria-label`、截断标题无 tooltip、卡片上滚轮被拦截；coverNotice 提示与边界卡可能重叠。
- 测试补强：remap 未匹配分支隐藏页、applyScan 清理零可见路径、raw↔visible 往返扫描、`deleteHiddenPages` 事务包装、`moveHiddenPages` 同卷移动/幸存者顺序确定性。
- 小项：`hadHiddenRows` 可用 `selectHiddenCounts`、`getPageState` 内重复查询、DDL 三处重复、损坏书签越界被夹紧、页少卷 `saveProgress` 孤儿边界写 0。

更新检查器（v0.3.1）：

- HTTPS 校验为前缀式；`reentrant check()` 可双请求；取消时 `.part` 竞态；404/非 ok 响应 body 未取消；`net.fetch` 双重 cast；5s 启动检查定时器未在退出时清除；preload 通道字符串无测试。
- UI：下载卡不显示已下载 tag；取消/重试后焦点丢失；自动检查开关无 pending 态；进度条缺 `progressbar` 语义、`aria-live` 包住按钮。

## 4. 路线图（另行排期）

- 文档阅读深度：PDF 文本搜索；EPUB 批注/搜索（已知限制另含选择/OCR/词典/朗读）。
- 分发：Developer ID 签名 + 公证；拿到后评估 electron-updater 自动安装。
- 书库维护：去重、备份/恢复、缓存清理策略。
