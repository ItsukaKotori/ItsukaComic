import { useEffect, useRef, useState } from 'react'
import type { UpdateInstallResult, UpdateStatus } from '@shared/update'
import { api } from '../api'

export interface UpdateController {
  status: UpdateStatus | null
  autoCheckPending: boolean
  check(): Promise<void>
  download(): Promise<void>
  cancel(): Promise<void>
  setAutoCheck(enabled: boolean): Promise<void>
  openRelease(): Promise<void>
  showDownload(): Promise<void>
  installing: boolean
  installFallback: string | null
  install(): Promise<void>
}

const SERVICE_ERROR = '更新服务暂时不可用'

function withServiceError(previous: UpdateStatus | null): UpdateStatus {
  return {
    ...(previous ?? {
      phase: 'idle',
      currentVersion: '…',
      autoCheck: true
    }),
    phase: 'error',
    download: undefined,
    error: SERVICE_ERROR
  }
}

export function useUpdateStatus(): UpdateController {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [autoCheckPending, setAutoCheckPending] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installFallback, setInstallFallback] = useState<string | null>(null)
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    const off = api.onUpdateChanged(next => {
      if (mountedRef.current) setStatus(next)
    })

    let cancelled = false
    void api.getUpdateStatus().then(
      initial => {
        if (cancelled || !mountedRef.current) return
        // A broadcast may have arrived while the initial read was in flight.
        setStatus(previous => previous ?? initial)
      },
      () => {
        if (cancelled || !mountedRef.current) return
        setStatus(previous => withServiceError(previous))
      }
    )

    return () => {
      cancelled = true
      mountedRef.current = false
      off()
    }
  }, [])

  async function run(action: () => Promise<UpdateStatus | void>): Promise<void> {
    try {
      const next = await action()
      if (mountedRef.current && next) setStatus(next)
    } catch {
      if (mountedRef.current) setStatus(previous => withServiceError(previous))
    }
  }

  async function install(): Promise<void> {
    if (installing) return
    setInstalling(true)
    setInstallFallback(null)
    let exiting = false
    try {
      const result: UpdateInstallResult = await api.installDownloadedUpdate()
      if (!mountedRef.current) return
      if (result.started) {
        exiting = true
        return
      }
      if (result.fallback) {
        setInstallFallback(result.message ?? '已改为在 Finder 中显示安装包')
      }
    } catch {
      if (mountedRef.current) {
        setInstallFallback('无法启动安装，已保留安装包，可在 Finder 中手动安装')
      }
    } finally {
      // 成功启动安装时应用即将退出，保持按钮忙碌状态避免重复触发。
      if (mountedRef.current && !exiting) {
        setInstalling(false)
      }
    }
  }

  return {
    status,
    autoCheckPending,
    installing,
    installFallback,
    install,
    check: () => run(() => api.checkForUpdates()),
    download: () => run(() => api.downloadUpdate()),
    cancel: () => run(() => api.cancelUpdateDownload()),
    setAutoCheck: async enabled => {
      setAutoCheckPending(true)
      try {
        await run(() => api.setAutoCheckUpdates(enabled))
      } finally {
        if (mountedRef.current) setAutoCheckPending(false)
      }
    },
    openRelease: () => run(() => api.openUpdateRelease()),
    showDownload: () => run(() => api.showDownloadedUpdate())
  }
}
