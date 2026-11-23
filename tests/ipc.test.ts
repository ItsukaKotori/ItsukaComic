import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { LibrarySnapshot } from '@shared/types'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const send = vi.fn()
  return { handlers, send }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: mocks.send } }]
  }
}))

import { registerIpc } from '../src/main/ipc'
import type { LibraryStore } from '../src/main/libraryStore'
import type { WatcherService } from '../src/main/watcherService'

function makeCtx(snapshot: LibrarySnapshot) {
  const store = {
    getSnapshot: vi.fn(() => snapshot),
    removeWatchedFolder: vi.fn(),
    addWatchedFolder: vi.fn(),
    applyScan: vi.fn(),
    saveProgress: vi.fn()
  }
  const watcher = { watch: vi.fn() }
  return {
    ctx: {
      store: store as unknown as LibraryStore,
      watcher: watcher as unknown as WatcherService,
      refreshAll: vi.fn()
    },
    store,
    watcher
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.send.mockClear()
})

describe('registerIpc', () => {
  it('移除监控文件夹后推送 library:changed', () => {
    const snapshot: LibrarySnapshot = { watchedFolders: [], comics: [] }
    const { ctx, store, watcher } = makeCtx(snapshot)
    registerIpc(ctx)

    const handler = mocks.handlers.get('library:removeWatchedFolder')!
    handler({}, '/comics')

    expect(store.removeWatchedFolder).toHaveBeenCalledWith('/comics')
    expect(watcher.watch).toHaveBeenCalledWith([])
    expect(mocks.send).toHaveBeenCalledWith('library:changed', snapshot)
  })
})
