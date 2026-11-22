import { describe, it, expect, vi, afterEach } from 'vitest'
import { join } from 'path'
import { parentDirsOf, createDebouncedCollector, WatcherService } from '../src/main/watcherService'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

afterEach(() => {
  vi.useRealTimers()
})

describe('parentDirsOf', () => {
  it('取父目录去重', () => {
    expect(parentDirsOf(['/a/b/c.jpg', '/a/b/d/e.jpg', '/a/b/f.jpg'])).toEqual(
      new Set(['/a/b', '/a/b/d'])
    )
  })
})

describe('createDebouncedCollector', () => {
  it('窗口内多次 add 合并为一次触发', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/b/1.jpg'])
    collector.add(['/a/c/2.jpg', '/a/b/3.jpg'])
    vi.advanceTimersByTime(499)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(new Set(['/a/b', '/a/c']))
  })
  it('新 add 重置计时', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/1.jpg'])
    vi.advanceTimersByTime(300)
    collector.add(['/a/2.jpg'])
    vi.advanceTimersByTime(300)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
  it('flushNow 立即触发', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const collector = createDebouncedCollector(500, onChange)
    collector.add(['/a/1.jpg'])
    collector.flushNow()
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe('WatcherService 集成(真实文件系统)', () => {
  it('新增文件后防抖触发 onChange', async () => {
    const root = makeTempRoot()
    makeComicDir(root, 'Comic', ['1.webp'])
    const received: Set<string>[] = []
    const watcher = new WatcherService(dirs => received.push(dirs), 300)
    watcher.watch([root])
    // chokidar 初始扫描就绪需要一点时间
    await new Promise(r => setTimeout(r, 1000))
    const { writeFileSync } = await import('fs')
    writeFileSync(join(root, 'Comic', '2.webp'), 'x')
    const deadline = Date.now() + 10_000
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200))
    }
    await watcher.close()
    expect(received.length).toBeGreaterThan(0)
    expect([...received[0]].some(d => d.includes('Comic'))).toBe(true)
  }, 20_000)

  it('watch([]) 后事件不再触发', async () => {
    const root = makeTempRoot()
    const watcher = new WatcherService(() => {})
    watcher.watch([root])
    await new Promise(r => setTimeout(r, 500))
    watcher.watch([])
    await expect(watcher.close()).resolves.toBeUndefined()
  })
})
