# ItsukaComic — macOS 漫画阅读器设计文档

- 日期:2026-11-22(同日修订:Swift/SwiftUI 方案废弃,改为 Electron 方案)
- 状态:已确认(产品需求与 Electron 技术方案均经用户批准)
- 路线:架构级(全新项目)

## 1. 目标与范围

macOS 桌面端**完整漫画库应用**:书架管理、阅读进度记忆、连续滚动阅读体验。

### 第一期(本期实现)

| 维度 | 决定 |
|---|---|
| 技术栈 | Electron + TypeScript,渲染层 React 18,构建 electron-vite |
| 打包 | electron-builder 产出 .app |
| 依赖 | react、react-dom、react-virtuoso(长列表)、chokidar(文件监控);其余零业务依赖 |
| 格式 | 监控文件夹下的图片序列:WebP 优先,顺带 jpg/jpeg/png/gif(Chromium 原生解码) |
| 阅读模式 | 仅连续滚动(条漫式) |
| 库组织 | 监控文件夹自动扫描,子文件夹 = 一部漫画 |
| 结构 | 扁平:一部漫画 = 一个直接含图片的文件夹 |
| 进程模型 | contextIsolation: true + contextBridge 类型化 IPC;图片走自定义 `comic://` 协议 |

### 后续版本(本期不实现,仅记录方向)

- 翻页阅读模式(左右翻页、日漫右开本、双页跨页)
- 压缩包格式(cbz/zip、cbr/rar、cb7/7z、cbt/tar)
- PDF(扫描版漫画)
- 固定版式 EPUB
- 章节子文件夹(一部漫画 = 多章节子文件夹)
- 文件夹改名/移动后的启发式记录合并
- 手动元数据编辑(标题/作者/封面替换)
- 超高图(>16384px)主进程切片渲染优化
- SQLite 持久化(当库规模让 JSON 文件成为瓶颈时)
- 沙盒/签名/公证分发

## 2. 总体架构

应用名 **ItsukaComic**,UI 语言简体中文,文案集中在渲染层常量模块便于后续本地化。

```
┌─ 渲染进程(React 18 + TS,electron-vite renderer)
│    ├─ App.tsx           根布局 + 路由(书架 ⇄ 阅读器)
│    ├─ LibraryView       书架网格(封面/标题/进度/最近阅读/搜索/排序)
│    ├─ ReaderView        连续滚动阅读器(react-virtuoso 虚拟列表)
│    ├─ SettingsView      监控文件夹管理
│    └─ libraryStore      React state(hooks)+ IPC 订阅
├─ preload(contextBridge,类型化 API,无 Node 暴露)
├─ 主进程(Node TS,electron-vite main)
│    ├─ ScannerService    目录扫描 → 发现/更新/丢失标记(纯函数 + fs)
│    ├─ WatcherService    chokidar 监控 → 防抖 → 变更目录集 → 增量重扫
│    ├─ LibraryStore      library.json 原子读写(tmp + rename)
│    ├─ ComicProtocol     comic:// 自定义协议流式回源图片文件
│    └─ DialogService     文件夹选择对话框
└─ shared(主/渲染共用纯 TS,无 Node/Electron 依赖,可测)
     ├─ types.ts           ComicRecord、IPC API 契约类型
     ├─ naturalSort.ts     自然排序
     └─ readerMath.ts      布局偏移/进度换算/页索引
```

依赖方向:renderer → preload API → main services → shared;shared 不依赖 Electron。

## 3. 数据模型(library.json,`~/Library/Application Support/ItsukaComic/`)

JSON 文件,原子写(tmp + rename),每次扫描或进度变更后防抖落盘。

```ts
interface ComicRecord {
  folderPath: string       // 绝对路径,记录身份
  title: string            // 文件夹名
  coverPath: string | null // 自然排序第一张图
  imagePaths: string[]     // 自然排序
  pageCount: number
  lastPageIndex: number    // 进度(页 = 第几张图)
  progress: number         // 0.0–1.0,滚动比例
  lastReadAt: string | null
  isFinished: boolean      // 滚到最后且 progress ≥ 0.99 时置位
  isMissing: boolean       // 文件夹消失时置位,不删记录
  addedAt: string
}

interface LibraryFile {
  version: 1
  watchedFolders: string[]
  comics: ComicRecord[]
}
```

身份规则:以 `folderPath` 为身份。路径不变则原地更新;文件夹改名 = 旧记录置 `isMissing` + 新建记录(启发式合并留后续)。损坏的 library.json → 重命名为 `library.json.corrupt-<ts>` 后从空库重建,不覆盖原文件。

