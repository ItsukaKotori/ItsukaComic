# ItsukaComic — 更新检查与下载设计

- 日期: 2026-12-04
- 状态: 已确认（2026-12-04）
- 范围: GitHub 最新 Release 检查、启动检查、设置页更新区、下载 zip + SHA-256 校验、Finder 显示
- 前置: v0.3.0 已发布；当前无 Developer ID，应用为 ad-hoc 签名
- 后续: 拿到 Developer ID 后，再评估 electron-updater 自动安装

## 1. 目标

让用户知道是否有新版本，并能从应用里完成“发现 → 下载 → 校验 → 在 Finder 中显示”，最后手动替换应用。

1. 启动时最多每 24 小时检查一次 GitHub 最新 Release。
2. 设置里有「检查更新」按钮；发现新版本时设置入口显示提示点。
3. 发现新版本后只提示，不自动下载；用户点「下载更新」才开始。
4. 下载官方 `ItsukaComic-mac-arm64.zip` 和 `.sha256`，校验通过后在 Finder 中显示。
5. 不自动解压、不自动替换、不自动重启；用户退出应用后手动替换。
6. 不新增运行时依赖。

## 2. 用户已确认的决定

- 没有 Developer ID，不做自动安装；只做半自动更新。
- 检查按钮放在设置里的「更新」区。
- 启动时检查更新；发现新版本时在设置入口加一个提示点。
- 设置里提供「启动时检查更新」开关，默认开启。
- 发现新版本先提示，用户点「下载更新」再下载。
- 下载后校验 SHA-256，并在 Finder 中显示。

## 3. 非目标

- 自动下载、自动替换、自动重启安装。
- Developer ID 签名、公证、Sparkle/Squirrel 集成。
- 预发布通道、灰度、增量更新、断点续传。
- Windows/Linux 更新。
- GitHub Token、私有仓库、企业代理配置。
- 自动解压或打开下载的 zip。
- 在应用内渲染完整 Markdown Release notes；只提供摘要和打开 Release 页。

## 4. 总体结构

```text
main process
  UpdateService
    - 读/写 update-state.json
    - GitHub latest release 检查
    - 版本比较
    - 下载 zip + sha256、校验、Finder 显示
  update IPC
    - check / download / cancel / openRelease / showDownload / setAutoCheck
    - update:changed 事件

renderer
  useUpdateStatus
    - 当前状态、提示点
  SettingsView「更新」区
    - 当前版本、开关、检查按钮、下载/进度/在 Finder 中显示
  LibraryView 设置入口提示点
```

## 5. 版本与 Release 约定

- 当前版本：`app.getVersion()`（打包后来自 `package.json`）。
- Release tag 必须是 `v<major>.<minor>.<patch>`，例如 `v0.3.1`。
- 只使用 GitHub `releases/latest`；它排除 draft 和 prerelease。
- 资产名固定：
  - `ItsukaComic-mac-arm64.zip`
  - `ItsukaComic-mac-arm64.zip.sha256`
- 比较规则：
  - 解析 `v?` 前缀和 `major.minor.patch`；忽略预发布/构建后缀（当前不使用）。
  - `latest > current` → 有新版本。
  - `latest <= current` → 已是最新。
  - 解析失败 → 检查失败，不提示更新。

## 6. GitHub API

```http
GET https://api.github.com/repos/ItsukaKotori/ItsukaComic/releases/latest
Accept: application/vnd.github+json
User-Agent: ItsukaComic/<currentVersion>
```

使用主进程 `net.fetch`（自动处理代理和 GitHub 重定向）。需要的字段：

- `tag_name`
- `name`
- `html_url`
- `published_at`
- `prerelease` / `draft`（防御性检查）
- `assets[].name`
- `assets[].browser_download_url`

如果缺少 zip 或 sha256 资产：状态为 `error`，提示「这个 Release 缺少更新文件」，提供「打开 Release」按钮。

## 7. 状态与缓存

```ts
type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

interface UpdateStatus {
  phase: UpdatePhase
  currentVersion: string
  autoCheck: boolean
  latest?: {
    version: string      // 0.3.1
    tag: string          // v0.3.1
    name: string
    releaseUrl: string
    publishedAt: string
    assetName: string
    checksumName: string
  }
  download?: {
    fileName: string
    received: number
    total: number | null
  }
  downloaded?: {
    tag: string
    path: string
  }
  error?: string
}
```

- `phase` 表示“当前操作”，`latest`/`downloaded` 是已经取得的结果。
- 检查或下载失败时只设置 `error`，**不清空** `latest` 或 `downloaded`；设置入口的提示点和「下载更新」/「在 Finder 中显示」仍可用。
- 已下载同一 tag 时再次检查不重新下载；`downloaded` 按 tag 保留，直到发现更新 tag。
- 若发现更新的 tag，旧的 `downloaded` 清空。

