import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, unknown>()
  const registered: string[] = []
  const invokes: string[] = []
  const listens: string[] = []
  const sends: string[] = []
  let api: Record<string, (...args: unknown[]) => unknown> | undefined
  return {
    handlers,
    registered,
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
      mocks.registered.push(channel)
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
import type { UpdateStatus } from '@shared/update'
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

function registerMainHandlers(): {
  handled: Set<string>
  updateListener: ((status: UpdateStatus) => void) | undefined
} {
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
  let updateListener: ((status: UpdateStatus) => void) | undefined
  registerUpdateIpc({
    onChange: (listener: (status: UpdateStatus) => void) => {
      updateListener = listener
      return () => {}
    }
  } as unknown as Parameters<typeof registerUpdateIpc>[0])
  return { handled: new Set(mocks.handlers.keys()), updateListener }
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.registered.length = 0
  mocks.invokes.length = 0
  mocks.listens.length = 0
  mocks.sends.length = 0
})

describe('preload and main IPC channels', () => {
  it('every preload invoke channel has exactly one main handler and vice versa', () => {
    const { invoke } = preloadChannels()
    const { handled } = registerMainHandlers()

    // 同一通道重复注册会在 Map 里被覆盖,集合比较看不出来:先断言注册次数等于通道数
    expect(new Set(mocks.registered).size).toBe(mocks.registered.length)
    expect([...invoke].sort()).toEqual([...handled].sort())
  })

  it('only reports file drags to the overlay listener', () => {
    const listeners = new Map<string, (event: unknown) => void>()
    vi.stubGlobal('window', {
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        listeners.set(name, handler)
      },
      removeEventListener: vi.fn()
    })
    const api = mocks.api()!
    const states: boolean[] = []
    const off = (api.onFileDragActive as (listener: (active: boolean) => void) => () => void)(
      active => states.push(active)
    )

    const internal = { dataTransfer: { types: ['text/plain'] } }
    const files = { dataTransfer: { types: ['Files'] }, preventDefault: vi.fn() }
    listeners.get('dragenter')?.(internal)
    listeners.get('dragover')?.(internal)
    listeners.get('dragenter')?.(files)
    listeners.get('dragover')?.(files)
    listeners.get('dragend')?.({})

    expect(states).toEqual([true, true, false])
    expect(files.preventDefault).toHaveBeenCalledTimes(1)
    off()
    vi.unstubAllGlobals()
  })

  it('the preload listens to every channel the main process sends', () => {
    const { listen } = preloadChannels()
    const { updateListener } = registerMainHandlers()

    broadcastLibraryChanged(snapshot)
    if (!updateListener) {
      throw new Error('registerUpdateIpc did not register an onChange listener')
    }
    updateListener({ phase: 'idle', currentVersion: '0.0.0', autoCheck: true })

    expect(mocks.sends).toContain('library:changed')
    expect(mocks.sends).toContain('update:changed')
    for (const channel of mocks.sends) {
      expect(listen.has(channel)).toBe(true)
    }
    expect(listen.has('archive:command')).toBe(true)
  })
})
