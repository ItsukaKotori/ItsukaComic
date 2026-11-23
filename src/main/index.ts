import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { registerComicScheme, installComicProtocol } from './comicProtocol'
import { LibraryStore } from './libraryStore'
import { WatcherService } from './watcherService'
import { scanWatchedRoot, rescanDirs } from './scannerService'
import { registerIpc, broadcastLibraryChanged } from './ipc'

registerComicScheme()

let store: LibraryStore
let watcher: WatcherService

function refreshAll(): void {
  for (const root of store.getSnapshot().watchedFolders) {
    store.applyScan(scanWatchedRoot(root), [root])
  }
  broadcastLibraryChanged(store.getSnapshot())
}

/** 开发辅助:ITSUKA_FIXTURE_ROOT 指向的目录自动加入监控(仅当尚未加入) */
function seedFixtureRoot(): void {
  const fixture = process.env.ITSUKA_FIXTURE_ROOT
  if (!fixture) return
  if (!store.getSnapshot().watchedFolders.includes(fixture)) {
    store.addWatchedFolder(fixture)
    refreshAll()
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 900,
    minHeight: 600,
    title: 'ItsukaComic',
    backgroundColor: '#141416',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

app.whenReady().then(() => {
  store = new LibraryStore(join(app.getPath('userData'), 'library.json'))
  installComicProtocol(path => store.hasImage(path))
  watcher = new WatcherService(dirs => {
    const dirList = [...dirs]
    const results = rescanDirs(dirList, store.getSnapshot().watchedFolders)
    store.applyScan(results, dirList)
    broadcastLibraryChanged(store.getSnapshot())
  })
  registerIpc({ store, watcher, refreshAll })
  seedFixtureRoot()
  watcher.watch(store.getSnapshot().watchedFolders)
  refreshAll()
  const win = createWindow()
  // watcher 异常时的兜底:窗口聚焦即全量重扫
  win.on('focus', () => refreshAll())
})

app.on('window-all-closed', () => {
  app.quit()
})
