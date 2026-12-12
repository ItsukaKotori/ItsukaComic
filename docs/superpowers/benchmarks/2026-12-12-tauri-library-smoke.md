# Tauri 书库扫描与 5,000 系列稳定性冒烟记录 — 2026-12-12

- 对象：Plan 2（Tauri 书库扫描、事务性入库、目录级监听与命令桥接）Task 6 的 debug 构建，分支 `tauri-library`，基线提交 `4fa23dc`。
- 目的：验证 Tauri debug 应用对 `tests/fixtures/scan` 的全量扫描与 Electron 黄金样本一致；验证运行中重命名系列目录时监听器自动重扫、路径重映射与手动/ComicInfo 元数据保留；验证 5,000 系列（20,000 卷 / 30,000 文件）书库下的文件描述符预算、空闲 CPU 与 60 秒 RSS 稳定性；并确认 Electron 侧未受影响。
- 结论：Plan 2 冒烟**通过**。
  - `tests/fixtures/scan` 实机扫描产出 **1 监控根 / 3 系列 / 11 卷 / 12 页记录 / 14 自动标签**，与 Electron 黄金样本（`tests/golden/scanner-full.json`）逐字段一致；Rust 152 项单元与集成测试全部通过。
  - 运行中重命名副本里的 `系列A` → `系列A_重命名`，监听器在 **680 ms** 内完成重扫与重映射，`series_id`/`folder_id` 不变，手动元数据与 `ComicInfo.xml` 自动元数据全部保留，无遗留旧路径或缺失标记。
  - 5,000 系列书库扫描稳定后 60 秒采样：**RSS 218.69 → 213.63 MiB**（min 213.63 / max 218.69，无上涨、净回收 5.06 MiB），**CPU 0.0%**（61/61 次采样均为 0.0%），**`lsof -p <pid> | wc -l` = 67**（其中实际打开的数字文件描述符 **21** 个；Task 4 隔离监听测试为 **17** 个），远低于 `<128` 预算，**0 次 `EMFILE`**，stdout/stderr 为 0 字节。
  - 宿主机在本次测量期间处于前台高负载活跃使用状态（`load averages: 6.71–8.48`，8 核机器），导致 debug 首次扫描绝对耗时与默认并行 `vitest` 的 50 ms 性能微基准存在噪声（见第 6、8 节说明），但 5,000 系列空闲稳态指标未受干扰。

## 1. 环境

| 项 | 值 |
|---|---|
| 机器 | MacBook Air（Mac15,13），Apple M3，8 核，16 GiB 内存 |
| 系统 | macOS 27.0.1（26A434） |
| Node | v22.21.0 |
| Rust / Cargo | rustc 1.100.1 / cargo 1.100.1 |
| SQLite CLI | 3.54.0 |
| 测量时间 | 2026-12-12 15:39–15:56 CST（本地时间） |
| 宿主机负载 | **活跃使用中**（前台运行重 CPU 图形应用，`uptime` 负载约 5.66–8.48）；冒烟进程均未抢占前台窗口焦点 |

单位约定：与 `2026-12-06-electron-baseline.md` 一致，`ps -o rss=` 输出的 KB 为 1024 字节，1 MiB = 1024 KB。

## 2. 构建

```bash
npm run tauri:build -- --debug
```

产物与体积（`du -sk` / `du -sh`）：

| 产物 | 大小 |
|---|---|
| `src-tauri/target/debug/bundle/macos/ItsukaComic.app` | 50.40 MiB（`du -sk` = 51,616 KiB，`du -sh` = `50M`） |
| `src-tauri/target/debug/bundle/dmg/ItsukaComic_0.6.0_aarch64.dmg` | 14.05 MiB（`du -sk` = 14,388 KiB，`du -sh` = `14M`） |

构建耗时 1m 51s，无编译错误；前端 Vite 构建有既有的“chunk > 500 kB”（`App-*.js` 706.76 kB）与 `vite.config.ts` ESM 提示，与 Plan 1 一致。

## 3. 黄金一致与监听器预算自动化测试

```bash
cd src-tauri && cargo test -- --nocapture
```

结果：**152 passed / 0 failed**（75 单元测试 + 77 集成测试，覆盖 11 个集成测试目标）：