## 4. 扫描与监控

- **扫描规则**:递归遍历监控目录,**直接含 ≥1 张支持图片的目录**记为一部漫画(允许嵌套);跳过点开头文件/目录;图片按文件名自然排序(`2.jpg` 在 `10.jpg` 之前),页序即阅读序,封面取第一张。
- **首次**:逐个监控根全量扫描 → `applyScan(partial, affectedRoots)` 写库。
- **增量**:chokidar 事件 → 收集变更路径的**父目录集合** → 防抖 500ms → 对该集合及其祖先链重扫(单层判定)+ `applyScan`。缺失标记范围 = 变更目录子树:该范围内现存列表中没有的漫画记录置 `isMissing = true`;重新出现的清 `isMissing`。
- **重扫在主进程异步执行**,完成后主进程主动推送 `library:changed` 事件给渲染层。
- 监控目录增删即时重启 watcher。

## 5. 书架(LibraryView)

- 网格封面(`comic://` 加载,`object-fit: cover`),进度角标(百分比 / 已读完 ✓),`isMissing` 置灰"已丢失"角标。
- 排序:最近阅读 / 添加时间 / 标题;标题子串搜索框。
- 工具栏:排序菜单、刷新按钮、设置入口。
- 点击封面 → 阅读器(有进度则恢复到上次页)。

## 6. 阅读器(ReaderView,第一期核心)

**模型**:react-virtuoso 虚拟列表,每页(每张图)一个定高 item:

- **布局**:打开漫画时渲染层探测每张图尺寸(`new Image()` 读 `naturalWidth/Height`,浏览器只解析文件头,不强制全解码;`comic://` 加载),得每页显示高度(容器宽 / 宽高比);探测完成前用 4:3 占位高度。超高图不切片,浏览器整图渲染(Chromium 支持);主进程切片列为后续优化。
- **渲染**:每 item 一个 `<img loading="lazy">`,`width: 100%`,浏览器原生懒解码;视口外回收由 virtuoso 负责。
- **预加载**:视口下方 +8 页提前设置 `<link rel="preload">` 语义由 lazy loading 承担;快速滚动无额外取消逻辑(浏览器自行丢弃未进入视口的解码)。
- **进度**:virtuoso `rangeChanged` → 当前页索引 → 防抖 1s 经 IPC 写库;退出阅读器立即保存。`progress = scrollTop / (totalHeight - viewportHeight)`。
- **恢复**:打开时 `scrollToIndex(lastPageIndex)`。
- **Chrome**:顶部悬浮条(标题 + 进度百分比)、底部页码(当前页 / 总页数);点击画面切换显隐,动画 200ms。
- **键盘**:↓/→/PageDown/空格 下滚一屏;↑/←/PageUp 上滚一屏;Home/End 跳首尾;Esc 返回书架(保存进度)。
- **读完判定**:滚到底(lastPageIndex = pageCount - 1)且 progress ≥ 0.99 → `isFinished = true`。

## 7. 错误处理

| 情形 | 处理 |
|---|---|
| 文件夹消失 | 记录置 `isMissing`,书架置灰"已丢失",保留进度;文件夹回来自动恢复 |
| 损坏/无法解码的图 | `<img onError>` 显示占位块,不中断阅读,不重试 |
| 空文件夹(无图片) | 不入库 |
| library.json 损坏 | 移为 `library.json.corrupt-<ts>`,空库重建 |
| watcher 异常 | 捕获后降级为手动刷新 + 窗口聚焦时全量重扫 |
| 单图尺寸探测失败 | 该页用 4:3 占位高度,渲染时以实际比例自动修正 |

## 8. 测试策略(Vitest)

- **shared**:`naturalSort`(数字/前导零/混合用例)、`readerMath`(偏移表、页索引、进度换算、边界)。
- **主进程**:`ScannerService`(临时目录夹具:嵌套/空目录/混合扩展名/改名/删除,验证发现、更新、丢失标记);`LibraryStore`(原子写、损坏恢复、applyScan 全量/增量语义);`WatcherService` 防抖(fake timers)。
- **渲染层**:逻辑 hooks 手测,组件保持薄;阅读滚动体验人工验收。
- 运行:`npm run test`(Vitest,主进程测试跑在 Node 环境)。

## 9. 非目标

- 网络来源(在线漫画站点)
- 多窗口同时阅读
- iCloud / 云同步
- Windows / Linux 构建(代码保持可移植,打包配置仅 macOS)
