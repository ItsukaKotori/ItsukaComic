import { describe, it, expect, vi, beforeEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { archivePageRef } from '@shared/pageRef'
import type { OpenComicResult } from '@shared/types'
import { makeTempRoot } from './helpers/fixtures'
import { ArchiveListError } from '../src/main/archivePackage'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    showOpenDialog: vi.fn()
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: mocks.showOpenDialog }
}))

import { registerArchiveIpc, toArchiveReaderDetail } from '../src/main/archiveIpc'

function call(channel: string, ...args: unknown[]): unknown {
  return mocks.handlers.get(channel)!({}, ...args)
}

const info = {
  id: 'session-1',
  archivePath: '/comics/a.cbz',
  displayName: 'a.cbz',
  pageCount: 3,
  size: 10,
  mtimeMs: 20,
  tempDir: '/tmp/session-1'
}

const entry = {
  path: '/comics/a.cbz',
  displayName: 'a.cbz',
  pageCount: 3,
  lastPageIndex: 1,
  lastOpenedAt: '2026-11-29T10:00:00.000Z',
  size: 10,
  mtimeMs: 20
}

function mocksFor() {
  const archives = {
    open: vi.fn().mockResolvedValue(info),
    close: vi.fn(),
    closeAll: vi.fn(),
    getInfo: vi.fn(() => info),
    setLastPageIndex: vi.fn(),
    hasPage: vi.fn(() => true),
    getPageFailure: vi.fn((_ref: string): string | null => null)
  }
  const recent = {
    recordOpen: vi.fn(() => entry),
    updateProgress: vi.fn(),
    list: vi.fn(() => []),
    remove: vi.fn(),
    clear: vi.fn(),
    flush: vi.fn()
  }
  return { archives, recent }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.showOpenDialog.mockReset()
})

describe('archive IPC', () => {
  it('opens a path and returns a temporary reader detail', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')

    const response = await call('archive:openPath', file)
    expect(response).toMatchObject({
      ok: true,
      detail: {
        kind: 'archive',
        reader: 'pages',
        temporary: true,
        sessionId: 'session-1',
        archivePath: '/comics/a.cbz',
        seriesTitle: '临时查看',
        volumeTitle: 'a.cbz',
        pageCount: 3,
        lastPageIndex: 1,
        imagePaths: [
          archivePageRef('session-1', 0),
          archivePageRef('session-1', 1),
          archivePageRef('session-1', 2)
        ],
        bookmarks: [],
        nextVolume: null
      }
    })
    const detail = (response as { ok: true; detail: OpenComicResult }).detail
    expect(detail.folderPath).toBe('/comics/a.cbz')
    expect(detail.seriesPath).toBe('')
    expect(detail.title).toBe('a')
    expect(detail.isFinished).toBe(false)
    expect(detail.progress).toBeCloseTo(1 / 3)
    expect(archives.open).toHaveBeenCalledWith(file)
    expect(recent.recordOpen).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/comics/a.cbz' })
    )
  })

  it('rejects unsupported and missing paths without opening', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    expect(await call('archive:openPath', '/comics/a.rar')).toEqual({
      ok: false,
      reason: 'unsupported'
    })
    expect(await call('archive:openPath', 'relative/a.cbz')).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(await call('archive:openPath', '/comics/missing.cbz')).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(archives.open).not.toHaveBeenCalled()
  })

  it('maps archive errors', async () => {
    const { archives, recent } = mocksFor()
    archives.open.mockRejectedValue(new ArchiveListError('encrypted'))
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')
    expect(await call('archive:openPath', file)).toEqual({
      ok: false,
      reason: 'encrypted'
    })
  })

  it('saves progress, closes, and manages the recent list', () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })

    call('archive:saveProgress', 'session-1', 2)
    expect(archives.setLastPageIndex).toHaveBeenCalledWith('session-1', 2)
    expect(recent.updateProgress).toHaveBeenCalledWith('/comics/a.cbz', 2)

    call('archive:close', 'session-1')
    expect(archives.close).toHaveBeenCalledWith('session-1')
    expect(recent.flush).toHaveBeenCalled()

    call('archive:recent:remove', '/comics/a.cbz')
    expect(recent.remove).toHaveBeenCalledWith('/comics/a.cbz')
    call('archive:recent:clear')
    expect(archives.closeAll).toHaveBeenCalled()
    expect(recent.clear).toHaveBeenCalled()
    expect(archives.closeAll.mock.invocationCallOrder[0]).toBeLessThan(
      recent.clear.mock.invocationCallOrder[0]
    )
  })

  it('returns typed page failures and rejects non-string refs', () => {
    const { archives, recent } = mocksFor()
    archives.getPageFailure.mockReturnValue('session-full')
    registerArchiveIpc({ archives: archives as never, recent: recent as never })

    expect(call('archive:pageFailure', 'archive:session-1#2')).toBe(
      'session-full'
    )
    expect(call('archive:pageFailure', 42)).toBeNull()
    expect(call('archive:pageFailure', null)).toBeNull()
    expect(archives.getPageFailure).toHaveBeenCalledWith('archive:session-1#2')
    expect(archives.getPageFailure).toHaveBeenCalledTimes(1)
  })

  it('uses the open dialog and maps cancel', async () => {
    const { archives, recent } = mocksFor()
    registerArchiveIpc({ archives: archives as never, recent: recent as never })
    mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    expect(await call('archive:openDialog')).toEqual({
      ok: false,
      reason: 'canceled'
    })

    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    writeFileSync(file, 'x')
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: [file]
    })
    expect(await call('archive:openDialog')).toMatchObject({ ok: true })
    expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: '打开压缩包',
        properties: ['openFile'],
        filters: [{ name: '漫画压缩包', extensions: ['cbz', 'zip'] }]
      })
    )
  })

  it('builds the detail with clamped resume page', () => {
    const detail = toArchiveReaderDetail(info, 99)
    expect(detail.lastPageIndex).toBe(2)
    expect(detail.progress).toBeCloseTo(2 / 3)
  })
})
