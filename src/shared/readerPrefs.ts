import { clampScrollStep, clampZoom, DEFAULT_SCROLL_STEP } from './readerMath'

export const SCROLL_STEP_STORAGE_KEY = 'itsuka.scroll-step'
export const READING_MODE_STORAGE_KEY = 'itsuka.reading-mode'
export const READING_DIRECTION_STORAGE_KEY = 'itsuka.reading-direction'
export const ZOOM_STORAGE_KEY = 'itsuka.reader-zoom'
export const CLICK_PAGING_STORAGE_KEY = 'itsuka.reader-click-paging'
export const EPUB_THEME_STORAGE_KEY = 'itsuka.epub-theme'
export const EPUB_FONT_STORAGE_KEY = 'itsuka.epub-font'
export const EPUB_LINE_HEIGHT_STORAGE_KEY = 'itsuka.epub-line-height'
export const EPUB_MARGIN_STORAGE_KEY = 'itsuka.epub-margin'
export const EPUB_FLOW_STORAGE_KEY = 'itsuka.epub-flow'
export const EPUB_COLUMNS_STORAGE_KEY = 'itsuka.epub-columns'

export type ReadingMode = 'scroll' | 'page' | 'double'
export type ReadingDirection = 'rtl' | 'ltr'
export type EpubTextTheme = 'paper' | 'sepia' | 'night'
export type EpubFlow = 'paginated' | 'scrolled'
export type EpubColumns = 'auto' | 'single' | 'double'

export const EPUB_FONT_MIN = 80
export const EPUB_FONT_MAX = 160
export const EPUB_LINE_HEIGHT_MIN = 1.2
export const EPUB_LINE_HEIGHT_MAX = 2.4
export const EPUB_MARGIN_MIN = 0
export const EPUB_MARGIN_MAX = 80

export interface ReaderDefaults {
  mode: ReadingMode
  direction: ReadingDirection
  zoom: number
  scrollStep: number
  clickPaging: boolean
  epubTheme: EpubTextTheme
  epubFontSize: number
  epubLineHeight: number
  epubMargin: number
  epubFlow: EpubFlow
  epubColumns: EpubColumns
}

export const DEFAULT_READER_PREFS: ReaderDefaults = {
  mode: 'scroll',
  direction: 'rtl',
  zoom: 1,
  scrollStep: DEFAULT_SCROLL_STEP,
  clickPaging: true,
  epubTheme: 'paper',
  epubFontSize: 100,
  epubLineHeight: 1.7,
  epubMargin: 24,
  epubFlow: 'paginated',
  epubColumns: 'auto'
}

export const READER_DEFAULT_STORAGE_KEYS: Record<keyof ReaderDefaults, string> = {
  mode: READING_MODE_STORAGE_KEY,
  direction: READING_DIRECTION_STORAGE_KEY,
  zoom: ZOOM_STORAGE_KEY,
  scrollStep: SCROLL_STEP_STORAGE_KEY,
  clickPaging: CLICK_PAGING_STORAGE_KEY,
  epubTheme: EPUB_THEME_STORAGE_KEY,
  epubFontSize: EPUB_FONT_STORAGE_KEY,
  epubLineHeight: EPUB_LINE_HEIGHT_STORAGE_KEY,
  epubMargin: EPUB_MARGIN_STORAGE_KEY,
  epubFlow: EPUB_FLOW_STORAGE_KEY,
  epubColumns: EPUB_COLUMNS_STORAGE_KEY
}

export const READER_VOLUME_PREF_KEYS = [
  'mode',
  'direction',
  'zoom',
  'scroll-step',
  'theme',
  'font',
  'line-height',
  'margin',
  'flow',
  'columns'
] as const

export interface ReaderPrefStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function readerPrefKey(volumePath: string, key: string): string {
  return `itsuka.reader.${encodeURIComponent(volumePath)}.${key}`
}

/**
 * 切换卷时沿用当前卷的阅读设置：逐项复制；当前卷没有该键时删除目标卷的旧值，
 * 避免目标卷残留一套不同的模式/缩放。
 */
export function carryReaderPrefs(
  storage: ReaderPrefStorage,
  fromPath: string,
  toPath: string,
  keys: readonly string[]
): void {
  for (const key of keys) {
    const value = storage.getItem(readerPrefKey(fromPath, key))
    if (value === null) storage.removeItem(readerPrefKey(toPath, key))
    else storage.setItem(readerPrefKey(toPath, key), value)
  }
}

/** 清除单卷的所有阅读偏好覆盖，让该卷重新跟随全局默认。 */
export function clearVolumeReaderPrefs(
  storage: ReaderPrefStorage,
  volumePath: string,
  keys: readonly string[] = READER_VOLUME_PREF_KEYS
): void {
  for (const key of keys) storage.removeItem(readerPrefKey(volumePath, key))
}

