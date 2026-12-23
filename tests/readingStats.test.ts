import { describe, expect, it } from 'vitest'
import type { ReadingSession } from '@shared/types'
import {
  MAX_SAMPLE_SECONDS,
  MIN_FLUSH_SECONDS,
  READING_TICK_MS,
  createReadingTimer,
  formatDuration,
  localDayKey,
  sessionWindow,
  startOfLocalDay,
  summarizeReading,
  takeFlushableSession,
  tickReadingTimer,
  readingStreak,
  readingHeatmap,
  aggregateReading,
  parseReadingGoals,
  goalProgress,
  DEFAULT_READING_GOALS
} from '@shared/readingStats'

const T0 = new Date('2026-12-15T10:00:00.000Z').getTime()

function session(startedAt: string, seconds: number): ReadingSession {
  const start = new Date(startedAt).getTime()
  return {
    volumePath: '/lib/A/v1',
    seriesPath: '/lib/A',
    startedAt,
    endedAt: new Date(start + seconds * 1000).toISOString(),
    seconds
  }
}

describe('reading timer', () => {
  it('counts active sampling intervals and pauses when inactive', () => {
    let state = createReadingTimer(T0)
    state = tickReadingTimer(state, T0 + READING_TICK_MS, true)
    state = tickReadingTimer(state, T0 + READING_TICK_MS * 2, true)
    expect(state.pendingSeconds).toBe(READING_TICK_MS / 1000 * 2)
    expect(state.pendingSince).toBe(T0)

    state = tickReadingTimer(state, T0 + READING_TICK_MS * 3, false)
    expect(state.pendingSeconds).toBe(READING_TICK_MS / 1000 * 2)
    state = tickReadingTimer(state, T0 + READING_TICK_MS * 4, true)
    expect(state.pendingSeconds).toBe(READING_TICK_MS / 1000 * 3)
    expect(state.pendingSince).toBe(T0)
  })

  it('caps a single sample so a sleeping machine is not counted as reading', () => {
    let state = createReadingTimer(T0)
    state = tickReadingTimer(state, T0 + 3 * 60 * 60 * 1000, true)
    expect(state.pendingSeconds).toBe(MAX_SAMPLE_SECONDS)
  })

  it('flushes once enough time accumulated and starts a fresh window', () => {
    let state = createReadingTimer(T0)
    state = tickReadingTimer(state, T0 + 4_000, true)

    const tooShort = takeFlushableSession(state, T0 + 4_000)
    expect(tooShort.session).toBeNull()
    expect(tooShort.state.pendingSeconds).toBe(4)
    expect(tooShort.state.pendingSince).toBe(T0)

    state = tickReadingTimer(tooShort.state, T0 + 40_000, true)
    const flushed = takeFlushableSession(state, T0 + 40_000)
    expect(flushed.session).toEqual({
      startedAt: new Date(T0).toISOString(),
      endedAt: new Date(T0 + 40_000).toISOString(),
      seconds: 40
    })
    expect(flushed.state.pendingSeconds).toBe(0)
    expect(flushed.state.pendingSince).toBeNull()
  })

  it('rounds to whole seconds and keeps the minimum flush threshold', () => {
    let state = createReadingTimer(T0)
    state = tickReadingTimer(state, T0 + MIN_FLUSH_SECONDS * 1000 + 400, true)
    const result = takeFlushableSession(state, T0 + 20_000)
    expect(result.session?.seconds).toBe(MIN_FLUSH_SECONDS)
  })
})

describe('sessionWindow', () => {
  it('builds a session input from a start and end time', () => {
    expect(sessionWindow(T0, T0 + 30_000, 30)).toEqual({
      startedAt: '2026-12-15T10:00:00.000Z',
      endedAt: '2026-12-15T10:00:30.000Z',
      seconds: 30
    })
  })
})

describe('localDayKey and startOfLocalDay', () => {
  it('uses the local calendar day', () => {
    const date = new Date(2026, 11, 15, 23, 30)
    expect(localDayKey(date)).toBe('2026-12-15')
    const start = startOfLocalDay(date)
    expect(start.getHours()).toBe(0)
    expect(start.getDate()).toBe(15)
    expect(localDayKey(new Date(start.getTime() + 24 * 60 * 60 * 1000))).toBe('2026-12-16')
  })
})

describe('summarizeReading', () => {
  const now = new Date(2026, 11, 15, 20, 0)

  it('splits sessions into today, the last seven days and all time', () => {
    const today = new Date(2026, 11, 15, 9, 0).toISOString()
    const yesterday = new Date(2026, 11, 14, 21, 0).toISOString()
    const eightDaysAgo = new Date(2026, 11, 7, 12, 0).toISOString()
    const summary = summarizeReading(
      [session(today, 600), session(yesterday, 300), session(eightDaysAgo, 120)],
      5000,
      now
    )
    expect(summary.todaySeconds).toBe(600)
    expect(summary.weekSeconds).toBe(900)
    expect(summary.totalSeconds).toBe(5000)
  })

  it('returns fourteen local days ending today, zero-filled and oldest first', () => {
    const summary = summarizeReading(
      [session(new Date(2026, 11, 15, 9, 0).toISOString(), 60)],
      60,
      now
    )
    expect(summary.days).toHaveLength(14)
    expect(summary.days[0].date).toBe('2026-12-02')
    expect(summary.days[13]).toEqual({ date: '2026-12-15', seconds: 60 })
    expect(summary.days.slice(0, 13).every(day => day.seconds === 0)).toBe(true)
  })

  it('handles an empty history', () => {
    const summary = summarizeReading([], 0, now)
    expect(summary.todaySeconds).toBe(0)
    expect(summary.weekSeconds).toBe(0)
    expect(summary.totalSeconds).toBe(0)
  })
})

