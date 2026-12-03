# ItsukaComic

macOS 桌面漫画与文档阅读器(Electron + React)。监控系列文件夹自动扫描图片卷、PDF 和 EPUB，连续滚动或重排阅读，进度按卷记忆。

## 功能

- 系列/卷:一个系列 = 一个文件夹;系列下每个直接含图片的子文件夹、单个 PDF 或单个 EPUB = 一卷;同一系列可以混合;监控文件夹本身直接含这些内容时视为单卷系列
- 书架:系列封面堆叠、系列名/作者、系列进度(每卷一段)、快速续读、按最近阅读/添加时间/标题/年份(新→旧)排序、按系列名/作者/标签/卷名搜索;标签与年份用于侧栏筛选
- 元数据:系列可编辑标签、年份、连载状态和作者;自动从 ComicInfo.xml、EPUB OPF、PDF 元数据提取,图片卷年份可回退到文件夹名;手动值优先,扫描不会覆盖,可恢复自动值
- 筛选栏:默认展开、可收起的侧栏,按标签、年份区间、阅读状态、格式、作者、系列状态筛选;不同组之间 AND,标签多选按 AND(同时满足),组内阅读/格式/作者/状态选项按 OR;支持年份未知、无标签、作者未知;选项显示当前结果计数,筛选和折叠状态重启后保留
- 性能:面向 5,000 系列 / 20,000 卷;筛选为纯计算,超过 200 个系列时网格只渲染视口附近的卡片
- 卷选择弹框:点「全部 N 卷」从系列卡展开;coverflow 展示所有卷;按住封面左右拖动/触摸板左右滑动换卷,松手吸附;点中间打开;支持箭头与键盘 ←/→/Enter;Esc、点背景、关闭按钮均可关闭
- 卷顺序:弹框内「调整顺序」,拖动行或使用上下箭头改变系列内顺序;保存后「第 N 卷」、快速续读、封面堆叠和 coverflow 都按新顺序
- 新卷默认追加到系列末尾;旧数据迁移时按文件夹名自然排序初始化
- 快速续读:系列卡主按钮直接回到该系列上次读的那卷那页;已读完的系列从第一卷重读,未读系列从第一卷开始
- 阅读器:图片/PDF/纯图片 EPUB 使用连续滚动(条漫式)、单页(可缩放)、双页(右开/左开、横图独占);文字/固定版式 EPUB 使用独立阅读视图;尺寸探测防跳动;键盘导航;进度防抖保存,退出即存,读完自动标记
- 长书辅助:页码/滑块快速跳页(G);按页书签(B)与书签列表;每卷记住阅读模式/方向/缩放;本卷读完可直接打开下一卷
- 文字 EPUB:分页、目录(T)、字号 80–160%、纸色/护眼/夜间主题、按 CFI 的书签、百分比跳转(G)、进度恢复
- PDF/EPUB 渲染:PDF 用 pdf.js 在主进程按需渲染;纯图片 EPUB 按 spine 提取整页图;结果缓存到 `userData/page-cache`
- 封面:阅读器内可将当前页设为该卷封面;系列卡使用排序靠前卷的封面
- 丢失卷:显示"已丢失"/"部分缺失";单卷可重新定位,全部卷丢失的系列可在卡片上「重新关联系列」,也可清理记录;移除监控文件夹时同步清理其下记录(不删除磁盘文件)
- 系列身份:同一磁盘内改名/移动自动跟随,保留手动标签/年份/状态、作者、进度、书签、封面和卷顺序;跨磁盘移动后使用「重新关联系列」按系列内相对路径恢复
- 持久化:SQLite;书架快照只带有效元数据和摘要,打开卷时再读取页路径,编辑系列时再读取自动值详情
- 超高图:单张高度超过 8192px 的页面自动按纵向切片,主进程流式裁切,连续滚动/单页/双页都能正常显示;封面解码失败时回退到第一片
- 临时查看 CBZ/ZIP：拖入窗口或从「临时」入口打开，复用图片阅读器；不进入书架，最近记录单独保存；CBR/RAR/7z/TAR 仍不支持。
- 加密/DRM 文档会标记为无法打开;字体混淆的 EPUB 仍可阅读

