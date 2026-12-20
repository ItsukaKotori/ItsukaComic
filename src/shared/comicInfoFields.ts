import type { ComicInfoForm } from './types'

export const COMIC_INFO_GROUPS = [
  { id: 'basic', label: '基本' },
  { id: 'publication', label: '出版' },
  { id: 'credits', label: '制作' },
  { id: 'series', label: '系列与篇章' },
  { id: 'content', label: '内容' }
] as const

export type ComicInfoFieldGroupId = (typeof COMIC_INFO_GROUPS)[number]['id']
export type ComicInfoFieldControl = 'text' | 'textarea' | 'list' | 'select' | 'readonly'

export interface ComicInfoFieldDef {
  key: string
  tag: string
  label: string
  group: ComicInfoFieldGroupId
  control: ComicInfoFieldControl
  options?: readonly string[]
  singleOnly?: boolean
  readOnly?: boolean
  /** 补丁/ComicInfoChange 字段名与表单 key 不同时的输出名（Genre → genres）。 */
  changeKey?: string
}

export const COMIC_INFO_STATUS_OPTIONS = [
  'Unknown',
  'Ongoing',
  'Completed',
  'Hiatus',
  'Cancelled'
] as const
export const COMIC_INFO_MANGA_OPTIONS = [
  'Unknown',
  'Yes',
  'No',
  'YesAndRightToLeft'
] as const
export const COMIC_INFO_BLACK_AND_WHITE_OPTIONS = ['Unknown', 'Yes', 'No'] as const
export const COMIC_INFO_DIGITAL_OPTIONS = ['Yes', 'No'] as const
export const COMIC_INFO_AGE_RATING_OPTIONS = [
  'Unknown',
  'Everyone',
  'Teen',
  'Mature 17+',
  'Adults Only 18+',
  'Rating Pending'
] as const

export const COMIC_INFO_FIELDS = [
  { key: 'title', tag: 'Title', label: '标题', group: 'basic', control: 'text', singleOnly: true },
  { key: 'series', tag: 'Series', label: '系列', group: 'basic', control: 'text' },
  { key: 'number', tag: 'Number', label: '编号', group: 'basic', control: 'text', singleOnly: true },
  { key: 'count', tag: 'Count', label: '总数', group: 'basic', control: 'text', singleOnly: true },
  { key: 'volume', tag: 'Volume', label: '卷号', group: 'basic', control: 'text', singleOnly: true },
  { key: 'summary', tag: 'Summary', label: '简介', group: 'basic', control: 'textarea', singleOnly: true },
  { key: 'genre', tag: 'Genre', label: '类型', group: 'basic', control: 'list', changeKey: 'genres' },
  { key: 'tags', tag: 'Tags', label: '标签', group: 'basic', control: 'list' },
  { key: 'language', tag: 'LanguageISO', label: '语言', group: 'basic', control: 'text' },
  { key: 'status', tag: 'Status', label: '状态', group: 'basic', control: 'select', options: COMIC_INFO_STATUS_OPTIONS },
  { key: 'format', tag: 'Format', label: '格式', group: 'basic', control: 'text' },
  { key: 'pageCount', tag: 'PageCount', label: '页数', group: 'basic', control: 'readonly', readOnly: true },
  { key: 'year', tag: 'Year', label: '年份', group: 'publication', control: 'text' },
  { key: 'month', tag: 'Month', label: '月份', group: 'publication', control: 'text' },
  { key: 'day', tag: 'Day', label: '日期', group: 'publication', control: 'text' },
  { key: 'publisher', tag: 'Publisher', label: '出版社', group: 'publication', control: 'text' },
  { key: 'imprint', tag: 'Imprint', label: '出版品牌', group: 'publication', control: 'text' },
  { key: 'web', tag: 'Web', label: '网站', group: 'publication', control: 'text' },
  { key: 'gtin', tag: 'GTIN', label: 'GTIN', group: 'publication', control: 'text' },
  { key: 'isbn', tag: 'ISBN', label: 'ISBN', group: 'publication', control: 'text' },
  { key: 'digital', tag: 'Digital', label: '数字版', group: 'publication', control: 'select', options: COMIC_INFO_DIGITAL_OPTIONS },
  { key: 'writer', tag: 'Writer', label: '作者', group: 'credits', control: 'text' },
  { key: 'penciller', tag: 'Penciller', label: '作画', group: 'credits', control: 'text' },
  { key: 'inker', tag: 'Inker', label: '勾线', group: 'credits', control: 'text' },
  { key: 'colorist', tag: 'Colorist', label: '上色', group: 'credits', control: 'text' },
  { key: 'letterer', tag: 'Letterer', label: '嵌字', group: 'credits', control: 'text' },
  { key: 'coverArtist', tag: 'CoverArtist', label: '封面画师', group: 'credits', control: 'text' },
  { key: 'editor', tag: 'Editor', label: '编辑', group: 'credits', control: 'text' },
  { key: 'translator', tag: 'Translator', label: '翻译', group: 'credits', control: 'text' },
  { key: 'alternateSeries', tag: 'AlternateSeries', label: '关联系列', group: 'series', control: 'text' },
  { key: 'alternateNumber', tag: 'AlternateNumber', label: '关联编号', group: 'series', control: 'text' },
  { key: 'alternateCount', tag: 'AlternateCount', label: '关联总数', group: 'series', control: 'text' },
  { key: 'storyArc', tag: 'StoryArc', label: '篇章', group: 'series', control: 'text' },
  { key: 'storyArcNumber', tag: 'StoryArcNumber', label: '篇章编号', group: 'series', control: 'text' },
  { key: 'seriesGroup', tag: 'SeriesGroup', label: '系列分组', group: 'series', control: 'text' },
  { key: 'ageRating', tag: 'AgeRating', label: '年龄分级', group: 'content', control: 'select', options: COMIC_INFO_AGE_RATING_OPTIONS },
  { key: 'manga', tag: 'Manga', label: '漫画方向', group: 'content', control: 'select', options: COMIC_INFO_MANGA_OPTIONS },
  { key: 'blackAndWhite', tag: 'BlackAndWhite', label: '黑白', group: 'content', control: 'select', options: COMIC_INFO_BLACK_AND_WHITE_OPTIONS },
  { key: 'characters', tag: 'Characters', label: '角色', group: 'content', control: 'text' },
  { key: 'teams', tag: 'Teams', label: '团队', group: 'content', control: 'text' },
  { key: 'locations', tag: 'Locations', label: '地点', group: 'content', control: 'text' },
  { key: 'mainCharacterOrTeam', tag: 'MainCharacterOrTeam', label: '主角/团队', group: 'content', control: 'text' },
  { key: 'notes', tag: 'Notes', label: '备注', group: 'content', control: 'textarea' },
  { key: 'scanInformation', tag: 'ScanInformation', label: '扫描信息', group: 'content', control: 'text' }
] as const satisfies readonly ComicInfoFieldDef[]

