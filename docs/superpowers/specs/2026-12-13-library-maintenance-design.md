# 书库维护：备份/恢复与缓存清理 — 设计

## 意图

ItsukaComic 把漫画文件留在用户自己的目录，但**阅读进度、标签、书签、隐藏页、自定义书名/卷顺序、监控目录与阅读偏好**只存在本机数据目录里，丢了无法从文件夹重建；同时 `page-cache/`（PDF 渲染页、超长图切片、EPUB 图片缓存）目前无限增长，只能手动去 Finder 删。

这一步给设置面板补齐两项维护能力：
1. **备份与恢复**：一键打包本机数据为带时间戳的 `.zip`，列出本地备份，支持就地恢复或从外部 `.zip` 恢复，恢复前自动备份当前库。
2. **页面缓存上限与清理**：展示 `page-cache/` 当前占用，提供容量上限设置（LRU 自动淘汰）和一键清空缓存。

## 目标

- **一键备份**：在 `<data_dir>/backups/` 生成 `ItsukaComic-backup-YYYYMMDD-HHMMSS.zip`（冲突自动追加 `-N`），含 `library.sqlite`（一致快照）、`preferences.json`（前端 `itsuka.*` 偏好）、`recent-archives.json`（存在时）和 `manifest.json`（含各条目 SHA-256 与统计）。
- **备份列表与管理**：在设置面板展示本地备份列表（时间、大小、系列/卷/书签数），支持在 Finder 中显示、恢复、删除。
- **从外部文件恢复**：支持通过系统文件选择器选择任意 `.zip` 备份，先校验并预览备份摘要（创建时间、应用版本、系列/卷/书签数），确认后再执行恢复。
- **安全恢复**：
  - 恢复前完整校验 zip、manifest、SHA-256、SQLite 完整性（`PRAGMA quick_check`）与 schema 版本（支持旧版 v1–v8 迁移，拒绝更高版本）。
  - 恢复前先自动为当前库生成一份 `ItsukaComic-backup-YYYYMMDD-HHMMSS-pre-restore.zip` 安全备份；安全备份失败则中止恢复。
  - 在扫描工作线程上串行执行：停监听 → 关闭旧 SQLite 连接 → 清除残留 `-wal`/`-shm` → 原子替换 `library.sqlite` → 重新打开连接 → 恢复 `recent-archives.json` 并重载内存态 → 重启监听 → 推送新快照；前端应用恢复后的 `itsuka.*` 偏好并刷新书架状态，无需重启应用。
- **缓存上限与清理**：
  - 展示 `page-cache/` 当前大小与文件数。
  - 容量上限保存在 SQLite `settings` 表（键 `cache.max-bytes`），默认 **512 MB**，可选 `256 MB`、`512 MB`、`1 GB`、`2 GB`、`不限制（0）`。
  - 命中缓存时按节流刷新文件修改时间（LRU），超限时按修改时间从旧到新淘汰 `.webp` 文件；跳过正在写入的 key；启动时与降低上限时立即执行淘汰，日常写入按阈值触发异步淘汰；清理过期的 `.tmp` 文件。
  - 提供「清空缓存」按钮，删除全部非活跃缓存文件并返回释放字节数。

## 非目标

- 不做去重（高风险，后续单独立项）。
- 不备份漫画原始文件、不备份 `page-cache/`（可随时重建）、不备份 `update-state.json`（仅是 GitHub 缓存，避免恢复后覆盖更新状态）。
- 不做云同步、自动定时备份、加密备份。
- 不在阅读器打开时执行恢复（设置面板仅书架可见）。

## 备份格式（`manifest.json` v1）

```json
{
  "version": 1,
  "appVersion": "0.7.0",
  "createdAt": "2026-12-13T14:00:00.000Z",
  "schemaVersion": 8,
  "seriesCount": 6,
  "volumeCount": 29,
  "bookmarkCount": 3,
  "hasRecentArchives": true,
  "preferencesCount": 5,
  "sha256": {
    "library.sqlite": "<hex>",
    "recent-archives.json": "<hex>",
    "preferences.json": "<hex>"
  }
}
```

