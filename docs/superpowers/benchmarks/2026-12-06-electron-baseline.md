# Electron 性能基线 — 2026-12-06

- 记录对象：ItsukaComic 0.5.1（Electron 45.4.1 / Chromium 156.0.8078.100），源码 `02c3372`，`npm run dist` 产出的 `dist/mac-arm64/ItsukaComic.app`（arm64，Apple Development 签名 + hardened runtime，未公证）。
- 用途：Tauri 重构设计 §7 的对比基准。本文只记录“现状是什么”。
- **样本是合成的**：全部由 `tools/gen-fixtures.mjs` 生成（Task 1）——5,000 系列 × 4 卷 = 20,000 卷 / 30,000 个文件、200 页 PDF、500 页长条。每页图片是同一张 1600×2400 合成页的字节级拷贝，PDF 每页是文字 + 矩形。真实书库的封面、页尺寸、文件大小分布都不同，绝对值不能直接套到用户数据上。
- 单位：`ps` 与 `tools/sample-memory.sh` 输出的 KB 是 1024 字节；本文的 MB = 1024 KB（即 MiB），GB = 1024 MB（即 GiB）。
- 测量时间：**2026-12-06 21:38–23:55** 为主；**2026-12-08 20:49–21:12** 在机器重启后做了一轮复核（标 `12-08`）。12-06 的原始输出文件放在临时目录里，随重启丢失，数值取自当时打印的输出记录；12-08 的输出保存在 `.superpowers/sdd/2026-12-06-tauri-refactor-foundation/task-2-evidence/`（未入库）。

每行 metric 末尾的标记：来源 `12-06` / `12-08`；状态 **稳定**（同样的流程重复测得到相近的数）或 **异常**（数值随时间变化，不是应用应有的状态）。

## 1. 环境

| 项 | 值 |
|---|---|
| 机器 | MacBook Air（Mac15,13），Apple M3，8 核，16 GB 内存 |
| 系统 | macOS 27.0.1（26A434），两天相同 |
| 显示器 | 内置 13" Liquid Retina，2880×1864，2x |
| 应用窗口 | 1440×809 CSS 像素（`BrowserWindow` 请求 1600×1000，被裁到屏幕工作区内） |
| Node（驾驶脚本用） | 22.21.0 |
| 供电 | 12-06 约 23:00 之前用电池（电量 57% → 21%），之后接通电源；12-08 接通电源。低电量模式始终关闭 |

## 2. 怎么测的

两个脚本，都不参与打包（`electron-builder.yml` 只收 `out/**` 与 `package.json`），Electron 应用本身一行没改。

- `tools/measure-baseline.sh <app-binary> <data-dir> <fixture-root> [debug-port]`：以 `ITSUKA_DATA_DIR` + `ITSUKA_FIXTURE_ROOT` 启动应用，等 60 秒，用 `tools/sample-memory.sh <pid> 10` 采 10 秒空闲 RSS（取最大值），打印 `.app` 的 `du -sh`，应用留在后台。
- `tools/baseline-drive.mjs`：通过 `--remote-debugging-port` 接上 CDP，走用户同一条路操作界面——在书架搜索框输入系列名、点击卡片、切换阅读模式、按键翻页、滚轮滚动、Esc 退出。页面脚本只读界面状态，不调用 `window.comic` 以外的接口。它每秒对**整个进程树**采样一次（`ps` 的 RSS + `footprint` 的 phys_footprint，按 main / renderer / gpu / utility 汇总），因为 `tools/sample-memory.sh` 只看一个 pid。

几个定义：

