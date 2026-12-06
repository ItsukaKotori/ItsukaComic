import { afterEach, describe, expect, it, vi } from 'vitest'
import { STARTUP_ERROR_TITLE, formatStartupError, runStartup } from '../src/main/startup'

// 断言失败时也要还原被静音的 console.error
afterEach(() => {
  vi.restoreAllMocks()
})

describe('formatStartupError', () => {
  it('uses the message of Error values and stringifies strings', () => {
    expect(formatStartupError(new Error('boom'))).toBe('boom')
    expect(formatStartupError('plain')).toBe('plain')
  })

  it('falls back to a generic message for empty or unknown errors', () => {
    expect(formatStartupError(new Error(''))).toBe('未知错误')
    expect(formatStartupError('')).toBe('未知错误')
    expect(formatStartupError('   ')).toBe('未知错误')
    expect(formatStartupError(undefined)).toBe('未知错误')
    expect(formatStartupError({ code: 1 })).toBe('未知错误')
  })
})

function makeDeps(start: () => Promise<void>) {
  const calls: string[] = []
  const deps = {
    dataDir: '/tmp/itsuka-data',
    start,
    release: () => {
      calls.push('release')
    },
    showErrorBox: (title: string, content: string) => {
      calls.push(`box:${title}:${content}`)
    },
    exit: (code: number) => {
      calls.push(`exit:${code}`)
    }
  }
  return { calls, deps }
}

describe('runStartup', () => {
  it('does nothing else when start resolves', async () => {
    const { calls, deps } = makeDeps(async () => {})
    await runStartup(deps)
    expect(calls).toEqual([])
  })

  it('shows the error with the data dir, releases resources, then exits with 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { calls, deps } = makeDeps(async () => {
      throw new Error('unsupported database version 7')
    })
    await runStartup(deps)
    expect(calls).toEqual([
      `box:${STARTUP_ERROR_TITLE}:unsupported database version 7\n\n数据目录：/tmp/itsuka-data`,
      'release',
      'exit:1'
    ])
  })

  it('still exits with 1 when release or the dialog throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.fn()
    const released = vi.fn(() => {
      throw new Error('release failed')
    })
    await runStartup({
      dataDir: '/tmp/itsuka-data',
      start: () => {
        throw new Error('boom')
      },
      release: released,
      showErrorBox: () => {
        throw new Error('no display')
      },
      exit
    })
    expect(released).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('handles a synchronous throw from start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.fn()
    await runStartup({
      dataDir: '/tmp/itsuka-data',
      start: () => {
        throw 'disk full'
      },
      release: () => {},
      showErrorBox: () => {},
      exit
    })
    expect(exit).toHaveBeenCalledWith(1)
  })
})