## GitHub Actions

`.github/workflows/build.yml` 会在 GitHub 上运行：

- Push 到 `main` / Pull Request：安装依赖、跑测试、类型检查、构建
- Push 到 `main` / 手动触发：额外打包 macOS arm64 `.app`，上传 `ItsukaComic-mac-arm64.zip` 和 SHA-256
- 推送 `v*` 标签：把同样的 zip 和校验文件发布到 GitHub Release

打包产物默认使用 ad-hoc 签名；配置下方 Developer ID Secrets 后会自动签名并公证。未公证的产物首次打开可能需要在系统设置里放行。

### 安装

1. 下载 `ItsukaComic-mac-arm64.zip`，解压后把 `ItsukaComic.app` 拖进「应用程序」。
2. 如果系统提示“已损坏”，移除下载隔离属性：

```bash
xattr -dr com.apple.quarantine /Applications/ItsukaComic.app
open /Applications/ItsukaComic.app
```

也可以在「系统设置 → 隐私与安全性」里选择“仍要打开”。

### Developer ID 签名与公证

如果需要在其他 Mac 上双击直接打开、不出现 Gatekeeper 提示，需要 Apple Developer Program 的 **Developer ID Application** 证书，并在 GitHub 仓库 Secrets 中配置：

| Secret | 内容 |
|---|---|
| `CSC_LINK` | Developer ID Application `.p12` 的 base64 |
| `CSC_KEY_PASSWORD` | `.p12` 导出密码 |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple ID 的 App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

准备方式：

1. 在 Xcode「Settings → Accounts → Manage Certificates」或 Apple Developer 网站创建 **Developer ID Application** 证书。
2. 在钥匙串中导出带密码的 `.p12`。
3. 生成 base64：`base64 -i DeveloperID.p12 | pbcopy`。
4. 到 GitHub 仓库「Settings → Secrets and variables → Actions」添加上面的 5 个 Secrets。
5. 重新打标签（例如 `git tag v0.1.0 && git push origin v0.1.0`）。

配置后，打包任务会：

1. 用 Developer ID 证书签名
2. 用 `notarytool` 提交公证
3. `stapler` 装订公证票据
4. 重新生成 zip 和 SHA-256

未配置 `CSC_LINK` 时自动回退到 ad-hoc 签名，仍可用于本机测试。

## 开发

需 Node ≥ 20。

```bash
npm install
npm run dev        # 开发模式
npm test           # Vitest 单元测试
npm run typecheck  # TypeScript 类型检查
npm run dist       # 产出 dist/mac-arm64/ItsukaComic.app
```

### 开发辅助

环境变量 `ITSUKA_FIXTURE_ROOT=/path/to/dir`:启动时自动把该目录加入监控(用于快速联调)。`ITSUKA_DATA_DIR=/path/to/data`:使用独立的数据目录,避免测试污染真实书架。目录结构示例:

```
漫画/
  系列A/
    第1卷/*.webp
    第2卷.pdf
    第3卷.epub
  单卷系列/*.webp
```

### 数据与迁移

数据文件:`~/Library/Application Support/ItsukaComic/library.sqlite`(SQLite/WAL)。首次启动会把旧的 `library.json` 自动迁入,原文件改名为 `library.json.migrated-<时间戳>` 留作备份。

旧 SQLite v1–v5 数据会自动迁移到 v6:同一父目录下的平铺漫画合并为一个系列;单卷漫画保留为单卷系列;阅读进度、封面、读完状态、书签、卷顺序都会保留;书签使用同一 SQLite 数据库,并支持 EPUB CFI。v5→v6 迁移前会尽力备份为 `library.sqlite.v5.bak`(备份失败不阻塞迁移);现有作者按手动值保留,标签/年份等自动元数据在随后扫描中补齐。

## 后续规划

- 更多文档格式与缓存清理策略。

## Changelog

版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## License

MIT © ItsukaKotori
