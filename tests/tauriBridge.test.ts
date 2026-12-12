import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))

import { installTauriBridge } from '../src/renderer/src/tauri/bridge'

type BridgeWindow = { window: { comic: ComicApi } }

function bridge(): ComicApi {
  return (globalThis as unknown as BridgeWindow).window.comic
}

beforeEach(() => {
  mocks.invoke.mockReset()
  vi.stubGlobal('window', {})
})

describe('installTauriBridge', () => {
  it('routes getLibrary through the get_library command', async () => {
    const snapshot: LibrarySnapshot = {
      series: [],
      comics: [],
      watchedFolders: []
    }
    mocks.invoke.mockResolvedValue(snapshot)

    await installTauriBridge()

    await expect(bridge().getLibrary()).resolves.toBe(snapshot)
    expect(mocks.invoke).toHaveBeenCalledWith('get_library')
  })

  it('rejects unimplemented async methods but keeps subscriptions synchronous', async () => {
    await installTauriBridge()

    await expect(bridge().openComic('/x')).rejects.toThrow(
      'not implemented in tauri yet: openComic'
    )
    expect(typeof bridge().onLibraryChanged(() => {})).toBe('function')
  })

  it('is never a thenable and returns undefined for unknown non-string properties', async () => {
    await installTauriBridge()
    const api = bridge() as unknown as Record<PropertyKey, unknown>

    expect(api.then).toBeUndefined()
    expect(typeof api.then).not.toBe('function')
    expect(api[Symbol('unknown')]).toBeUndefined()
    await expect(Promise.resolve(api)).resolves.toBe(api)
  })

  it('throws synchronously from getPathForFile', async () => {
    await installTauriBridge()

    expect(() => bridge().getPathForFile({} as File)).toThrow(
      'not implemented in tauri yet: getPathForFile'
    )
  })
})
