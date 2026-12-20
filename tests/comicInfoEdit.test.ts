import { describe, expect, it } from 'vitest'
import type { ComicInfoWriteReport } from '@shared/types'
import {
  buildBatchComicInfoPatch,
  buildComicInfoPatch,
  comicInfoValidationError,
  dayError,
  EMPTY_COMIC_INFO_FORM,
  formatChange,
  monthError,
  pickSingleWrite,
  splitList,
  writeErrorText,
  yearError,
  type ComicInfoFormValues
} from '@shared/comicInfoEdit'

const initial: ComicInfoFormValues = {
  ...EMPTY_COMIC_INFO_FORM,
  title: '第1话',
  series: '系列',
  number: '1',
  count: '3',
  volume: '',
  writer: '作者',
  penciller: '',
  publisher: '',
  year: '2017',
  summary: '简介',
  genre: '恋爱, 喜剧',
  tags: '校园',
  language: 'ja',
  status: 'Ongoing',
  format: 'Comic'
}

describe('buildComicInfoPatch', () => {
  it('sends null for unchanged fields', () => {
    const patch = buildComicInfoPatch(initial, initial)
    expect(Object.values(patch).every(value => value === null)).toBe(true)
  })

  it('sends changed text and empty string for cleared fields', () => {
    const patch = buildComicInfoPatch(initial, {
      ...initial,
      title: '第2话',
      publisher: '讲谈社',
      summary: ''
    })
    expect(patch.title).toBe('第2话')
    expect(patch.publisher).toBe('讲谈社')
    expect(patch.summary).toBe('')
    expect(patch.series).toBeNull()
  })

  it('splits list fields and deletes them when cleared', () => {
    const patch = buildComicInfoPatch(initial, {
      ...initial,
      genre: '恋爱；喜剧，日常',
      tags: ''
    })
    expect(patch.genres).toEqual(['恋爱', '喜剧', '日常'])
    expect(patch.tags).toEqual([])
  })
})

describe('buildBatchComicInfoPatch', () => {
  it('only sends non-empty inputs and never touches per-volume fields', () => {
    const patch = buildBatchComicInfoPatch({
      series: ' S ',
      writer: '',
      year: '2017',
      genre: '恋爱，喜剧',
      tags: '   '
    })
    expect(patch.series).toBe('S')
    expect(patch.writer).toBeNull()
    expect(patch.year).toBe('2017')
    expect(patch.genres).toEqual(['恋爱', '喜剧'])
    expect(patch.tags).toBeNull()
    expect(patch.title).toBeNull()
    expect(patch.number).toBeNull()
    expect(patch.count).toBeNull()
    expect(patch.volume).toBeNull()
    expect(patch.summary).toBeNull()
  })
})

describe('splitList', () => {
  it('splits on commas and semicolons, trimming and dropping empties', () => {
    expect(splitList(' a , b； c ，, ')).toEqual(['a', 'b', 'c'])
    expect(splitList('')).toEqual([])
  })
})

describe('yearError', () => {
  it('accepts empty and valid years with extra text', () => {
    expect(yearError('')).toBeNull()
    expect(yearError('2017')).toBeNull()
    expect(yearError('2017年')).toBeNull()
  })

  it('rejects missing or out-of-range years', () => {
    expect(yearError('17')).not.toBeNull()
    expect(yearError('3000')).not.toBeNull()
    expect(yearError('abc')).not.toBeNull()
  })
})

describe('writeErrorText', () => {
  it('maps known codes and falls back', () => {
    expect(writeErrorText('malformed-xml')).toContain('无法解析')
    expect(writeErrorText('unsupported-encoding')).toContain('UTF-8')
    expect(writeErrorText('not-image-volume')).toContain('图片卷')
    expect(writeErrorText('write-failed')).toContain('写入')
    expect(writeErrorText('something-else')).toBe('something-else')
  })
})