- **冷启动**：从 `spawn` 进程那一刻起，到“包含目标网格的那一帧已提交给合成器”为止（页内 `MutationObserver` 记下网格 DOM 提交的时刻，再等两帧）。监视器在网格出现之前就已经装好（最早的一次也早了约 50 ms），所以不是上界。
- **RSS**：`ps -o rss` 的常驻内存。整个应用的 RSS 是 4 个进程之和——Electron Framework 等共享页会被重复计入，是个偏大的上界。
- **footprint**：macOS `footprint` 工具的 `phys_footprint`，内核记到每个进程头上的物理内存，没有重复计入。`phys_footprint_peak` 是内核记的生命周期峰值，不受一秒一拍的影响。
- **峰值**：场景时间窗内 1 Hz 采样的最大值。主进程 RSS 每秒上下摆动几十 MB，所以单次采到的峰值有约 ±5% 的相位误差（第 3 节给了两个采样器的结果）。
- **主进程采样时长**：brief 写的是 `tools/sample-memory.sh <pid> 180`；两个场景按第 6 节的节奏共需约 200 秒，所以驾驶脚本默认跑 240 秒（`--sample-secs` 可改），保证两个场景都被覆盖。

## 3. 基线表

| metric | value | how measured |
|---|---|---|
| .app 体积（稳定 · 12-06） | 385 MB（394,512 KB）。12-08 复核 384 MB（393,656 KB），包内文件没有改动、签名校验通过，差异来自磁盘块统计 | `npm run dist` 后 `du -sk dist/mac-arm64/ItsukaComic.app`（启动器输出的 `app_size` / `app_size_kb`）；Frameworks 257,740 KB、Resources 136,628 KB（其中 `app.asar.unpacked` 47,312 KB） |
| dmg 体积（12-08） | 159,890,941 字节，即 152.5 MB（156,143 KB）；磁盘占用（`du -k`，分配块）为 163,844 KB | `npx electron-builder --mac dmg --prepackaged dist/mac-arm64/ItsukaComic.app -c.directories.output=dist/dmg` 后 `ls -l` 取字节数；MB / KB 是按本文约定（1024 进制）换算的。用的是上面那个 `.app`；只打包不签名（本机没有 Developer ID 证书），不启动应用、不弹窗 |
| 冷启动到书架网格（数据目录已有 5,000 系列书库）（稳定 · 12-06） | 1.10 s（中位数；1.255 / 1.099 / 1.049 s）。12-08 复核 1.135 s（1.137 / 1.099 / 1.135 s） | `baseline-drive.mjs cold-start`，数据目录沿用上一步扫描完的那一个，接通电源。电池下另测三次中位数 1.053 s |
| 冷启动到书架网格（全新数据目录，空书架）（稳定 · 12-06） | 0.57 s（中位数；0.527 / 0.566 / 0.579 s）。12-08 两次 0.504 / 0.574 s | 同上，`--fresh`；这是窗口首次画出来的时间，书库还是空的 |
| 首次扫描耗时（全新数据目录 → 网格显示 5,000 系列）（稳定 · 12-06） | 7.03 s（中位数；7.861 / 7.033 / 6.846 s）。12-08 两次 7.503 / 6.757 s | 同上，`--fresh`；含 20,000 卷的扫描、入库与一次全量广播。电池下另测三次 7.364 / 6.872 / 6.921 s |
| 空闲 RSS — 5,000 系列书库，主进程，启动后 60–70 秒（**异常** · 12-06） | **1,605,184 KB（1.53 GiB），而且不稳定**。同样的流程另外采到 1.94 GiB（12-06）、1.89 GiB（12-08，1,981,008 KB） | `tools/measure-baseline.sh`（等 60 秒，`tools/sample-memory.sh <pid> 10` 的最大值）。这是 brief 流程会得到的数，但它只是上涨曲线上的一个点 |
| 空闲 RSS 的走向 — 5,000 系列书库，主进程（**异常** · 12-06，12-08 复现） | 每秒涨 13–21 MB，没有上限：12-06 在 150 秒时到 3.7 GiB，12-08 从 75 秒的 2.0 GiB 涨到 150 秒的 3.5 GiB。另一次（已扫描过的数据目录）是 1.0–2.1 GiB 的锯齿。CPU 恒定约 20% | 每 5 秒一次 `ps`，不接 CDP。详见第 5 节 |
| 打开的文件描述符 — 5,000 系列书库，主进程（**异常** · 12-06，12-08 复现） | 停在 8,324–9,729（进程上限附近），之后跳到 18,564–18,945 | `lsof -p <pid> \| wc -l` |
| 空闲 RSS — 5,000 系列书库，整个应用（4 个进程）（**异常** · 12-06） | 1,906–1,936 MiB；footprint 1,856–1,885 MiB | 启动后 73–75 秒，三次 `ps` + `footprint` 汇总，不接 CDP |
| IPC 往返 — 5,000 系列书库，`window.comic.getLibrary()`（**异常** · 12-06） | 103.7 s（同一时刻渲染进程内的求值只要 1–222 ms） | 启动约 65 秒后经 CDP 计时 |
| 空闲 RSS — 22 系列书库，主进程（稳定 · 12-06） | 384,256–390,352 KB（375–381 MiB），4 次，相差 1.6%；footprint 97,280–98,304 KB。12-08 复核 393,840 KB | `tools/measure-baseline.sh`，60–70 秒 |
| 空闲 RSS — 22 系列书库，整个应用（稳定 · 12-06） | 721 MiB（main 381、renderer 173、GPU 113、网络服务 54）；footprint 327 MiB | 60–70 秒内 10 次快照，十次完全一致，不接 CDP |
| PDF 翻页峰值 — 主进程 RSS（22 系列书库）（稳定 · 12-06） | 666,256 KB / 664,560 KB（651 / 649 MiB），两次相差 0.3% | `tools/sample-memory.sh <pid> 240` 在 PDF 场景时间窗内的最大值；驾驶脚本的采样在同一窗口采到 676,736 / 704,368 KB |
| PDF 翻页峰值 — 整个应用 RSS（22 系列书库）（稳定 · 12-06） | 1,066 / 1,082 MiB；footprint 1,091 / 1,067 MiB | 进程树 1 Hz 采样。主进程 footprint 峰值 406 / 384 MiB；内核记的主进程 `phys_footprint_peak` 406 / 407 MiB |
| PDF 连续滚动峰值（默认阅读模式）— 主进程 / 整个应用 RSS（22 系列书库）（12-06，单次） | 676,288 KB（660 MiB）/ 1,095 MiB；footprint 1,107 MiB | 同上，`--pdf-mode scroll`。与翻页模式的峰值相同 |
| 条漫滚动峰值 — 主进程 RSS（22 系列书库）（稳定 · 12-06） | 498,352 KB / 502,256 KB（487 / 490 MiB），两次 | `tools/sample-memory.sh <pid> 240` 在条漫场景时间窗内的最大值 |
| 条漫滚动峰值 — 整个应用 RSS（22 系列书库）（稳定 · 12-06） | 913 / 908 MiB；footprint 904 / 919 MiB。场景开始前是 906 / 900 MiB；只看前 60 秒是 893 / 898 MiB | 进程树 1 Hz 采样 |
| 关闭阅读器 30 s 后内存 — 主进程 RSS（22 系列书库）（稳定 · 12-06） | 451,872 / 455,120 / 456,032 KB（441–445 MiB），三次；footprint 125–127 MiB | 读完 PDF 与条漫、Esc 退出后等 30 秒，`tools/sample-memory.sh <pid> 10` |
| 关闭阅读器 30 s 后内存 — 整个应用 RSS（22 系列书库）（稳定 · 12-06） | 865–877 MiB；footprint 362–685 MiB | 同一 10 秒窗口内的进程树采样 |
| 同一套场景 — 502 系列书库（2,002 卷）（12-06，单次） | 空闲主进程 482,272 KB（471 MiB）；PDF 峰值主进程 690,704 KB（675 MiB）、整个应用 1,169 MiB；条漫峰值主进程 583,488 KB（570 MiB）、整个应用 1,094 MiB；关闭 30 s 后主进程 573,536 KB（560 MiB） | 与上面完全相同的流程；书库用 `--series 500` 另生成 |
| PDF 翻页峰值 — 5,000 系列书库 | **not measured —** 该规模下应用无法正常使用：文件监听把主进程拖进错误风暴（第 5 节），12-06 三次尝试都卡在 `window.comic.getLibrary()`（30 秒无应答），阅读场景跑不完 | `baseline-drive.mjs peak`，三次均以超时失败 |
| 条漫滚动峰值 — 5,000 系列书库 | **not measured —** 同上 | 同上 |
| 关闭阅读器 30 s 后内存 — 5,000 系列书库 | **not measured —** 同上（没有一次把阅读器打开过） | 同上 |
| 阅读峰值在 12-08 重启后的复核 | **not measured —** 复核时机器有人在用，应用窗口被其它窗口盖住后 Chromium 停止渲染，一次尝试失败；按裁定不再启动应用。12-06 的数值是阅读峰值的唯一来源 | `baseline-drive.mjs peak`，一次，启动器部分成功（空闲主进程 393,840 KB），阅读部分未开始 |

