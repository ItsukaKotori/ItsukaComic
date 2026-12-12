# Tauri Foundation 冒烟记录 — 2026-12-09（2026-12-12 复验）

- 对象：Plan 1（Tauri 重构基础）Task 12 的 debug 构建，分支 `tauri`，初测提交 `ec9013f`；2026-12-12 在 Task 9 修复提交 `03b7b48` 上复验。
- 目的：用一份真实数据的副本启动 Tauri debug 应用，确认书库能打开、schema 迁移到 v8、React 外壳渲染真实书库，并确认 Electron 应用仍然通过测试、类型检查和构建。
- 结论：基础冒烟**通过**：真实书库（5 系列 / 21 卷）在 Tauri 窗口里完整渲染，副本 schema 7 → 8，设置表有首次启动标记。初测发现的 localStorage 迁移解码问题已在 Task 9 修复（`03b7b48`），本次用全新数据副本复验，`settings` 值全部正确（`page` / `rtl` / 合法 JSON），无 mojibake；Electron 侧 `npm test`、`npm run typecheck`、`npm run build` 全绿。

## 1. 环境

| 项 | 值 |
|---|---|
| 机器 | MacBook Air（Mac15,13），Apple M3，arm64 |
| 系统 | macOS 27.0.1（26A434） |
| Node | v22.21.0 |
| Rust | rustc 1.100.1 |
| 测量时间 | 2026-12-09 00:24–00:28；复验 2026-12-12 11:42–11:44（本地时间） |

## 2. 构建

```bash
npm run tauri:build -- --debug
```

产物与大小：

| 文件 | 大小 |
|---|---|
| `src-tauri/target/debug/bundle/macos/ItsukaComic.app` | 38.48 MiB（`du -sk` = 39,408 KiB） |
| `src-tauri/target/debug/bundle/dmg/ItsukaComic_0.6.0_aarch64.dmg` | 11.22 MiB |

`du -sh` 显示 `.app` 为 38M。构建输出末段有 Vite 的“chunk > 500 kB”警告（`App-*.js` 706.76 kB），无错误。debug 包的版本来自身 `src-tauri/tauri.conf.json` 的 `0.6.0`；`package.json` 仍是 `0.5.1`，两者暂不一致（沿用现状，未改）。

## 3. 数据副本

原始数据目录 `~/Library/Application Support/ItsukaComic`（212 MB）只读，未做任何写入。2026-12-12 复验重新做了一份全新副本，只复制需要的部分到临时目录（`$TMPDIR/opencode/task12-smoke-rerun/data`，共 760 KB）：

- `library.sqlite`：用 `sqlite3 <原库> ".backup '<副本>'"` 做一致性拷贝（副本 749,568 字节；原库 `PRAGMA user_version` = 7，mtime 保持 2026-12-06 18:41 不变）。
- `recent-archives.json`、`update-state.json`。
- `Local Storage/leveldb/`：整个 leveldb 目录，供首次启动的 localStorage 迁移读取。

副本里没有 `-wal` / `-shm`：源目录虽然有 0 字节的 `-wal` 和 `-shm`，但 `.backup` 已包含一致快照，无需单独复制。启动后应用自己创建了 `library.sqlite-wal`、`-shm` 和迁移前的 `library.sqlite.v7.bak`。这些都是临时副本内的文件，未入库。

## 4. 启动

```bash
ITSUKA_DATA_DIR=$TMPDIR/opencode/task12-smoke-rerun/data \
  src-tauri/target/debug/bundle/macos/ItsukaComic.app/Contents/MacOS/itsuka-comic
```

- `ITSUKA_DATA_DIR` 直接指向副本，debug 构建不会再加 `-dev` 后缀。
- `ITSUKA_FIXTURE_ROOT` 是 Electron 主进程的开发辅助（自动加入监控目录），当前 Tauri 侧没有 watcher/扫描，传了也不会被读取，所以本次没有设置。
- 进程启动后保持存活，stdout/stderr 为空（0 字节日志），没有 panic 或启动失败信息。
- 窗口：1440×809 @ (0, 29)，标题 `ItsukaComic`，overlay 标题栏与三色交通灯正常。2026-12-12 复验时窗口直接 `onscreen=true`，截图即为渲染后的书库，无需激活；2026-12-09 首测从后台 shell 启动时曾需要执行 `osascript -e 'tell application id "com.itsuka.comic" to activate'` 后才绘制（当时 AX 树只有窗口和三个按钮，截图只有背景色）。该现象与启动上下文有关，未与 Electron 做对照。
- 冒烟结束后已用 `osascript ... quit` 退出应用；确认没有残留的 `itsuka-comic` 进程或窗口。

## 5. 书库与 schema（副本）

```bash
sqlite3 $TMPDIR/opencode/task12-smoke-rerun/data/library.sqlite \
  "PRAGMA user_version; SELECT count(*) FROM settings; \
   SELECT count(*) FROM watched_folders; SELECT count(*) FROM series; \
   SELECT count(*) FROM comics; SELECT count(*) FROM comic_pages;"
```

