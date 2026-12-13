# 按 ComicInfo 批量重命名卷目录 — 设计

## 意图

用户把多本同人本/漫画放在同一系列下，卷目录名是数字 ID（例如 `1243230`），书架和阅读器里只能看到「第 1 卷」。用户希望：

1. 在卷选择器、书架卡片、阅读器顶部看到**实际目录名**；
2. 在「编辑系列」里一键**按每卷 `ComicInfo.xml` 的 `<Title>` 重命名卷目录**，并保持进度、书签、隐藏页、标签、封面和卷顺序不丢失；
3. 执行前先预览，冲突或非法名字直接报错，不自动改名。

## 目标

- 目录名在卷选择器、书架卡片、阅读器顶部可见。
- 系列编辑弹窗提供「全部卷按 ComicInfo 重命名」。
- 预览列出每卷「当前目录名 → 新目录名」，标出错误；确认后逐卷执行并报告结果。
- 改名后数据库所有路径引用同步更新，用户数据不丢。
- 只处理图片卷；PDF/EPUB 不参与。

## 非目标

- 不做单卷重命名按钮。
- 不生成/修改 ComicInfo.xml。
- 不按卷号生成名字；新名字严格等于 `<Title>` 去首尾空白。
- 不自动清洗非法字符、不加序号。
- 不重命名系列根目录，不跨盘移动。
- 不改变卷顺序、自定义书名、自动/手动标签来源。

## 约束

- Tauri v2 + Rust + React；保持 `ComicApi` 契约风格，新增命令与桥接方法。
- 重命名是文件系统 + SQLite 双写；必须先预览、再执行。
- 目标目录已存在、同一批目标重名、名字为空/非法 → 该卷报错并保持原样。
- 每卷独立成功/失败；不因为一卷失败回滚其他卷。
- 改名失败或数据库更新失败时，尽力把目录名改回去，并向用户报告。
- 只允许同一父目录内的改名（`fs::rename`），不跟随跨盘。
- 执行必须与目录监听触发的重扫**串行**：`apply` 作为扫描工作线程上的一个 job 运行，避免重扫在改名中途读到旧路径而插入幽灵卷。
- 目标名与当前目录名**字节完全相同** → `unchanged`（不执行、不计入 N）；仅大小写或 Unicode 规范化不同 → 允许尝试改名，目标存在性检查按 inode 忽略自身。
- 非法名包括：空、`.`/`..`、以 `.` 开头、含 `/`、`:`、NUL、UTF-8 长度 > 255 字节。

## 用户体验

### 显示目录名

- 目录名 = `folder_path` 的最后一段；PDF/EPUB 显示文件名（含扩展名）。
- 卷选择器（`SeriesVolumesDialog`）：每个卷标题下增加一行等宽字体的目录名。
- 书架卡片（`SeriesCard`）：在卷信息区域显示目录名，避免和系列名混淆。
- 图片阅读器（`ReaderView`）与 EPUB 阅读器（`EpubReaderView`）：顶部系列/卷信息旁显示目录名。
- 目录名只展示，不改变现有标题、排序或搜索。

### 入口

- 「编辑系列」弹窗底部（标签区域之后、操作按钮之前）增加区块「卷目录」：
  - 说明文案：按每卷 `ComicInfo.xml` 的 `<Title>` 重命名；无 ComicInfo/Title 的卷会报错。
  - 按钮「全部卷按 ComicInfo 重命名…」。

### 预览

点击按钮后打开 `VolumeRenameDialog`：

- 标题「按 ComicInfo 重命名卷目录」。
- 每行：卷当前显示名、当前目录名、新目录名或错误原因。
- 错误类型：
  - 缺少 `ComicInfo.xml`
  - `<Title>` 为空
  - 目录名非法（空、`.`/`..`、含 `/`、`:`、NUL）
  - 目标目录已存在
  - 与同一批另一卷的新名字冲突
- 底部按钮：
  - 「取消」
  - 「重命名 N 卷」（N = 可成功卷数；N=0 时禁用）
- 确认后执行；执行结果在同一对话框中替换为成功/失败列表，提供「完成」关闭并刷新书库。

### 结果

- 成功：显示旧名 → 新名。
- 失败：显示卷名与错误；目录保持原样。
- 关闭结果后书库快照刷新，目录名与路径立即生效。