“22 系列书库”指 `--quick` 生成的 20 个系列，加上放进去的 PDF 与长条各算一个系列，共 82 卷。

## 4. 为什么 22 / 502 系列上的阅读峰值才是有效的稳态基线

- **在 22 和 502 系列的书库上应用是正常的**：空闲时 CPU 0%、RSS 稳定（十次快照一个数）、文件监听 0 次错误、IPC 立刻应答。在 5,000 系列上这些都不成立（第 5 节），那是一种故障状态，不该当作“基线”去跟 Tauri 比。
- **读的是同一份文件**：200 页 PDF 和 500 页长条与 5,000 系列书库里放的是同一批样本，阅读时的渲染、解码、传输路径完全一样。
- **峰值来自阅读本身，而且可重复**：PDF 峰值出现在主进程——pdf.js + `@napi-rs/canvas` + sharp 在主进程里渲染每一页，主进程 footprint 随每页渲染在约 130 MB 与近 400 MB 之间来回摆动；两次相同流程的主进程峰值相差 0.3%，整个应用相差 1.5%。翻页模式与默认的连续滚动模式峰值相同（651 / 649 MiB 对 660 MiB）。
- **书库大小只抬高“地板”**：从 22 到 502 系列，空闲主进程从 375 涨到 471 MiB，PDF 峰值从 651 涨到 675 MiB，关闭阅读器后从 441 涨到 560 MiB（滚动时每次保存进度都会把整份书库快照广播给渲染进程）。所以 Tauri 对照时要用**同样的书库**（22 系列或 502 系列）跑同一套流程，不要拿 5,000 系列的数去比。
- **5,000 系列上的表现单独算一项**：它是要修的缺陷，不是基线。Tauri 那边在 5,000 系列上应当是稳定的（CPU 接近 0、RSS 不随时间上涨），这一条需要单独验证。

