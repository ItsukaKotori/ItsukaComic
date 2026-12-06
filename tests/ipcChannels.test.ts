import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, unknown>()
  const invokes: string[] = []
  const listens: string[] = []
  const sends: string[] = []
  let api: Record<string, (...args: unknown[]) => unknown> | undefined
  return {
    handlers,
    invokes,
    listens,
    sends,
    api: () => api,
    expose: (value: Record<string, (...args: unknown[]) => unknown>) => {
      api = value
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (
      _name: string,
      value: Record<string, (...args: unknown[]) => unknown>
    ) => {
      mocks.expose(value)
    }
  },
  ipcRenderer: {
    invoke: (channel: string) => {
      mocks.invokes.push(channel)
      return Promise.resolve(undefined)
    },
    on: (channel: string) => {
      mocks.listens.push(channel)
    },
    removeListener: vi.fn()
  },
  ipcMain: {
    handle: (channel: string, handler: unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  dialog: { showOpenDialog: vi.fn() },
  webUtils: { getPathForFile: () => '/tmp/file' },
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string) => {
            mocks.sends.push(channel)
          }
        }
      }
    ]
  }
}))

import '../src/preload/index'
import { broadcastLibraryChanged, registerIpc } from '../src/main/ipc'
import { registerArchiveIpc } from '../src/main/archiveIpc'
import { registerUpdateIpc } from '../src/main/updateIpc'
import type { LibrarySnapshot } from '@shared/types'

const snapshot: LibrarySnapshot = { watchedFolders: [], comics: [], series: [] }

function preloadChannels(): { invoke: Set<string>; listen: Set<string> } {
  const api = mocks.api()!
  const invoke = new Set<string>()
  const listen = new Set<string>()
  for (const [key, fn] of Object.entries(api)) {
    if (key.startsWith('on')) {
      mocks.listens.length = 0
      fn(() => {})
      for (const channel of mocks.listens) listen.add(channel)
      continue
    }
    mocks.invokes.length = 0
    try {
      fn('/tmp/volume', 0)
    } catch {
      // preload 只做转发,参数不合法也不能影响通道收集
    }
    for (const channel of mocks.invokes) invoke.add(channel)
  }
  return { invoke, listen }
}

function registerMainHandlers(): Set<string> {
  registerIpc({
    store: { getSnapshot: () => snapshot },
    watcher: { watch: vi.fn() },
    refreshAll: vi.fn(),
    archives: { hasPage: () => false }
  } as unknown as Parameters<typeof registerIpc>[0])
  registerArchiveIpc({
    archives: {},
    recent: { list: () => [], remove: () => {}, clear: () => {} }
  } as unknown as Parameters<typeof registerArchiveIpc>[0])
  registerUpdateIpc({
    onChange: () => () => {}
  } as unknown as Parameters<typeof registerUpdateIpc>[0])
  return new Set(mocks.handlers.keys())
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.invokes.length = 0
  mocks.listens.length = 0
  mocks.sends.length = 0
})

describe('preload and main IPC channels', () => {
  it('every preload invoke channel has exactly one main handler and vice versa', () => {
    const { invoke } = preloadChannels()
    const handled = registerMainHandlers()

    expect([...invoke].sort()).toEqual([...handled].sort())
  })

  it('the preload listens to every channel the main process sends', () => {
    const { listen } = preloadChannels()
    registerMainHandlers()

    broadcastLibraryChanged(snapshot)

    expect(mocks.sends).toContain('library:changed')
    for (const channel of mocks.sends) {
      expect(listen.has(channel)).toBe(true)
    }
    expect(listen.has('archive:command')).toBe(true)
  })
})