| 测试目标 / 用例 | 结果 | 关键输出 |
|---|---|---|
| `src-tauri/tests/library_scan.rs::scanner_matches_electron_golden` | PASS | Rust 扫描 `tests/fixtures/scan` 的全量与增量结果分别与 `tests/golden/scanner-full.json`、`tests/golden/scanner-rescan.json` 完全一致 |
| `src-tauri/tests/snapshot_golden.rs::snapshot_matches_the_electron_golden` | PASS | SQLite 快照序列化与 Electron 黄金样本一致 |
| `src-tauri/tests/watcher.rs::watcher_uses_directory_watches_only` | PASS | 隔离进程监听 5,000 系列 / 20,000 卷目录树：**open fd count = 17**（`<128`，0 次 `EMFILE`，stderr 为空） |
| `src-tauri/tests/library_service.rs`（8 项） | PASS | 覆盖 `add_and_remove_watched_folder`、`add_watched_folder_rejects_non_directory`、`refresh_all_rebuilds_missing_volumes`、`scan_queue_is_serial`、`scan_queue_coalesces_bursts`、`watcher_callback_scans_parent`、`watcher_end_to_end_triggers_scan_and_emits_change`、`seed_fixture_root_adds_once_when_absent` |
| `src-tauri/tests/library_scan.rs` 其余 6 项 | PASS | 覆盖 `full_scan_populates_series_and_volumes`、`same_disk_rename_keeps_manual_data`、`rescan_keeps_manual_metadata`、`remove_folder_respects_other_roots`、`missing_volume_is_marked_not_deleted`、`add_watch_folder_is_idempotent` |

## 4. 夹具冒烟（`tests/fixtures/scan`）

### 命令

```bash
SMOKE_DIR=$(mktemp -d "${TMPDIR%/}/itsuka-fixture-smoke.XXXXXX")
ITSUKA_DATA_DIR="$SMOKE_DIR/data" \
ITSUKA_FIXTURE_ROOT="$PWD/tests/fixtures/scan" \
  "$PWD/src-tauri/target/debug/bundle/macos/ItsukaComic.app/Contents/MacOS/itsuka-comic" \
  >"$SMOKE_DIR/app.log" 2>&1 &
```

等待 `comics` 达到 11 行后查询数据库，再以 `osascript -e 'tell application id "com.itsuka.comic" to quit'` 退出并清理临时目录：

```bash
sqlite3 -header -column -cmd ".timeout 2000" "$SMOKE_DIR/data/library.sqlite" "
  SELECT
    (SELECT count(*) FROM watched_folders) AS watched_folders,
    (SELECT count(*) FROM series) AS series,
    (SELECT count(*) FROM comics) AS comics,
    (SELECT count(*) FROM comic_pages) AS comic_pages,
    (SELECT count(*) FROM tags) AS tags,
    (SELECT count(*) FROM series_tags) AS series_tags;
"
```

### 结果与计数

- 启动至 11 卷落库耗时：**2,089 ms**；`osascript` 正常退出，stdout/stderr 日志 **0 字节**，退出后无残留 `itsuka-comic` 进程。
- `PRAGMA user_version` = **8**。

| 表 / 项 | Tauri 实测 | Electron 黄金预期（`tests/golden/scanner-full.json`） |
|---|---|---|
| `watched_folders` | **1**（`.../tests/fixtures/scan`） | 1 |
| `series` | **3**（`scan`、`系列A`、`系列B`） | 3 |
| `comics` | **11** | 11 |
| `comic_pages` | **12** | 12（固定版式/重排 EPUB 与加密异常卷 `imagePaths` 为空） |
| `tags` / `series_tags` | **14 / 14**（均归属 `系列A`，`source = 'auto'`） | 14 |

落库明细核对：

