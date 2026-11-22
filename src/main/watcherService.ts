import { watch, type FSWatcher } from 'chokidar'
import { dirname } from 'path'

export type ChangeHandler = (dirs: Set<string>) => void

export function parentDirsOf(paths: string[]): Set<string> {
  const out = new Set<string>()
  for (const p of paths) out.add(dirname(p))
  return out
}

export interface DebouncedCollector {
  add(paths: string[]): void
  addDirs(dirs: Iterable<string>): void
  flushNow(): void
}

export function createDebouncedCollector(debounceMs: number, onChange: ChangeHandler): DebouncedCollector {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = new Set<string>()
  const fire = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (pending.size === 0) return
    const dirs = pending
    pending = new Set()
    onChange(dirs)
  }
  const enqueue = (dirs: Iterable<string>): void => {
    for (const d of dirs) pending.add(d)
    if (timer) clearTimeout(timer)
    timer = setTimeout(fire, debounceMs)
  }
  return {
    add(paths: string[]): void {
      enqueue(parentDirsOf(paths))
    },
    addDirs(dirs: Iterable<string>): void {
      enqueue(dirs)
    },
    flushNow(): void {
      fire()
    }
  }
}

export class WatcherService {
  private watcher: FSWatcher | null = null
  private collector: DebouncedCollector

  constructor(
    private onChange: ChangeHandler,
    private debounceMs = 500
  ) {
    this.collector = createDebouncedCollector(debounceMs, onChange)
  }

  watch(paths: string[]): void {
    void this.close()
    if (paths.length === 0) return
    this.collector = createDebouncedCollector(this.debounceMs, this.onChange)
    this.watcher = watch(paths, {
      ignoreInitial: true,
      ignored: /(^|[/\\])\../, // 跳过点开头文件/目录
      depth: 12,
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 }
    })
    this.watcher.on('all', (event, path) => {
      if (event === 'addDir' || event === 'unlinkDir') {
        this.collector.addDirs([path])
      } else {
        this.collector.add([path])
      }
    })
    this.watcher.on('error', () => {
      // watcher 异常:静默,窗口聚焦时 refreshAll 兜底(见主进程装配)
    })
  }

  async close(): Promise<void> {
    if (this.watcher) {
      const w = this.watcher
      this.watcher = null
      await w.close().catch(() => {})
    }
  }
}
