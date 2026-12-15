import type { ReadingSession, ReadingSessionInput } from './types'

/** 采样间隔：阅读器可见且窗口聚焦时，每个间隔累计一次。 */
export const READING_TICK_MS = 10_000
/** 单次采样上限：合盖/休眠后醒来不把整段时间算成阅读。 */
export const MAX_SAMPLE_SECONDS = 60
/** 不足这个时长的片段不落库，避免误触和闪进闪出污染统计。 */
export const MIN_FLUSH_SECONDS = 5

export interface ReadingTimerState {
  /** 上一次采样时间（毫秒）。 */
  lastTickAt: number
  /** 本段累计的活跃秒数（未上报）。 */
  pendingSeconds: number
  /** 本段第一秒开始的时间（毫秒）；没有待上报内容时为 null。 */
  pendingSince: number | null
}

export function createReadingTimer(now: number): ReadingTimerState {
  return { lastTickAt: now, pendingSeconds: 0, pendingSince: null }
}

/**
 * 采样一次：`active` 为真时把距上次采样的时间计入（封顶 `MAX_SAMPLE_SECONDS`），
 * 否则只推进采样时间。返回新状态，不修改入参。
 */
export function tickReadingTimer(
  state: ReadingTimerState,
  now: number,
  active: boolean
): ReadingTimerState {
  const delta = Math.min(
    Math.max((now - state.lastTickAt) / 1000, 0),
    MAX_SAMPLE_SECONDS
  )
  if (!active || delta <= 0) {
    return { ...state, lastTickAt: now }
  }
  return {
    lastTickAt: now,
    pendingSeconds: state.pendingSeconds + delta,
    pendingSince: state.pendingSince ?? state.lastTickAt
  }
}

export function sessionWindow(
  startedAt: number,
  endedAt: number,
  seconds: number
): ReadingSessionInput {
  return {
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    seconds
  }
}

/**
 * 取出可以上报的片段：累计满 `MIN_FLUSH_SECONDS` 才生成会话，并清空待上报窗口。
 */
export function takeFlushableSession(
  state: ReadingTimerState,
  now: number
): { state: ReadingTimerState; session: ReadingSessionInput | null } {
  const seconds = Math.round(state.pendingSeconds)
  if (state.pendingSince === null || seconds < MIN_FLUSH_SECONDS) {
    return { state, session: null }
  }
  return {
    state: { ...state, pendingSeconds: 0, pendingSince: null },
    session: sessionWindow(state.pendingSince, now, seconds)
  }
}

/** 本地日历日的 `YYYY-MM-DD`。 */
export function localDayKey(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 本地日历日的零点。 */
export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export interface ReadingDay {
  date: string
  seconds: number
}

export interface ReadingSummary {
  todaySeconds: number
  /** 最近 7 天（含今天）。 */
  weekSeconds: number
  totalSeconds: number
  /** 最近 14 天，最早在前，缺的日子补 0。 */
  days: ReadingDay[]
}

export const READING_CHART_DAYS = 14
export const READING_WINDOW_DAYS = 7

/** 按会话开始时间归入本地日期，汇总今日、最近 7 天与逐日时长。 */
export function summarizeReading(
  sessions: readonly ReadingSession[],
  totalSeconds: number,
  now: Date
): ReadingSummary {
  const todayStart = startOfLocalDay(now).getTime()
  const chartStart = todayStart - (READING_CHART_DAYS - 1) * 86_400_000
  const weekStart = todayStart - (READING_WINDOW_DAYS - 1) * 86_400_000

  const byDay = new Map<string, number>()
  let todaySeconds = 0
  let weekSeconds = 0
  for (const item of sessions) {
    const started = new Date(item.startedAt).getTime()
    if (!Number.isFinite(started)) continue
    const key = localDayKey(new Date(started))
    byDay.set(key, (byDay.get(key) ?? 0) + item.seconds)
    if (started >= todayStart) todaySeconds += item.seconds
    if (started >= weekStart) weekSeconds += item.seconds
  }

  const days: ReadingDay[] = []
  for (let offset = 0; offset < READING_CHART_DAYS; offset++) {
    const date = new Date(chartStart + offset * 86_400_000)
    const key = localDayKey(date)
    days.push({ date: key, seconds: byDay.get(key) ?? 0 })
  }

  return { todaySeconds, weekSeconds, totalSeconds, days }
}

/** 时长的中文写法：秒 / 分钟 / 小时（分钟向上取整，避免 59 分显示成 0）。 */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds))
  if (seconds === 0) return '0 分钟'
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`
}
