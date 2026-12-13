# 按 ComicInfo 批量重命名卷目录 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在书架、卷选择器和阅读器显示实际卷目录名，并在系列编辑弹窗里按每卷 `ComicInfo.xml` 的 `<Title>` 预览、批量重命名卷目录，保持所有阅读数据不丢。

**Architecture:** Rust 新增 `library/rename.rs` 负责预览/执行/数据库路径迁移；执行作为 `LibraryService` 扫描工作线程上的一个 job 串行运行，避免 watcher 重扫读到半改名状态。React 新增 `VolumeRenameDialog`，由 `MetadataDialog` 打开；目录名通过共享 helper 从 `folderPath` 派生，不改快照契约。

**Tech Stack:** Rust 2024, rusqlite, Tauri v2, React 18, Vitest, Radix Dialog.

**Spec:** `docs/superpowers/specs/2026-12-13-rename-volumes-from-comicinfo-design.md`

## Global Constraints

- 只处理 `kind = 'images'` 的卷；PDF/EPUB 不参与重命名。
- 新目录名 = `ComicInfo.xml` 的 `<Title>` 去首尾空白，原样使用；不自动清洗、不加序号。
- 预览先行；冲突/非法名/缺 ComicInfo/空 Title 的卷保持原样并报错。
- 每卷独立成功/失败；成功卷不回滚；DB 更新失败时尽力把该卷目录名改回去。
- 执行必须通过 `LibraryService` 扫描工作线程串行化；预览可只读数据库。
- 目录名显示为 `folderPath` 最后一段；PDF/EPUB 显示文件名。
- 不改变 `series_path`、卷顺序、自定义书名、进度、书签、隐藏页、标签、封面内容。
- 所有测试、typecheck、clippy、fmt 必须绿。

## Review Focus

1. Watcher 重扫与改名交错：改名提交前不得让扫描插入旧路径幽灵卷。
2. 数据迁移完整性：`comics`、`comic_pages`、`bookmarks`、`hidden_pages`、`comic_tags`、`cover_path` 全部指向新路径。
3. 重名/大小写/Unicode 规范化/目标已存在：不能误报、不能覆盖已有目录。
4. 部分失败与回滚：成功卷不受影响；DB 失败时目录名回滚或明确报告 rollback-failed。
5. 预览与执行一致性：执行时重新校验；`failed` 包含所有未改名卷。
6. 显示层：四个界面都显示目录名，且不改变标题、排序、搜索。

---

### Task 1: ComicInfo Title 与目录名 helper

**Files:**
- Modify: `src-tauri/src/scanner/metadata.rs`
- Modify: `src/shared/comicMeta.ts`
- Test: `src-tauri/src/scanner/metadata.rs` unit tests, `tests/comicMeta.test.ts`

**Interfaces:**
- Produces:
```rust
pub struct ComicInfo {
    pub title: Option<String>,
    pub metadata: VolumeMetadata,
}
pub fn read_comic_info(dir: &Path) -> Option<ComicInfo>;
pub fn read_comic_info_metadata(dir: &Path) -> Option<VolumeMetadata>; // wrapper, 保持旧签名
```
```ts
export function volumeFolderName(folderPath: string): string;
```
- `volumeFolderName` 去掉尾部 `/`，取最后一段；空/根路径返回空字符串；PDF/EPUB 返回含扩展名的文件名。
- `parse_comic_info_xml` 收集 `<Title>` 的第一个非空文本，trim 后保存；其他字段行为不变。

- [ ] **Step 1: Write failing tests** — Rust `reads_title_and_keeps_metadata`（Title + Year/Writer/Genre/Tags 同时存在；空 Title → None）；TS `volumeFolderName` 覆盖目录、PDF、EPUB、尾部斜杠、空串。
- [ ] **Step 2: Run tests** — `cargo test --manifest-path src-tauri/Cargo.toml scanner::metadata` 与 `npm test -- tests/comicMeta.test.ts` 失败。
- [ ] **Step 3: Implement parser/helper.**
- [ ] **Step 4: Run tests** — 全绿。
- [ ] **Step 5: Commit** `feat: read ComicInfo title and volume folder names`.

---

### Task 2: Rename preview and validation

**Files:**
- Create: `src-tauri/src/library/rename.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/volume_rename.rs`

**Interfaces:**
- Consumes: `read_comic_info`, `ComicSummary` query.
- Produces:
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VolumeRenameError { MissingComicInfo, EmptyTitle, InvalidName, TargetExists, DuplicateTarget, RenameFailed, DatabaseFailed, RollbackFailed }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VolumeRenameStatus { Rename, Unchanged, Error }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenamePreview { folder_path, current_name, title: Option<String>, new_name: Option<String>, status, error: Option<VolumeRenameError>, message: Option<String> }