## 数据与命令

### 共享类型

`src/shared/types.ts` 新增：

```ts
export type VolumeRenameError =
  | 'missing-comic-info'
  | 'empty-title'
  | 'invalid-name'
  | 'target-exists'
  | 'duplicate-target'
  | 'rename-failed'
  | 'database-failed'
  | 'rollback-failed'

export type VolumeRenameStatus = 'rename' | 'unchanged' | 'error'

export interface VolumeRenamePreview {
  folderPath: string
  currentName: string
  title: string | null
  newName: string | null
  status: VolumeRenameStatus
  error: VolumeRenameError | null
  message: string | null
}

export interface VolumeRenameResult {
  folderPath: string
  oldName: string
  newName: string
}

export interface VolumeRenameReport {
  renamed: VolumeRenameResult[]
  failed: VolumeRenamePreview[]
  unchanged: VolumeRenamePreview[]
}
```

`ComicApi` 新增：

```ts
previewVolumeRenames(seriesPath: string): Promise<VolumeRenamePreview[]>
applyVolumeRenames(seriesPath: string): Promise<VolumeRenameReport>
```

### Rust

`src-tauri/src/library/rename.rs`：

```rust
pub struct VolumeRenamePreview {
    pub folder_path: String,
    pub current_name: String,
    pub title: Option<String>,
    pub new_name: Option<String>,
    pub status: VolumeRenameStatus,
    pub error: Option<VolumeRenameError>,
    pub message: Option<String>,
}

pub enum VolumeRenameError {
    MissingComicInfo,
    EmptyTitle,
    InvalidName,
    TargetExists,
    DuplicateTarget,
    RenameFailed,
    DatabaseFailed,
    RollbackFailed,
}

pub struct VolumeRenameReport {
    pub renamed: Vec<VolumeRenameResult>,
    pub failed: Vec<VolumeRenamePreview>,
    pub unchanged: Vec<VolumeRenamePreview>,
}

pub fn preview_volume_renames(
    conn: &Connection,
    series_path: &str,
) -> Result<Vec<VolumeRenamePreview>, LibraryError>;

pub fn apply_volume_renames(
    conn: &mut Connection,
    series_path: &str,
) -> Result<VolumeRenameReport, LibraryError>;
```

命令（`commands/interactions.rs` 或新 `commands/volumes.rs`）：

```rust
#[tauri::command(async)]
preview_volume_renames_command(state, series_path) -> Result<Vec<VolumeRenamePreview>, String>

#[tauri::command(async)]
apply_volume_renames_command(state, series_path) -> Result<VolumeRenameReport, String>
```

桥接：

```ts
previewVolumeRenames: seriesPath => invoke('preview_volume_renames_command', { seriesPath }),
applyVolumeRenames: seriesPath => invoke('apply_volume_renames_command', { seriesPath })
```

### ComicInfo Title 读取

当前 `read_comic_info_metadata` 只返回 `VolumeMetadata`（Year/Writer/Genre/Tags），丢弃了 `<Title>`。需要把解析结果扩展为：

```rust
pub struct ComicInfo {
    pub title: Option<String>,
    pub metadata: VolumeMetadata,
}
```

`read_comic_info_metadata` 保持原签名（内部取 `.metadata`），新增 `read_comic_info(dir) -> Option<ComicInfo>` 供重命名使用；`parse_comic_info_xml` 的现有测试继续覆盖 Year/Writer/Genre/Tags，并新增 Title 测试。

### 执行串行化

`apply` 不能在命令线程直接执行。新增 `ScanJob::RenameVolumes { series_path, reply }`，由 `LibraryService::rename_volumes` 提交到现有扫描工作线程；worker 持有数据库连接执行改名 + 事务更新，提交后 `emit_change`。这样目录监听在改名过程中入队的重扫会排在后面，不会读到半改名状态。`preview` 只读数据库，可直接在命令线程执行。

### 重命名算法

预览：

1. 查询该系列下所有 `comics`（按 `sort_order`），只处理 `kind = 'images'`。
2. 对每卷读取 `ComicInfo.xml`：
   - 文件缺失/XML 非法 → `MissingComicInfo`。
   - `<Title>` 缺失或 trim 后为空 → `EmptyTitle`。