- `library.sqlite` 通过 SQLite `VACUUM INTO` 生成独立无 WAL 的一致快照（保证包含所有已提交 WAL 事务，不干扰在线读写）。
- `preferences.json` 格式 `{ "version": 1, "entries": { "itsuka.<key>": "<value>" } }`，仅包含键名以 `itsuka.` 开头的字符串键值（单键 ≤ 4096 字节、单值 ≤ 64 KiB；整份 JSON 上限 32 MiB，创建与恢复使用同一常量，确保自家创建的备份绝不会被自家拒绝）。
- `recent-archives.json` 直接打包已 `flush()` 的 `<data_dir>/recent-archives.json`（若不存在则省略）。
- Zip 写入临时文件 + `sync_all` + `rename` 原子落盘。
- 校验规则：拒绝路径穿越、拒绝非 v1 manifest、拒绝缺少 `library.sqlite`、拒绝 SHA-256 不匹配、拒绝单条目解压超过安全上限（`library.sqlite` 512 MiB，`preferences.json` 32 MiB，`manifest.json` / `recent-archives.json` 4 MiB）、拒绝损坏 SQLite 或 `user_version == 0` / 高于当前支持的 `user_version`。

## 恢复事务与失败回滚

1. **校验阶段**（不修改任何线上状态）：解压到临时目录，校验 `manifest.json` 与全部条目 SHA-256；使用**恢复专用的严格打开函数**打开临时 `library.sqlite`（不隔离损坏文件、不导入 `legacy.json`）：检查 `PRAGMA quick_check` 必须为 `"ok"`，检查 `user_version` 在 `1..=SCHEMA_VERSION` 内，若为旧版则调用 `init_schema` 升到当前版本，再执行 `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;` 后关闭，确保落盘替换的是干净单文件。
2. **安全备份阶段**：在扫描线程上先为当前在线库创建 `-pre-restore.zip`（含当前 `library.sqlite`、当前 `recent-archives.json` 和前端传入的当前偏好）；若在线库本身已损坏导致 `VACUUM INTO` 失败，则退化为把原始 `library.sqlite`（及 `-wal`/`-shm`）拷到 `<data_dir>/backups/pre-restore-raw-<timestamp>/` 保留现场后继续恢复；若连退化拷贝也失败（如磁盘满/无权限），则中止恢复，线上数据零改动。
3. **切换阶段**（扫描线程串行，禁止与扫描/写入并发）：
   - 停止目录监听。
   - 锁 DB 连接，把 `*conn` 暂替换为内存连接以释放旧文件句柄。
   - 删除残留 `library.sqlite-wal`、`library.sqlite-shm`。
   - 原子替换 `<data_dir>/library.sqlite`（同目录临时文件 + `sync_all` + `rename`）。
   - 重新调用 `open_library` 装回 `*conn`；若重开失败，从刚创建的安全备份还原 `library.sqlite` 并重开，返回错误。
   - 原子替换或删除 `<data_dir>/recent-archives.json`，调用 `RecentArchivesStore::reload()` 刷新内存列表。
   - 从新库读取 `cache.max-bytes` 同步到 `AssetCache`（若缓存超新上限则后台淘汰）。
   - 重新按新库的 `watched_folders` 启动监听（不强行全量重扫以免覆盖刚恢复的缺失/元数据状态，监听后续变化即可），读取新快照并推送 `library:changed`。
4. **前端收尾**：清除旧的 `itsuka.*` localStorage 键，写入恢复返回的 `preferences`（若备份含 `preferences.json`），递增 `LibraryView` 的 revision key 让筛选/视图/侧栏立即按恢复后的偏好重建。

## 缓存清理策略

- `AssetCache` 新增 `max_bytes: AtomicU64`（默认 512 MiB，`0` 表示不限制）、`bytes_written_since_prune: AtomicU64` 与 `prune_running: AtomicBool`。
- **统计**（`stats()`）：扫描 `page-cache/` 顶层常规 `.webp` 文件（跳过目录与符号链接），返回 `{ bytes, fileCount, limitBytes }`。
- **命中保活**：`cached_webp` 命中文件时，若其 `modified` 早于当前时间 60 秒以上，尽力 `File::open` / `OpenOptions::write(true)`（或 `set_modified(SystemTime::now())`）更新 mtime；更新失败忽略。
- **自动淘汰**（`prune_to_limit()`）：
  - 先清理超过 10 分钟的陈旧 `.tmp` 文件。
  - 若 `limitBytes == 0`，只清陈旧 `.tmp`，不删 `.webp`。
  - 否则按 `modified` 升序（最旧优先，同时间戳按文件名稳定排序）删除 `.webp`，跳过当前 `in_flight` 集合中的 key，直到 `total <= limitBytes`。
  - 写入新缓存文件后累加 `bytes_written_since_prune`，当 `limitBytes > 0` 且累加超过 `max(8 MiB, limitBytes / 16)` 时触发后台 `spawn_blocking` 淘汰（用 `compare_exchange` 避免并发重入）。
  - 应用启动后异步执行一次 `prune_to_limit()`。
