import type { VolumeRenameError, VolumeRenamePreview } from './types'

const ERROR_TEXT: Record<VolumeRenameError, string> = {
  'missing-comic-info': '缺少 ComicInfo.xml',
  'empty-title': 'ComicInfo.xml 的 <Title> 为空',
  'invalid-name': '目录名非法',
  'target-exists': '目标目录已存在',
  'duplicate-target': '与另一卷的新目录名相同',
  'rename-failed': '重命名失败',
  'database-failed': '数据库更新失败，目录已回滚',
  'rollback-failed': '数据库更新失败，且目录回滚失败'
}

export function volumeRenameErrorText(
  preview: Pick<VolumeRenamePreview, 'error' | 'message'>
): string | null {
  if (!preview.error) return null
  return preview.message?.trim() || ERROR_TEXT[preview.error]
}

export function renameableCount(previews: VolumeRenamePreview[]): number {
  return previews.filter(preview => preview.status === 'rename').length
}