| 所属系列 | 卷标题 | `kind` | `epub_mode` | `page_count` | `issue` | `author_auto` | `year_auto` |
|---|---|---|---|---:|---|---|---:|
| `scan`（监控根单卷） | 单卷系列 | `images` | — | 2 | — | — | — |
| `系列A`（聚合：`漫画作者A` / 2019） | 第1卷 | `images` | — | 2 | — | 漫画作者A | 2021 |
| `系列A` | 第2卷 | `pdf` | — | 2 | — | PDF信息作者 | 2022 |
| `系列A` | 第3卷 | `epub` | `images` | 2 | — | EPUB纯图作者 | 2020 |
| `系列A` | 第4卷 | `epub` | `fixed` | 2 | — | 固定版式作者 | 2023 |
| `系列A` | 第5卷 | `epub` | `reflowable` | 3 | — | 文字章节作者 | 2019 |
| `系列A` | 第6卷 | `pdf` | — | 0 | `pdf-password` | — | — |
| `系列A` | 第7卷 | `epub` | — | 0 | `epub-drm` | — | — |
| `系列A` | 第8卷 | `pdf` | — | 2 | — | XMP回退作者 | 2021 |
| `系列B`（自然排序） | 第2卷 | `images` | — | 1 | — | — | — |
| `系列B` | 第10卷 | `images` | — | 1 | — | — | — |

## 5. 运行中重命名检测（夹具副本）

未触碰仓库内 `tests/fixtures/scan`，先将夹具完整复制到临时目录 `$SMOKE_DIR/scan-copy`，等待 500 ms 让 macOS `fseventsd` 刷完复制事件后启动应用。

### 步骤与命令

1. 以 `ITSUKA_DATA_DIR="$SMOKE_DIR/data"`、`ITSUKA_FIXTURE_ROOT="$SMOKE_DIR/scan-copy"` 启动 debug 应用，等待初始扫描落库 11 卷。
2. 应用保持运行，向 `系列A` 与 `系列A/第1卷` 写入手动元数据与阅读进度（同时保留 `第1卷/ComicInfo.xml` 产出的自动元数据）：
   ```sql
   PRAGMA foreign_keys = ON;
   UPDATE series
   SET custom_title = '手填系列名', author = '手填作者', year = 1998, status = 'ongoing', tags_manual = 1
   WHERE series_path = '<copy>/系列A';
   INSERT OR IGNORE INTO tags(name) VALUES ('手填标签');
   INSERT INTO series_tags(series_path, tag_id, source)
   SELECT '<copy>/系列A', id, 'manual' FROM tags WHERE name = '手填标签';
   UPDATE comics
   SET custom_title = '手填第一卷', last_page_index = 1, progress = 0.5
   WHERE folder_path = '<copy>/系列A/第1卷';
   ```
3. 应用继续运行，在磁盘上同盘重命名系列目录：
   ```bash
   mv "$FIXTURE_COPY/系列A" "$FIXTURE_COPY/系列A_重命名"
   ```
4. 轮询 `library.sqlite` 直到新路径落库并核对全部字段，随后用 `osascript` 正常退出应用。

### 结果

- 监听器检测到重命名、防抖并提交事务耗时：**680 ms**；日志 **0 字节**；正常退出无残留进程。
- 系列身份完整保留：
  - 重命名前 `series_id | folder_id`：`24092255-88ff-43e6-bbd4-c1a34cbc21b2|16777232:55045774`
  - 重命名后 `series_id | folder_id`：`24092255-88ff-43e6-bbd4-c1a34cbc21b2|16777232:55045774`（一致）
- 计数与路径清理：
  - `watched_folders = 1`、`series = 3`、`comics = 11`、`comic_pages = 12`
  - 旧 `series_path` 行数 = **0**，新 `series_path` 行数 = **1**
  - 旧路径下的 `comics` = **0**、新路径下的 `comics` = **8**、`is_missing = 1` 的卷 = **0**、旧路径残留 `comic_pages` = **0**
  - `第1卷` 的 `comic_pages` 已更新为 `<copy>/系列A_重命名/第1卷/001.webp` 与 `002.webp`
- 手动元数据与 ComicInfo 自动元数据均完整存活：
  - `series`：`title = '系列A_重命名'`、`custom_title = '手填系列名'`、`author = '手填作者'`、`author_auto = '漫画作者A'`、`year = 1998`、`year_auto = 2019`、`status = 'ongoing'`、`tags_manual = 1`
  - `series_tags`：`manual = 1`（`手填标签`）、`auto = 14`（含 `ComicInfo.xml` 的 `奇幻, 冒险, 热血, 校园` 及 PDF/EPUB 标签，全部重映射到新 `series_path`）
  - `comics`（`第1卷`）：`custom_title = '手填第一卷'`、`author_auto = '漫画作者A'`、`year_auto = 2021`、`page_count = 2`、`last_page_index = 1`、`progress = 0.5`、`is_missing = 0`

