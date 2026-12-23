import { describe, expect, it } from 'vitest'
import {
  carryReaderPrefs,
  parseScrollStep,
  resolveScrollStep,
  SCROLL_STEP_STORAGE_KEY
} from '@shared/readerPrefs'

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key)
  }
}

describe('carryReaderPrefs', () => {
  it('copies current volume settings and clears stale target settings', () => {
    const store = storage({
      'itsuka.reader.%2Fa.mode': 'page',
      'itsuka.reader.%2Fa.direction': 'ltr',
      'itsuka.reader.%2Fb.zoom': '2'
    })
    carryReaderPrefs(store, '/a', '/b', ['mode', 'direction', 'zoom'])
    expect(store.data.get('itsuka.reader.%2Fb.mode')).toBe('page')
    expect(store.data.get('itsuka.reader.%2Fb.direction')).toBe('ltr')
    expect(store.data.has('itsuka.reader.%2Fb.zoom')).toBe(false)
  })
})


describe('scroll step preferences', () => {
  it('parseScrollStep 解析整数百分比并夹到合法范围，无效值返回 null', () => {
    expect(parseScrollStep('90')).toBe(90)
    expect(parseScrollStep('42.6')).toBe(43)
    expect(parseScrollStep('1')).toBe(5)
    expect(parseScrollStep('999')).toBe(100)
    expect(parseScrollStep(null)).toBeNull()
    expect(parseScrollStep('')).toBeNull()
    expect(parseScrollStep('abc')).toBeNull()
  })

  it('resolveScrollStep 优先卷覆盖，其次全局默认，最后回退 90%', () => {
    expect(SCROLL_STEP_STORAGE_KEY).toBe('itsuka.scroll-step')
    expect(resolveScrollStep('60', '75')).toBe(60)
    expect(resolveScrollStep(null, '75')).toBe(75)
    expect(resolveScrollStep('bad', 'bad')).toBe(90)
  })

  it('carryReaderPrefs 会沿用当前卷的步长，或在当前卷未覆盖时清除目标覆盖', () => {
    const store = storage({
      'itsuka.reader.%2Fa.scroll-step': '55',
      'itsuka.reader.%2Fb.scroll-step': '80',
      'itsuka.reader.%2Fc.scroll-step': '70'
    })
    carryReaderPrefs(store, '/a', '/b', ['scroll-step'])
    expect(store.data.get('itsuka.reader.%2Fb.scroll-step')).toBe('55')
    carryReaderPrefs(store, '/a', '/c', [])
    expect(store.data.get('itsuka.reader.%2Fc.scroll-step')).toBe('70')
    store.removeItem('itsuka.reader.%2Fa.scroll-step')
    carryReaderPrefs(store, '/a', '/c', ['scroll-step'])
    expect(store.data.has('itsuka.reader.%2Fc.scroll-step')).toBe(false)
  })
})

import {
  clearVolumeReaderPrefs,
  DEFAULT_READER_PREFS,
  getReaderDefaults,
  parseClickPaging,
  parseEpubColumns,
  parseEpubFlow,
  parseEpubFontSize,
  parseEpubLineHeight,
  parseEpubMargin,
  parseEpubTheme,
  parseReadingDirection,
  parseReadingMode,
  parseZoomPref,
  READER_DEFAULT_STORAGE_KEYS,
  READER_VOLUME_PREF_KEYS,
  writeReaderDefault
} from '@shared/readerPrefs'

describe('reader preference parsers', () => {
  it('parses reading mode, direction and zoom with safe fallbacks', () => {
    expect(parseReadingMode('scroll')).toBe('scroll')
    expect(parseReadingMode('page')).toBe('page')
    expect(parseReadingMode('double')).toBe('double')
    expect(parseReadingMode('bad')).toBeNull()
    expect(parseReadingDirection('rtl')).toBe('rtl')
    expect(parseReadingDirection('ltr')).toBe('ltr')
    expect(parseReadingDirection('bad')).toBeNull()
    expect(parseZoomPref('1.5')).toBe(1.5)
    expect(parseZoomPref('99')).toBe(4)
    expect(parseZoomPref('0.1')).toBe(0.5)
    expect(parseZoomPref('abc')).toBeNull()
  })

  it('parses EPUB text settings and clamps ranges', () => {
    expect(parseEpubTheme('night')).toBe('night')
    expect(parseEpubTheme('bad')).toBeNull()
    expect(parseEpubFontSize('130')).toBe(130)
    expect(parseEpubFontSize('20')).toBe(80)
    expect(parseEpubFontSize('900')).toBe(160)
    expect(parseEpubFontSize('abc')).toBeNull()
    expect(parseEpubLineHeight('1.8')).toBe(1.8)
    expect(parseEpubLineHeight('0.2')).toBe(1.2)
    expect(parseEpubLineHeight('9')).toBe(2.4)
    expect(parseEpubMargin('32')).toBe(32)
    expect(parseEpubMargin('-4')).toBe(0)
    expect(parseEpubMargin('400')).toBe(80)
    expect(parseEpubFlow('scrolled')).toBe('scrolled')
    expect(parseEpubFlow('paginated')).toBe('paginated')
    expect(parseEpubColumns('double')).toBe('double')
    expect(parseEpubColumns('bad')).toBeNull()
    expect(parseClickPaging('true')).toBe(true)
    expect(parseClickPaging('false')).toBe(false)
    expect(parseClickPaging('1')).toBe(true)
    expect(parseClickPaging('0')).toBe(false)
    expect(parseClickPaging('bad')).toBeNull()
  })
})

