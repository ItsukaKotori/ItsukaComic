import type {
  ComicInfoChange,
  ComicInfoPatch,
  ComicInfoWriteError,
  ComicInfoWritePreview,
  ComicInfoWriteReport
} from './types'

/** 单卷编辑表单：文件里的原始文本值。 */
export interface ComicInfoFormValues {
  title: string
  series: string
  number: string
  count: string
  volume: string
  writer: string
  penciller: string
  publisher: string
  year: string
  summary: string
  genre: string
  tags: string
  language: string
  status: string
  format: string
}

export const EMPTY_COMIC_INFO_FORM: ComicInfoFormValues = {
  title: '',
  series: '',
  number: '',
  count: '',
  volume: '',
  writer: '',
  penciller: '',
  publisher: '',
  year: '',
  summary: '',
  genre: '',
  tags: '',
  language: '',
  status: '',
  format: ''
}

export const COMIC_INFO_FIELD_LABELS: Record<string, string> = {
  title: '标题',
  series: '系列',
  number: '编号',
  count: '总数',
  volume: '卷号',
  writer: '作者',
  penciller: '作画',
  publisher: '出版社',
  year: '年份',
  summary: '简介',
  genres: '类型',
  tags: '标签',
  language: '语言',
  status: '状态',
  format: '格式'
}

export const COMIC_INFO_STATUS_OPTIONS = [
  'Unknown',
  'Ongoing',
  'Completed',
  'Hiatus',
  'Cancelled'
] as const

const YEAR_MIN = 1900
const YEAR_MAX = 2100

/** 按逗号/分号（含全角）拆分列表文本。 */
export function splitList(text: string): string[] {
  return text
    .split(/[,;，；]/)
    .map(part => part.trim())
    .filter(part => part.length > 0)
}

/** 年份文本校验：空或含 1900–2100 的 4 位数字。 */
export function yearError(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const match = trimmed.match(/\d{4}/)
  if (!match) return '年份需包含 4 位数字'
  const year = Number(match[0])
  if (year < YEAR_MIN || year > YEAR_MAX) return `年份需在 ${YEAR_MIN}–${YEAR_MAX} 之间`
  return null
}

function textPatch(
  initial: string,
  current: string
): string | null {
  if (current === initial) return null
  return current.trim().length === 0 ? '' : current
}

function listPatch(initial: string, current: string): string[] | null {
  if (current === initial) return null
  return splitList(current)
}

/** 只把改动过的字段放进补丁；未改动为 null。 */
export function buildComicInfoPatch(
  initial: ComicInfoFormValues,
  current: ComicInfoFormValues
): ComicInfoPatch {
  return {
    title: textPatch(initial.title, current.title),
    series: textPatch(initial.series, current.series),
    number: textPatch(initial.number, current.number),
    count: textPatch(initial.count, current.count),
    volume: textPatch(initial.volume, current.volume),
    writer: textPatch(initial.writer, current.writer),
    penciller: textPatch(initial.penciller, current.penciller),
    publisher: textPatch(initial.publisher, current.publisher),
    year: textPatch(initial.year, current.year),
    summary: textPatch(initial.summary, current.summary),
    genres: listPatch(initial.genre, current.genre),
    tags: listPatch(initial.tags, current.tags),
    language: textPatch(initial.language, current.language),
    status: textPatch(initial.status, current.status),
    format: textPatch(initial.format, current.format)
  }
}

/** 批量写入：只发送非空输入，每卷字段（标题/编号/总数/卷号/简介）保持不变。 */
export function buildBatchComicInfoPatch(
  values: Partial<ComicInfoFormValues>
): ComicInfoPatch {
  const text = (value: string | undefined): string | null => {
    const trimmed = (value ?? '').trim()
    return trimmed.length === 0 ? null : trimmed
  }
  const list = (value: string | undefined): string[] | null => {
    const items = splitList(value ?? '')
    return items.length === 0 ? null : items
  }
  return {
    title: null,
    series: text(values.series),
    number: null,
    count: null,
    volume: null,
    writer: text(values.writer),
    penciller: text(values.penciller),
    publisher: text(values.publisher),
    year: text(values.year),
    summary: null,
    genres: list(values.genre),
    tags: list(values.tags),
    language: text(values.language),
    status: text(values.status),
    format: text(values.format)
  }
}

export function patchIsEmpty(patch: ComicInfoPatch): boolean {
  return Object.values(patch).every(value => value === null)
}

export function writeErrorText(code: ComicInfoWriteError | string): string {
  switch (code) {
    case 'invalid-value':
      return '字段值不合法'
    case 'invalid-year':
      return '年份需在 1900–2100 之间'
    case 'invalid-character':
      return '包含 XML 不允许的控制字符'
    case 'malformed-xml':
      return 'ComicInfo.xml 无法解析，未写入'
    case 'unsupported-encoding':
      return 'ComicInfo.xml 不是 UTF-8，未写入'
    case 'too-large':
      return 'ComicInfo.xml 过大，未写入'
    case 'volume-missing':
      return '卷目录不存在'
    case 'not-image-volume':
      return '只有图片卷可以写入 ComicInfo.xml'
    case 'write-failed':
      return '写入文件失败'
    default:
      return String(code)
  }
}

export function previewErrorText(preview: ComicInfoWritePreview): string | null {
  if (preview.error) return preview.message ?? writeErrorText(preview.error)
  return preview.message
}

/** 单卷写入返回的 report 里取出那一条结果。 */
export function pickSingleWrite(
  report: ComicInfoWriteReport
): ComicInfoWritePreview | null {
  return (
    report.written[0] ??
    report.unchanged[0] ??
    report.failed[0] ??
    null
  )
}

export function formatChange(change: ComicInfoChange): string {
  const label = COMIC_INFO_FIELD_LABELS[change.field] ?? change.field
  const from = change.from ?? '—'
  const to = change.to ?? '（删除）'
  return `${label}：${from} → ${to}`
}
