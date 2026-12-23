import type { HiddenPage } from './hiddenPages'
import type { UpdateInstallResult, UpdateStatus } from './update'

export type ComicKind = 'images' | 'pdf' | 'epub'
export type ReaderKind = ComicKind | 'archive'
export type EpubMode = 'images' | 'fixed' | 'reflowable'
export type ComicReader = 'pages' | 'epub'

/** 书架快照使用的卷摘要，不携带全部页路径 */
export interface VolumeInfo {
  folderPath: string
  seriesPath: string
  title: string
  seriesTitle: string
  folderName: string
  kind: string
  pageCount: number
  lastPageIndex: number
  progress: number
  isFinished: boolean
  isMissing: boolean
  issue: string | null
  comicInfoPresent: boolean
  comicTitle: string | null
  series: string | null
  number: string | null
  count: string | null
  volume: string | null
  writer: string
  penciller: string | null
  publisher: string | null
  year: number | null
  summary: string | null
  genres: string[]
  tags: string[]
  language: string | null
  status: string | null
  format: string | null
  month: string | null
  day: string | null
  imprint: string | null
  web: string | null
  gtin: string | null
  isbn: string | null
  digital: string | null
  alternateSeries: string | null
  alternateNumber: string | null
  alternateCount: string | null
  storyArc: string | null
  storyArcNumber: string | null
  seriesGroup: string | null
  inker: string | null
  colorist: string | null
  letterer: string | null
  coverArtist: string | null
  editor: string | null
  translator: string | null
  ageRating: string | null
  manga: string | null
  blackAndWhite: string | null
  characters: string | null
  teams: string | null
  locations: string | null
  mainCharacterOrTeam: string | null
  notes: string | null
  scanInformation: string | null
  comicInfoPageCount: string | null
}

export interface ComicSummary {
  folderPath: string
  /** 所属系列文件夹 */
  seriesPath: string
  title: string
  customTitle?: string | null
  comicTitle: string | null
  comicSeries: string | null
  number: string | null
  count: string | null
  volume: string | null
  author?: string
  kind: ComicKind
  epubMode: EpubMode | null
  issue: string | null
  coverPath: string | null
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
  /** 非空表示该卷被批量隐藏，仅「显示已隐藏」时可见 */
  hiddenAt?: string | null
}

/** 打开漫画或迁移旧数据时使用的完整记录 */
export interface ComicRecord extends ComicSummary {
  imagePaths: string[]
  locator: string | null
}

export type SeriesStatus = 'ongoing' | 'completed' | null

export interface SeriesMeta {
  seriesPath: string
  title: string
  customTitle?: string | null
  author?: string
  year: number | null
  status: SeriesStatus
  tags: string[]
}

export interface SeriesSummary extends SeriesMeta {
  volumes: ComicSummary[]
}

export interface LibrarySnapshot {
  watchedFolders: string[]
  comics: ComicSummary[]
  series: SeriesSummary[]
}

export interface OpenComicResult {
  folderPath: string
  seriesPath: string
  title: string
  seriesTitle: string
  volumeTitle: string
  author: string
  kind: ReaderKind
  epubMode: EpubMode | null
  reader: ComicReader
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  isFinished: boolean
  locator: string | null
  bookmarks: Bookmark[]
  nextVolume: { folderPath: string; title: string } | null
  previousVolume: { folderPath: string; title: string } | null
  temporary?: boolean
  sessionId?: string
  archivePath?: string
}

/** 阅读器用的可见页状态(隐藏页过滤后的值) */
export interface ComicPageState {
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  isFinished: boolean
  bookmarks: Bookmark[]
  hiddenPages: HiddenPage[]
}

export type PageVisibilityResult =
  | { ok: true; state: ComicPageState }
  | { ok: false; reason: 'invalid' | 'not-found' | 'last-page' }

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

export type ComicInfoWriteError =
  | 'invalid-value'
  | 'invalid-year'
  | 'invalid-month'
  | 'invalid-day'
  | 'invalid-character'
  | 'malformed-xml'
  | 'unsupported-encoding'
  | 'too-large'
  | 'volume-missing'
  | 'not-image-volume'
  | 'write-failed'

export type ComicInfoWriteStatus = 'write' | 'unchanged' | 'error'

