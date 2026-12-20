import { describe, expect, it } from 'vitest'
import type { ComicInfoForm, VolumeInfo } from '@shared/types'
import {
  comicInfoDisplayValuesFromForm,
  hasComicInfoDisplayValue,
  volumeInfoComicInfoValues
} from '@shared/comicInfoView'

describe('comicInfoDisplayValuesFromForm', () => {
  it('maps form fields to display values and splits list fields', () => {
    const form = {
      present: true,
      error: null,
      title: 'T',
      summary: 'line 1\nline 2',
      genre: '恋爱, 喜剧',
      tags: '校园',
      pageCount: '20',
      month: '3',
      blackAndWhite: 'Yes'
    } as unknown as ComicInfoForm
    const values = comicInfoDisplayValuesFromForm(form)
    expect(values.title).toBe('T')
    expect(values.summary).toBe('line 1\nline 2')
    expect(values.genre).toEqual(['恋爱', '喜剧'])
    expect(values.tags).toEqual(['校园'])
    expect(values.pageCount).toBe('20')
    expect(values.month).toBe('3')
    expect(values.blackAndWhite).toBe('Yes')
    expect(values.day).toBeUndefined()
    expect(hasComicInfoDisplayValue(values.genre)).toBe(true)
    expect(hasComicInfoDisplayValue([])).toBe(false)
    expect(comicInfoDisplayValuesFromForm(null)).toEqual({})
  })
})

describe('volumeInfoComicInfoValues', () => {
  it('maps volume info fields including page count fallback and extended fields', () => {
    const info = {
      comicTitle: '番外',
      series: '作品',
      number: '1.5',
      count: '4',
      volume: '1',
      summary: '简介',
      genres: ['恋爱'],
      tags: ['校园'],
      writer: '作者',
      penciller: null,
      publisher: '出版社',
      year: 2020,
      language: 'ja',
      status: 'Ongoing',
      format: 'Comic',
      comicInfoPageCount: '20',
      pageCount: 18,
      month: '1',
      day: '15',
      imprint: '印',
      web: 'https://example.test',
      gtin: 'g',
      isbn: 'i',
      digital: 'Yes',
      alternateSeries: '外传',
      alternateNumber: '2',
      alternateCount: '3',
      storyArc: '篇',
      storyArcNumber: '1',
      seriesGroup: '组',
      inker: '勾',
      colorist: '上',
      letterer: '嵌',
      coverArtist: '封',
      editor: '编',
      translator: '译',
      ageRating: 'Teen',
      manga: 'YesAndRightToLeft',
      blackAndWhite: 'Yes',
      characters: '角色',
      teams: '团队',
      locations: '地点',
      mainCharacterOrTeam: '主角',
      notes: '备注',
      scanInformation: '扫描'
    } as VolumeInfo
    const values = volumeInfoComicInfoValues(info)
    expect(values.title).toBe('番外')
    expect(values.genre).toEqual(['恋爱'])
    expect(values.pageCount).toBe('20')
    expect(values.year).toBe('2020')
    expect(values.month).toBe('1')
    expect(values.alternateSeries).toBe('外传')
    expect(values.blackAndWhite).toBe('Yes')
    expect(values.scanInformation).toBe('扫描')
    expect(values.penciller).toBeNull()
    expect(
      volumeInfoComicInfoValues({ ...info, comicInfoPageCount: null } as VolumeInfo).pageCount
    ).toBe('18')
  })
})
