export interface ComicRecord {
  folderPath: string
  title: string
  customTitle?: string | null
  author?: string
  coverPath: string | null
  imagePaths: string[]
  pageCount: number
  lastPageIndex: number
  progress: number
  lastReadAt: string | null
  isFinished: boolean
  isMissing: boolean
  addedAt: string
}

export interface LibrarySnapshot {
  watchedFolders: string[]
  comics: ComicRecord[]
}

export interface OpenComicResult {
  folderPath: string
  title: string
  author: string
  imagePaths: string[]
  lastPageIndex: number
}

export interface ComicMetadata {
  customTitle: string | null
  author: string
}

export interface ComicApi {
  getLibrary(): Promise<LibrarySnapshot>
  addWatchedFolder(): Promise<string | null>
  removeWatchedFolder(path: string): Promise<void>
  refreshAll(): Promise<void>
  openComic(folderPath: string): Promise<OpenComicResult | null>
  updateComic(folderPath: string, metadata: ComicMetadata): Promise<void>
  saveProgress(folderPath: string, pageIndex: number, progress: number, isFinished: boolean): Promise<void>
  onLibraryChanged(listener: (snapshot: LibrarySnapshot) => void): () => void
}
