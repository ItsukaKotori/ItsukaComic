import { describe, expect, it } from 'vitest'
import { carryReaderPrefs } from '@shared/readerPrefs'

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
