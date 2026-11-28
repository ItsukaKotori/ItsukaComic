import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { join } from 'path'
import { registerComicScheme, installComicProtocol } from './comicProtocol'
import { configureAssetCache } from './assetCache'
import { configurePdfjsAssets } from './pdfDocument'
import { LibraryStore } from './libraryStore'
import { WatcherService } from './watcherService'
import { scanWatchedRoot, rescanDirs } from './scannerService'
import { registerIpc, broadcastLibraryChanged } from './ipc'

registerComicScheme()

let store: LibraryStore
let watcher: WatcherService

function configurePdfjs(): void {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked/node_modules/pdfjs-dist')
    : join(app.getAppPath(), 'node_modules/pdfjs-dist')
  configurePdfjsAssets({
    cMapUrl: `${join(root, 'cmaps')}/`,
    standardFontDataUrl: `${join(root, 'standard_fonts')}/`
  })
}

function installApplicationMenu(): void {
  // Remove the default webContents zoom accelerators: Cmd+/- belong to the
  // single-page reader zoom. Keep the standard app/edit/window menus.
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

let scanQueue: Promise<void> = Promise.resolve()

function enqueueScan(task: () => Promise<void>): Promise<void> {
  const next = scanQueue.then(task, task)
  scanQueue = next.catch(() => {})
  return next
}

function refreshAll(): Promise<void> {
  return enqueueScan(async () => {
    for (const root of store.getSnapshot().watchedFolders) {
      store.applyScan(await scanWatchedRoot(root), [root])
    }
    broadcastLibraryChanged(store.getSnapshot())
  })
}

/** 开发辅助:ITSUKA_FIXTURE_ROOT 指向的目录自动加入监控(仅当尚未加入) */
async function seedFixtureRoot(): Promise<void> {
  const fixture = process.env.ITSUKA_FIXTURE_ROOT
  if (!fixture) return
  if (!store.getSnapshot().watchedFolders.includes(fixture)) {
    store.addWatchedFolder(fixture)
    await refreshAll()
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 900,
    minHeight: 600,
    title: 'ItsukaComic',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#F5EEE2',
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

if (process.env.ITSUKA_DATA_DIR) {
  app.setPath('userData', process.env.ITSUKA_DATA_DIR)
}

app.whenReady().then(async () => {
  if (!app.isPackaged && process.platform === 'darwin') {
    try {
      app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'))
    } catch {
      // 开发模式下图标缺失不影响启动
    }
  }
  installApplicationMenu()
  configurePdfjs()
  store = new LibraryStore(join(app.getPath('userData'), 'library.sqlite'))
  configureAssetCache(join(app.getPath('userData'), 'page-cache'))
  installComicProtocol({
    hasPage: ref => store.hasPage(ref),
    hasCover: ref => store.hasCover(ref)
  })
  watcher = new WatcherService(dirs => {
    const dirList = [...dirs]
    void enqueueScan(async () => {
      const results = await rescanDirs(dirList, store.getSnapshot().watchedFolders)
      store.applyScan(results, dirList)
      broadcastLibraryChanged(store.getSnapshot())
    }).catch(() => {})
  })
  registerIpc({ store, watcher, refreshAll })
  // 先显示窗口,扫描在后台完成;大库启动时不再白屏等全量扫描
  const win = createWindow()
  // watcher 异常时的兜底:窗口聚焦即全量重扫
  win.on('focus', () => void refreshAll().catch(() => {}))
  await seedFixtureRoot()
  watcher.watch(store.getSnapshot().watchedFolders)
  void refreshAll().catch(() => {})
})

app.on('will-quit', () => {
  store?.close()
})

app.on('window-all-closed', () => {
  app.quit()
})
