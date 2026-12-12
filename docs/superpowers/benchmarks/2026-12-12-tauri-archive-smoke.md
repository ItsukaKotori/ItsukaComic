# Tauri 临时压缩包冒烟记录 — 2026-12-12

- 对象：Plan 6（临时 CBZ/ZIP + 原生拖放）分支 `tauri-archives`，基线 `13a149f`。
- 结论：**压缩包打开、页提取、最近历史与 `comic://d` 链路通过；窗口内滚动、原生拖放与最近列表二次打开未在 GUI 中完整复测（计划允许标记为未自动化）。**
- 覆盖：ZIP 列表/过滤/限制、临时会话、最近历史、归档命令与菜单、`comic://d` 归档页、桥接、原生拖放事件。

## 构建

```text
npm run tauri:build -- --debug
ItsukaComic.app  73.50 MiB
ItsukaComic_0.6.0_aarch64.dmg  20.55 MiB
```

## 自动化结果

```text
cargo test --manifest-path src-tauri/Cargo.toml   268 passed
npm test                                           49 files / 720 tests passed
npm run typecheck                                  exit 0
npm run build                                      exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                  clean
```

关键用例：

- `archive_package`：自然排序、路径穿越/隐藏文件过滤、`not-zip`/`corrupt`/`encrypted`/`epub`/`no-images`/`too-many-entries`、条目与图片双上限、页大小上限、非 EPUB `mimetype` 不误判。加密条目用真实 AES ZIP 验证；损坏条目用未知压缩方法验证。
- `archive_session`：懒提取、同页并发共享、失败页重试、`page-too-large`/`session-full`/`unavailable`、实测并发读上限为 1、1,000 页归档列出并提取末页、关闭清理。
- `recent_archives`：20 条上限、最新在前、进度去重/防抖、缺失标记、读取旧 Electron JSON、损坏文件改名。
- `archive_commands`：打开详情（`reader=pages`、`temporary`、`sessionId`、`imagePaths` 为归档页引用）、失败分类、进度回填、关闭会话。
- `page_source` / `protocol`：`comic://d/archive:<id>#<page>` 解析与响应、未知会话 404、归档页 `getPageSize`、页失效。
- `tauriBridge`：全部归档命令路由；`onArchiveCommand` 监听；`onFileDrop` 转发 `drop` 路径并在取消订阅后忽略事件；`onFileDragActive` 转发 `enter/over/leave/drop` 驱动覆盖层。

## GUI 冒烟

生成 1,000 页 CBZ（181,222 字节，`Chapter 1/0000.png` … `Chapter 10/0999.png`），通过应用菜单 `File → 打开压缩包…` 经系统文件面板打开（review 修复前的构建）：

- `recent-archives.json` 写入 `pageCount: 1000`，`lastPageIndex: 0`，路径与大小正确。
- 会话临时目录 `<tmp>/itsuka-archive/<pid>/<uuid>/` 首次加载后出现 `page-0.png`–`page-2.png`，说明尺寸查询与相邻页 `comic://d` 请求已走到真实页提取。
- review 修复后新增 1,000 页自动化用例：列出 1,000 页并提取第 999 页成功；此构建的窗口内翻页、拖放打开与最近列表二次打开未做 GUI 级观测。

## 未自动化 / 未测量

- 1,000 页归档的滚动帧率、长时间阅读内存：**not measured — GUI 会话未持续观察**。
- 原生文件拖放：**not measured at GUI level**；桥接单测覆盖 `onDragDropEvent -> drop.paths -> listener` 与 `enter/over/leave -> onFileDragActive`，App 覆盖层由该信号驱动。
- 最近临时打开列表的 UI 点击与二次打开：**not measured — 仅验证持久化 JSON、桥接命令与 `open_archive_path_with` 的进度恢复单测**。
- 应用退出时的临时页清理：已在 `RunEvent::Exit` 调用 `close_all()` + 最近历史 `flush()`；`close` 路径由单测覆盖，GUI 退出清理未在持有临时页时复测。
- 与 Electron 的按页内存/RSS 对照：**not measured**。

## 已知差异 / 限制

- 归档页缓存以会话为界：退出阅读器即删除临时页；同尺寸/同 mtime 重新打开会恢复最近页，否则从第 1 页开始。
- `comic://d` 的归档响应直接回原图字节（按扩展名给 Content-Type），超高页的 `tile` 复用普通图片 WebP 切片缓存。
- 原生拖放把 `drop` 路径交给渲染进程，`enter/over/leave` 通过 `onFileDragActive` 驱动覆盖层；Electron 由 preload 的 HTML5 事件提供同一信号。
- 归档页切片只在内存生成，不写入持久页缓存；失败页不缓存，下一次请求会重试。
- Tauri CSP 仍为 `null`（Plan 1 起的已知项）；签名/公证、更新器与 Electron 删除属于 Plan 7。
