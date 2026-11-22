import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('comic', {
  placeholder: true
})
