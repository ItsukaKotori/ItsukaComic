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
  it('删除一部漫画只标记该部丢失,同根其他漫画不受影响', async () => {
    const root = makeTempRoot()
    const comicA = makeComicDir(root, 'ComicA', ['1.webp'])
    const comicB = makeComicDir(root, 'ComicB', ['1.webp'])
    const store = new LibraryStore(join(root, '.library.json'))
    store.applyScan(scanWatchedRoot(root), [root])

    const watcher = new WatcherService(dirs => {
      const dirList = [...dirs]
      store.applyScan(rescanDirs(dirList, store.getSnapshot().watchedFolders), dirList)
    }, 100)
    watcher.watch([root])
    await new Promise(r => setTimeout(r, 1000))

    rmSync(comicB, { recursive: true })
    await waitFor(() => {
      const b = store.getSnapshot().comics.find(c => c.folderPath === comicB)
      return b?.isMissing === true
    })
    await watcher.close()

    const snapshot = store.getSnapshot()
    expect(snapshot.comics.find(c => c.folderPath === comicB)!.isMissing).toBe(true)
    expect(snapshot.comics.find(c => c.folderPath === comicA)!.isMissing).toBe(false)
  }, 20_000)
})