3. 目标名 = `Title.trim()`。
4. 非法名判定：空、`.`/`..`、以 `.` 开头、含 `/`、`:`、NUL、UTF-8 长度 > 255 → `InvalidName`。
5. 目标路径 = 旧路径的父目录 + 目标名。
6. 目标名与当前目录名字节相同 → `unchanged`；不计入执行。
7. 目标已存在（目录或文件）且 **inode 不同** → `TargetExists`；inode 相同（仅大小写/规范化差异）允许改名。
8. 同一批目标路径按大小写不敏感 + NFC 规范化比较，重复 → 后出现的卷 `DuplicateTarget`。
9. 其余卷 `status = rename`，`new_name = Some(target)`。

执行：

1. 重新计算预览（防止预览后文件变化）。
2. 对每个 `status = rename` 的卷：
   - `fs::rename(old, new)`；失败 → `RenameFailed` + 具体 IO 错误文案。
   - 在 SQLite 事务中更新：
     - `comics.folder_path = new`
     - `comics.cover_path`：若以旧路径为前缀，替换前缀。
     - `comic_pages.folder_path = new`，`comic_pages.path` 同样替换前缀。
     - `bookmarks.volume_path = new`（外键有 `ON UPDATE CASCADE`，但显式更新更稳）。
     - `comic_tags.volume_path = new`
     - `hidden_pages.volume_path = new`，`hidden_pages.page_ref` 替换前缀。
   - 若数据库更新失败：尽力 `fs::rename(new, old)` 回滚；回滚成功记 `DatabaseFailed`，回滚也失败记 `RollbackFailed`（并在 `message` 中写明目录已改名但数据库未更新）。
3. `failed` 必须包含**所有**未改名卷（含预览时合格但执行时复检失败的卷），`unchanged` 单独返回。
4. 返回 `VolumeRenameReport { renamed, failed, unchanged }`。
4. 成功后 `state.library.emit_change(snapshot)`（或由命令层调用现有 `mutate` 辅助），让书架刷新。

### 数据完整性

- `sort_order`、`custom_title`、`author`、`year`、`tags`、进度、书签、隐藏页、封面全部保留。
- 不改变 `series_path`；系列目录名不变。
- 页路径更新使用字符串前缀替换，前提是 `old + "/"` 是页路径前缀；否则保留原值并记录。
- 外键约束：执行前确保 `PRAGMA foreign_keys = ON`（现有连接已开启）；仍显式更新所有引用表。

## 测试

Rust（`src-tauri/tests/volume_rename.rs`）：

- `previews_titles_and_errors`：两卷成功、一卷缺 ComicInfo、一卷 Title 空、一卷含 `/`。
- `rejects_existing_and_duplicate_targets`：目标目录已存在、两卷同名。
- `renames_and_updates_all_path_refs`：改名后 `comics`、`comic_pages`、`bookmarks`、`hidden_pages`、`comic_tags`、`cover_path` 全部指向新路径；进度/书签/隐藏页/标签/顺序不变。
- `partial_failure_keeps_other_volumes`：一卷失败、一卷成功，失败卷目录不变。
- `rollback_when_database_update_fails`：模拟 DB 失败，目录名回滚。
- `unchanged_and_case_only_names`：字节相同 → unchanged；仅大小写差异 → 尝试改名；重复目标按大小写不敏感判定。
- `rejects_leading_dot_and_long_names`：`.hack` 与 256 字节 Title 在预览阶段报 `InvalidName`。
- `apply_runs_on_scan_worker`：改名期间排队一个重扫，重扫在改名提交后才执行，数据库中没有旧路径幽灵卷。
- ComicInfo parser 新增 `reads_title`。

Vitest：

- `volumeFolderName` helper：目录、PDF、EPUB、尾部斜杠。
- 桥接路由：`previewVolumeRenames` / `applyVolumeRenames`。
- 可选：预览对话框的错误渲染（若现有组件测试基础设施允许）。

## 验收

- 书架卡片、卷选择器、图片阅读器、EPUB 阅读器都能看到实际目录名。
- 预览能列出所有卷的结果；错误卷不会被执行。
- 成功改名后重新打开阅读器、书签、隐藏页、进度均正常。
- 失败卷目录名保持不变；成功卷不受失败卷影响。
- 全部测试、typecheck、clippy、fmt 通过。