## 6. 5,000 系列稳定性采样

### 样本生成与启动命令

```bash
# 生成 5,000 系列 × 4 卷 = 20,000 卷 / 30,000 文件（总计 2.0 GiB，耗时 7.60 s）
node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures --series 5000

# 启动 Tauri debug 应用
SMOKE_DIR=$(mktemp -d "${TMPDIR%/}/itsuka-5k-smoke.XXXXXX")
ITSUKA_DATA_DIR="$SMOKE_DIR/data" \
ITSUKA_FIXTURE_ROOT="/tmp/itsuka-fixtures/library" \
  "$PWD/src-tauri/target/debug/bundle/macos/ItsukaComic.app/Contents/MacOS/itsuka-comic" \
  >"$SMOKE_DIR/app.log" 2>&1 &
APP_PID=$!
```

### 扫描落库与稳定过程

- 数据库计数：`watched_folders = 1`、`series = 5,000`、`comics = 20,000`、`comic_pages = 40,000`。
- 首次全量扫描落库耗时（debug 未优化构建 + 宿主机活跃高负载）：**38.70 s**（`38,696 ms`）。说明：该数值受 `opt-level = 0` 调试构建（未优化的 `lopdf` / `zip` / `flate2` 解析 5,000 份 PDF + 5,000 份 EPUB）与宿主机并行高 CPU 负载共同影响，**不代表空闲机器上的 release 扫描耗时**。
- 落库后 10 秒稳态收敛（快照序列化与 `library:changed` 广播）：
  - `t = 1..3 s`：CPU `76.6% → 87.8% → 89.9%`，RSS `154,336 → 194,448 KB`
  - `t = 4..8 s`：CPU `22.7% → 13.9% → 11.0% → 4.2% → 0.4%`，RSS 稳定在 `223,936 KB`（218.69 MiB）
  - `t = 9..10 s`：CPU 降至 **0.0%**，RSS 保持 `223,936 KB`

### 60 秒稳态采样结果（主进程 `<pid>`）

采样命令：每秒执行 `ps -o rss=,%cpu= -p "$APP_PID"`（共 61 个样本，覆盖 `t = 0..60 s`），每 10 秒执行 `lsof -p "$APP_PID" | wc -l` 与数字 FD 统计（共 7 个快照）：

| 时间（稳定后） | 主进程 RSS（KB） | 主进程 RSS（MiB） | CPU（%） | `lsof -p <pid> \| wc -l` | 数字打开 FD 数 |
|---:|---:|---:|---:|---:|---:|
| 0 s | 223,936 | 218.69 | 0.0 | 67 | 21 |
| 10 s | 223,936 | 218.69 | 0.0 | 67 | 21 |
| 20 s | 223,936 | 218.69 | 0.0 | 67 | 21 |
| 30 s | 223,920 | 218.67 | 0.0 | 67 | 21 |
| 40 s | 223,936 | 218.69 | 0.0 | 67 | 21 |
| 50 s | 218,752 | 213.63 | 0.0 | 67 | 21 |
| 60 s | 218,752 | 213.63 | 0.0 | 67 | 21 |

汇总（61 个样本）：

| 指标 | 观测值 | 结论 |
|---|---|---|
| RSS min / median / max | **218,752 / 223,920 / 223,936 KB**（**213.63 / 218.67 / 218.69 MiB**） | **稳定**；60 秒净变化 `-5,184 KB`（`-5.06 MiB`），无内存增长或泄漏 |
| CPU min / median / mean / max | **0.0% / 0.0% / 0.00% / 0.0%**（非零样本 0 / 61） | **完全静默**，无后台空转或重试风暴 |
| `lsof -p <pid> \| wc -l` | min **67** / max **67**（7 次快照完全不变） | **远低于 `<128`**（其中 66 行数据 = **21 个数字 FD**〔10 REG、7 DIR、2 KQUEUE、1 CHR、1 unix〕+ 44 行 `txt` 动态库映射 + 1 行 `cwd`） |
| Task 4 隔离监听测试 FD 数 | **17**（`/dev/fd`） | 与实机 21 个数字 FD 吻合（实机多出 SQLite WAL/SHM 及 AppKit/WebKit 句柄） |
| 错误日志 / `EMFILE` | stdout/stderr **0 字节**，**0 次 `EMFILE`** | 退出正常，无残留进程 |

