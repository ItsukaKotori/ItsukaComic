import { useEffect, useRef, useState } from 'react'
import type { UpdateStatus } from '@shared/update'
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

  return {
    status,
    autoCheckPending,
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