/** 写入补丁：null = 保持不变；"" / [] = 删除；其它 = 设为该值。 */
export interface ComicInfoPatch {
  title: string | null
  series: string | null
  number: string | null
  count: string | null
  volume: string | null
  writer: string | null
  penciller: string | null
  publisher: string | null
  year: string | null
  summary: string | null
  genres: string[] | null
  tags: string[] | null
  language: string | null
  status: string | null
  format: string | null
  month: string | null
  day: string | null
  imprint: string | null
  web: string | null
  gtin: string | null
  isbn: string | null
  digital: string | null
  alternateSeries: string | null
  alternateNumber: string | null
  alternateCount: string | null
  storyArc: string | null
  storyArcNumber: string | null
  seriesGroup: string | null
  inker: string | null
  colorist: string | null
  letterer: string | null
  coverArtist: string | null
  editor: string | null
  translator: string | null
  ageRating: string | null
  manga: string | null
  blackAndWhite: string | null
  characters: string | null
  teams: string | null
  locations: string | null
  mainCharacterOrTeam: string | null
  notes: string | null
  scanInformation: string | null
}

/** 卷目录下 ComicInfo.xml 的原始字段值。 */
export interface ComicInfoForm {
  present: boolean
  error: ComicInfoWriteError | null
  title: string
  series: string
  number: string
  count: string
  volume: string
  writer: string
  penciller: string
  publisher: string
  year: string
  summary: string
  genre: string
  tags: string
  language: string
  status: string
  format: string
  pageCount: string
  month: string
  day: string
  imprint: string
  web: string
  gtin: string
  isbn: string
  digital: string
  alternateSeries: string
  alternateNumber: string
  alternateCount: string
  storyArc: string
  storyArcNumber: string
  seriesGroup: string
  inker: string
  colorist: string
  letterer: string
  coverArtist: string
  editor: string
  translator: string
  ageRating: string
  manga: string
  blackAndWhite: string
  characters: string
  teams: string
  locations: string
  mainCharacterOrTeam: string
  notes: string
  scanInformation: string
}

export interface ComicInfoChange {
  field: string
  from: string | null
  to: string | null
}

export interface ComicInfoWritePreview {
  folderPath: string
  folderName: string
  status: ComicInfoWriteStatus
  created: boolean
  changes: ComicInfoChange[]
  error: ComicInfoWriteError | null
  message: string | null
}

export interface ComicInfoWriteReport {
  written: ComicInfoWritePreview[]
  unchanged: ComicInfoWritePreview[]
  failed: ComicInfoWritePreview[]
}

export type ComicInfoImportStatus = 'create' | 'replace' | 'unchanged' | 'error'
export type ComicInfoImportResultStatus = 'created' | 'replaced' | 'unchanged' | 'error'

export interface ComicInfoImportPreview {
  folderPath: string
  folderName: string
  status: ComicInfoImportStatus
  hasExisting: boolean
  existingError: ComicInfoWriteError | null
  error: ComicInfoWriteError | null
  message: string | null
  existing: ComicInfoForm | null
  incoming: ComicInfoForm | null
  changes: ComicInfoChange[]
  existingText: string | null
  existingOther: string[]
  incomingOther: string[]
}

export interface ComicInfoImportFile {
  fileName: string
  xml: string | null
  error: ComicInfoWriteError | null
  message: string | null
  preview: ComicInfoImportPreview | null
}

export interface ComicInfoImportReport {
  status: ComicInfoImportResultStatus
  error: ComicInfoWriteError | null
  message: string | null
}

export interface BackupManifest {
  version: number
  appVersion: string
  createdAt: string
  schemaVersion: number
  seriesCount: number
  volumeCount: number
  bookmarkCount: number
  hasRecentArchives: boolean
  preferencesCount: number
  preferencesTruncated: boolean
  sha256: Record<string, string>
}

export interface BackupEntry {
  path: string
  fileName: string
  createdAt: string
  appVersion: string
  sizeBytes: number
  schemaVersion: number
  seriesCount: number
  volumeCount: number
  bookmarkCount: number
  isPreRestore: boolean
}

export interface BackupInspection {
  path: string
  manifest: BackupManifest
}

export interface RestoreBackupResult {
  backup: BackupEntry
  safetyBackup: BackupEntry | null
  safetyBackupDir: string | null
  preferences: Record<string, string>
  cacheLimitBytes: number
}

export interface CacheStatus {
  bytes: number
  fileCount: number
  limitBytes: number
}

export interface CacheClearResult {
  freedBytes: number
  removedFiles: number
  status: CacheStatus
}

/** 阅读器上报的一段活跃阅读。 */
export interface ReadingSessionInput {
  startedAt: string
  endedAt: string
  seconds: number
}

