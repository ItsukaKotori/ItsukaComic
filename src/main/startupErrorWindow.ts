import { BrowserWindow } from 'electron'
import { renderStartupErrorPage } from './startupErrorPage'

const OPEN_DATA_DIR = 'itsuka-error://open-data-dir'
const QUIT = 'itsuka-error://quit'

export interface StartupErrorWindowOptions {
  message: string
  dataDir: string
  openDataDir(dataDir: string): void
}

export type StartupErrorAction = 'open-data-dir' | 'quit'

/** 页面里的动作以导航 URL 表达;其它导航一律忽略 */
export function resolveStartupErrorAction(url: string): StartupErrorAction | null {
  if (url.startsWith(OPEN_DATA_DIR)) return 'open-data-dir'
  if (url.startsWith(QUIT)) return 'quit'
  return null
}

/**
 * 启动失败窗口:自包含页面,不依赖渲染层 bundle。
 * 窗口关闭时 resolve;页面加载失败时销毁窗口并 reject,由调用方退回系统弹框。
 */
export function showStartupErrorWindow(options: StartupErrorWindowOptions): Promise<void> {
  const win = new BrowserWindow({
    width: 560,
    height: 400,
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'ItsukaComic',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#F5EEE2',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  })

  return new Promise<void>((resolve, reject) => {
    let settled = false
    win.once('closed', () => {
      if (settled) return
      settled = true
      resolve()
    })
    // 页面里的动作以导航形式发出;一律拦截,不离开错误页
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      const action = resolveStartupErrorAction(url)
      if (action === 'open-data-dir') options.openDataDir(options.dataDir)
      else if (action === 'quit') win.close()
    })
    const html = renderStartupErrorPage({ message: options.message, dataDir: options.dataDir })
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(
      () => {
        if (!settled && !win.isDestroyed()) win.show()
      },
      error => {
        if (settled) return
        settled = true
        reject(error) // 先定结果,再销毁:closed 监听看到 settled 后不再 resolve
        win.destroy()
      }
    )
  })
}