| 项 | 值 |
|---|---|
| `PRAGMA user_version` | **8**（启动前为 7，应用自动迁移） |
| `settings` 行数 | **8** |
| `watched_folders` | **1** |
| `series` | **5** |
| `comics` | **21** |
| `comic_pages` | **1826** |

`settings` 内容（复验后的正确值，`<volume>` 是经 URI 编码的卷路径，已脱敏）：

| key | value |
|---|---|
| `migration.local-storage` | `done` |
| `itsuka.reading-mode` | `page` |
| `itsuka.reading-direction` | `rtl` |
| `itsuka.library-filters` | `{"query":"","tags":[],"yearMin":null,"yearMax":null,"includeUnknownYear":false,"includeUntagged":false,"reading":[],"formats":[],"authors":[],"includeUnknownAuthor":false,"statuses":[]}` |
| `itsuka.library-filters-collapsed` | `0` |
| `itsuka.reader.<volume>.mode` | `page` |
| `itsuka.reader.<volume>.direction` | `rtl` |
| `itsuka.reader.<volume>.zoom` | `1` |

## 6. 界面结果

截图（未入库）：`.superpowers/sdd/2026-12-06-tauri-refactor-foundation/task-12-evidence/` 下的 `window-active-2026-12-12.png`（复验，渲染后的书库）与 `window-active.png` / `window.png`（2026-12-09 首测，激活后 / 激活前）。

通过截图和辅助功能树（AX）核对（本次窗口可直接截图，无需激活）：

- 左侧筛选栏：`FILTER`、`5 / 5 个系列`、年份/阅读状态/格式/作者/系列状态分组的计数（更早 3、未知年份 2、在读 1 等）与书库一致。
- 主区标题：`书架`，副标题 `5 个系列 · 21 卷 · 1 个在读`。
- “最近在读”卡片：`カレとの約束 · 第 1 卷`、`第 5 / 38 页 · 5 天前 · 系列进度 0 / 5 卷`（进度来自副本 `comics.page_count` / `last_page_index` 列，已随副本带过来）。
- 系列网格：5 张卡片，卷数依次 5 / 4 / 3 / 5 / 4（合计 21），与数据库一致。卡片标题、进度条、`接着看 / 开始阅读 · 第 1 卷`、`全部 N 卷` 都渲染正常。
- 封面位置是统一的“书本”占位图标，而不是真实封面缩略图；图片/封面加载属于 Plans 2–4，尚未移植。
- 配色、字体、间距与 React 外壳既有样式一致，未发现布局错位。

## 7. 已修复：localStorage 迁移解码

2026-12-09 首测发现，真实 Electron 数据里 `itsuka.reading-mode` 在 leveldb 中的原始值是 `01 70 61 67 65`（0x01 + ASCII `page`）。Chromium 的 localStorage 值编码是 `0x00` = UTF-16LE、`0x01` = Latin-1（单字节）；而当时 `src-tauri/src/library/local_storage.rs` 的 `decode_value` 把 `0x00` 当 UTF-8、`0x01` 当 UTF-16BE，于是把 `page` 解成 `灡来`；去掉前缀后是奇数字节的值（如 `01` + `rtl`、`itsuka.library-filters` 的 JSON）直接解码失败被丢弃，导致设置表只有 3 行且阅读偏好/筛选条件缺失。

该问题已在 Task 9 修复（提交 `03b7b48`，`fix: decode Chromium localStorage values as UTF-16LE and Latin-1`）：`0x00` 按 UTF-16LE、`0x01` 按 Latin-1 解码。2026-12-12 用全新副本复验，`settings` 共 8 行，`page` / `rtl` / `itsuka.library-filters` 的 JSON / 每卷 `mode`、`direction`、`zoom` 都正确，无 mojibake、无丢键（见第 5 节）。书库、书签、系列网格不受影响。

## 8. Electron 回归

```bash
npm test          # 48 files / 704 tests passed，exit 0
npm run typecheck # exit 0
npm run build     # exit 0；out/main/index.js 204,210 字节
```

2026-12-12 复验仍全部通过；Electron 主进程、preload、renderer 均正常产出，`out/main/index.js` 存在。

## 9. 与 Electron 的差异 / 未验证项

- 封面缩略图未实现：Tauri 显示占位书本图标，Electron 显示真实封面。图片/PDF/EPUB 属于后续计划。
- 阅读之外的交互（打开漫画、设置、重新扫描等）在 Tauri 桥里仍是“not implemented”，本次没有点击验证；这是 Plan 1 的已知边界。
- 阅读偏好迁移此前不正确，已在 Task 9 修复并在第 7 节复验。
- 从后台 shell 启动时窗口未自动到前台（2026-12-09 首测）；2026-12-12 复验未复现，窗口直接可见。
- 未验证：真实封面、图片解码、PDF/EPUB、扫描/监控、更新器——均不在本计划范围。