另外两点读法：

- **条漫滚动本身几乎不涨内存**：峰值只比场景开始时高 10–80 MiB。500 页 39 KB 的 WebP 按需加载、离屏即卸载，真正的余量来自刚读完的 PDF。
- **阅读时 GPU 进程占整个应用 footprint 的一半左右**（约 0.6 GiB，空闲时只有 157 MiB），PDF 与长条两个场景差不多；它的生命周期峰值波动很大（0.55–1.11 GiB，且都出现在场景开始之前）。
- **RSS 和 footprint 差距很大**（例如空闲主进程 381 MiB 对 96 MiB）：RSS 把 Framework 等文件映射页也算进去了。跨框架比较内存时，建议用整个应用的 footprint，RSS 作为保守上界一并给出。

## 5. 5,000 系列书库：主进程从不进入空闲（**异常**）

把 `ITSUKA_FIXTURE_ROOT` 指向 5,000 系列的书库后，主进程在扫描完成（约 7 秒）之后并没有静下来。两次独立观测（12-06 与重启后的 12-08）：

| 启动后 | 主进程 RSS（12-06） | 主进程 CPU | 文件描述符（12-06） | 主进程 RSS（12-08） | 主进程 CPU（12-08） | 文件描述符（12-08） |
|---|---|---|---|---|---|---|
| 10 s | 921 MiB | 101% | 132 | — | — | — |
| 15 s | 1,331 MiB | 99% | 9,729 | — | — | — |
| 25 s | 1,800 MiB | 19% | 9,729 | — | — | — |
| 60 s | 2,186 MiB | 22% | 9,729 | — | — | — |
| 75 s | 2,376 MiB | 22% | 9,729 | 1,997 MiB | 21% | 8,324 |
| 100 s | 2,746 MiB | 23% | 9,729 | 2,348 MiB | 21% | 8,324 |
| 120 s | 3,491 MiB | 21% | 18,945 | 2,888 MiB | 100% | 18,564 |
| 150 s | 3,809 MiB | 20% | 18,945 | 3,571 MiB | 18% | 18,564 |

