import { describe, expect, it } from 'vitest'
import { renameableCount, volumeRenameErrorText } from '@shared/volumeRename'
import type { VolumeRenamePreview } from '@shared/types'

function preview(overrides: Partial<VolumeRenamePreview>): VolumeRenamePreview {
  return {
    folderPath: '/series/a',
    currentName: 'a',
    title: 'A',
    newName: 'A',
    status: 'rename',
    error: null,
    message: null,
    ...overrides
  }
}

describe('volumeRenameErrorText', () => {
  it('maps known errors and prefers the detailed message', () => {
    expect(volumeRenameErrorText(preview({ error: 'target-exists' }))).toBe(
      '目标目录已存在'
    )
    expect(
      volumeRenameErrorText(
        preview({ error: 'rename-failed', message: 'Permission denied' })
      )
    ).toBe('Permission denied')
    expect(volumeRenameErrorText(preview({ error: null }))).toBeNull()
  })
})

describe('renameableCount', () => {
  it('counts only rows that will be renamed', () => {
    expect(
      renameableCount([
        preview({ status: 'rename' }),
        preview({ status: 'unchanged', newName: 'a' }),
        preview({ status: 'error', error: 'empty-title' })
      ])
    ).toBe(1)
  })
})