export type ComicInfoFieldKey = Exclude<
  (typeof COMIC_INFO_FIELDS)[number]['key'],
  'pageCount'
>
export type ComicInfoFormValues = Record<ComicInfoFieldKey, string>

export const COMIC_INFO_EDIT_FIELDS: readonly ComicInfoFieldDef[] = COMIC_INFO_FIELDS.filter(
  field => !('readOnly' in field && field.readOnly)
)
export const COMIC_INFO_READONLY_FIELDS: readonly ComicInfoFieldDef[] = COMIC_INFO_FIELDS.filter(
  field => 'readOnly' in field && field.readOnly
)

export const EMPTY_COMIC_INFO_FORM = Object.fromEntries(
  COMIC_INFO_EDIT_FIELDS.map(field => [field.key, ''])
) as ComicInfoFormValues

export const COMIC_INFO_FIELD_LABELS: Record<string, string> = Object.fromEntries(
  COMIC_INFO_FIELDS.flatMap((field): Array<[string, string]> => {
    const changeKey = 'changeKey' in field ? field.changeKey : undefined
    const pairs: Array<[string, string]> = [[field.key, field.label]]
    if (changeKey) pairs.push([changeKey, field.label])
    return pairs
  })
)

export function comicInfoFieldLabel(field: string): string {
  return COMIC_INFO_FIELD_LABELS[field] ?? field
}

export function comicInfoFieldValue(
  form: ComicInfoForm | null,
  field: ComicInfoFieldDef
): string | null {
  if (!form) return null
  const raw = (form as unknown as Record<string, unknown>)[field.key]
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  return raw
}

export function comicInfoFormValues(form: ComicInfoForm): ComicInfoFormValues {
  const record = form as unknown as Record<string, unknown>
  return Object.fromEntries(
    COMIC_INFO_EDIT_FIELDS.map(field => {
      const value = record[field.key]
      return [field.key, typeof value === 'string' ? value : '']
    })
  ) as ComicInfoFormValues
}