（两次都是全新数据目录、不接 CDP、每 5 秒一采；12-06 是 5,002 系列，12-08 是 5,000 系列。另一次用已扫描过的数据目录，看到的是 1.0 → 2.1 GiB 的锯齿：约 105 秒处掉回 1.16 GiB 后重新上涨。）

原因与证据：

1. `src/main/watcherService.ts` 用 chokidar 5.0.0 监视书库根目录。chokidar 5 给**每个文件和每个目录**各开一个非递归的 `fs.watch`，这个书库是 30,000 个文件 + 10,000 个目录。
2. 用仓库自带的 chokidar 和一模一样的监视参数单独跑一遍，不经过应用：12-06 启动 0.8 秒后就开始报 `EMFILE: too many open files, watch`，共 4,094 次，期间 Node 的事件循环被堵了近 100 秒，进程峰值 RSS 1.7 GiB；12-08 复现：1.4 秒出现第一条，10 秒内 725 条，始终没有就绪。22 系列的书库则 40–66 毫秒就绪、0 次错误。
3. `WatcherService` 把监听错误吞掉了（`this.watcher.on('error', () => {})`），于是错误变成静默的重试风暴：对主进程采样，主线程 2,769 个样本里有 2,766 个落在“文件事件回调 → 关闭 `FSWatcher` → `uv_fs_event_stop` → `uv__fsevents_close` 等信号量”，同时 FSEvents 线程在不停地 `FSEventStreamCreate`。
4. 与路径无关：把根目录从 `/tmp/…`（符号链接）换成 `/private/tmp/…`（真实路径），行为完全相同；22 系列的书库则是 0% CPU、稳定的 400 MB 左右。

后果：主进程的事件循环被这场风暴饿着，IPC 极慢（`getLibrary()` 往返 104 秒，而 PDF 页面渲染也在主进程），阅读场景在这种状态下既跑不完也没有意义。所以第 3 节的阅读峰值是在应用功能正常的书库（22 系列与 502 系列）上测的。

临界规模没有细测：502 个系列（约 4,500 个被监视的路径）时应用仍正常，5,000 个系列（40,000 个路径）必然触发。

## 6. 复现

```bash
npm run dist                                   # dist/mac-arm64/ItsukaComic.app
APP="$PWD/dist/mac-arm64/ItsukaComic.app/Contents/MacOS/ItsukaComic"
FIX=/tmp/itsuka-fixtures                        # node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures
OUT=$(mktemp -d)

# 启动器：空闲 RSS + .app 体积（brief 的原样命令，不带调试端口）
tools/measure-baseline.sh "$APP" "$(mktemp -d)" "$FIX/library"
pkill -f "$PWD/dist/mac-arm64/ItsukaComic.app/Contents"      # 启动器会把应用留在后台，测完要结束它

# 冷启动与扫描（各 3 次，自动退出应用）
node tools/baseline-drive.mjs cold-start --app "$APP" --fixture-root "$FIX/library" \
  --data-dir "$OUT/data" --runs 3 --expect-series 5000 --fresh --out "$OUT/fresh"
node tools/baseline-drive.mjs cold-start --app "$APP" --fixture-root "$FIX/library" \
  --data-dir "$OUT/data" --runs 3 --expect-series 5000 --out "$OUT/warm"

# 阅读峰值：把 PDF 与长条放进一个应用功能正常的书库，再跑
Q=/tmp/itsuka-fixtures-quick                     # node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures-quick --quick
node tools/baseline-drive.mjs stage --fixtures "$Q"
node tools/baseline-drive.mjs peak --app "$APP" --fixture-root "$Q/library" --data-dir "$(mktemp -d)" \
  --pdf "$Q/library/测试文档/200页.pdf" --strip "$Q/library/长条测试/第1卷" --out "$OUT/peak"
node tools/baseline-drive.mjs unstage --fixtures "$Q"

# dmg 体积：只打包，不启动应用
npx electron-builder --mac dmg --prepackaged "$PWD/dist/mac-arm64/ItsukaComic.app" -c.directories.output=dist/dmg
ls -l dist/dmg/*.dmg
```

