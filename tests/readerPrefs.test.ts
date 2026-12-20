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