export function parseScrollStep(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? clampScrollStep(value) : null
}

export function resolveScrollStep(
  volumeOverride: string | null | undefined,
  globalDefault: string | null | undefined
): number {
  return (
    parseScrollStep(volumeOverride) ??
    parseScrollStep(globalDefault) ??
    DEFAULT_SCROLL_STEP
  )
}

function parseFinite(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

export function parseReadingMode(
  raw: string | null | undefined
): ReadingMode | null {
  return raw === 'scroll' || raw === 'page' || raw === 'double' ? raw : null
}

export function parseReadingDirection(
  raw: string | null | undefined
): ReadingDirection | null {
  return raw === 'rtl' || raw === 'ltr' ? raw : null
}

export function parseZoomPref(raw: string | null | undefined): number | null {
  const value = parseFinite(raw)
  return value === null ? null : clampZoom(value)
}

export function parseEpubTheme(
  raw: string | null | undefined
): EpubTextTheme | null {
  return raw === 'paper' || raw === 'sepia' || raw === 'night' ? raw : null
}

export function parseEpubFontSize(raw: string | null | undefined): number | null {
  const value = parseFinite(raw)
  if (value === null) return null
  return Math.min(Math.max(Math.round(value), EPUB_FONT_MIN), EPUB_FONT_MAX)
}

export function parseEpubLineHeight(
  raw: string | null | undefined
): number | null {
  const value = parseFinite(raw)
  if (value === null) return null
  const clamped = Math.min(
    Math.max(value, EPUB_LINE_HEIGHT_MIN),
    EPUB_LINE_HEIGHT_MAX
  )
  return Math.round(clamped * 100) / 100
}

export function parseEpubMargin(raw: string | null | undefined): number | null {
  const value = parseFinite(raw)
  if (value === null) return null
  return Math.min(Math.max(Math.round(value), EPUB_MARGIN_MIN), EPUB_MARGIN_MAX)
}

export function parseEpubFlow(raw: string | null | undefined): EpubFlow | null {
  return raw === 'paginated' || raw === 'scrolled' ? raw : null
}

export function parseEpubColumns(raw: string | null | undefined): EpubColumns | null {
  return raw === 'auto' || raw === 'single' || raw === 'double' ? raw : null
}

export function parseClickPaging(raw: string | null | undefined): boolean | null {
  if (raw === 'true' || raw === '1') return true
  if (raw === 'false' || raw === '0') return false
  return null
}

function readGlobal(storage: ReaderPrefStorage | null | undefined, key: string): string | null {
  if (!storage) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

export function getReaderDefaults(
  storage: ReaderPrefStorage | null | undefined
): ReaderDefaults {
  return {
    mode: parseReadingMode(readGlobal(storage, READING_MODE_STORAGE_KEY)) ?? DEFAULT_READER_PREFS.mode,
    direction:
      parseReadingDirection(readGlobal(storage, READING_DIRECTION_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.direction,
    zoom: parseZoomPref(readGlobal(storage, ZOOM_STORAGE_KEY)) ?? DEFAULT_READER_PREFS.zoom,
    scrollStep:
      parseScrollStep(readGlobal(storage, SCROLL_STEP_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.scrollStep,
    clickPaging:
      parseClickPaging(readGlobal(storage, CLICK_PAGING_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.clickPaging,
    epubTheme:
      parseEpubTheme(readGlobal(storage, EPUB_THEME_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubTheme,
    epubFontSize:
      parseEpubFontSize(readGlobal(storage, EPUB_FONT_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubFontSize,
    epubLineHeight:
      parseEpubLineHeight(readGlobal(storage, EPUB_LINE_HEIGHT_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubLineHeight,
    epubMargin:
      parseEpubMargin(readGlobal(storage, EPUB_MARGIN_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubMargin,
    epubFlow:
      parseEpubFlow(readGlobal(storage, EPUB_FLOW_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubFlow,
    epubColumns:
      parseEpubColumns(readGlobal(storage, EPUB_COLUMNS_STORAGE_KEY)) ??
      DEFAULT_READER_PREFS.epubColumns
  }
}

export function writeReaderDefault<K extends keyof ReaderDefaults>(
  storage: ReaderPrefStorage,
  key: K,
  value: ReaderDefaults[K]
): void {
  storage.setItem(READER_DEFAULT_STORAGE_KEYS[key], String(value))
}

/** 将全局阅读默认重置为内置值（移除全局键）。 */
export function resetReaderDefaults(storage: ReaderPrefStorage): void {
  for (const key of Object.values(READER_DEFAULT_STORAGE_KEYS)) {
    storage.removeItem(key)
  }
}
