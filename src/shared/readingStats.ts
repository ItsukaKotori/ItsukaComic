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

export interface ReadingStreak {
  /** 截至今天（今天没有记录时截至昨天）的连续阅读天数。 */
  current: number
  /** 窗口内最长连续阅读天数。 */
  longest: number
}

export interface ReadingSummary {
  todaySeconds: number
  /** 最近 7 天（含今天）。 */
  weekSeconds: number
  totalSeconds: number
  /** 最近 14 天，最早在前，缺的日子补 0。 */
  days: ReadingDay[]
  /** 本地日历的本月阅读秒数。 */
  monthSeconds: number
  /** 本地日历的本年阅读秒数。 */
  yearSeconds: number
  /** 连续阅读天数（基于传入会话）。 */
  streak: ReadingStreak
  /** 年度热力图：最近 365 天，最早在前。 */
  heatmap: ReadingDay[]
}

export const READING_CHART_DAYS = 14
export const READING_WINDOW_DAYS = 7
export const READING_HEATMAP_DAYS = 365

function groupSecondsByDay(sessions: readonly ReadingSession[]): Map<string, number> {
  const byDay = new Map<string, number>()
  for (const item of sessions) {
    const started = new Date(item.startedAt).getTime()
    if (!Number.isFinite(started)) continue
    const key = localDayKey(new Date(started))
    byDay.set(key, (byDay.get(key) ?? 0) + item.seconds)
  }
  return byDay
}

function dayOffsetKey(base: Date, offsetDays: number): string {
  const date = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + offsetDays
  )
  return localDayKey(date)
}

/** 连续阅读天数：当前连续到昨天，最长连续在传入会话范围内计算。 */
export function readingStreak(
  sessions: readonly ReadingSession[],
  now: Date
): ReadingStreak {
  const byDay = groupSecondsByDay(sessions)
  const active = (offset: number): boolean => (byDay.get(dayOffsetKey(now, offset)) ?? 0) > 0
  let current = 0
  let cursor = active(0) ? 0 : -1
  if (cursor === -1 && active(-1)) cursor = -1
  while (active(cursor)) {
    current++
    cursor--
  }
  const keys = [...byDay.entries()]
    .filter(([, seconds]) => seconds > 0)
    .map(([key]) => key)
    .sort()
  let longest = 0
  let run = 0
  let previous: Date | null = null
  for (const key of keys) {
    const [year, month, day] = key.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    if (previous) {
      const expected = new Date(
        previous.getFullYear(),
        previous.getMonth(),
        previous.getDate() + 1
      )
      run = expected.getTime() === date.getTime() ? run + 1 : 1
    } else {
      run = 1
    }
    previous = date
    if (run > longest) longest = run
  }
  return { current, longest: Math.max(longest, current) }
}

/** 最近 `days` 天的逐日阅读时长，最早在前，缺失补 0。 */
export function readingHeatmap(
  sessions: readonly ReadingSession[],
  now: Date,
  days = READING_HEATMAP_DAYS
): ReadingDay[] {
  const byDay = groupSecondsByDay(sessions)
  const result: ReadingDay[] = []
  for (let offset = days - 1; offset >= 0; offset--) {
    const key = dayOffsetKey(now, -offset)
    result.push({ date: key, seconds: byDay.get(key) ?? 0 })
  }
  return result
}

