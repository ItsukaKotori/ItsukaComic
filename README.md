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
- 书架顶部快捷视图：`全部` / `未读` / `在读` / `最近添加` / `有新卷`，一键切换（复用筛选与排序）。
- 新卷提醒：自上次阅读某个系列之后加入、且还没打开过的卷，在书架卡片、卷选择器和平铺卡片上标记「新」；从未读过的系列不标记。
- 左侧主导航：`书架` / `统计` / `临时`，`设置` 固定在底部；设置内按「阅读 / 书库来源 / 备份与恢复 / 页面缓存 / 更新与关于」分类。
- 书架支持「系列 / 平铺」两种展示：平铺把所有卷按卡片网格直接展示，点击卷直接阅读；平铺下搜索、阅读状态、格式和侧栏计数按卷生效。
- 卷选择使用 coverflow：拖动或触摸板左右滑动换卷，支持方向键与 Enter。
- 卷显示优先采用 ComicInfo.xml 的 Title、Series 与 Number（缺失 Number 时回退 Volume），Title 与系列名不同时以「· 标题」后缀显示；支持 1.5、2.5、Extra 等特殊卷号。新扫描的卷按有效卷号排序，已有卷顺序与手动拖动顺序保持不变。
- 卷顺序可自定义；没有 ComicInfo 卷号时按顺序显示为「第 N 卷」，续读、封面堆叠和 coverflow 都跟随当前顺序。
- 丢失卷显示「已丢失 / 部分缺失」；单卷可重新定位，全部卷丢失的系列可「重新关联系列」。
- 同一磁盘内改名或移动系列文件夹，会自动保留标签、年份、状态、作者、进度、书签、封面和卷顺序。

### 查找

- 按系列名、作者、标签、卷名搜索；也匹配 ComicInfo 的卷标题、卷号、卷数和系列名。
- 可折叠筛选栏：标签、年份区间、阅读状态（含「有新卷」）、格式、作者、系列状态。
- 标签多选按 AND（同时满足）；不同筛选组之间 AND；组内阅读/格式/作者/状态选项按 OR。
- 支持「年份未知」「无标签」「作者未知」，选项旁显示当前结果数量。
- 筛选与侧栏展开状态会保留到下次启动。
- 系列网格在超过 200 个结果时只渲染视口附近的卡片；面向 5,000 系列 / 20,000 卷设计。

### 阅读

- 图片、PDF 和纯图片 EPUB 共用图片阅读器：连续滚动、单页、双页。
- 单页可缩放；双页支持右开/左开，横图自动独占一屏。
- 连续滚动模式的方向键 / PageUp / PageDown / 空格按步长滚动；「设置 → 阅读」可调整全局默认步长（5%–100%，1% 一档），阅读器顶部「步长」可按卷微调并记住。
- 超高页面自动纵向切片，长条漫画和超长扫描页都能正常显示。
- 页码/滑块跳页（`G`）、按页书签（`B`）、每卷记住阅读模式/方向/缩放/滚动步长。
- 阅读器顶部点当前卷名或按 `V` 打开右侧卷列表，可随时切卷；切卷沿用当前阅读模式/方向/缩放/滚动步长/主题/字号。
- 平铺卡片和卷选择器提供「卷信息」按钮，显示 ComicInfo.xml 的 Title、Series、Number、Count、Volume、作者/作画、出版社、年份/月/日、简介、Genre、Tags、语言、状态、格式，以及 ISBN、Imprint、Web、GTIN、Digital、Inker、Colorist、Letterer、CoverArtist、Editor、Translator、AlternateSeries、StoryArc、StoryArcNumber、SeriesGroup、AgeRating、Manga、BlackAndWhite、Characters、Teams、Locations、MainCharacterOrTeam、Notes、ScanInformation 等扩展字段；PDF/EPUB 显示内嵌元数据。
- 卷首/卷末显示「上一卷 / 下一卷」提示卡，点击或聚焦后按 Enter 才换卷，不自动跳卷；临时查看不显示。
- 「隐藏此页」（`H`）把当前页移出阅读顺序，双页模式隐藏当前跨页，最后一页不可隐藏；6 秒内可撤销，「隐藏页 N」面板可单页恢复或全部恢复。
- 隐藏页不计入页数、进度和读完状态，对应书签与封面一并隐藏；仅图片/PDF/纯图片 EPUB 支持，固定版式与文字 EPUB 只有换卷提示。
- 阅读进度防抖保存，退出即存，读完自动标记。
- 阅读时长统计：阅读器可见且窗口聚焦时计时；左侧「统计」页显示今日 / 本周 / 累计时长、读完卷数、最近 14 天每天的时长和最近的阅读记录，点击可读的记录能直接续读；临时压缩包不计入。

