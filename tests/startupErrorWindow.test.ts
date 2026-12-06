import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class FakeBrowserWindow {
    static last: FakeBrowserWindow | null = null
    handlers = new Map<string, () => void>()
    webContents = { on() {} }
    constructor() {
      FakeBrowserWindow.last = this
    }
    once(event: string, handler: () => void) {
      this.handlers.set(event, handler)
    }
    on() {}
    loadURL() {
      return Promise.reject(new Error('load failed'))
    }
    destroy() {
      this.handlers.get('closed')?.() // 和 Electron 一样同步触发 closed
    }
    isDestroyed() {
      return false
    }
    show() {}
    close() {}
  }
  return { FakeBrowserWindow }
})

// 不在运行时加载 Electron:窗口换成上面的假对象
vi.mock('electron', () => ({ BrowserWindow: mocks.FakeBrowserWindow }))

import {
  resolveStartupErrorAction,
  showStartupErrorWindow
} from '../src/main/startupErrorWindow'

describe('resolveStartupErrorAction', () => {
  it('maps the open-data-dir action URL, with or without a trailing path or query', () => {
    expect(resolveStartupErrorAction('itsuka-error://open-data-dir')).toBe('open-data-dir')
    expect(resolveStartupErrorAction('itsuka-error://open-data-dir/')).toBe('open-data-dir')
    expect(resolveStartupErrorAction('itsuka-error://open-data-dir?from=page')).toBe(
      'open-data-dir'
    )
  })

  it('maps the quit action URL, with or without a trailing path or query', () => {
    expect(resolveStartupErrorAction('itsuka-error://quit')).toBe('quit')
    expect(resolveStartupErrorAction('itsuka-error://quit/')).toBe('quit')
    expect(resolveStartupErrorAction('itsuka-error://quit?now=1')).toBe('quit')
  })

  it('ignores every other navigation', () => {
    expect(resolveStartupErrorAction('https://github.com')).toBeNull()
    expect(resolveStartupErrorAction('itsuka-error://unknown')).toBeNull()
    expect(resolveStartupErrorAction('')).toBeNull()
  })
})

describe('showStartupErrorWindow', () => {
  it('rejects when the page fails to load even though destroy emits closed synchronously', async () => {
    await expect(
      showStartupErrorWindow({ message: 'boom', dataDir: '/tmp/x', openDataDir: () => {} })
    ).rejects.toThrow('load failed')
  })
})