describe('reader defaults storage', () => {
  it('reads defaults from global keys and falls back to constants', () => {
    expect(getReaderDefaults(storage())).toEqual(DEFAULT_READER_PREFS)
    const store = storage({
      'itsuka.reading-mode': 'double',
      'itsuka.reading-direction': 'ltr',
      'itsuka.reader-zoom': '1.25',
      'itsuka.scroll-step': '55',
      'itsuka.reader-click-paging': 'false',
      'itsuka.epub-theme': 'sepia',
      'itsuka.epub-font': '130',
      'itsuka.epub-line-height': '1.9',
      'itsuka.epub-margin': '36',
      'itsuka.epub-flow': 'scrolled',
      'itsuka.epub-columns': 'double'
    })
    expect(getReaderDefaults(store)).toEqual({
      mode: 'double',
      direction: 'ltr',
      zoom: 1.25,
      scrollStep: 55,
      clickPaging: false,
      epubTheme: 'sepia',
      epubFontSize: 130,
      epubLineHeight: 1.9,
      epubMargin: 36,
      epubFlow: 'scrolled',
      epubColumns: 'double'
    })
  })

  it('writes defaults back to their global keys', () => {
    const store = storage()
    writeReaderDefault(store, 'mode', 'page')
    writeReaderDefault(store, 'direction', 'ltr')
    writeReaderDefault(store, 'zoom', 1.5)
    writeReaderDefault(store, 'scrollStep', 65)
    writeReaderDefault(store, 'clickPaging', false)
    writeReaderDefault(store, 'epubTheme', 'night')
    writeReaderDefault(store, 'epubFontSize', 120)
    writeReaderDefault(store, 'epubLineHeight', 1.8)
    writeReaderDefault(store, 'epubMargin', 40)
    writeReaderDefault(store, 'epubFlow', 'scrolled')
    writeReaderDefault(store, 'epubColumns', 'single')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.mode)).toBe('page')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.direction)).toBe('ltr')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.zoom)).toBe('1.5')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.scrollStep)).toBe('65')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.clickPaging)).toBe('false')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubTheme)).toBe('night')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubFontSize)).toBe('120')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubLineHeight)).toBe('1.8')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubMargin)).toBe('40')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubFlow)).toBe('scrolled')
    expect(store.data.get(READER_DEFAULT_STORAGE_KEYS.epubColumns)).toBe('single')
    expect(getReaderDefaults(store).epubColumns).toBe('single')
  })

  it('clears only per-volume reader keys and keeps defaults and other volumes', () => {
    const store = storage({
      'itsuka.reading-mode': 'page',
      'itsuka.reader.%2Fa.mode': 'double',
      'itsuka.reader.%2Fa.zoom': '2',
      'itsuka.reader.%2Fa.theme': 'night',
      'itsuka.reader.%2Fa.custom': 'keep',
      'itsuka.reader.%2Fb.mode': 'scroll'
    })
    clearVolumeReaderPrefs(store, '/a', READER_VOLUME_PREF_KEYS)
    expect(store.data.has('itsuka.reader.%2Fa.mode')).toBe(false)
    expect(store.data.has('itsuka.reader.%2Fa.zoom')).toBe(false)
    expect(store.data.has('itsuka.reader.%2Fa.theme')).toBe(false)
    expect(store.data.get('itsuka.reader.%2Fa.custom')).toBe('keep')
    expect(store.data.get('itsuka.reading-mode')).toBe('page')
    expect(store.data.get('itsuka.reader.%2Fb.mode')).toBe('scroll')
  })
})