### 与 Electron 基线对照（5,000 系列书库）

Electron 数据引自 `docs/superpowers/benchmarks/2026-12-06-electron-baseline.md`（§3、§5）：

| 指标（5,000 系列 / 20,000 卷） | Electron 0.5.1（基线） | Tauri debug（本次） |
|---|---|---|
| 监听实现 | chokidar 5 逐文件/目录监听（40,000 路径） | `notify` FSEvents 目录根递归监听 + `NoCache` |
| `lsof -p <pid> \| wc -l` | 8,324–9,729 → **18,564–18,945** | **67**（数字 FD **21**） |
| `EMFILE` 错误 | 大量触发（静默吞错导致重试风暴） | **0** |
| 扫描后空闲主进程 CPU | 恒定 **20%–23%**（偶发 100%） | **0.0%**（61/61 样本） |
| 扫描后空闲主进程 RSS | **1,605 → 3,809 MiB**，每秒上涨 13–21 MiB 无上限 | **218.69 → 213.63 MiB**，60 秒平稳且略有回落 |
| 首次全量扫描耗时 | 7.03 s（release 打包，空闲机器） | 38.70 s（**debug `opt-level=0`** + 高负载宿主机，非同条件可比） |

## 7. 自动化覆盖范围、未测量项及与 Electron 的差异

### 已自动化验证

- debug 构建（`npm run tauri:build -- --debug`）
- 黄金样本全量/增量扫描一致、快照一致、重命名/删除/重叠根/串行与合并队列、5,000 系列隔离监听 FD 预算（`cargo test` 152 项）
- 实机启动扫描 `tests/fixtures/scan` 与 SQLite 落库核对
- 实机运行中重命名夹具副本目录与元数据/路径重映射核对
- 实机 5,000 系列扫描与 60 秒 RSS / CPU / `lsof` 稳态采样
- Electron 侧回归检查（见第 8 节）

### 未测量项（`not measured`）

- **原生文件夹选择对话框的 GUI 交互（添加/移除监控目录）**：`not measured — macOS 原生文件选择面板不做 GUI 自动化；add/remove 监控根、非目录拒绝、重叠根清理及 library:changed 推送已由 src-tauri/tests/library_service.rs（add_and_remove_watched_folder、add_watched_folder_rejects_non_directory）、src-tauri/tests/library_scan.rs（remove_folder_respects_other_roots）与 tests/tauriBridge.test.ts 覆盖`
- **窗口可视化截图与前端卡片渲染复核**：`not measured — 本次冒烟期间宿主机处于活跃使用状态，未激活抢占前台窗口焦点；书库计数与元数据直接从 SQLite 核对（前端外壳渲染已在 Plan 1 冒烟文档验证）`
- **WebKit XPC 辅助进程（WebContent / Networking / GPU）的内存与 macOS `footprint`**：`not measured — WebKit XPC 进程由 launchd 托管，不在主进程子进程树下；本次仅按计划对主进程 <pid> 采样 ps 与 lsof`
- **Release 构建的 5,000 系列首次扫描耗时与冷启动到首帧时间**：`not measured — 本次仅构建 --debug（未开启编译器优化）且宿主机处于高负载活跃状态，不适合作为 release 性能基线`
- **真实封面缩略图、阅读器渲染（图片/PDF/EPUB）、前端元数据编辑与隐藏页交互**：`not measured — 属于 Plan 3–4 移植范围，当前 Tauri 桥接中仍返回未实现`

### 与 Electron 的已知差异

1. **目录监听与大书库稳定性**：Tauri 侧使用 macOS FSEvents 目录根监听（不缓存全量路径树、不逐文件开句柄），彻底消除了 Electron 侧在 5,000 系列下的 `EMFILE` 风暴、20% 恒定 CPU 与无上限 RSS 增长。
2. **启动扫描线程**：Tauri 在后台线程 `itsuka-startup-scan` 执行 `ITSUKA_FIXTURE_ROOT` 注入、目录监听注册与首次刷新，避免阻塞主窗口创建；debug 构建因未做编译优化，5,000 系列扫描耗时显著高于 Electron 打包版（38.70 s 对 7.03 s），待后续 release 基准再测。
3. **打包体积与版本号**：debug `.app` 为 50.40 MiB（`tauri.conf.json` 版本 `0.6.0`），Electron `package.json` 仍为 `0.5.1`（385 MiB 打包 `.app`）。
4. **Plan 3–4 边界**：封面仍显示占位图标，打开阅读器与书库编辑类命令尚未迁移到 Tauri。