`userData/update-state.json`：

```json
{
  "version": 1,
  "autoCheck": true,
  "lastCheckAt": "2026-12-04T12:00:00.000Z",
  "latest": {
    "version": "0.3.1",
    "tag": "v0.3.1",
    "name": "v0.3.1",
    "releaseUrl": "https://github.com/.../releases/tag/v0.3.1",
    "publishedAt": "2026-12-10T00:00:00Z",
    "assetName": "ItsukaComic-mac-arm64.zip",
    "checksumName": "ItsukaComic-mac-arm64.zip.sha256",
    "zipUrl": "https://github.com/.../download/v0.3.1/ItsukaComic-mac-arm64.zip",
    "sha256Url": "https://github.com/.../download/v0.3.1/ItsukaComic-mac-arm64.zip.sha256"
  }
}
```

- `zipUrl` / `sha256Url` 只在主进程内部使用，不暴露给渲染层。
- 启动检查：距离 `lastCheckAt` ≥ 24 小时才请求；否则使用缓存。
- 手动检查：忽略缓存，总是请求。
- `lastCheckAt` 只在成功拿到 GitHub 响应后更新；失败不推进，下一次启动仍可重试。
- 下载状态不持久化；重启后回到 `idle`，残留 `.part` 文件清理。
- 如果缓存的 asset URL 在下载时 404，重新请求一次 `/releases/latest`；仍失败则打开 Release 页。
- 写 JSON 使用临时文件 + rename；读取失败按空状态处理。

## 8. 检查流程

### 8.1 启动检查

- 仅在 `app.isPackaged` 时执行；开发模式不自动请求。
- 窗口显示后延迟约 5 秒执行，避免和启动扫描抢资源。
- `autoCheck=false` 时不执行。
- 检查失败静默，不弹错；保留上次可用状态/提示点。
- 发现新版本：设置入口显示提示点；设置页显示版本和「下载更新」。
- 没有新版本：清除提示点。

### 8.2 手动检查

- 设置页「检查更新」按钮。
- 检查中禁用按钮，显示「正在检查…」。
- 结果：
  - 已是最新：「当前已是最新版本」。
  - 有新版本：显示 tag、发布时间、「下载更新」「打开 Release 说明」。
  - 失败：显示错误原因和「重试」。
- 手动检查可与启动检查共用同一 in-flight Promise，避免并发请求。

## 9. 下载流程

只有用户点击「下载更新」才执行。

1. 从 `latest` 状态取 zip 和 sha256 的 URL。
2. 下载到 `app.getPath('downloads')/ItsukaComic-<tag>-mac-arm64.zip`；文件已存在时追加 `-2`、`-3`。
3. 先写 `.part`，用 `AbortController` 支持取消。
4. 同时下载 `.sha256` 文本（很小），解析第一个 64 位十六进制哈希。
5. 计算下载文件的 SHA-256；不匹配则删除 `.part`，状态 `error`，提示校验失败。
6. 校验通过后 rename 为最终文件，`shell.showItemInFolder(path)`，状态 `downloaded`。
7. UI 显示「已下载并校验」+「在 Finder 中显示」+ 手动替换说明。
8. 不自动解压、不打开 zip、不退出应用。

下载进度：

- `content-length` 可用时显示百分比和字节数。
- 不可用时显示已下载字节数/不确定进度。
- 取消按钮调用 AbortController；清理 `.part`。

安全：

- 只下载 GitHub API 返回的 assets URL。
- 强制 HTTPS。
- 必须存在 sha256 且校验通过；缺失则拒绝下载并打开 Release 页。
- 不执行下载内容；不把 zip 放到应用包内。
- 下载路径只使用固定文件名和 tag 清理后的字符。

## 10. 设置页 UI

在现有 `SettingsView` 增加「更新」区（放在文件夹列表之后、版本页脚之前）：

```text
更新
当前版本 0.3.1
[启动时检查更新] 开关
[检查更新] 按钮

发现 v0.4.0
发布于 2026-12-10
[下载更新] [打开 Release 说明]

下载中 42%  [取消]
已下载并校验  [在 Finder 中显示]
退出 ItsukaComic 后解压 zip，替换「应用程序」里的旧版本。
```

- 当前版本来自 `UpdateStatus.currentVersion`，替换 SettingsView 页脚硬编码的 `0.1.0`。
- 提示点：`LibraryView` 设置 rail 按钮右上角一个小茶色圆点；仅当 `phase === 'available'` 时显示；`aria-label` 包含「有新版本」。
- 设置页打开时读取最新状态；订阅 `update:changed` 实时更新。
- 提示点不弹窗、不打断阅读。