pub fn preview_volume_renames(conn: &Connection, series_path: &str) -> Result<Vec<VolumeRenamePreview>, LibraryError>;
```
- 校验顺序：缺 ComicInfo → 空 Title → 非法名 → unchanged → 目标存在（inode 不同）→ 批内重复。
- 非法名：空、`.`、`..`、以 `.` 开头、含 `/`、`:`、NUL、UTF-8 字节长度 > 255。
- `unchanged` 仅当目标名与当前目录名字节完全相同；大小写/Unicode 规范化不同仍标记 `rename`。
- 目标存在性：`symlink_metadata`；若目标 inode 与旧目录相同则允许（大小写/规范化改名）。
- 批内重复：目标名 `to_lowercase()` + NFC 规范化后比较；后出现者 `DuplicateTarget`。

- [ ] **Step 1: Write failing tests** — `previews_titles_and_errors`（成功/缺 ComicInfo/空 Title/含 `/`/以 `.` 开头/超长）；`unchanged_and_case_only_names`；`rejects_existing_and_duplicate_targets`（目标存在、两卷同名、仅大小写重复）。
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml --test volume_rename`** — 失败。
- [ ] **Step 3: Implement preview + helpers.**
- [ ] **Step 4: Run test** — 全绿。
- [ ] **Step 5: Commit** `feat: preview volume folder renames`.

---

### Task 3: Apply rename, DB migration and scan-worker serialization

**Files:**
- Modify: `src-tauri/src/library/rename.rs`
- Modify: `src-tauri/src/library_service.rs`
- Modify: `src-tauri/src/library/mod.rs`
- Test: `src-tauri/tests/volume_rename.rs`

**Interfaces:**
- Consumes: Task 2 preview.
- Produces:
```rust
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenameResult { pub folder_path: String, pub old_name: String, pub new_name: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRenameReport { pub renamed: Vec<VolumeRenameResult>, pub failed: Vec<VolumeRenamePreview>, pub unchanged: Vec<VolumeRenamePreview> }

pub fn apply_volume_renames(conn: &mut Connection, series_path: &str) -> Result<VolumeRenameReport, LibraryError>;
```
- `LibraryService`:
```rust
pub fn rename_volumes(&self, series_path: String) -> Result<VolumeRenameReport, String>;
```
- `ScanJob::RenameVolumes { series_path, reply: mpsc::SyncSender<Result<VolumeRenameReport, String>> }`；worker 持连接执行，成功后取 snapshot + `emit_change`，再回复。
- 执行：重新预览；对 `status=Rename` 的卷：
  1. 大小写/规范化-only 改名走“临时名 → 目标名”两步，避免 APFS 大小写不敏感导致 rename 无效果。
  2. `fs::rename` 失败 → `RenameFailed` + IO 文案。
  3. `BEGIN IMMEDIATE; PRAGMA defer_foreign_keys = ON;` 更新：
     - `comics.folder_path = new`、`title = new_name`、`cover_path` 前缀替换；
     - `comic_pages.folder_path = new`、`path` 前缀替换；
     - `bookmarks.volume_path`、`comic_tags.volume_path`、`hidden_pages.volume_path` 显式更新；
     - `hidden_pages.page_ref` 前缀替换；
     - `COMMIT`。
  4. DB 失败 → 回滚事务、尽力 `fs::rename(new, old)`；回滚成功 `DatabaseFailed`，失败 `RollbackFailed` + 说明。
- `failed` 包含执行时复检失败/IO 失败/DB 失败的所有卷；`unchanged` 单独返回。
- 页路径/封面/隐藏页引用只有在 `old + "/"` 是前缀时才替换；否则保留并记 `DatabaseFailed` 文案。

- [ ] **Step 1: Write failing tests** — `renames_and_updates_all_path_refs`（准备 2 卷、进度、书签、隐藏页、标签、封面；改名后全部指向新路径，数据不变）；`partial_failure_keeps_other_volumes`；`rollback_when_database_update_fails`（临时触发器让 UPDATE 失败，目录回滚）；`apply_runs_on_scan_worker`（`LibraryService::rename_volumes` 后排队 `refresh_all`，最终快照无旧路径幽灵卷）。
- [ ] **Step 2: Run tests** — 失败。
- [ ] **Step 3: Implement apply + worker job.**
- [ ] **Step 4: Run tests** — 全绿。
- [ ] **Step 5: Commit** `feat: rename volume folders with path migration`.

---

### Task 4: Commands and bridge

**Files:**
- Create: `src-tauri/src/commands/volumes.rs`
- Modify: `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`
- Modify: `src/shared/types.ts`, `src/renderer/src/tauri/bridge.ts`
- Test: `src-tauri/tests/volume_rename_commands.rs`, `tests/tauriBridge.test.ts`

**Interfaces:**
- Produces commands:
```rust
preview_volume_renames_command(state, series_path) -> Result<Vec<VolumeRenamePreview>, String>
apply_volume_renames_command(state, series_path) -> Result<VolumeRenameReport, String>
```
- `ComicApi` + bridge:
```ts
previewVolumeRenames(seriesPath: string): Promise<VolumeRenamePreview[]>
applyVolumeRenames(seriesPath: string): Promise<VolumeRenameReport>
```
- 预览用 `state.lock()` 只读；执行调用 `state.library.rename_volumes(series_path)`（扫描线程），命令本身 `#[tauri::command(async)]`。
- 注册到 `invoke_handler`。

