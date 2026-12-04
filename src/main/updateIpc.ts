import { BrowserWindow, ipcMain } from 'electron'
import type { UpdateStatus } from '@shared/update'
import type { UpdateService } from './updateService'

export function registerUpdateIpc(service: UpdateService): void {
  ipcMain.handle('update:status', () => service.getStatus())

  ipcMain.handle('update:check', () => service.check())

  ipcMain.handle('update:download', () => service.download())

  ipcMain.handle('update:cancel', () => {
    service.cancel()
  })

  ipcMain.handle('update:setAutoCheck', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return service.getStatus()
    return service.setAutoCheck(enabled)
  })

  ipcMain.handle('update:openRelease', () => service.openRelease())

  ipcMain.handle('update:showDownload', () => {
    service.showDownload()
  })

  service.onChange((status: UpdateStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.webContents.send('update:changed', status)
      } catch {
        // A destroyed window must not prevent the others from updating.
      }
    }
  })
}
