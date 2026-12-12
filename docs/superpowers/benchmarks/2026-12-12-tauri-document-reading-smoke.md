# Tauri 文档阅读冒烟记录 — 2026-12-12

- 对象：Plan 5（PDF + EPUB 阅读）分支 `tauri-documents`，基线 `4982c90`。
- 结论：**PDF/EPUB 链路通过自动化验证；GUI 翻页与内存对照未自动化。**
- 覆盖：pdfium 绑定/页数/尺寸/1600px WebP、加密 PDF 拒绝、EPUB image-only 页/封面提取、`comic://d` 文档引用、`readEpub`、`getPageSize`。

## 构建

```text
npm run tauri:build -- --debug
ItsukaComic.app  72.50 MiB
ItsukaComic_0.6.0_aarch64.dmg  20.33 MiB
```

`libpdfium.dylib`（7.7 MiB）与 `PDFIUM-LICENSE` 已在 bundle 中：
`Contents/Resources/resources/libpdfium.dylib`。

## 自动化结果

```text
cargo test --manifest-path src-tauri/Cargo.toml   232 passed
npm test                                           49 files / 715 tests passed
npm run typecheck                                  exit 0
npm run build                                      exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
```

关键用例：

- `pdfium`：2 页 fixture PDF 页数/尺寸；首页渲染为 1600px 宽 WebP；全部页渲染不 panic；加密/缺失拒绝；跨线程只绑定一次。
- `epub`：image-only 页与封面提取；缩小不放大；DRM/文字 EPUB 不提取页。
- `page_source`：PDF/EPUB/封面尺寸；PDF/EPUB 文档 WebP 缓存；未登记 ref 不解析。
- `pages`：`readEpub` 仅对已登记 EPUB 返回字节；`getPageSize` 覆盖 PDF/EPUB/封面。
- `tauriBridge`：`readEpub` 返回 `ArrayBuffer`；`getPageSize` 路由。

## 未自动化 / 未测量

- 实际 Tauri 窗口打开 200 页 PDF、翻页、EPUB 文字/固定版式渲染：**not measured — GUI 未自动化**。
- 200 页 PDF 的 RSS/footprint 与 Electron 基线对照：**not measured — GUI 未自动化**。
- 临时 CBZ/ZIP、原生拖放、更新器、签名/公证：Plan 6–7。

## 已知差异 / 限制

- pdfium 原生解析不可取消；当前没有启用超时/poison，极端卡死需重启应用（Plan 6/7 补齐或明确豁免）。
- `readEpub` 通过 Tauri IPC 返回字节数组，再由桥接转成 `ArrayBuffer`；大 EPUB 有一次拷贝开销。
- 文字/固定版式 EPUB 仍由 epub.js 渲染，Rust 不参与排版。
