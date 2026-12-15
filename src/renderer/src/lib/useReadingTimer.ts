import { useEffect, useRef } from 'react'
import {
  READING_TICK_MS,
  createReadingTimer,
  takeFlushableSession,
  tickReadingTimer,
  type ReadingTimerState
} from '@shared/readingStats'
import { api } from '../api'

/** 累计到这个秒数就先上报一段，避免长时间阅读在崩溃时全部丢失。 */
const PERIODIC_FLUSH_SECONDS = 30

/**
 * 阅读器可见且窗口聚焦时累计阅读时长，按片段上报到书库；
 * `volumePath` 为 null（临时压缩包）时不计时。
 */
export function useReadingTimer(volumePath: string | null): void {
  const stateRef = useRef<ReadingTimerState>(createReadingTimer(Date.now()))

  useEffect(() => {
    if (!volumePath) return
    stateRef.current = createReadingTimer(Date.now())

    const isActive = (): boolean =>
      document.visibilityState === 'visible' && document.hasFocus()

    const flush = (): void => {
      const result = takeFlushableSession(stateRef.current, Date.now())
      stateRef.current = result.state
      if (result.session) {
        void api.recordReadingTime(result.session, volumePath).catch(() => {
          // 统计只是附带信息，写入失败不打扰阅读
        })
      }
    }

    const tick = (): void => {
      stateRef.current = tickReadingTimer(stateRef.current, Date.now(), isActive())
      if (stateRef.current.pendingSeconds >= PERIODIC_FLUSH_SECONDS) flush()
    }

    const pause = (): void => {
      stateRef.current = tickReadingTimer(stateRef.current, Date.now(), false)
      flush()
    }

    const resume = (): void => {
      // 重新以现在为基准，离开期间的时间不计入
      stateRef.current = { ...stateRef.current, lastTickAt: Date.now() }
    }

    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') pause()
      else resume()
    }

    const interval = window.setInterval(tick, READING_TICK_MS)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', pause)
    window.addEventListener('focus', resume)
    window.addEventListener('pagehide', pause)

    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', pause)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pagehide', pause)
      pause()
    }
  }, [volumePath])
}
