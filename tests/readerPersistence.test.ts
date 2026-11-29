import { describe, it, expect, vi } from 'vitest'
import { saveReaderProgress } from '@shared/readerPersistence'

function fakeApi() {
  return {
    saveProgress: vi.fn(async () => {}),
    saveArchiveProgress: vi.fn(async () => {})
  }
}

describe('saveReaderProgress', () => {
  it('uses archive progress for temporary details', async () => {
    const api = fakeApi()
    await saveReaderProgress(
      api,
      { folderPath: '/a.cbz', temporary: true, sessionId: 'session-1' },
      3,
      0.4,
      false
    )
    expect(api.saveArchiveProgress).toHaveBeenCalledWith('session-1', 3)
    expect(api.saveProgress).not.toHaveBeenCalled()
  })

  it('uses library progress for normal details', async () => {
    const api = fakeApi()
    await saveReaderProgress(
      api,
      { folderPath: '/comics/vol 1', temporary: false },
      3,
      0.4,
      true
    )
    expect(api.saveProgress).toHaveBeenCalledWith(
      '/comics/vol 1',
      3,
      0.4,
      true
    )
    expect(api.saveArchiveProgress).not.toHaveBeenCalled()
  })
})