describe('formatDuration', () => {
  it('formats seconds, minutes and hours in Chinese', () => {
    expect(formatDuration(0)).toBe('0 分钟')
    expect(formatDuration(45)).toBe('45 秒')
    expect(formatDuration(300)).toBe('5 分钟')
    expect(formatDuration(3540)).toBe('59 分钟')
    expect(formatDuration(3599)).toBe('1 小时')
    expect(formatDuration(3660)).toBe('1 小时 1 分')
    expect(formatDuration(7200)).toBe('2 小时')
  })
})

describe('readingStreak', () => {
  const now = new Date(2026, 11, 15, 20, 0)
  const day = (offset: number, seconds = 60) =>
    session(new Date(2026, 11, 15 + offset, 9, 0).toISOString(), seconds)

  it('counts a streak ending today', () => {
    expect(readingStreak([day(0), day(-1), day(-2)], now)).toEqual({ current: 3, longest: 3 })
  })

  it('keeps the streak alive when only yesterday has reading', () => {
    expect(readingStreak([day(-1), day(-2)], now)).toEqual({ current: 2, longest: 2 })
  })

  it('breaks the current streak after a gap but keeps the longest run', () => {
    const streak = readingStreak(
      [day(-5), day(-4), day(-3), day(-2), day(0)],
      now
    )
    expect(streak.current).toBe(1)
    expect(streak.longest).toBe(4)
  })

  it('handles empty sessions', () => {
    expect(readingStreak([], now)).toEqual({ current: 0, longest: 0 })
  })
})

describe('readingHeatmap', () => {
  it('returns a zero-filled window ending today in local days', () => {
    const now = new Date(2026, 11, 15, 20, 0)
    const heatmap = readingHeatmap(
      [session(new Date(2026, 11, 15, 9, 0).toISOString(), 120)],
      now,
      10
    )
    expect(heatmap).toHaveLength(10)
    expect(heatmap[0].date).toBe('2026-12-06')
    expect(heatmap[9]).toEqual({ date: '2026-12-15', seconds: 120 })
    expect(heatmap[8].seconds).toBe(0)
  })
})

describe('summarizeReading extras', () => {
  it('reports month/year totals and heatmap', () => {
    const now = new Date(2026, 11, 15, 20, 0)
    const summary = summarizeReading(
      [session(new Date(2026, 11, 15, 9, 0).toISOString(), 60), session(new Date(2026, 10, 30, 9, 0).toISOString(), 30), session(new Date(2025, 11, 1, 9, 0).toISOString(), 10)],
      100,
      now
    )
    expect(summary.monthSeconds).toBe(60)
    expect(summary.yearSeconds).toBe(90)
    expect(summary.heatmap).toHaveLength(365)
    expect(summary.streak.current).toBe(1)
  })
})

describe('aggregateReading', () => {
  it('aggregates per key and sorts descending', () => {
    const items = aggregateReading(
      [session('2026-12-15T10:00:00.000Z', 30), session('2026-12-15T11:00:00.000Z', 50)],
      item => [
        { key: item.volumePath, label: 'Vol 1' },
        ...(item.seconds > 40 ? [{ key: 'tag', label: 'Action' }] : [])
      ]
    )
    expect(items[0]).toEqual({ key: '/lib/A/v1', label: 'Vol 1', seconds: 80 })
    expect(items[1]).toEqual({ key: 'tag', label: 'Action', seconds: 50 })
  })
})

describe('reading goals', () => {
  it('parses valid goals and falls back to defaults', () => {
    expect(parseReadingGoals(null)).toEqual(DEFAULT_READING_GOALS)
    expect(parseReadingGoals('{"monthlyMinutes":120,"yearlyMinutes":900}')).toEqual({
      monthlyMinutes: 120,
      yearlyMinutes: 900
    })
    expect(parseReadingGoals('not json')).toEqual(DEFAULT_READING_GOALS)
    expect(parseReadingGoals('{"monthlyMinutes":-5,"yearlyMinutes":99999999}')).toEqual({
      monthlyMinutes: 0,
      yearlyMinutes: 999999
    })
  })

  it('computes progress against a minute goal', () => {
    expect(goalProgress(1800, 60)).toEqual({
      percent: 50,
      remainingSeconds: 1800,
      reached: false,
      hasGoal: true
    })
    expect(goalProgress(7200, 60).percent).toBe(100)
    expect(goalProgress(7200, 60).reached).toBe(true)
    expect(goalProgress(7200, 0).hasGoal).toBe(false)
  })
})
