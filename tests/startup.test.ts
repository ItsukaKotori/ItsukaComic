import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatStartupError, runStartup } from '../src/main/startup'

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
    report: (failure: { title: string; message: string; dataDir: string }) => {
      calls.push(`report:${failure.title}:${failure.message}:${failure.dataDir}`)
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

  it('reports the failure with the data dir, releases resources, then exits with 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { calls, deps } = makeDeps(async () => {
      throw new Error('unsupported database version 7')
    })
    await runStartup(deps)
    expect(calls).toEqual([
      'report:ItsukaComic 无法启动:unsupported database version 7:/tmp/itsuka-data',
      'release',
      'exit:1'
    ])
  })

  it('waits for the report before releasing and exiting', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls: string[] = []
    let dismiss!: () => void
    const shown = new Promise<void>(resolve => {
      dismiss = resolve
    })
    // 不能 await:runStartup 会等 report 的 promise,而 dismiss() 在后面才调用
    void runStartup({
      dataDir: '/tmp/itsuka-data',
      start: () => {
        throw new Error('boom')
      },
      release: () => {
        calls.push('release')
      },
      report: () => {
        calls.push('report')
        return shown
      },
      exit: code => calls.push(`exit:${code}`)
    }).then(() => calls.push('done'))
    await Promise.resolve()
    expect(calls).toEqual(['report'])
    dismiss()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls).toEqual(['report', 'release', 'exit:1', 'done'])
  })

  it('still exits with 1 when report or release throws', async () => {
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
      report: () => {
        throw new Error('no window')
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
      report: () => {},
      exit
    })
    expect(exit).toHaveBeenCalledWith(1)
  })
})
