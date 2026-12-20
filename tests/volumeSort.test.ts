import { describe, expect, it } from 'vitest'
import { compareVolumeSort, type VolumeSortFields } from '@shared/volumeSort'

function item(
  title: string,
  overrides: Partial<VolumeSortFields> = {}
): VolumeSortFields {
  return { title, folderPath: `/lib/${title}`, number: null, volume: null, ...overrides }
}

describe('compareVolumeSort', () => {
  it('orders numeric numbers by value, then special, then missing; ties natural', () => {
    const items = [
      item('missing-b'),
      item('extra', { number: 'Extra' }),
      item('ten', { number: '10' }),
      item('two', { number: '2.5' }),
      item('one-and-half', { number: '1.5' }),
      item('one', { number: '1' }),
      item('one-padded', { number: '01' }),
      item('missing-a'),
      item('special-zh', { number: '番外' }),
      item('two-vol', { volume: '2' })
    ]
    const sorted = [...items].sort(compareVolumeSort).map(entry => entry.title)
    expect(sorted).toEqual([
      'one',
      'one-padded',
      'one-and-half',
      'two-vol',
      'two',
      'ten',
      'extra',
      'special-zh',
      'missing-a',
      'missing-b'
    ])
  })

  it('falls back to title natural order then folder path', () => {
    const a = {
      title: 'Vol 2',
      folderPath: '/lib/A',
      number: '1',
      volume: null
    }
    const b = {
      title: 'Vol 10',
      folderPath: '/lib/B',
      number: '1',
      volume: null
    }
    expect(compareVolumeSort(a, b)).toBeLessThan(0)
    expect(
      compareVolumeSort({ ...a, folderPath: '/lib/A' }, { ...a, folderPath: '/lib/B' })
    ).toBeLessThan(0)
  })
})
