import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@shared/update'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const windows: Array<{
    webContents: { send: (channel: string, payload: unknown) => void }
  }> = []
  return { handlers, windows }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  BrowserWindow: {
    getAllWindows: () => mocks.windows
  }
}))

import { registerUpdateIpc } from '../src/main/updateIpc'
import type { UpdateService } from '../src/main/updateService'

const IDLE_STATUS: UpdateStatus = {
  phase: 'idle',
  currentVersion: '0.3.0',
  autoCheck: true
}

function call(channel: string, ...args: unknown[]): unknown {
  return mocks.handlers.get(channel)!({}, ...args)
}

function installWindows(count = 2): Array<ReturnType<typeof vi.fn>> {
  mocks.windows.length = 0
  const sends = Array.from({ length: count }, () => vi.fn())
  for (const send of sends) mocks.windows.push({ webContents: { send } })
  return sends
}

function makeService() {
  let status: UpdateStatus = IDLE_STATUS
  let listener: ((next: UpdateStatus) => void) | undefined
  const service = {
    getStatus: vi.fn(() => status),
    check: vi.fn(async () => {
      status = { ...status, phase: 'checking' }
      return status
    }),
    download: vi.fn(async () => {
      status = {
        ...status,
        phase: 'downloading',
        download: { fileName: 'ItsukaComic.zip', received: 10, total: 100 }
      }
      return status
    }),
    setAutoCheck: vi.fn(async (enabled: boolean) => {
      status = { ...status, autoCheck: enabled }
      return status
    }),
    cancel: vi.fn(),
    openRelease: vi.fn(async () => {}),
    showDownload: vi.fn(),
    onChange: vi.fn((next: (value: UpdateStatus) => void) => {
      listener = next
      return () => {}
    }),
    dispose: vi.fn()
  }
  return {
    service,
    status: () => status,
    emit: (next: UpdateStatus) => listener?.(next)
  }
}

function stubService(service: object): UpdateService {
  return service as unknown as UpdateService
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.windows.length = 0
})

describe('update IPC', () => {
  it('returns status and runs a manual check', async () => {
    const { service } = makeService()
    registerUpdateIpc(stubService(service))

    expect(await call('update:status')).toEqual(IDLE_STATUS)
    expect(service.getStatus).toHaveBeenCalledTimes(1)

    expect(await call('update:check')).toEqual({
      ...IDLE_STATUS,
      phase: 'checking'
    })
    expect(service.check).toHaveBeenCalledTimes(1)
    expect(service.check).toHaveBeenCalledWith()
  })

  it('awaits downloads and broadcasts progress through update:changed', async () => {
    const { service, emit } = makeService()
    const [sendA, sendB] = installWindows()
    registerUpdateIpc(stubService(service))

    const result = await call('update:download')
    expect(result).toEqual({
      ...IDLE_STATUS,
      phase: 'downloading',
      download: { fileName: 'ItsukaComic.zip', received: 10, total: 100 }
    })
    expect(service.download).toHaveBeenCalledTimes(1)

    const progress: UpdateStatus = {
      ...IDLE_STATUS,
      phase: 'downloading',
      download: { fileName: 'ItsukaComic.zip', received: 55, total: 100 }
    }
    emit(progress)

    expect(sendA).toHaveBeenLastCalledWith('update:changed', progress)
    expect(sendB).toHaveBeenLastCalledWith('update:changed', progress)
  })

  it('cancels, opens the release page, and shows the download', async () => {
    const { service } = makeService()
    registerUpdateIpc(stubService(service))

    expect(await call('update:cancel')).toBeUndefined()
    expect(service.cancel).toHaveBeenCalledTimes(1)

    expect(await call('update:openRelease')).toBeUndefined()
    expect(service.openRelease).toHaveBeenCalledTimes(1)

    expect(await call('update:showDownload')).toBeUndefined()
    expect(service.showDownload).toHaveBeenCalledTimes(1)
  })

  it('accepts boolean auto-check values', async () => {
    const { service } = makeService()
    registerUpdateIpc(stubService(service))

    expect(await call('update:setAutoCheck', false)).toEqual({
      ...IDLE_STATUS,
      autoCheck: false
    })
    expect(service.setAutoCheck).toHaveBeenCalledWith(false)
    expect(service.setAutoCheck).toHaveBeenCalledTimes(1)
  })

  it('ignores invalid auto-check values without throwing', async () => {
    const { service } = makeService()
    registerUpdateIpc(stubService(service))

    expect(await call('update:setAutoCheck', 'yes')).toEqual(IDLE_STATUS)
    expect(await call('update:setAutoCheck')).toEqual(IDLE_STATUS)
    expect(await call('update:setAutoCheck', 1)).toEqual(IDLE_STATUS)
    expect(service.setAutoCheck).not.toHaveBeenCalled()
    expect(service.getStatus).toHaveBeenCalledTimes(3)
  })

  it('broadcasts every status change to all windows', () => {
    const { service, emit } = makeService()
    const [sendA, sendB] = installWindows()
    registerUpdateIpc(stubService(service))

    expect(service.onChange).toHaveBeenCalledTimes(1)
    const status: UpdateStatus = {
      ...IDLE_STATUS,
      phase: 'available',
      latest: {
        version: '0.3.1',
        tag: 'v0.3.1',
        name: 'ItsukaComic 0.3.1',
        releaseUrl: 'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.1',
        publishedAt: '2026-11-30T08:00:00Z',
        assetName: 'ItsukaComic-mac-arm64.zip',
        checksumName: 'ItsukaComic-mac-arm64.zip.sha256',
        notes: ''
      }
    }
    emit(status)

    expect(sendA).toHaveBeenCalledWith('update:changed', status)
    expect(sendB).toHaveBeenCalledWith('update:changed', status)
  })

  it('keeps broadcasting when one window is destroyed', () => {
    const { service, emit } = makeService()
    const [sendA, sendB] = installWindows()
    sendA.mockImplementationOnce(() => {
      throw new Error('Object has been destroyed')
    })
    registerUpdateIpc(stubService(service))

    const status: UpdateStatus = { ...IDLE_STATUS, phase: 'up-to-date' }
    expect(() => emit(status)).not.toThrow()
    expect(sendA).toHaveBeenCalledTimes(1)
    expect(sendB).toHaveBeenCalledWith('update:changed', status)
  })
})