- **手动设置与清空**：
  - `set_cache_limit(limitBytes)`：校验合法值（0 或 `>= 64 MiB` 且 `<= 16 GiB`），写入 SQLite `settings`（键 `cache.max-bytes`），更新 `AssetCache` 上限并立即 `prune_to_limit()`，返回最新统计。
  - `clear_cache()`：删除所有非 `in_flight` 的 `.webp` 与陈旧 `.tmp`，返回释放字节数、删除文件数和最新统计。

## 命令与契约

- `list_backups()` → `BackupEntry[]`（按 `createdAt` 降序；扫描 `<data_dir>/backups/*.zip`，读每个 zip 的 `manifest.json`，损坏或不合法的忽略不阻塞列表）
- `create_backup(preferences)` → `BackupEntry`
- `pick_backup_file()` → `BackupInspection | null`（打开 `.zip` 选择器，取消返回 `null`，选中则校验并返回 manifest 摘要与路径）
- `restore_backup(backupPath, currentPreferences)` → `RestoreBackupResult`（`{ restored, safetyBackup, preferences }`）
- `delete_backup(backupPath)` → `void`（仅允许删除 `<data_dir>/backups/` 内的常规 `.zip` 文件，防越权删任意文件）
- `reveal_backup(backupPath)` → `void`（仅允许 `<data_dir>/backups/` 内的文件，调用 Finder 显示）
- `get_cache_status()` → `CacheStatus`（`{ bytes, fileCount, limitBytes }`）
- `set_cache_limit(limitBytes)` → `CacheStatus`
- `clear_cache()` → `CacheClearResult`（`{ freedBytes, removedFiles, status }`）

## 用户体验（SettingsView）

在「监控文件夹」和「更新」之间新增两个简洁区块（沿用现有纸感卡片与内联确认风格，不增加额外顶级入口）：

1. **备份与恢复**
   - 顶栏：说明「备份阅读进度、标签、书签、隐藏页、卷顺序和偏好设置」。
   - 操作行：「立即备份」+「从文件恢复…」。
   - 本地备份列表（默认展示最近 5 条，超过可展开）：每条显示时间、文件大小、系列/卷数，右侧「定位」「恢复」「删除」（行内二次确认）；带 `-pre-restore` 标记为「恢复前自动备份」。
   - 点击「恢复」或选完外部文件后，弹出确认卡片（显示备份时间、版本、系列/卷/书签数，提示「恢复前会自动备份当前书库」），确认后执行并在页内反馈结果。
2. **页面缓存**
   - 显示当前占用（如 `12.4 MB · 48 个文件`）与「清空缓存」按钮（缓存为 0 时禁用）。
   - 容量上限下拉：`256 MB`、`512 MB`（默认）、`1 GB`、`2 GB`、`不限制`；修改立即生效并提示释放空间（如有）。

## 验收

- Rust 单测与集成测试：
  - `AssetCache`：stats 统计、LRU 淘汰（旧的先删、命中刷新 mtime 保留）、不限制模式不删 `.webp`、跳过 `in_flight`、清理陈旧 `.tmp`、手动清空返回准确释放量。
  - `backup`：WAL 模式下未 checkpoint 的写入也能完整进入 `VACUUM INTO` 备份；`preferences.json` / `recent-archives.json` 打包与 SHA-256 校验；篡改 zip 字节 / 损坏 SQLite / 路径穿越 / 高版本 schema 拒绝恢复且线上库完好；完整恢复链路（含自动生成 `pre-restore` 安全备份、重载 `RecentArchivesStore`、同步 `cache.max-bytes`、重启监听并推送新快照）；`delete_backup` 拒绝删除 backups 目录外路径。
- TS / Vitest 测试：格式化/备份摘要辅助函数、localStorage 偏好采集与恢复、`tauriBridge` 9 个新命令路由。
- Release GUI 冒烟（独立临时库）：一键备份 → 列表出现 → 改数据 → 恢复 → 原数据与偏好回滚且生成 `pre-restore` 备份 → 缓存上限切换与清空。
- `README.md`、`CHANGELOG.md` 同步。

## 留给实现决定

- 备份错误码枚举的具体命名与中文文案。
- 备份列表的紧凑排版细节与确认弹窗组件拆分方式。
