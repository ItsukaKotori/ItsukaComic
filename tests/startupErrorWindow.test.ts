import { describe, expect, it, vi } from 'vitest'

// 只测纯函数:Electron 换成空壳,不在运行时加载
vi.mock('electron', () => ({ BrowserWindow: class {} }))

import { resolveStartupErrorAction } from '../src/main/startupErrorWindow'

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
