import { invoke } from '@tauri-apps/api/core'
import type { ComicApi, LibrarySnapshot } from '@shared/types'

type ComicHost = { comic?: ComicApi }

function notImplemented(method: string): () => Promise<never> {
  return () => Promise.reject(new Error(`not implemented in tauri yet: ${method}`))
}

export async function installTauriBridge(): Promise<void> {
  const noopUnsubscribe = (): void => {}
  const overrides: Partial<ComicApi> = {
    getLibrary: () => invoke<LibrarySnapshot>('get_library'),
    // Synchronous in ComicApi (returns string, not a Promise), so throw directly.
    getPathForFile: () => {
      throw new Error('not implemented in tauri yet: getPathForFile')
    },
    // Event subscriptions must stay synchronous: the renderer registers them
    // during mount and calls the returned function on cleanup. Returning a
    // rejected promise here would unmount the whole React tree.
    onLibraryChanged: () => noopUnsubscribe,
    onArchiveCommand: () => noopUnsubscribe,
    onUpdateChanged: () => noopUnsubscribe
  }

  const bridge = new Proxy(overrides, {
    get(target, property, receiver) {
      if (typeof property === 'string' && property in target) {
        return Reflect.get(target, property, receiver)
      }
      if (typeof property !== 'string' || property === 'then') return undefined
      return notImplemented(property)
    }
  }) as ComicApi

  // In the webview `globalThis.window` is the page window; tests run without a
  // DOM, so fall back to assigning directly on the global object.
  const host = ((globalThis as { window?: ComicHost }).window ?? globalThis) as ComicHost
  host.comic = bridge
}