## 8. Electron 回归确认

- 代码变更检查：`git diff e28657143d4ad320ed7d589d5907d37485dacad5..HEAD --stat -- src/main src/preload` 输出为空，**`src/main` 与 `src/preload` 零修改**。
- 测试、类型检查与构建：

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test`（宿主机负载回落至 ~4.95 时复跑） | **PASS**（**49 文件 / 711 测试全绿**，4.39 s，exit 0） | 完整默认并行套件通过 |
| `npm test`（宿主机高负载 load avg 6.7–8.5 时） | 48/49 文件、710/711 通过（1 项超时波动） | 仅 `tests/libraryFilters.test.ts > performance > filters 5,000 series in under 50ms` 在前台 CPU 竞争下波动超 50 ms（69.3–269.9 ms）；单跑该文件（31/31，592 ms）与串行 `npm test -- --maxWorkers=1`（49/49，711/711，exit 0）均稳定通过 |
| `npm run typecheck` | **PASS**（exit 0） | node + web 双 tsconfig 通过 |
| `npm run build` | **PASS**（exit 0） | `out/main/index.js` = 204,210 字节（与 Plan 1 完全一致） |

## 9. 独立复核（同日 16:00，HEAD `4fa23dc`）

原记录写完后，在同一 worktree、同一 HEAD（`4fa23dc`）、宿主机负载约 `5.85` 的条件下独立复跑以下项目，数字为本次复核实测：

| 复核项 | 结果 |
|---|---|
| `cargo test` | **152 passed / 0 failed**（75 单元 + 77 集成，11 个集成目标） |
| `cargo test --test watcher watcher_uses_directory_watches_only -- --nocapture` | **PASS**，输出 `5,000-series / 20,000-volume watcher open fd count: 17` |
| 夹具实机扫描（`tests/fixtures/scan`，临时数据目录） | 启动至 11 卷落库 **1,384 ms**；`watched_folders / series / comics / comic_pages / tags / series_tags = 1 / 3 / 11 / 12 / 14 / 14`；`PRAGMA user_version = 8`；日志 0 字节；`osascript` 正常退出、无残留进程 |
| 落库明细 | 11 卷的 `kind`、`epub_mode`、`page_count`、`issue`、`author_auto`、`year_auto` 与第 4 节表格逐行一致 |
| 运行中重命名（夹具副本） | `系列A` → `系列A_重命名` 检测并提交 **698 ms**；`series_id`/`folder_id` 前后一致（`0a3353c7-fec9-4093-a5c3-c5550f1b2fe0` / `16777232:55203456`）；旧路径 series/comics/pages 均为 0，新路径 8 卷、`is_missing = 0`；`custom_title`/`author`/`year`/`tags_manual`/阅读进度与 `author_auto`/`year_auto`/14 个自动标签全部保留，`第1卷` 两页路径已重映射 |
| 构建产物 | `.app` = 51,616 KiB（`du -sh` = `50M`）；`.dmg` = 14,388 KiB；`dist/assets/App-*.js` = 706,766 字节；`out/main/index.js` = 204,210 字节 |
| `npm test`（默认并行） | **710 / 711**：唯一失败仍是 `tests/libraryFilters.test.ts > performance > filters 5,000 series in under 50ms`（本次 60.70 ms），与原记录描述的高负载波动一致 |
| `npx vitest run tests/libraryFilters.test.ts` | **31 / 31 passed** |
| `npm test -- --maxWorkers=1` | **49 文件 / 711 测试全部通过**（exit 0） |
| `npm run typecheck` / `npm run build` | 均 **exit 0** |

未复核项：5,000 系列的首次扫描耗时与 60 秒 RSS/CPU/`lsof` 采样沿用第 6 节原记录（原采样进程与临时数据目录已清理，无法从现有工件重算；本次未重跑该 60 秒样本）。
