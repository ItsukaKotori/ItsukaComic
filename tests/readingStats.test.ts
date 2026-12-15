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
  tickReadingTimer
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
