# ItsukaComic

macOS 桌面漫画阅读器(Electron + React)。监控文件夹自动扫描,连续滚动阅读,进度自动记忆。

## 功能(一期)

- 监控文件夹自动扫描:子文件夹直接含图片(webp/jpg/jpeg/png/gif)或 CBZ/ZIP 压缩包即识别为一部漫画;压缩包不解压直接读
- 书架:封面网格、继续阅读、自定义书名/作者、按最近阅读/添加时间/标题排序、在读/读完筛选、按书名或作者搜索
- 阅读器:连续滚动(条漫式)、单页(每划一下一页、可缩放)、双页(右开/左开、横图独占)、尺寸探测防跳动、键盘导航(↑↓←→/PageUp/Down/空格/Home/End/Esc)
- 封面:阅读器内可将当前页设为封面;重扫时保留仍存在的自定义封面,页消失则回退第一页
- 进度记忆:防抖保存,退出即存,重进恢复;读完自动标记
- 文件夹变更实时增量重扫(chokidar);文件夹移走显示"已丢失",恢复自动找回
- 丢失漫画可重新定位到新文件夹或 CBZ/ZIP 压缩包,或清理记录;移除监控文件夹时同步清理其下记录(不删除磁盘文件)
- SQLite 持久化;书架快照只带摘要,打开漫画时再读取页路径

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

环境变量 `ITSUKA_FIXTURE_ROOT=/path/to/dir`:启动时自动把该目录加入监控(用于快速联调)。

数据文件:`~/Library/Application Support/ItsukaComic/library.sqlite`(SQLite/WAL)。首次启动会把旧的 `library.json` 自动迁入,原文件改名为 `library.json.migrated-<时间戳>` 留作备份。

## 后续规划

RAR/7z/TAR、PDF/EPUB 格式、章节子文件夹、超高图切片渲染。