describe('pickSingleWrite', () => {
  const report = (overrides: Partial<ComicInfoWriteReport>): ComicInfoWriteReport => ({
    written: [],
    unchanged: [],
    failed: [],
    ...overrides
  })
  const row = {
    folderPath: '/lib/a',
    folderName: 'a',
    status: 'write' as const,
    created: false,
    changes: [],
    error: null,
    message: null
  }

  it('picks the single result from whichever group holds it', () => {
    expect(pickSingleWrite(report({ written: [row] }))?.status).toBe('write')
    expect(pickSingleWrite(report({ unchanged: [{ ...row, status: 'unchanged' }] }))?.status).toBe(
      'unchanged'
    )
    expect(pickSingleWrite(report({ failed: [{ ...row, status: 'error' }] }))?.status).toBe('error')
    expect(pickSingleWrite(report({}))).toBeNull()
  })
})

describe('formatChange', () => {
  it('renders labels and deletion', () => {
    expect(
      formatChange({ field: 'series', from: null, to: 'S' })
    ).toBe('系列：— → S')
    expect(
      formatChange({ field: 'tags', from: 'a', to: null })
    ).toBe('标签：a → （删除）')
    expect(formatChange({ field: 'unknown', from: 'x', to: 'y' })).toBe('unknown：x → y')
  })
})


describe('extended ComicInfo editing', () => {
  it('validates month and day', () => {
    expect(monthError('')).toBeNull()
    expect(monthError('1')).toBeNull()
    expect(monthError('12')).toBeNull()
    expect(monthError('0')).toBe('月份需在 1–12 之间')
    expect(monthError('13')).toBe('月份需在 1–12 之间')
    expect(monthError('1.5')).toBe('月份需在 1–12 之间')
    expect(dayError('31')).toBeNull()
    expect(dayError('32')).toBe('日期需在 1–31 之间')
    const values = { ...EMPTY_COMIC_INFO_FORM, month: '13' }
    expect(comicInfoValidationError(values)).toBe('月份需在 1–12 之间')
  })

  it('builds patches for all editable fields and keeps batch per-volume rules', () => {
    const initial = {
      ...EMPTY_COMIC_INFO_FORM,
      title: 'Old',
      number: '1',
      genre: '旧类型',
      month: '1'
    }
    const changed = {
      ...initial,
      title: 'New',
      number: '1.5',
      genre: '新类型, 喜剧',
      month: '2',
      alternateSeries: '外传',
      blackAndWhite: 'Yes',
      notes: '备注'
    }
    const patch = buildComicInfoPatch(initial, changed)
    expect(patch.title).toBe('New')
    expect(patch.number).toBe('1.5')
    expect(patch.genres).toEqual(['新类型', '喜剧'])
    expect(patch.month).toBe('2')
    expect(patch.alternateSeries).toBe('外传')
    expect(patch.blackAndWhite).toBe('Yes')
    expect(patch.notes).toBe('备注')
    expect(patch.scanInformation).toBeNull()
    expect('pageCount' in patch).toBe(false)

    const batch = buildBatchComicInfoPatch({
      month: '3',
      alternateSeries: '外传',
      notes: '  ',
      title: 'ignored',
      summary: 'ignored'
    })
    expect(batch.month).toBe('3')
    expect(batch.alternateSeries).toBe('外传')
    expect(batch.notes).toBeNull()
    expect(batch.title).toBeNull()
    expect(batch.summary).toBeNull()
    expect(batch.number).toBeNull()
    expect(batch.volume).toBeNull()
    expect(batch.scanInformation).toBeNull()
  })

  it('maps new errors and change labels', () => {
    expect(writeErrorText('invalid-month')).toBe('月份需在 1–12 之间')
    expect(writeErrorText('invalid-day')).toBe('日期需在 1–31 之间')
    expect(formatChange({ field: 'blackAndWhite', from: 'Yes', to: 'No' })).toBe(
      '黑白：Yes → No'
    )
    expect(formatChange({ field: 'genres', from: '旧', to: '新' })).toBe('类型：旧 → 新')
  })
})