export interface ReadingSession {
  volumePath: string
  seriesPath: string
  startedAt: string
  endedAt: string
  seconds: number
}

export interface ReadingStats {
  totalSeconds: number
  sessions: ReadingSession[]
}

export interface RecentArchive {
  path: string
  displayName: string
  pageCount: number
  lastPageIndex: number
  lastOpenedAt: string
  size: number
  mtimeMs: number
  missing: boolean
}

export type ArchiveFailureReason =
  | 'canceled'
  | 'missing'
  | 'unsupported'
  | 'not-zip'
  | 'corrupt'
  | 'encrypted'
  | 'no-images'
  | 'too-many-entries'
  | 'epub'

export type ArchivePageFailure =
  | 'session-full'
  | 'page-too-large'
  | 'unavailable'

export type OpenArchiveResponse =
  | { ok: true; detail: OpenComicResult }
  | { ok: false; reason: ArchiveFailureReason }

export interface ComicMetadata {
  customTitle: string | null
  author: string
}

export interface SeriesMetadataDetail {
  seriesPath: string
  customTitle: string | null
  author: string
  year: number | null
  status: SeriesStatus
  tags: string[]
  tagsManual: boolean
  autoYear: number | null
  autoAuthor: string
  autoTags: string[]
}

export interface SeriesMetadataUpdate {
  /** undefined = leave the field unchanged (backward-compatible with the old dialog) */
  customTitle?: string | null
  author?: string
  year?: number | null
  status?: SeriesStatus
  tags?: string[]
  tagsMode?: 'manual' | 'auto'
}

export interface Bookmark {
  id: number
  pageIndex: number
  locator: string | null
  label: string | null
  createdAt: string
}

export interface PageSize {
  width: number
  height: number
}

export type RelinkFailureReason =
  | 'canceled'
  | 'no-images'
  | 'duplicate'
  | 'not-missing'
  | 'not-found'

export type RelinkResult = { ok: true } | { ok: false; reason: RelinkFailureReason }

export type SeriesRelinkFailure =
  | 'canceled'
  | 'missing'
  | 'not-found'
  | 'duplicate'
  | 'no-matching-volumes'

export type SeriesRelinkResult =
  | { ok: true; movedVolumes: number }
  | { ok: false; reason: SeriesRelinkFailure }

/** EPUB 文字批注 / 高亮 */
export interface EpubAnnotation {
  id: number
  volumePath: string
  cfi: string
  excerpt: string
  note: string | null
  color: string
  createdAt: string
  updatedAt: string
}

export interface EpubAnnotationInput {
  cfi: string
  excerpt: string
  note?: string | null
  color?: string
}

export interface TagOverview {
  name: string
  color: string | null
  seriesCount: number
  volumeCount: number
}

export type TagMutationResult =
  | { ok: true; tags: TagOverview[] }
  | { ok: false; reason: string }

export interface BatchTagReport {
  matchedVolumes: number
  affectedSeries: number
}

