# 应用信息架构与界面分布重设计 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把设置里拥挤的五类功能重新分配到主导航的四个页面中，统一页面头部与卡片语言。

**Architecture:** `App` 持有页面状态并组合 `AppRail` 与四个页面；`LibraryView` 保留挂载以保存筛选与滚动位置；新增 `PageHeader`、`StatsView`、`TemporaryView`；重写 `SettingsView` 为两栏设置页；阅读器仍作为覆盖层。

**Tech Stack:** React 19, TypeScript, Tailwind CSS v4, Lucide icons, Vitest (shared logic).

**Spec:** `docs/superpowers/specs/2026-12-15-app-information-architecture-design.md`

## Global Constraints

- 仅改渲染层、文档与测试；不改 Rust、数据库、更新器或备份逻辑。
- 沿用现有色板与字体；不新增紫色或新色系。
- 保留全部既有可访问名称、列表项文案与 `library-scroll` 滚动容器。

## Review Focus

- 从临时页/统计页打开阅读器后退出应回到原页面而不是强制回书架。
- 设置页切换分类时更新区的焦点接管与下载状态不能丢。
- 窄屏（≤960px）下设置索引、统计卡片与临时列表不能出现横向溢出。
- 删除 `RecentArchivesDialog` 后不能留下死引用或无法打开的入口。
- 备份恢复后 `onLibraryRestored` 仍需触发书架 remount。

### Task 1: 共享页面骨架

**Files:**
- Create: `src/renderer/src/components/PageHeader.tsx`
- Create: `src/renderer/src/components/AppRail.tsx`
- Create: `src/renderer/src/lib/useMediaQuery.ts`
- Modify: `src/renderer/src/components/ui/Button.tsx`（新增 `outline` 变体）
- Modify: `src/renderer/src/styles.css`（`--shadow-panel`）

- [x] 实现 `AppPage` 类型与 `AppRail`（书架/统计/临时/设置，`aria-current`、更新点）。
- [x] 实现 `PageHeader`（eyebrow / title / meta / actions）。
- [x] `Button` 新增 `outline`；`useMediaQuery` 封装 matchMedia。

### Task 2: 书架页去壳与新工具栏

**Files:**
- Modify: `src/renderer/src/components/LibraryView.tsx`

- [x] 删除内部 rail 与 `RailButton`，移除 `settingsOpen/hasUpdate/onRecentArchives` props。
- [x] 用 `PageHeader` + 两层工具栏（快捷视图下划线标签；展示方式/排序）；搜索与刷新留在头部。
- [x] 确认筛选、平铺、继续阅读、空状态仍工作。

### Task 3: 阅读统计页面

**Files:**
- Create: `src/renderer/src/components/StatsView.tsx`

- [x] 按 `api.getReadingStats`（14 天窗口）与 `summarizeReading` 渲染指标卡、柱状图、最近阅读与书架概览。
- [x] 最近记录在有可用卷时可点击打开；加载/失败态完整。

### Task 4: 临时查看页面

**Files:**
- Create: `src/renderer/src/components/TemporaryView.tsx`
- Delete: `src/renderer/src/components/RecentArchivesDialog.tsx`

- [x] 迁移最近列表、移除、清空确认、错误重试、空状态到页面布局。

### Task 5: 设置页面重写

**Files:**
- Modify: `src/renderer/src/components/SettingsView.tsx`

- [x] 移除 Dialog 外壳与阅读统计；实现分类索引（书库来源 / 备份与恢复 / 页面缓存 / 更新与关于）与窄屏标签。
- [x] 保留全部文件夹、备份、缓存、更新交互与 `ConfirmDialog` / `ReleaseNotesDialog` 弹层。

### Task 6: App 组合与文档、验证

**Files:**
- Modify: `src/renderer/src/App.tsx`
- Modify: `README.md`, `CHANGELOG.md`

- [x] `page` 状态、`AppRail`、四页切换、临时页返回逻辑、更新点。
- [x] 构建、typecheck、Vitest、release GUI 冒烟、README/CHANGELOG。

## 验证记录

- `npm test`（19 files / 241 tests）、`npm run typecheck`、`npm run build:web` 通过。
- Chrome 1440×809 / 900×809 渲染截图检查：书架、统计、临时、设置四分类、窄屏设置与窄屏统计。
- release 构建隔离冒烟：导航切换、统计页数据与布局、临时页列表、设置分类、立即备份、恢复确认与安全备份、快速视图与平铺切换。
