# Tauri 发布门槛冒烟记录 — 2026-12-12

- 对象：Plan 7（updater / 启动失败窗口 / CSP / 签名 CI / 删除 Electron 前门槛）分支 `tauri-release`，基线 `704d157`。
- 结论：**体积与空闲内存门槛通过；5,000 系列稳态 CPU/RSS/fd 通过；阅读峰值、冷启动到网格与公证未在本轮测量。**
- 构建：`SIGN_IDENTITY= ./scripts/release-macos.sh`（本机无 Developer ID，ad-hoc 签名）。

## 产物

```text
ItsukaComic.app                 34,116 KB（33.3 MiB）
ItsukaComic-mac-arm64.dmg       14,247,228 bytes（13.6 MiB）
ItsukaComic-mac-arm64.dmg.sha256 5a765e53eb10c09fd4de54c91ae604a8df42f4db8b95a014a898853183e67119
codesign --verify --deep --strict  valid on disk / satisfies its Designated Requirement
hdiutil verify                    VALID
```

门槛：dmg ≤ 30 MB、`.app` ≤ 80 MB — **通过**。

## 空闲内存（22 系列书库，release）

用 `ITSUKA_FIXTURE_ROOT` 注入 22 系列 / 88 卷 fixture，启动后 60 秒采样 10 秒：

| 指标 | Electron 0.5.1（22 系列，整个应用） | Tauri 0.6.0 release | 占比 |
|---|---|---|---|
| 空闲 RSS | 721 MiB | 198.5 MiB（203,280 KB） | 27.5% |
| 空闲 footprint | 327 MiB | 136.0 MiB（139,264 KB） | 41.6% |
| 空闲 CPU | — | 0.0% | — |

门槛：空闲内存 ≤ 基线 50% — **通过**。

## 5,000 系列稳定性（release）

`node tools/gen-fixtures.mjs --series 5000`（5,000 系列 / 20,000 卷 / 30,000 文件 / 2.0 GiB）。首次扫描后连续 60 秒每秒采样：

```text
samples=60  max_rss_kb=220192  avg_rss_kb=210421  max_cpu=0.8  avg_cpu=0.0  avg_fds=75
DB: series=5003, comics=20005
```

- 稳态 CPU 平均 0.0%、峰值 0.8%；RSS 从 220 MiB 回落到 181 MiB，无上涨；fd 75（`<128` 预算）；未出现 `EMFILE`。
- 首次扫描期间 CPU 峰值 50.2%（预期，未计入稳态）。
- 门槛：CPU 接近 0、RSS 不涨、fd 预算内、无 EMFILE — **通过**。

## 自动化

```text
cargo test --manifest-path src-tauri/Cargo.toml   298 passed
npm test                                           12 files / 185 tests passed（Electron 删除后）
npm run typecheck                                  exit 0
cargo clippy --all-targets -- -D warnings           clean
cargo fmt --check                                   clean
./scripts/release-macos.test.sh                     passed
```

## 未自动化 / 未测量

- 冷启动到书架网格、PDF/长条阅读峰值内存、关闭阅读器后内存：**not measured — 本轮未做 GUI 驱动**。
- CSP 下 folder/PDF/EPUB/CBZ 的实际渲染：**not observed — 测试时用户会话被全屏应用占用**；配置已由 `security_config` 测试逐字断言，debug build 成功。
- 公证与 Developer ID 签名：**not measured — 本机无证书**；ad-hoc 路径已跑通，CI 的证书导入/公证步骤未在本机执行。
- 旧版 v0.5.1 更新器下载新 dmg 的端到端：**not measured — 需要 GitHub Release 资产**。

## 已知差异 / 限制

- 启动失败页使用 `<tmp>/itsuka-startup-error-<pid>.html` + `file://` 加载，并显式 `window.show()`；下次失败启动会清理旧页面。
- 更新检查只在 release 构建自动执行；debug 构建手动检查仍可用。
- 自动检查、下载、校验、取消、Finder 显示与 Release 打开已由 Rust/桥接测试覆盖，真实 GitHub 网络未在本轮触发。