`peak` 的节奏（Tauri 那边对照时保持一致）：在书架搜索框输入系列名 → 点击卡片 → PDF 切到单页模式，每页按一次 `→`，等该页图片加载完成并再过两帧后停 150 ms（200 页约 88 秒）；长条用连续滚动模式，滚轮每 150 ms 一格、每格 728 px（= 0.9 × 窗口高度），从头滚到底（500 页、714 格，约 110 秒）。页内脚本会核对“在视口里且已加载”的页码恰好是 1…N，否则判失败。`--out` 目录里的 `summary.json`、`samples.csv`、`sampler-main.txt` 是原始数据。

`peak` 要求全新的数据目录（PDF 页面缓存必须是冷的）。`cold-start --fresh` 会先删掉数据目录，所以只接受不存在的、空的、或带着本脚本上次写下的 `.itsuka-baseline-scratch` 标记的目录，其它非空目录一律拒绝（退出 2）。被 Ctrl-C / kill 打断时，启动器和驾驶脚本都会先结束应用再退出（130 / 143），不会把应用留在后台。两个驾驶命令都要求应用窗口没被完全遮住——被遮住时 Chromium 停止渲染；脚本会先把窗口提到最前面（每次最多 3 次），中途被遮住也会再拉回来重试，仍然不行就带着明确的原因退出。同一个 `.app` 已经在运行时它们拒绝启动。这些操作需要桌面空闲：12-08 复核阅读峰值时机器有人在用，窗口反复被盖住，所以没测成。

502 系列那一行：`node tools/gen-fixtures.mjs --out /tmp/itsuka-fixtures-mid --series 500`，再对它 `stage` 并跑同样的 `peak`。

## 7. 没测到的与要留意的

- **5,000 系列书库上的阅读峰值与关闭阅读器后的内存**：not measured，原因见第 3 节与第 5 节。
- **5,000 系列书库上的“空闲 RSS”不是一个数**：它随启动后的时间线性上涨，第 3 节给的是 brief 流程（60–70 秒）会采到的值和它的走向。Tauri 对照时这一项应当看“是否稳定”而不只是大小。
- **阅读峰值只有 12-06 的来源**（PDF 翻页 2 次、PDF 连续滚动 1 次、条漫沿用这 3 次、502 系列 1 次），12-08 的复核没能跑成。
- 峰值是 1 Hz 采样的最大值，是瞬时峰值的下界；主进程另外给了内核记录的 `phys_footprint_peak`。两个采样器相位不同，同一窗口内的主进程 RSS 相差可达 5%（666,256 对 704,368 KB）。
- 驾驶场景时应用带着 `--remote-debugging-port` 并连着一个 CDP 客户端。启动器在带与不带端口两种情况下给出的空闲主进程 RSS 是 384,256–393,840 KB 对 390,352 KB，看不出差别。
- 只测了这台机器、这个窗口大小、合成的样本；EPUB 阅读、压缩包临时阅读、滚动的帧时间都没测。
- 设计稿 §7 写的是冷启动“5 次取中位数”，这里按 brief 做了 3 次（12-08 重启后又补测了 3 次冷启动与 2 次扫描）。
- 12-06 有一次运行正好跨过系统的 90 秒睡眠（电池、无人操作），那一次的数据已弃用并重测。
