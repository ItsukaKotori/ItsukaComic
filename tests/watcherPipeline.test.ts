import { describe, it, expect } from 'vitest'
import { rmSync } from 'fs'
import { join } from 'path'
import { WatcherService } from '../src/main/watcherService'
import { LibraryStore } from '../src/main/libraryStore'
import { scanWatchedRoot, rescanDirs } from '../src/main/scannerService'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 200))
  }
}

describe('watcher → store 增量管线', () => {
  it('删除一个卷只标记该卷丢失,同系列其他卷不受影响', async () => {
    const root = makeTempRoot()
    const series = makeComicDir(root, 'Series', [])
    const volumeA = makeComicDir(series, 'Vol A', ['1.webp'])
    const volumeB = makeComicDir(series, 'Vol B', ['1.webp'])
    const store = new LibraryStore(join(root, '.library.sqlite'))
    store.applyScan(await scanWatchedRoot(root), [root])

    const watcher = new WatcherService(dirs => {
      const dirList = [...dirs]
      void (async () => {
        store.applyScan(
          await rescanDirs(dirList, store.getSnapshot().watchedFolders),
          dirList
        )
      })().catch(() => {})
    }, 100)
    watcher.watch([root])
    await new Promise(r => setTimeout(r, 1000))

    rmSync(volumeB, { recursive: true })
    await waitFor(() => {
      const b = store.getSnapshot().comics.find(c => c.folderPath === volumeB)
      return b?.isMissing === true
    })
    await watcher.close()

    const snapshot = store.getSnapshot()
    expect(snapshot.comics.find(c => c.folderPath === volumeB)!.isMissing).toBe(true)
    expect(snapshot.comics.find(c => c.folderPath === volumeA)!.isMissing).toBe(false)
    expect(snapshot.series.find(s => s.seriesPath === series)?.volumes).toHaveLength(2)
  }, 20_000)
})