export interface ComicApi {
  getLibrary(): Promise<LibrarySnapshot>
  addWatchedFolder(): Promise<string | null>
  removeWatchedFolder(path: string): Promise<void>
  refreshAll(): Promise<void>
  openComic(folderPath: string): Promise<OpenComicResult | null>
  updateComic(folderPath: string, metadata: ComicMetadata): Promise<void>
  getSeriesMetadata(seriesPath: string): Promise<SeriesMetadataDetail | null>
  updateSeries(seriesPath: string, metadata: SeriesMetadataUpdate): Promise<void>
  reorderVolumes(seriesPath: string, volumePaths: string[]): Promise<boolean>
  relinkSeries(seriesPath: string): Promise<SeriesRelinkResult>
  getBookmarks(folderPath: string): Promise<Bookmark[]>
  toggleBookmark(
    folderPath: string,
    pageIndex: number,
    locator?: string | null,
    label?: string | null
  ): Promise<Bookmark[]>
  getHiddenPages(folderPath: string): Promise<HiddenPage[]>
  hidePages(
    folderPath: string,
    pageRefs: string[],
    currentVisibleIndex: number
  ): Promise<PageVisibilityResult>
  restorePages(
    folderPath: string,
    pageRefs: string[],
    currentVisibleIndex: number
  ): Promise<PageVisibilityResult>
  restoreAllHiddenPages(
    folderPath: string,
    currentVisibleIndex: number
  ): Promise<PageVisibilityResult>
  getPageSize(folderPath: string): Promise<PageSize | null>
  getVolumeInfo(folderPath: string): Promise<VolumeInfo | null>
  getPageFailure(pageRef: string): Promise<ArchivePageFailure | null>
  readEpub(folderPath: string): Promise<ArrayBuffer | null>
  setComicCover(folderPath: string, pagePath: string): Promise<boolean>
  relinkComic(folderPath: string): Promise<RelinkResult>
  removeComic(folderPath: string): Promise<void>
  removeMissingComics(): Promise<number>
  saveProgress(
    folderPath: string,
    pageIndex: number,
    progress: number,
    isFinished: boolean,
    locator?: string | null
  ): Promise<void>
  listBackups(): Promise<BackupEntry[]>
  createBackup(preferences: Record<string, string>): Promise<BackupEntry>
  pickBackupFile(): Promise<BackupInspection | null>
  restoreBackup(
    backupPath: string,
    preferences: Record<string, string>
  ): Promise<RestoreBackupResult>
  deleteBackup(path: string): Promise<void>
  revealBackup(path: string): Promise<void>
  recordReadingTime(session: ReadingSessionInput, volumePath: string): Promise<void>
  getReadingStats(since: string): Promise<ReadingStats>
  getCacheStatus(): Promise<CacheStatus>
  setCacheLimit(limitBytes: number): Promise<CacheStatus>
  clearCache(): Promise<CacheClearResult>
  onLibraryChanged(listener: (snapshot: LibrarySnapshot) => void): () => void
  openArchiveDialog(): Promise<OpenArchiveResponse>
  openArchivePath(path: string): Promise<OpenArchiveResponse>
  saveArchiveProgress(sessionId: string, pageIndex: number): Promise<void>
  closeArchive(sessionId: string): Promise<void>
  getRecentArchives(): Promise<RecentArchive[]>
  removeRecentArchive(path: string): Promise<void>
  clearRecentArchives(): Promise<void>
  previewVolumeRenames(seriesPath: string): Promise<VolumeRenamePreview[]>
  applyVolumeRenames(seriesPath: string): Promise<VolumeRenameReport>
  readComicInfoForm(folderPath: string): Promise<ComicInfoForm>
  writeComicInfo(folderPath: string, patch: ComicInfoPatch): Promise<ComicInfoWriteReport>
  previewSeriesComicInfo(
    seriesPath: string,
    patch: ComicInfoPatch,
    autoNumber: boolean
  ): Promise<ComicInfoWritePreview[]>
  writeSeriesComicInfo(
    seriesPath: string,
    patch: ComicInfoPatch,
    autoNumber: boolean
  ): Promise<ComicInfoWriteReport>
  previewComicInfoImport(folderPath: string, xml: string): Promise<ComicInfoImportPreview>
  pickComicInfoFile(folderPath: string): Promise<ComicInfoImportFile | null>
  importComicInfo(folderPath: string, xml: string): Promise<ComicInfoImportReport>
  onArchiveCommand(listener: (command: 'open' | 'recent') => void): () => void
  onFileDrop(listener: (paths: string[]) => void): () => void
  onFileDragActive(listener: (active: boolean) => void): () => void
  getPathForFile(file: File): string
  getUpdateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateStatus>
  downloadUpdate(): Promise<UpdateStatus>
  cancelUpdateDownload(): Promise<void>
  setAutoCheckUpdates(enabled: boolean): Promise<UpdateStatus>
  openUpdateRelease(): Promise<void>
  showDownloadedUpdate(): Promise<void>
  installDownloadedUpdate(): Promise<UpdateInstallResult>
  onUpdateChanged(listener: (status: UpdateStatus) => void): () => void
  getEpubAnnotations(volumePath: string): Promise<EpubAnnotation[]>
  saveEpubAnnotation(
    volumePath: string,
    annotation: EpubAnnotationInput
  ): Promise<EpubAnnotation>
  deleteEpubAnnotation(id: number): Promise<boolean>
  getTagOverview(): Promise<TagOverview[]>
  setTagColor(name: string, color: string | null): Promise<TagMutationResult>
  renameTag(oldName: string, newName: string): Promise<TagMutationResult>
  mergeTags(from: string, to: string): Promise<TagMutationResult>
  deleteTag(name: string): Promise<TagMutationResult>
  batchSetRead(volumePaths: string[], read: boolean): Promise<number>
  batchAddTags(volumePaths: string[], tags: string[]): Promise<BatchTagReport>
  batchRemoveTags(volumePaths: string[], tags: string[]): Promise<BatchTagReport>
  batchSetHidden(volumePaths: string[], hidden: boolean): Promise<number>
}
