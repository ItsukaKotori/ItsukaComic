/** 书架快照使用的卷摘要，不携带全部页路径 */
export interface ComicSummary {
  folderPath: string
  /** 所属系列文件夹 */
  seriesPath: string
  title: string
  customTitle?: string | null
  author?: string
  coverPath: string | null
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
}

/** 打开漫画或迁移旧数据时使用的完整记录 */
export interface ComicRecord extends ComicSummary {
  imagePaths: string[]
}

export interface SeriesMeta {
  seriesPath: string
  title: string
  customTitle?: string | null
  author?: string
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
  imagePaths: string[]
  lastPageIndex: number
  bookmarks: Bookmark[]
  nextVolume: { folderPath: string; title: string } | null
}

export interface ComicMetadata {
  customTitle: string | null
  author: string
}

export interface SeriesMetadata {
  customTitle: string | null
  author: string
}

export interface Bookmark {
  pageIndex: number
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

export interface ComicApi {
  getLibrary(): Promise<LibrarySnapshot>
  addWatchedFolder(): Promise<string | null>
  removeWatchedFolder(path: string): Promise<void>
  refreshAll(): Promise<void>
  openComic(folderPath: string): Promise<OpenComicResult | null>
  updateComic(folderPath: string, metadata: ComicMetadata): Promise<void>
  updateSeries(seriesPath: string, metadata: SeriesMetadata): Promise<void>
  reorderVolumes(seriesPath: string, volumePaths: string[]): Promise<boolean>
  getBookmarks(folderPath: string): Promise<Bookmark[]>
  toggleBookmark(folderPath: string, pageIndex: number): Promise<Bookmark[]>
  getPageSize(folderPath: string): Promise<PageSize | null>
  setComicCover(folderPath: string, pagePath: string): Promise<boolean>
  relinkComic(folderPath: string): Promise<RelinkResult>
  removeComic(folderPath: string): Promise<void>
  removeMissingComics(): Promise<number>
  saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): Promise<void>
  onLibraryChanged(listener: (snapshot: LibrarySnapshot) => void): () => void
}