/** 按会话开始时间归入本地日期，汇总今日、最近 7 天与逐日时长。 */
export function summarizeReading(
  sessions: readonly ReadingSession[],
  totalSeconds: number,
  now: Date
): ReadingSummary {
  const todayStart = startOfLocalDay(now).getTime()
  const chartStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - (READING_CHART_DAYS - 1)
  ).getTime()
  const weekStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - (READING_WINDOW_DAYS - 1)
  ).getTime()

  const byDay = groupSecondsByDay(sessions)
  let todaySeconds = 0
  let weekSeconds = 0
  let monthSeconds = 0
  let yearSeconds = 0
  for (const item of sessions) {
    const startedDate = new Date(item.startedAt)
    const started = startedDate.getTime()
    if (!Number.isFinite(started)) continue
    if (started >= todayStart) todaySeconds += item.seconds
    if (started >= weekStart) weekSeconds += item.seconds
    if (
      startedDate.getFullYear() === now.getFullYear() &&
      startedDate.getMonth() === now.getMonth()
    ) {
      monthSeconds += item.seconds
    }
    if (startedDate.getFullYear() === now.getFullYear()) {
      yearSeconds += item.seconds
    }
  }

  const days: ReadingDay[] = []
  for (let offset = 0; offset < READING_CHART_DAYS; offset++) {
    const date = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - (READING_CHART_DAYS - 1) + offset
    )
    const key = localDayKey(date)
    days.push({ date: key, seconds: byDay.get(key) ?? 0 })
  }

  return {
    todaySeconds,
    weekSeconds,
    totalSeconds,
    days,
    monthSeconds,
    yearSeconds,
    streak: readingStreak(sessions, now),
    heatmap: readingHeatmap(sessions, now)
  }
}

export interface ReadingBreakdownItem {
  key: string
  label: string
  seconds: number
}

/** 按调用方给出的键聚合阅读时长，降序返回；同一会话可同时归入多个键。 */
export function aggregateReading(
  sessions: readonly ReadingSession[],
  assign: (session: ReadingSession) => readonly { key: string; label: string }[]
): ReadingBreakdownItem[] {
  const totals = new Map<string, ReadingBreakdownItem>()
  for (const session of sessions) {
    if (!(session.seconds > 0)) continue
    for (const { key, label } of assign(session)) {
      const existing = totals.get(key)
      if (existing) existing.seconds += session.seconds
      else totals.set(key, { key, label, seconds: session.seconds })
    }
  }
  return [...totals.values()].sort(
    (left, right) => right.seconds - left.seconds || left.label.localeCompare(right.label)
  )
}

export interface ReadingGoals {
  monthlyMinutes: number
  yearlyMinutes: number
}

export const READING_GOALS_STORAGE_KEY = 'itsuka.reading-goals'
export const DEFAULT_READING_GOALS: ReadingGoals = {
  monthlyMinutes: 600,
  yearlyMinutes: 7200
}
export const MAX_GOAL_MINUTES = 999_999

function clampGoalMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(MAX_GOAL_MINUTES, Math.max(0, Math.round(value)))
}

export function parseReadingGoals(raw: string | null): ReadingGoals {
  if (!raw) return { ...DEFAULT_READING_GOALS }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_READING_GOALS }
    const record = parsed as Record<string, unknown>
    return {
      monthlyMinutes: clampGoalMinutes(record.monthlyMinutes),
      yearlyMinutes: clampGoalMinutes(record.yearlyMinutes)
    }
  } catch {
    return { ...DEFAULT_READING_GOALS }
  }
}

export function readReadingGoals(storage: Storage): ReadingGoals {
  try {
    return parseReadingGoals(storage.getItem(READING_GOALS_STORAGE_KEY))
  } catch {
    return { ...DEFAULT_READING_GOALS }
  }
}

export function writeReadingGoals(storage: Storage, goals: ReadingGoals): void {
  try {
    storage.setItem(
      READING_GOALS_STORAGE_KEY,
      JSON.stringify({
        monthlyMinutes: clampGoalMinutes(goals.monthlyMinutes),
        yearlyMinutes: clampGoalMinutes(goals.yearlyMinutes)
      })
    )
  } catch {
    // 存储不可用时静默降级为默认目标。
  }
}

export function goalProgress(
  seconds: number,
  goalMinutes: number
): { percent: number; remainingSeconds: number; reached: boolean; hasGoal: boolean } {
  const safeSeconds = Math.max(0, seconds)
  if (!(goalMinutes > 0)) {
    return { percent: 0, remainingSeconds: 0, reached: false, hasGoal: false }
  }
  const goalSeconds = goalMinutes * 60
  const percent = Math.min(100, (safeSeconds / goalSeconds) * 100)
  return {
    percent,
    remainingSeconds: Math.max(0, goalSeconds - safeSeconds),
    reached: safeSeconds >= goalSeconds,
    hasGoal: true
  }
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
