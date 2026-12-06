<p align="center">
  <img src="build/icon.png" width="120" alt="ItsukaComic 图标">
</p>

<h1 align="center">ItsukaComic</h1>

<p align="center">
  macOS 漫画与文档阅读器。把文件夹变成书架，把系列、卷、标签和阅读进度留在本地。
</p>

## 为什么是文件夹

ItsukaComic 不要求导入、转换或重命名你的漫画。一个系列就是一个文件夹，系列下的每个图片文件夹、单个 PDF 或单个 EPUB 都是一卷。你继续用 Finder 管理文件，应用负责扫描、阅读和记住进度。

- 书库是你自己的目录结构，不是应用私有的资料库。
- 阅读进度、标签、书签和元数据只存在本机 SQLite。
- 不登录、不上传书库；只在检查更新和下载更新时访问 GitHub；没有账号体系。

## 功能

### 书架

- 一个系列 = 一个文件夹；系列下每个直接含图片的子文件夹、单个 PDF 或单个 EPUB = 一卷，可以混合。
- 系列封面堆叠、系列进度、快速续读；按最近阅读、添加时间、标题或年份排序。
- 卷选择使用 coverflow：拖动或触摸板左右滑动换卷，支持方向键与 Enter。
- 卷顺序可自定义；「第 N 卷」、续读、封面堆叠和 coverflow 都跟随自定义顺序。
- 丢失卷显示「已丢失 / 部分缺失」；单卷可重新定位，全部卷丢失的系列可「重新关联系列」。
- 同一磁盘内改名或移动系列文件夹，会自动保留标签、年份、状态、作者、进度、书签、封面和卷顺序。

### 查找

- 按系列名、作者、标签和卷名搜索。
- 可折叠筛选栏：标签、年份区间、阅读状态、格式、作者、系列状态。
- 标签多选按 AND（同时满足）；不同筛选组之间 AND；组内阅读/格式/作者/状态选项按 OR。
- 支持「年份未知」「无标签」「作者未知」，选项旁显示当前结果数量。
- 筛选与侧栏展开状态会保留到下次启动。
- 系列网格在超过 200 个结果时只渲染视口附近的卡片；面向 5,000 系列 / 20,000 卷设计。

### 阅读

- 图片、PDF 和纯图片 EPUB 共用图片阅读器：连续滚动、单页、双页。
- 单页可缩放；双页支持右开/左开，横图自动独占一屏。
- 超高页面自动纵向切片，长条漫画和超长扫描页都能正常显示。
- 页码/滑块跳页（`G`）、按页书签（`B`）、每卷记住阅读模式/方向/缩放。
- 卷首/卷末显示「上一卷 / 下一卷」提示卡，点击或聚焦后按 Enter 才换卷，不自动跳卷；临时查看不显示。
- 「隐藏此页」（`H`）把当前页移出阅读顺序，双页模式隐藏当前跨页，最后一页不可隐藏；6 秒内可撤销，「隐藏页 N」面板可单页恢复或全部恢复。
- 隐藏页不计入页数、进度和读完状态，对应书签与封面一并隐藏；仅图片/PDF/纯图片 EPUB 支持，固定版式与文字 EPUB 只有换卷提示。
- 阅读进度防抖保存，退出即存，读完自动标记。

### PDF 与 EPUB

- PDF 在主进程按需渲染，打开大文档时不会预渲染整本。
- 纯图片 EPUB 按 spine 提取整页图，继续使用图片阅读器。
- 文字 EPUB 使用独立阅读视图：分页、目录（`T`）、字号 80–160%、纸色/护眼/夜间主题。
- 文字 EPUB 支持按 CFI 的书签、精确续读和百分比跳转（`G`）。
- 固定版式 EPUB 支持左右翻页。
- 文字/固定版式 EPUB 的卷首/卷末同样显示「上一卷 / 下一卷」提示卡；不支持隐藏页。
- 封面优先使用 PDF 第一页或 EPUB 的 OPF cover。
- 加密/DRM 文档会标记为无法打开，不尝试绕过。

### 临时查看 CBZ / ZIP

- 拖入窗口，或从侧栏「临时」入口打开；不进入书架、系列、卷、搜索或统计。
- 复用连续滚动、单页、双页、缩放和超高图切片。
- 最近临时打开和最后页码单独保存，可逐条移除或清空。
- 压缩包页面写入系统临时目录，退出即清理。
- CBR/RAR/7z/TAR 不支持；加密压缩包不支持。

