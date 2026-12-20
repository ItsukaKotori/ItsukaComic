import type { ComicInfoForm, VolumeInfo } from './types'
import { COMIC_INFO_FIELDS, comicInfoFieldValue } from './comicInfoFields'
import { splitList } from './comicInfoEdit'

export type ComicInfoDisplayValue = string | string[] | null | undefined
export type ComicInfoDisplayValues = Partial<Record<string, ComicInfoDisplayValue>>

export function hasComicInfoDisplayValue(value: ComicInfoDisplayValue): boolean {
  if (Array.isArray(value)) return value.length > 0
  return typeof value === 'string' && value.trim().length > 0
}

export function comicInfoDisplayValuesFromForm(
  form: ComicInfoForm | null
): ComicInfoDisplayValues {
  if (!form) return {}
  const values: ComicInfoDisplayValues = {}
  for (const field of COMIC_INFO_FIELDS) {
    const raw = comicInfoFieldValue(form, field)
    if (!raw) continue
    values[field.key] = field.control === 'list' ? splitList(raw) : raw
  }
  return values
}

export function volumeInfoComicInfoValues(info: VolumeInfo): ComicInfoDisplayValues {
  return {
    title: info.comicTitle,
    series: info.series,
    number: info.number,
    count: info.count,
    volume: info.volume,
    summary: info.summary,
    genre: info.genres,
    tags: info.tags,
    language: info.language,
    status: info.status,
    format: info.format,
    pageCount: info.comicInfoPageCount ?? String(info.pageCount),
    year: info.year !== null ? String(info.year) : null,
    month: info.month,
    day: info.day,
    publisher: info.publisher,
    imprint: info.imprint,
    web: info.web,
    gtin: info.gtin,
    isbn: info.isbn,
    digital: info.digital,
    writer: info.writer.trim() || null,
    penciller: info.penciller,
    inker: info.inker,
    colorist: info.colorist,
    letterer: info.letterer,
    coverArtist: info.coverArtist,
    editor: info.editor,
    translator: info.translator,
    alternateSeries: info.alternateSeries,
    alternateNumber: info.alternateNumber,
    alternateCount: info.alternateCount,
    storyArc: info.storyArc,
    storyArcNumber: info.storyArcNumber,
    seriesGroup: info.seriesGroup,
    ageRating: info.ageRating,
    manga: info.manga,
    blackAndWhite: info.blackAndWhite,
    characters: info.characters,
    teams: info.teams,
    locations: info.locations,
    mainCharacterOrTeam: info.mainCharacterOrTeam,
    notes: info.notes,
    scanInformation: info.scanInformation
  }
}