- [ ] **Step 1: Write failing tests** — Rust `preview_and_apply_commands_round_trip`；TS bridge 路由两个方法。
- [ ] **Step 2: Run tests** — 失败。
- [ ] **Step 3: Implement commands/types/bridge/registration.**
- [ ] **Step 4: Run tests** — 全绿。
- [ ] **Step 5: Commit** `feat: expose volume rename commands`.

---

### Task 5: Show folder names in shelf, volume selector and readers

**Files:**
- Modify: `src/renderer/src/components/SeriesCard.tsx`
- Modify: `src/renderer/src/components/SeriesVolumesDialog.tsx`
- Modify: `src/renderer/src/components/ReaderView.tsx`
- Modify: `src/renderer/src/components/EpubReaderView.tsx`
- Test: `tests/comicMeta.test.ts` (helper) + component-level tests where existing patterns allow

**Interfaces:**
- Consumes: `volumeFolderName(folderPath)`.
- `SeriesCard`: 在 `primaryLabel`/副标题区域显示当前 `target.volume.folderPath` 的目录名，等宽小字，`title` 属性保留完整路径。
- `SeriesVolumesDialog`: 每个卷行在标题下增加目录名；coverflow 当前卷信息区同样显示。
- `ReaderView` / `EpubReaderView`: 顶部 `seriesTitle · volumeTitle` 旁增加目录名，长名截断。

- [ ] **Step 1: Write failing helper/component tests** — 目录名在卡片/卷行/阅读器渲染；空路径不渲染空标签。
- [ ] **Step 2: Run `npm test`** — 失败。
- [ ] **Step 3: Implement display.**
- [ ] **Step 4: Run `npm test` + `npm run typecheck`** — 全绿。
- [ ] **Step 5: Commit** `feat: show volume folder names`.

---

### Task 6: Rename preview dialog in series editor

**Files:**
- Create: `src/renderer/src/components/VolumeRenameDialog.tsx`
- Modify: `src/renderer/src/components/MetadataDialog.tsx`
- Test: `tests/volumeRenameDialog.test.tsx` (or existing component-test pattern)

**Interfaces:**
- `MetadataDialog` 新增状态 `renameOpen`，在「卷目录」区块放按钮「全部卷按 ComicInfo 重命名…」。
- `VolumeRenameDialog` props:
```ts
{ seriesPath: string; onClose(): void }
```
- 打开时调用 `api.previewVolumeRenames(seriesPath)`；渲染每行：卷标题、当前目录名、`newName` 或错误文案；`unchanged` 显示「无需改名」。
- 底部「取消」/「重命名 N 卷」；N = `status === 'rename'` 数量，N=0 禁用。
- 确认调用 `api.applyVolumeRenames`；成功后切换为结果视图（成功/失败/无需改名），「完成」关闭并 `onClose`；失败行显示 `message` 或错误映射。
- 关闭后书库通过 `library:changed` 自动刷新；无需手动刷新。

- [ ] **Step 1: Write failing tests** — 预览渲染错误/无需改名；确认按钮数量与禁用；执行后展示成功/失败。
- [ ] **Step 2: Run `npm test -- tests/volumeRenameDialog.test.tsx`** — 失败。
- [ ] **Step 3: Implement dialog + editor button.**
- [ ] **Step 4: Run test + typecheck** — 全绿。
- [ ] **Step 5: Commit** `feat: preview and apply volume renames from the editor`.

---

### Task 7: Final verification and smoke

**Files:**
- Create: `docs/superpowers/benchmarks/2026-12-13-volume-rename-smoke.md`
- Test: all suites

**Interfaces:**
- Consumes: all previous tasks.

- [ ] **Step 1: Run full gates** — `npm test`, `npm run typecheck`, `npm run build:web`, `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`.
- [ ] **Step 2: Temporary-library smoke** — 用 `tempfile` 或临时目录生成 2 个图片卷 + ComicInfo，分别验证：成功改名、缺 Title 报错、目标重名报错、改名后进度/书签/隐藏页/标签仍可读；记录命令与结果，不触碰用户真实书库。
- [ ] **Step 3: Write smoke doc** — 记录自动化覆盖、未自动化的 GUI 点击、回滚路径。
- [ ] **Step 4: Commit** `docs: record volume rename smoke`.

---

## Self-Review

- **Spec coverage:** 显示目录名 → Task 5；Title 读取 → Task 1；预览/校验 → Task 2；执行/DB/串行 → Task 3；命令/桥接 → Task 4；预览 UI → Task 6；验收 → Task 7。
- **Review Focus mapped:** watcher 交错 → Task 3 `apply_runs_on_scan_worker`；数据完整性 → Task 3 `renames_and_updates_all_path_refs`；重名/大小写 → Task 2；回滚 → Task 3；预览一致性 → Task 3/6；显示 → Task 5。
- **Type consistency:** Rust serde camelCase / kebab-case 与 `src/shared/types.ts` 一致；命令名与 bridge 一致。
- **Execution choice:** Native (inline implementation + one whole-branch review).