## 系列与卷

```text
漫画/
  系列A/
    第1卷/*.webp      # 图片文件夹，一卷
    第2卷.pdf         # 单个 PDF，一卷
    第3卷.epub        # 单个 EPUB，一卷
  单卷系列/*.webp     # 监控根直接含图片时，本身作为单卷系列
```

| 来源 | 识别 | 阅读方式 |
|---|---|---|
| 图片文件夹 | `webp/jpg/jpeg/png/gif` | 图片阅读器 |
| PDF | 单个 `.pdf` | 图片阅读器（按需渲染） |
| 纯图片 EPUB | spine 中只有整页图 | 图片阅读器 |
| 固定版式 / 文字 EPUB | 有排版或文字 | EPUB 阅读视图 |
| CBZ / ZIP | 拖入或「临时」入口 | 临时图片阅读器，不入库 |
| CBR / RAR / 7z / TAR | — | 不支持 |

## 安装

需要 macOS（Apple Silicon / arm64）。

1. 从 [Releases](https://github.com/ItsukaKotori/ItsukaComic/releases) 下载 `ItsukaComic-mac-arm64.zip`。
2. 解压后把 `ItsukaComic.app` 拖进「应用程序」。
3. 如果系统提示「已损坏」，移除下载隔离属性：

```bash
xattr -dr com.apple.quarantine /Applications/ItsukaComic.app
open /Applications/ItsukaComic.app
```

也可以在「系统设置 → 隐私与安全性」里选择「仍要打开」。

当前 Release 默认使用 ad-hoc 签名，未经过 Apple 公证；首次打开可能被 Gatekeeper 拦截。要获得双击直接打开、无提示的体验，需要 Developer ID 签名与公证。

### 签名与公证

在 GitHub 仓库的 Actions Secrets 中配置：

| Secret | 内容 |
|---|---|
| `CSC_LINK` | Developer ID Application `.p12` 的 base64 |
| `CSC_KEY_PASSWORD` | `.p12` 导出密码 |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple ID 的 App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

配置后，打包任务会使用 Developer ID 签名、`notarytool` 提交公证、`stapler` 装订票据，再生成 zip 和 SHA-256。未配置 `CSC_LINK` 时自动回退到 ad-hoc 签名。

## 使用

### 第一次打开

1. 点左下角「设置」或空书架的「添加第一个系列文件夹」。
2. 选择漫画根目录。应用会递归扫描；每个系列文件夹下直接含图片的子文件夹、PDF、EPUB 都会成为一卷。
3. 回到书架，点系列卡继续阅读，或点「全部 N 卷」选择卷。

### 元数据

- 自动读取 ComicInfo.xml、EPUB OPF、PDF 元数据和图片文件夹名中的年份。
- 打开系列编辑弹框可修改系列名、作者、年份、连载状态和标签。
- 手动值优先；扫描/重扫不会覆盖。清空年份或作者即可回退自动值。
- 标签可切换「使用自动标签」；关闭后手动编辑，保存后以手动标签为准。

### 筛选

- 侧栏默认展开，可收起；筛选状态和展开状态会保留。
- 标签多选是 AND；例如「奇幻 + 已完结」需要同时满足。
- 年份支持快捷年代段和自定义起止年份。
- 阅读状态、格式、作者、系列状态组内是多选 OR。
- 顶部搜索与筛选同时生效。

### 更新

- 启动时最多每 24 小时检查一次 GitHub 最新 Release；默认开启，可在设置里关闭，也可手动「检查更新」。
- 发现新版本时设置入口显示提示点；先提示，不自动下载。
- 「更新内容」在应用内显示新版本的发布说明，「更新日志」显示内置的版本历史，不必跳转 GitHub。
- 点「下载更新」后，从 Release 下载 `ItsukaComic-mac-arm64.zip`（本地文件名包含版本号）和对应的 `.sha256`；校验信息只在内存中读取、不保存，校验通过后在 Finder 中显示。
- 不会自动安装：退出应用，解压 zip，用新的 `ItsukaComic.app` 替换「应用程序」里的旧版本。
- 当前为 ad-hoc 签名，无法自动替换自身；从 v0.3.0 升级需要手动安装一次 v0.3.1。

### 快捷键

| 操作 | 快捷键 |
|---|---|
| 搜索书架 | `⌘F` |
| 跳页 | `G` |
| 书签 | `B`（临时查看不保存） |
| 隐藏当前页 | `H`（临时查看不支持） |
| 目录 | `T`（文字 EPUB） |
| 返回书架 | `Esc` |
| 翻页 / 滚动 | 方向键、空格、PageUp/PageDown |
| 缩放（单页/双页） | `⌘+` / `⌘-` / `⌘0` |
| 打开压缩包 | `⌘O` |

## 数据

数据目录：`~/Library/Application Support/ItsukaComic/`

- `library.sqlite`：书架、系列、卷、标签、进度、书签、隐藏页；SQLite/WAL。
- 隐藏页只存页引用，可随时恢复；跟随系列同盘移动与跨盘重联，页面文件消失后扫描自动清理引用。
- `recent-archives.json`：最近临时打开；可单独清空。
- `page-cache/`：PDF/EPUB 渲染缓存；可删除，删除后重新生成。
- `update-state.json`：上次检查时间、自动检查开关、缓存的最新 Release 信息；不含书库内容。
- 启动失败时（例如用旧版本打开新版本创建的书库）会弹应用内的说明窗口，写明原因和数据目录，可「打开数据目录」后退出；不会无声地停在 Dock 里。

数据只保存在本机。应用不包含账号、云同步或遥测。检查更新只会向 GitHub API 发送请求，不上传书库内容、路径或用户标识。

### 迁移

- 首次启动会把旧的 `library.json` 自动迁入，原文件改名为 `library.json.migrated-<时间戳>`。
- 旧 SQLite v1–v6 会自动迁移到 v7；阅读进度、封面、读完状态、书签、卷顺序和隐藏页保留。
- v1–v5 迁移前会尽力备份为 `library.sqlite.v5.bak`，v6 迁移前备份为 `library.sqlite.v6.bak`；备份失败不阻塞迁移。
- 现有作者按手动值保留；标签、年份等自动元数据在随后扫描中补齐。
- 同一磁盘内改名/移动系列文件夹会自动跟随；跨磁盘移动后使用「重新关联系列」。

## 开发

需要 Node ≥ 20。

```bash
npm install
npm run dev        # 开发模式
npm test           # Vitest 单元测试
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建 main / preload / renderer
npm run dist       # 产出 dist/mac-arm64/ItsukaComic.app
```

开发辅助环境变量：

- `ITSUKA_FIXTURE_ROOT=/path/to/dir`：启动时自动把目录加入监控。
- 开发模式（`npm run dev`）默认使用独立数据目录 `<userData>-dev`（macOS 为 `~/Library/Application Support/ItsukaComic-dev`），不会读写正式版书架。
- `ITSUKA_DATA_DIR=/path/to/data`：显式指定数据目录（正式包同样生效），目录不存在会自动创建。
- `ITSUKA_UPDATE_CURRENT_VERSION=0.2.0`：仅开发模式生效，覆盖当前版本号以测试更新界面。

CI 在 GitHub Actions 上运行测试、类型检查、构建和 macOS arm64 打包；发布 Release 前会校验 tag 与 `package.json` 版本一致，推送 `v*` 标签会把 zip 和校验文件发布到 Release。

## 已知限制

- 仅提供 macOS arm64 构建。
- 更新为半自动：自动检查；点「下载更新」后，下载、校验和 Finder 定位自动完成，替换应用仍需手动完成，暂不支持自动安装。
- 当前 Release 使用 ad-hoc 签名，未使用 Developer ID 与 notarize；Gatekeeper 可能提示，更新也需要手动替换。
- 不支持 CBZ/ZIP 入库、CBR/RAR/7z/TAR 直读、加密压缩包。
- PDF 文本选择、搜索、OCR 暂不支持。
- EPUB 批注、高亮、全文搜索、词典、朗读暂不支持。
- 暂无云同步、移动端、账号体系。

## Roadmap

- **文档阅读深度**：PDF 文本搜索、EPUB 批注/搜索。
- **分发**：Developer ID 签名、公证；拿到 Developer ID 后评估自动安装更新。
- **书库维护**：去重、备份/恢复、缓存清理策略。

## Changelog

版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## License

MIT © ItsukaKotori
