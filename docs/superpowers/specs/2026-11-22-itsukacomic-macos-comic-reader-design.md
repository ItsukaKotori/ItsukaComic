# ItsukaComic — macOS 漫画阅读器设计文档

- 日期:2026-11-22
- 状态:已确认(用户已批准本设计)
- 路线:架构级(全新项目)

## 1. 目标与范围

macOS 桌面端**完整漫画库应用**:书架管理、阅读进度记忆、连续滚动阅读体验。

### 第一期(本期实现)

| 维度 | 决定 |
|---|---|
| 技术栈 | Swift + SwiftUI,macOS 14+,App 生命周期 |
| 依赖 | 零第三方依赖 |
| 沙盒 | 非沙盒(个人使用;上架 App Store 时再评估启用) |
| 格式 | 监控文件夹下的图片序列:WebP 优先,顺带 jpg/jpeg/png/gif |
| 阅读模式 | 仅连续滚动(条漫式) |
| 库组织 | 监控文件夹自动扫描,子文件夹 = 一部漫画 |
| 结构 | 扁平:一部漫画 = 一个直接含图片的文件夹 |

### 后续版本(本期不实现,仅记录方向)

- 翻页阅读模式(左右翻页、日漫右开本、双页跨页)
- 压缩包格式(cbz/zip、cbr/rar、cb7/7z、cbt/tar)
- PDF(扫描版漫画)
- 固定版式 EPUB
- 章节子文件夹(一部漫画 = 多章节子文件夹)
- 文件夹改名/移动后的启发式记录合并
- 手动元数据编辑(标题/作者/封面替换)
- 沙盒化 + App Store 分发

## 2. 总体架构

应用名 **ItsukaComic**,UI 语言简体中文,文案集中在 `Localizable.strings` 便于后续本地化。

```
┌─ App 层: ItsukaComicApp (@main)
│    └─ WindowGroup → NavigationSplitView
├─ Feature 层(SwiftUI)
│    ├─ LibraryView      书架网格(封面/标题/进度/最近阅读/搜索)
│    ├─ ReaderView       连续滚动阅读器
│    └─ SettingsView     监控文件夹管理
├─ Service 层(不 import SwiftUI,可单测)
│    ├─ LibraryScanner   扫描监控目录 → 发现/更新/标记丢失漫画
│    ├─ FolderMonitor    FSEvents 监控,变更触发增量扫描
│    ├─ ImagePipeline    切片解码 + 缓存 + 顺序预加载
│    └─ ProgressStore    SwiftData 持久化
└─ Domain 层: Comic / PageLayout / TileIndex 等纯值类型
```

依赖方向单向:Feature → Service → Domain。Service 层不依赖 SwiftUI,便于单元测试。

## 3. 数据模型(SwiftData)

一张主表;监控文件夹列表与偏好设置存 UserDefaults。

```swift
@Model final class Comic {
    var title: String        // 从文件夹名提取
    var folderPath: String   // 绝对路径,记录身份
    var coverPath: String?   // 第一张图
    var pageCount: Int
    var lastPageIndex: Int   // 阅读进度(页 = 第几张图)
    var progress: Double     // 0.0–1.0,滚动比例
    var lastReadAt: Date?
    var isFinished: Bool
    var isMissing: Bool      // 文件夹被移走时置位,不删记录
    var addedAt: Date
}
```

身份规则:以 `folderPath` 为身份。路径不变则原地更新;文件夹改名 = 旧记录置 `isMissing` + 新建记录(启发式合并留后续版本)。

## 4. 阅读器(第一期核心难点)

连续滚动,固定切片瓦片模型:

- **页序**:所有图片按文件名**自然排序**(数字按数值比较,`2.jpg` 在 `10.jpg` 之前),页序即阅读序。
- **布局**:打开漫画时用 ImageIO 读取每张图尺寸元数据(不解码像素),计算显示高度;每张图按原始高度 ~2000px 切成瓦片,得到全局瓦片序列。每片高度已知 → 总高度确定,可 O(1) 定位任意滚动位置。
- **显示**:`ScrollView + LazyVStack`,每瓦片一个定高 view,`onAppear` 向 ImagePipeline 请求。
- **解码**:后台串行队列;按原始分辨率整图解码 → 切片 → 立即释放原图;切片降采样到屏幕 2x 宽度后进 NSCache(LRU,默认 256MB);autoreleasepool 控制峰值内存。
- **预加载**:视口下方 +8 片、上方 -2 片;快速滚动时取消未开始的任务。
- **进度**:滚动时由瓦片偏移二分求当前页索引,防抖 1s 写库;退出/切书立即保存。
- **恢复**:打开时滚到上次页索引对应偏移。
- **Chrome**:顶部悬浮(标题 + 进度百分比);底部页码;点击切换显隐。
- **键盘**:方向键 / PageUp / PageDown 翻滚一屏,空格翻滚,Home / End 跳首尾。
- **读完判定**:滚到最后且进度 ≥ 99% 时置 `isFinished`。

## 5. 书架与扫描

- **LibraryView**:网格封面(文件夹内自然排序的第一张图),进度角标;排序:最近阅读 / 添加时间 / 标题;标题搜索;工具栏:设置、全部刷新。
- **LibraryScanner**:递归扫描每个监控目录;含 ≥1 张支持图片的子文件夹记为一部漫画;首次全量建库,之后 FSEvents 触发增量扫描(只重扫变更子树);后台队列执行,书架渐进刷新。
- **SettingsView**:增删监控文件夹(NSOpenPanel);列表显示每目录漫画数与最近扫描时间。

## 6. 错误处理

| 情形 | 处理 |
|---|---|
| 文件夹消失 | 记录置 `isMissing`,书架置灰"已丢失",保留进度;文件夹回来自动恢复 |
| 损坏/无法解码的图 | 显示占位瓦片,不中断阅读,不无限重试 |
| 空文件夹(无图片) | 不入库 |
| 解码超时(>5s) | 放弃该瓦片,显示占位,避免卡死解码队列 |
| FSEvents 不可用 | 退化为手动刷新 + 应用激活时重扫 |

## 7. 测试策略

Service / Domain 层 XCTest 覆盖:

- **Scanner**:临时目录夹具(嵌套 / 空目录 / 混合扩展名 / 改名 / 删除),验证发现、更新与丢失标记
- **切片数学**:任意尺寸 → 瓦片边界、偏移表、页索引二分查找
- **ImagePipeline**:预加载顺序、任务取消、缓存淘汰(注入 mock 解码器)
- **模型层**:SwiftData 内存容器往返
- **UI 层**:保持薄,人工验收;滚动体验以人工测试为准

## 8. 非目标

- 网络来源(在线漫画站点)
- 多窗口同时阅读
- iCloud 同步
- Windows / Linux 版本
