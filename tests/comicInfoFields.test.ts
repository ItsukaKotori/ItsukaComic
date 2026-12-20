import { describe, expect, it } from 'vitest'
import {
  COMIC_INFO_EDIT_FIELDS,
  COMIC_INFO_FIELDS,
  COMIC_INFO_GROUPS,
  COMIC_INFO_MANGA_OPTIONS,
  COMIC_INFO_AGE_RATING_OPTIONS,
  comicInfoFieldLabel,
  comicInfoFieldValue,
  comicInfoFormValues
} from '@shared/comicInfoFields'
import type { ComicInfoForm } from '@shared/types'

describe('comicInfoFields catalog', () => {
  it('defines 44 fields across five groups with a single read-only PageCount', () => {
    expect(COMIC_INFO_FIELDS).toHaveLength(44)
    expect(COMIC_INFO_EDIT_FIELDS).toHaveLength(43)
    expect(COMIC_INFO_GROUPS.map(group => group.id)).toEqual([
      'basic',
      'publication',
      'credits',
      'series',
      'content'
    ])
    expect(
      COMIC_INFO_FIELDS.filter(field => 'readOnly' in field && field.readOnly).map(
        f => f.key
      )
    ).toEqual(['pageCount'])
    expect(
      COMIC_INFO_FIELDS.filter(field => 'singleOnly' in field && field.singleOnly).map(
        f => f.key
      )
    ).toEqual(['title', 'number', 'count', 'volume', 'summary'])
    expect(COMIC_INFO_MANGA_OPTIONS).toContain('YesAndRightToLeft')
    expect(COMIC_INFO_AGE_RATING_OPTIONS).toContain('Adults Only 18+')
  })

  it('maps change keys and labels for both form and API field names', () => {
    expect(comicInfoFieldLabel('genre')).toBe('类型')
    expect(comicInfoFieldLabel('genres')).toBe('类型')
    expect(comicInfoFieldLabel('blackAndWhite')).toBe('黑白')
    expect(comicInfoFieldLabel('scanInformation')).toBe('扫描信息')
    expect(comicInfoFieldLabel('unknownField')).toBe('unknownField')
  })

  it('reads raw form values and exposes form values keyed for editing', () => {
    const form = {
      present: true,
      error: null,
      title: 'T',
      pageCount: '20',
      month: '03',
      tags: 'a, b'
    } as unknown as ComicInfoForm
    const values = comicInfoFormValues(form)
    expect(values.title).toBe('T')
    expect(values.month).toBe('03')
    expect('pageCount' in values).toBe(false)
    const month = COMIC_INFO_FIELDS.find(field => field.key === 'month')!
    const pageCount = COMIC_INFO_FIELDS.find(field => field.key === 'pageCount')!
    expect(comicInfoFieldValue(form, month)).toBe('03')
    expect(comicInfoFieldValue(form, pageCount)).toBe('20')
    expect(comicInfoFieldValue(null, month)).toBeNull()
  })
})