## 11. IPC / preload

| 通道 | 参数 | 返回 |
|---|---|---|
| `update:status` | 无 | `UpdateStatus` |
| `update:check` | 无 | `UpdateStatus` |
| `update:download` | 无 | `UpdateStatus` |
| `update:cancel` | 无 | `void` |
| `update:setAutoCheck` | `boolean` | `UpdateStatus` |
| `update:openRelease` | 无 | `void` |
| `update:showDownload` | 无 | `void` |
| `update:changed`（main → renderer） | `UpdateStatus` | 事件 |

`ComicApi` 增加对应方法；preload 只做转发。所有 IPC 在主进程再次校验参数。

## 12. 菜单

可选：在 macOS app menu 增加「检查更新…」，点击后打开设置并触发检查。不是本期验收必需；设置按钮是主入口。

## 13. 数据与隐私

- 自动检查会向 `api.github.com` 发起请求；不含书库内容、文件路径或用户标识。
- 设置里有开关；关闭后不自动请求，手动检查仍可用。
- 下载只访问 GitHub Release 资产。
- 不在 README 里写“完全不联网”；改为“除更新检查/下载外不联网”。

## 14. 测试

### 14.1 单元/集成

- 版本解析/比较：`v0.3.0`、`0.3.1`、`0.10.0`、预发布后缀、非法 tag。
- GitHub 响应映射：正常、prerelease/draft 防御、缺资产、缺字段、非 semver tag。
- 缓存：24 小时内不重复请求；手动检查忽略缓存；autoCheck=false 不请求。
- 下载：进度、取消、`.part` 清理、sha256 匹配/不匹配、缺 sha256 拒绝。
- IPC：状态、检查、下载、取消、开关、打开 Release、显示文件；非法参数不崩溃。
- 设置页：提示点、当前版本、检查状态、下载按钮、手动替换说明。
- 本项目没有 renderer 测试环境（Vitest 为 node-only，无 jsdom/Testing Library）；自动化测试只覆盖 shared/main 逻辑，设置页与提示点走手工验收。不新增前端测试依赖。

### 14.2 手工验收

- 当前版本与最新 Release 相同 → 「已是最新版本」，无提示点。
- 用测试 Release（或临时调低 currentVersion）→ 「发现新版本」，设置入口提示点。
- 下载真实 v0.3.0 zip + sha256 → 进度、校验通过、Finder 显示。
- 篡改 sha256 → 校验失败，文件删除，错误可见。
- 取消下载 → `.part` 清理，状态回到可重试。
- 关闭启动检查 → 重启不自动请求；手动仍可检查。
- 设置页重启后保留 autoCheck；下载状态不持久化。
- 开发模式不自动检查；手动检查可工作。

## 15. 发布与兼容

- 该功能随下一个版本发布（建议 `v0.3.1`）。
- `v0.3.0` 没有更新器，用户需要手动安装一次 `v0.3.1`；之后才能收到后续版本提示。
- Release 资产名必须保持 `ItsukaComic-mac-arm64.zip` 和 `.sha256`。
- CI 发布前检查 tag 与 `package.json` 版本一致：`v${package.version} == ${GITHUB_REF_NAME}`；不一致直接失败，避免客户端把旧包当成新版本反复下载。
- 当前无 Developer ID，继续使用 ad-hoc 签名；下载页和设置页说明需要手动替换。
- 未来拿到 Developer ID 后，再评估 `electron-updater` 自动安装；本设计的检查/下载层可复用。

## 16. 风险与取舍

- GitHub API 未认证限流（60 次/小时）；24 小时缓存 + 单次启动检查足够。
- 用户可能以为会“自动安装”；UI/README 明确「下载后在 Finder 中手动替换」。
- 只校验 SHA-256，不做代码签名验证；校验文件来自同一 Release，能防传输损坏，但不能防 GitHub 账号被攻破。
- 下载 150MB+ 需要进度和取消；不实现断点续传。
- 自动检查会产生一次网络请求；用开关和文档说明。
- Release 资产缺失/命名变化会让更新失败；在 CI 里固定资产名，并在检查时明确报错。
- 开发模式 `app.isPackaged=false` 不自动检查；手动检查可用于联调。

## 17. 留给构建者的决定

- `update-state.json` 的确切字段和损坏恢复策略。
- 使用 `net.fetch` 的流式下载实现和进度节流频率。
- 下载文件名的具体 tag 清理规则。
- 设置「更新」区的具体布局/文案。
- 是否增加 app menu 的「检查更新…」。
- Release notes 摘要显示多少字符（或只放链接）。
