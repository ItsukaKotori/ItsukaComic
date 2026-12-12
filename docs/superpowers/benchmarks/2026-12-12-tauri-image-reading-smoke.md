# Tauri 图片阅读冒烟记录 — 2026-12-12

- 对象：Plan 4（图片阅读 + `comic://`）分支 `tauri-images`，基线 `f7ded30`。
- 结论：**协议/切片/缓存/尺寸链路通过自动化验证；GUI 图片渲染与内存对照未自动化。**
- 覆盖：图片尺寸、8192px 切片、WebP q88、资产缓存 in-flight 去重、`comic://` 解析/鉴权/缓存头、`getPageSize` 与桥接。

## 构建

```text
npm run tauri:build -- --debug
ItsukaComic.app  55.85 MiB
ItsukaComic_0.6.0_aarch64.dmg  15.47 MiB
```

## 自动化结果

```text
cargo test --manifest-path src-tauri/Cargo.toml   214 passed
npm test                                           49 files / 714 tests passed
npm run typecheck                                  exit 0
npm run build                                      exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- `images`：WebP/PNG/JPEG 尺寸；100×20000 图切成 8192/8192/3616 三张 WebP；越界 tile、缺失/损坏文件。
- `page_source`：图片尺寸解析；PDF/EPUB/封面 ref 在 Plan 5 前返回 None；并发同 key 只生成一次；缓存复用。
- `protocol`：`comic://localhost/f|d` 解析；非法 scheme/host；未登记路径拒绝；content-type。
- `page_size`：图片返回尺寸；PDF/EPUB ref 返回 None。
- `tauriBridge`：`getPageSize` 路由。

## 未自动化 / 未测量

- 实际 Tauri 窗口打开图片卷、`comic://` 首次加载、滚动与长条切片的视觉效果：未自动化（无 Playwright）。
- 500 页长条 RSS/footprint 与 Electron 基线（487–490 MiB 主进程 / 908–919 MiB 整应用）的对照：**not measured — GUI 未自动化**。
- PDF/EPUB 渲染、`readEpub`、临时 CBZ/ZIP、原生拖放：Plan 5。

## 已知差异

- 画面图片 URL 保持 `comic://{f|d}/...`（与 Electron 共用 pageRef），Tauri 协议处理器同时接受 `comic://localhost/{f|d}/...`。
- Plan 4 只服务文件夹图片；PDF/EPUB/封面 ref 在 Plan 5 前返回 404 或 None。