### PDF 与 EPUB

- PDF 由 Rust/pdfium 按需渲染，打开大文档时不会预渲染整本。
- 纯图片 EPUB 按 spine 提取整页图，继续使用图片阅读器。
- 文字 EPUB 使用独立阅读视图：分页、目录（`T`）、字号 80–160%、纸色/护眼/夜间主题。
- 文字 EPUB 支持按 CFI 的书签、精确续读和百分比跳转（`G`）。
- 固定版式 EPUB 支持左右翻页。
- 文字/固定版式 EPUB 的卷首/卷末同样显示「上一卷 / 下一卷」提示卡；不支持隐藏页。
- 封面优先使用 PDF 第一页或 EPUB 的 OPF cover。
- 加密/DRM 文档会标记为无法打开，不尝试绕过。

### 临时查看 CBZ / ZIP

- 拖入窗口，或从左侧「临时」页打开；不进入书架、系列、卷、搜索或统计。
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

需要 macOS 13.3+（Apple Silicon / arm64）。

1. 从 [Releases](https://github.com/ItsukaKotori/ItsukaComic/releases) 下载 `ItsukaComic-mac-arm64.dmg`。
2. 打开 dmg，把 ItsukaComic 拖进「应用程序」。
3. 如果系统提示「已损坏」，移除下载隔离属性：

```bash
xattr -dr com.apple.quarantine /Applications/ItsukaComic.app
open /Applications/ItsukaComic.app
```

也可以在「系统设置 → 隐私与安全性」里选择「仍要打开」。

Release 由 GitHub Actions 构建：配置 Developer ID 后会签名应用、提交公证并装订公证票据；没有配置证书时回退到 ad-hoc 签名，首次打开可能被 Gatekeeper 拦截。

### 签名与公证

在 GitHub 仓库的 Actions Secrets 中配置：

| Secret | 内容 |
|---|---|
| `CSC_LINK` | Developer ID Application `.p12` 的 base64 |
| `CSC_KEY_PASSWORD` | `.p12` 导出密码 |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple ID 的 App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

配置后，CI 会导入证书、签名应用与 pdfium 动态库、用 `notarytool` 公证应用和 dmg、用 `stapler` 装订票据，再生成固定名称的 dmg 和 SHA-256。未配置 `CSC_LINK` 时自动回退到 ad-hoc 签名。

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
- 卷信息弹窗可「编辑」图片卷的 ComicInfo.xml（全部 43 个可编辑字段，分基本/出版/制作/系列与篇章/内容五组；PageCount 只读；Genre/Tags 逗号分隔；Manga/BlackAndWhite/Digital/AgeRating 用标准下拉，Month 校验 1–12、Day 校验 1–31）；只写改动过的字段，文件里其它元素、属性、注释和 CDATA 原样保留，写入是原子替换。
- 系列编辑弹窗可「把元数据写入全部卷」：系列名、作者/作画、出版社、年份/月/日、类型、标签、语言、状态、格式与全部扩展字段一次写进该系列全部图片卷，执行前逐卷预览；标题、编号、总数、卷号、简介仍按卷单独编辑，可选按卷顺序写入编号与总数。
- 卷信息弹窗的「导入 XML…」可粘贴 ComicInfo.xml 内容或导入本地 .xml 文件：预览「预览差异」（渲染式新旧字段对比）与「原文差异」（逐行 diff，均高亮变化、提示未识别元素），确认后整体创建或替换该卷的 ComicInfo.xml（保留原文件大小写文件名与 UTF-8 BOM 状态；内容忽略 BOM/换行一致时不写盘不重扫）。原文导入只做 XML 结构/编码/大小校验，不做日期/枚举语义校验；现有文件损坏或非 UTF-8 时仍可用合法新内容替换。
- 写入后书库立即刷新自动作者、年份和标签，不覆盖手动值。PDF/EPUB 卷不参与（内嵌元数据不可写）。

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
- 点「下载更新」后，从 Release 下载 `ItsukaComic-mac-arm64.dmg`（本地文件名包含版本号）和对应的 `.sha256`；校验信息只在内存中读取、不保存，校验通过后在 Finder 中显示。
- 不会自动安装：退出应用，打开 dmg，把 ItsukaComic 拖进「应用程序」替换旧版本。
- 从 v0.5.1（Electron）升级到 v0.6.0（Tauri）需要手动安装一次 0.6.0 dmg；之后恢复应用内检查更新。

### 备份与恢复

- 「设置 → 备份与恢复」分类可一键把本机数据打包成 `ItsukaComic-backup-<时间>.zip`，保存在数据目录的 `backups/` 下。
- 备份包含书库（进度、标签、书签、隐藏页、自定义书名/卷顺序、监控目录）、最近临时打开和 `itsuka.*` 偏好；不含漫画文件、页面缓存和更新状态。
- 本地备份列表可定位、恢复、删除；「从文件恢复…」支持选择任意 `.zip` 备份，先校验并显示摘要。
- 恢复前会先为当前书库自动生成一份「恢复前自动备份」；恢复失败或书库损坏时不会丢失现有数据。恢复后书库与偏好立即生效，不需要重启。

### 阅读统计

- 左侧「统计」页显示今日、本周（最近 7 天）和累计阅读时长、读完卷数、最近 14 天逐日时长与最近阅读记录，以及书架概览。
- 只在阅读器可见且窗口聚焦时计时；切到别的应用、最小化或合盖暂停，单次采样最多计 60 秒，不足 5 秒的片段不记录。
- 时长只存在本机 `library.sqlite`（`reading_sessions` 表），随书库备份一起保存；临时查看的压缩包不计时。

### 快捷键

| 操作 | 快捷键 |
|---|---|
| 搜索书架 | `⌘F` |
| 跳页 | `G` |
| 书签 | `B`（临时查看不保存） |
| 隐藏当前页 | `H`（临时查看不支持） |
| 目录 | `T`（文字 EPUB） |
| 卷列表 | `V` |
| 返回书架 | `Esc` |
| 翻页 / 滚动 | 方向键、空格、PageUp/PageDown |
| 缩放（单页/双页） | `⌘+` / `⌘-` / `⌘0` |
| 打开压缩包 | `⌘O` |

## 数据

数据目录：`~/Library/Application Support/ItsukaComic/`

- `library.sqlite`：书架、系列、卷、标签、进度、书签、隐藏页、阅读时长；SQLite/WAL。
- 隐藏页只存页引用，可随时恢复；跟随系列同盘移动与跨盘重联，页面文件消失后扫描自动清理引用。
- `recent-archives.json`：最近临时打开；可单独清空。
- `page-cache/`：PDF 渲染页、超长图切片和 EPUB 图片缓存；默认上限 512 MB，可在「设置 → 页面缓存」改成 256 MB / 512 MB / 1 GB / 2 GB 或不限制，超限按最近使用淘汰，也可一键清空。
- `backups/`：备份 zip 与恢复前的自动安全备份；可以整个删除，不影响阅读。
- `update-state.json`：上次检查时间、自动检查开关、缓存的最新 Release 信息；不含书库内容。
- 启动失败时（例如用旧版本打开新版本创建的书库）会弹应用内的说明窗口，写明原因和数据目录，可「打开数据目录」后退出；不会无声地停在 Dock 里。

数据只保存在本机。应用不包含账号、云同步或遥测。检查更新只会向 GitHub API 发送请求，不上传书库内容、路径或用户标识。

### 迁移

- 首次启动会把旧的 `library.json` 自动迁入，原文件改名为 `library.json.migrated-<时间戳>`。
- 旧 SQLite v1–v9 会自动迁移到 v10；导入的 ComicInfo 卷级字段会在迁移后由扫描补齐。阅读进度、封面、读完状态、书签、卷顺序、隐藏页、标签、系列元数据和设置保留。
- v1–v5 迁移前会尽力备份为 `library.sqlite.v5.bak`，v6/v7/v8/v9 迁移前分别备份为 `library.sqlite.v6.bak` / `library.sqlite.v7.bak` / `library.sqlite.v8.bak` / `library.sqlite.v9.bak`；备份失败不阻塞迁移。
- Electron 的 `localStorage`（阅读偏好、筛选、侧栏状态）会在首次启动时尽力导入 `settings` 表；缺失或损坏时使用默认值。
- 现有作者按手动值保留；标签、年份等自动元数据在随后扫描中补齐。
- 同一磁盘内改名/移动系列文件夹会自动跟随；跨磁盘移动后使用「重新关联系列」。

## 开发

需要 Node ≥ 20 和 Rust stable（macOS arm64）。

```bash
npm install
npm run dev        # Tauri 开发模式（Vite + Rust）
npm test           # Vitest 单元测试（shared + renderer）
npm run typecheck  # TypeScript 类型检查
npm run build      # 构建渲染层
npm run tauri:build  # 产出 src-tauri/target/release/bundle/macos/ItsukaComic.app
npm run release:mac # 签名/公证/重命名 dmg（需要时见 scripts/release-macos.sh）
```

### 架构

Tauri v2（Rust）+ 系统 WebView（WKWebView）承载现有 React 渲染层。Rust 侧负责书库扫描与监听、SQLite v10 与迁移、图片解码/切片/WebP、pdfium PDF 渲染、EPUB 结构解析、临时 CBZ/ZIP 会话、`comic://` 协议鉴权、更新检查/下载/校验与 GitHub Release 发布。没有 Node sidecar；Electron 主进程与 preload 已移除。

开发辅助环境变量：

- `ITSUKA_FIXTURE_ROOT=/path/to/dir`：启动时自动把目录加入监控。
- 开发模式（`npm run dev`）默认使用独立数据目录 `<userData>-dev`（macOS 为 `~/Library/Application Support/ItsukaComic-dev`），不会读写正式版书架。
- `ITSUKA_DATA_DIR=/path/to/data`：显式指定数据目录（正式包同样生效），目录不存在会自动创建。
- `ITSUKA_UPDATE_CURRENT_VERSION=0.2.0`：仅开发模式生效，覆盖当前版本号以测试更新界面。

CI 在 GitHub Actions 上运行测试、类型检查、构建和 macOS arm64 打包；发布 Release 前会校验 tag 与 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三处版本一致，推送 `v*` 标签会把 dmg 和校验文件发布到 Release。

## 已知限制

- 仅提供 macOS arm64 构建。
- 更新为半自动：自动检查；点「下载更新」后，下载、校验和 Finder 定位自动完成，替换应用仍需手动完成，暂不支持自动安装。
- 未配置 Developer ID 时使用 ad-hoc 签名且不公证；Gatekeeper 可能提示。配置后 CI 会签名并公证。
- 不支持 CBZ/ZIP 入库、CBR/RAR/7z/TAR 直读、加密压缩包。
- ComicInfo.xml 只支持 UTF-8；字段编辑不会改写无法解析或非 UTF-8 的文件。原文导入可整体替换损坏文件，但只做结构/编码/大小校验，不校验 Year、Month、Day 或枚举值的语义。
- PDF 文本选择、搜索、OCR 暂不支持。
- EPUB 批注、高亮、全文搜索、词典、朗读暂不支持。
- 暂无云同步、移动端、账号体系。

## Roadmap

- **文档阅读深度**：PDF 文本搜索、EPUB 批注/搜索。
- **分发**：评估自动安装更新。
- **书库维护**：去重。

## Changelog

版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## License

MIT © ItsukaKotori
