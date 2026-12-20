import {
  COMIC_INFO_FIELDS,
  COMIC_INFO_GROUPS,
  type ComicInfoFieldDef
} from './comicInfoFields'
import type { ComicInfoImportPreview } from './types'
import {
  hasComicInfoDisplayValue,
  type ComicInfoDisplayValues
} from './comicInfoView'

export type RenderedDiffStatus = 'added' | 'removed' | 'modified' | 'unchanged'

export interface RenderedDiffRow {
  field: ComicInfoFieldDef
  status: RenderedDiffStatus
}

export interface RenderedDiffGroup {
  id: string
  label: string
  rows: RenderedDiffRow[]
}

function fieldChangeKey(field: ComicInfoFieldDef): string {
  return 'changeKey' in field && field.changeKey ? field.changeKey : field.key
}

export function renderedDiffStatus(
  preview: ComicInfoImportPreview,
  field: ComicInfoFieldDef
): RenderedDiffStatus {
  const key = fieldChangeKey(field)
  const change = preview.changes.find(
    entry => entry.field === key || entry.field === field.key
  )
  if (!change) return 'unchanged'
  if (change.from === null && change.to !== null) return 'added'
  if (change.from !== null && change.to === null) return 'removed'
  if (change.from !== null && change.to !== null) return 'modified'
  return 'unchanged'
}

export function renderedDiffGroups(
  oldValues: ComicInfoDisplayValues,
  newValues: ComicInfoDisplayValues,
  preview: ComicInfoImportPreview
): RenderedDiffGroup[] {
  return COMIC_INFO_GROUPS.map(group => {
    const rows: RenderedDiffRow[] = []
    for (const field of COMIC_INFO_FIELDS) {
      if (field.group !== group.id) continue
      let status = renderedDiffStatus(preview, field)
      const oldHas = hasComicInfoDisplayValue(oldValues[field.key])
      const newHas = hasComicInfoDisplayValue(newValues[field.key])
      if (status === 'unchanged' && oldHas !== newHas) {
        status = newHas ? 'added' : 'removed'
      }
      if (status !== 'unchanged' || oldHas || newHas) {
        rows.push({ field, status })
      }
    }
    return { id: group.id, label: group.label, rows }
  }).filter(group => group.rows.length > 0)
}
