import { describe, it, expect } from 'vitest'
import { rmSync } from 'fs'
import { join } from 'path'
import { WatcherService } from '../src/main/watcherService'
import { LibraryStore } from '../src/main/libraryStore'
import { scanWatchedRoot, rescanDirs } from '../src/main/scannerService'
import { makeTempRoot, makeComicDir, makeArchive } from './helpers/fixtures'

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

  it('删除压缩包只标记该压缩包丢失', async () => {
    const root = makeTempRoot()
    const cbz = await makeArchive(root, 'Vol.cbz', {
      '2.webp': 'x',
      '1.webp': 'x'
    })
    const folder = makeComicDir(root, 'Folder', ['1.webp'])
    const store = new LibraryStore(join(root, '.library.sqlite'))
    store.applyScan(await scanWatchedRoot(root), [root])

    const archive = store.getSnapshot().comics.find(c => c.folderPath === cbz)!
    expect(archive.pageCount).toBe(2)
    expect(archive.title).toBe('Vol')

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

    rmSync(cbz)
    await waitFor(() => {
      const record = store.getSnapshot().comics.find(c => c.folderPath === cbz)
      return record?.isMissing === true
    })
    await watcher.close()

    const snapshot = store.getSnapshot()
    expect(snapshot.comics.find(c => c.folderPath === cbz)!.isMissing).toBe(true)
    expect(snapshot.comics.find(c => c.folderPath === folder)!.isMissing).toBe(false)
  }, 20_000)
})
