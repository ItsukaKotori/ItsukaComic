import type {
  ComicInfoChange,
  ComicInfoPatch,
  ComicInfoWriteError,
  ComicInfoWritePreview,
  ComicInfoWriteReport
} from './types'
import {
  COMIC_INFO_EDIT_FIELDS,
  COMIC_INFO_FIELD_LABELS,
  COMIC_INFO_FIELDS,
  COMIC_INFO_STATUS_OPTIONS,
  EMPTY_COMIC_INFO_FORM,
  comicInfoFieldLabel,
  comicInfoFormValues,
  type ComicInfoFormValues
} from './comicInfoFields'

export {
  COMIC_INFO_FIELD_LABELS,
  COMIC_INFO_STATUS_OPTIONS,
  EMPTY_COMIC_INFO_FORM,
  type ComicInfoFormValues
}
export { comicInfoFieldLabel, comicInfoFormValues }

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

export function monthError(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  if (!/^\d+$/.test(trimmed)) return '月份需在 1–12 之间'
  const month = Number(trimmed)
  if (month < 1 || month > 12) return '月份需在 1–12 之间'
  return null
}

export function dayError(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  if (!/^\d+$/.test(trimmed)) return '日期需在 1–31 之间'
  const day = Number(trimmed)
  if (day < 1 || day > 31) return '日期需在 1–31 之间'
  return null
}

export function comicInfoValidationError(values: ComicInfoFormValues): string | null {
  return yearError(values.year) ?? monthError(values.month) ?? dayError(values.day)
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
  const patch: Record<string, string | string[] | null> = {}
  for (const field of COMIC_INFO_EDIT_FIELDS) {
    const key = field.key as keyof ComicInfoFormValues
    const output = field.changeKey ?? field.key
    patch[output] =
      field.control === 'list'
        ? listPatch(initial[key] ?? '', current[key] ?? '')
        : textPatch(initial[key] ?? '', current[key] ?? '')
  }
  return patch as unknown as ComicInfoPatch
}

/** 批量写入：只发送非空输入，每卷字段（标题/编号/总数/卷号/简介）保持不变。 */
export function buildBatchComicInfoPatch(
  values: Partial<ComicInfoFormValues>
): ComicInfoPatch {
  const patch: Record<string, string | string[] | null> = {}
  for (const field of COMIC_INFO_FIELDS) {
    if ('readOnly' in field && field.readOnly) continue
    const key = field.key as keyof ComicInfoFormValues
    const output = 'changeKey' in field && field.changeKey ? field.changeKey : field.key
    if ('singleOnly' in field && field.singleOnly) {
      patch[output] = null
      continue
    }
    if (field.control === 'list') {
      const items = splitList(values[key] ?? '')
      patch[output] = items.length === 0 ? null : items
    } else {
      const trimmed = (values[key] ?? '').trim()
      patch[output] = trimmed.length === 0 ? null : trimmed
    }
  }
  return patch as unknown as ComicInfoPatch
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
    case 'invalid-month':
      return '月份需在 1–12 之间'
    case 'invalid-day':
      return '日期需在 1–31 之间'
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
