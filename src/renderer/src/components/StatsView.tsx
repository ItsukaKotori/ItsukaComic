import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { LibrarySnapshot, ReadingSession } from '@shared/types'
import { comicDisplayTitle, seriesDisplayTitle } from '@shared/comicMeta'
import { getSeriesCounts, formatRelative } from '@shared/seriesView'
import {
  DEFAULT_READING_GOALS,
  READING_CHART_DAYS,
  READING_HEATMAP_DAYS,
  aggregateReading,
  formatDuration,
  goalProgress,
  localDayKey,
  readReadingGoals,
  summarizeReading,
  writeReadingGoals,
  type ReadingDay,
  type ReadingGoals,
  type ReadingSummary
} from '@shared/readingStats'
import { api } from '../api'
import { cn } from '../lib/cn'
import { CatStamp } from './CatStamp'
import { PageHeader } from './PageHeader'
import { Button } from './ui/Button'

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function MetricCard(props: {
  label: string
  mono: string
  value: string
  caption: string
  accent?: boolean
}) {
  const { label, mono, value, caption, accent } = props
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-[6px] border bg-paper-2 px-5 py-4 shadow-panel',
        accent ? 'border-tea/35' : 'border-line-2/70'
      )}
    >
      {accent && (
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[2px] bg-tea"
        />
      )}
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium tracking-[.04em] text-ink-2">
          {label}
        </span>
        <span className="font-mono text-[8px] tracking-[.18em] text-muted/80">
          {mono}
        </span>
      </div>
      <div className="mt-4 font-display text-[27px] font-semibold leading-none tracking-[.02em] text-ink">
        {value}
      </div>
      <div className="mt-2.5 text-[9.5px] text-muted">{caption}</div>
    </div>
  )
}

export function StatsView(props: {
  snapshot: LibrarySnapshot | null
  revision: number
  onOpenVolume(folderPath: string, returnFocus?: HTMLElement): void
}) {
  const { snapshot, revision, onOpenVolume } = props
  const [reading, setReading] = useState<ReadingSummary | null>(null)
  const [sessions, setSessions] = useState<ReadingSession[]>([])
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [goals, setGoals] = useState<ReadingGoals>(() =>
    readReadingGoals(window.localStorage)
  )
  const [tagColors, setTagColors] = useState<Record<string, string>>({})

  useEffect(() => {
    let active = true
    setFailed(false)
    const now = new Date()
    const since = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - (READING_HEATMAP_DAYS - 1)
    ).toISOString()
    void api
      .getReadingStats(since)
      .then(stats => {
        if (!active) return
        setReading(summarizeReading(stats.sessions, stats.totalSeconds, now))
        setSessions(stats.sessions)
      })
      .catch(() => {
        if (!active) return
        setFailed(true)
      })
    void api
      .getTagOverview()
      .then(overview => {
        if (!active) return
        const colors: Record<string, string> = {}
        for (const tag of overview) {
          if (tag.color) colors[tag.name.toLowerCase()] = tag.color
        }
        setTagColors(colors)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [reloadKey, revision])

  function updateGoal(key: keyof ReadingGoals, minutes: number): void {
    const next = {
      ...goals,
      [key]: Math.max(0, Math.min(999_999, Math.round(minutes || 0)))
    }
    setGoals(next)
    writeReadingGoals(window.localStorage, next)
  }

  const series = snapshot?.series ?? []
  const comicByPath = useMemo(
    () => new Map((snapshot?.comics ?? []).map(comic => [comic.folderPath, comic])),
    [snapshot]
  )
  const seriesByPath = useMemo(
    () => new Map(series.map(item => [item.seriesPath, item])),
    [series]
  )
  const shelfCounts = useMemo(() => getSeriesCounts(series), [series])
  const totalVolumes = useMemo(
    () => series.reduce((sum, item) => sum + item.volumes.length, 0),
    [series]
  )
  const finishedCount = useMemo(
    () =>
      (snapshot?.comics ?? []).filter(comic => comic.isFinished && !comic.isMissing)
        .length,
    [snapshot]
  )
  const finishedPercent =
    totalVolumes > 0 ? Math.min(100, Math.round((finishedCount / totalVolumes) * 100)) : 0
  const recent = sessions.slice(0, 8)
  const todaySeconds = reading?.todaySeconds ?? 0
  const weekSeconds = reading?.weekSeconds ?? 0
  const totalSeconds = reading?.totalSeconds ?? 0
  const todayKey = localDayKey(new Date())
  const days = reading?.days ?? []
  const maxDaySeconds = Math.max(1, ...days.map(day => day.seconds))
  const rangeSeconds = days.reduce((sum, day) => sum + day.seconds, 0)
  const heatmap = reading?.heatmap ?? []
  const maxHeatSeconds = Math.max(1, ...heatmap.map(day => day.seconds))
  const heatmapTotal = heatmap.reduce((sum, day) => sum + day.seconds, 0)
  const heatmapStart = heatmap[0]?.date
  let heatmapLead = 0
  if (heatmapStart) {
    const [year, month, day] = heatmapStart.split('-').map(Number)
    heatmapLead = (new Date(year, month - 1, day).getDay() + 6) % 7
  }
  const monthProgress = goalProgress(reading?.monthSeconds ?? 0, goals.monthlyMinutes)
  const yearProgress = goalProgress(reading?.yearSeconds ?? 0, goals.yearlyMinutes)
  const seriesBreakdown = useMemo(
    () =>
      aggregateReading(sessions, session => {
        const item = seriesByPath.get(session.seriesPath)
        const fallback =
          session.seriesPath.split(/[\\/]/).filter(Boolean).pop() ?? '未知系列'
        return [
          {
            key: session.seriesPath || '__unknown__',
            label: item ? seriesDisplayTitle(item) : fallback
          }
        ]
      }).slice(0, 6),
    [sessions, seriesByPath]
  )
  const tagBreakdown = useMemo(
    () =>
      aggregateReading(sessions, session => {
        const item = seriesByPath.get(session.seriesPath)
        const tags = item
          ? [...new Set(item.tags.map(tag => tag.trim()).filter(Boolean))]
          : []
        if (tags.length === 0) {
          return [{ key: '__untagged__', label: '未加标签' }]
        }
        return tags.map(tag => ({ key: tag.toLowerCase(), label: tag }))
      }).slice(0, 6),
    [sessions, seriesByPath]
  )
  const seriesBreakdownTotal = seriesBreakdown.reduce(
    (sum, item) => sum + item.seconds,
    0
  )
  const tagBreakdownTotal = tagBreakdown.reduce((sum, item) => sum + item.seconds, 0)
  const heatLevel = (day: ReadingDay): string => {
    if (day.seconds <= 0) return 'bg-line-2/50'
    const ratio = day.seconds / maxHeatSeconds
    if (ratio <= 0.25) return 'bg-tea/25'
    if (ratio <= 0.5) return 'bg-tea/45'
    if (ratio <= 0.75) return 'bg-tea/70'
    return 'bg-tea'
  }

  return (
    <div className="flex h-full animate-enter flex-col overflow-hidden paper-grain">
      <PageHeader
        eyebrow="READING LOG"
        title="阅读统计"
        meta={
          reading
            ? `今日 ${formatDuration(todaySeconds)} · 本周 ${formatDuration(weekSeconds)} · 累计 ${formatDuration(totalSeconds)}`
            : failed
              ? '阅读记录读取失败'
              : '正在读取阅读记录…'
        }
      />

      <div className="library-scroll min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-1">
        {failed && !reading ? (
          <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 rounded-[6px] border border-line-2/70 bg-paper-2/60 text-center">
            <p role="alert" className="text-[12px] text-tea">
              无法读取阅读记录。
            </p>
            <Button variant="outline" className="h-8 text-[10.5px]" onClick={() => setReloadKey(key => key + 1)}>
              重试
            </Button>
          </div>
        ) : !reading ? (
          <div className="flex min-h-[300px] items-center justify-center rounded-[6px] border border-line-2/70 bg-paper-2/60">
            <span className="font-display text-[13px] tracking-[.08em] text-muted">
              正在整理阅读记录…
            </span>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
              <MetricCard
                label="今日"
                mono="TODAY"
                value={formatDuration(todaySeconds)}
                caption={`${todayKey} · 自 0 点起`}
                accent
              />
              <MetricCard
                label="连续阅读"
                mono="STREAK"
                value={`${reading.streak.current} 天`}
                caption={`最长 ${reading.streak.longest} 天`}
              />
              <MetricCard
                label="本周"
                mono="7 DAYS"
                value={formatDuration(weekSeconds)}
                caption="最近 7 天（含今天）"
              />
              <MetricCard
                label="累计"
                mono="ALL TIME"
                value={formatDuration(totalSeconds)}
                caption="全部历史阅读时长"
              />
              <MetricCard
                label="读完"
                mono="FINISHED"
                value={`${finishedCount} 卷`}
                caption={totalVolumes > 0 ? `共 ${totalVolumes} 卷` : '已读完的卷数'}
              />
            </div>

            <section
              aria-labelledby="stats-goal-heading"
              className="mt-5 rounded-[6px] border border-line-2/70 bg-paper-2 px-5 py-4 shadow-panel"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                    READING GOALS
                  </div>
                  <h2
                    id="stats-goal-heading"
                    className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                  >
                    阅读目标
                  </h2>
                </div>
                <p className="text-[10px] text-muted">
                  目标只保存在本机偏好中，分钟数填 0 表示不设目标。
                </p>
              </div>
              <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-2">
                {(
                  [
                    {
                      key: 'monthlyMinutes' as const,
                      label: '本月目标',
                      seconds: reading.monthSeconds,
                      progress: monthProgress
                    },
                    {
                      key: 'yearlyMinutes' as const,
                      label: '本年目标',
                      seconds: reading.yearSeconds,
                      progress: yearProgress
                    }
                  ]
                ).map(item => (
                  <div key={item.key} className="min-w-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[11px] font-medium text-ink-2">
                        {item.label}
                      </span>
                      <span className="font-mono text-[9px] tabular-nums text-muted">
                        已读 {formatDuration(item.seconds)}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
                      <div
                        className={cn(
                          'h-full rounded-full transition-[width]',
                          item.progress.reached ? 'bg-tea' : 'bg-ink/25'
                        )}
                        style={{ width: `${Math.max(0, item.progress.percent)}%` }}
                      />
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-[10px] text-muted">
                        目标
                        <input
                          type="number"
                          min={0}
                          max={999999}
                          step={10}
                          inputMode="numeric"
                          value={goals[item.key]}
                          onChange={event =>
                            updateGoal(item.key, Number(event.target.value))
                          }
                          aria-label={`${item.label}分钟数`}
                          className="w-[72px] rounded-[4px] border border-line-2/80 bg-paper px-2 py-1 font-mono text-[10px] tabular-nums text-ink outline-none focus:border-tea"
                        />
                        分钟
                      </label>
                      <span className="font-mono text-[9px] tabular-nums text-muted">
                        {!item.progress.hasGoal
                          ? '未设目标'
                          : item.progress.reached
                            ? `已达成 · ${Math.round(item.progress.percent)}%`
                            : `${Math.round(item.progress.percent)}% · 还差 ${formatDuration(item.progress.remainingSeconds)}`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section
              aria-labelledby="stats-chart-heading"
              className="mt-5 rounded-[6px] border border-line-2/70 bg-paper-2 px-5 py-4 shadow-panel"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div>
                  <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                    LAST {READING_CHART_DAYS} DAYS
                  </div>
                  <h2
                    id="stats-chart-heading"
                    className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                  >
                    最近 14 天
                  </h2>
                </div>
                <p className="text-[10.5px] text-muted">
                  合计 {formatDuration(rangeSeconds)}
                </p>
              </div>

              <div className="relative mt-5">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 flex h-[136px] flex-col justify-between"
                >
                  {[0, 1, 2, 3].map(line => (
                    <span key={line} className="block border-t border-line/70" />
                  ))}
                </div>
                <div
                  role="img"
                  aria-label={`最近 ${READING_CHART_DAYS} 天每天的阅读时长`}
                  className="relative flex gap-1.5 sm:gap-2"
                >
                  {days.map(day => {
                    const isToday = day.date === todayKey
                    const label = isToday ? '今天' : day.date.slice(5)
                    const ratio = day.seconds / maxDaySeconds
                    return (
                      <div
                        key={day.date}
                        className="flex min-w-0 flex-1 flex-col items-center"
                      >
                        <div
                          title={`${day.date} · ${formatDuration(day.seconds)}`}
                          className="flex h-[136px] w-full items-end justify-center"
                        >
                          <div
                            className={cn(
                              'w-full max-w-[26px] rounded-t-[2px] transition-colors',
                              isToday
                                ? 'bg-tea'
                                : day.seconds > 0
                                  ? 'bg-ink/25 hover:bg-tea/60'
                                  : 'bg-line-2/70'
                            )}
                            style={{
                              height:
                                day.seconds > 0
                                  ? `${Math.max(5, ratio * 100)}%`
                                  : '2px'
                            }}
                          />
                        </div>
                        <span
                          className={cn(
                            'mt-2 h-4 whitespace-nowrap font-mono text-[8px] tracking-[.02em]',
                            isToday ? 'text-tea' : 'text-muted/80'
                          )}
                        >
                          {label}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            </section>

            <section
              aria-labelledby="stats-heatmap-heading"
              className="mt-5 rounded-[6px] border border-line-2/70 bg-paper-2 px-5 py-4 shadow-panel"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div>
                  <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                    LAST 12 MONTHS
                  </div>
                  <h2
                    id="stats-heatmap-heading"
                    className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                  >
                    年度阅读热力图
                  </h2>
                </div>
                <div className="flex items-center gap-3 text-[10px] text-muted">
                  <span>近一年合计 {formatDuration(heatmapTotal)}</span>
                  <span className="flex items-center gap-1" aria-hidden="true">
                    少
                    {['bg-line-2/50', 'bg-tea/25', 'bg-tea/45', 'bg-tea/70', 'bg-tea'].map(
                      tone => (
                        <span
                          key={tone}
                          className={cn('size-[9px] rounded-[2px]', tone)}
                        />
                      )
                    )}
                    多
                  </span>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto border-t border-line pb-1 pt-4">
                <div
                  role="img"
                  aria-label="近一年每天阅读时长热力图"
                  className="grid w-max grid-flow-col grid-rows-7 gap-[3px]"
                >
                  {Array.from({ length: heatmapLead }).map((_, index) => (
                    <span
                      key={`lead-${index}`}
                      aria-hidden="true"
                      className="size-[10px] rounded-[2px] bg-transparent"
                    />
                  ))}
                  {heatmap.map(day => (
                    <span
                      key={day.date}
                      title={`${day.date} · ${formatDuration(day.seconds)}`}
                      className={cn('size-[10px] rounded-[2px]', heatLevel(day))}
                    />
                  ))}
                </div>
              </div>
            </section>

            <div className="mt-5 grid gap-5 lg:grid-cols-2">
              {[
                {
                  id: 'series',
                  title: '按系列',
                  mono: 'BY SERIES',
                  items: seriesBreakdown,
                  total: seriesBreakdownTotal,
                  colorFor: () => undefined as string | undefined
                },
                {
                  id: 'tags',
                  title: '按标签',
                  mono: 'BY TAG',
                  items: tagBreakdown,
                  total: tagBreakdownTotal,
                  colorFor: (key: string) => tagColors[key]
                }
              ].map(group => (
                <section
                  key={group.id}
                  aria-labelledby={`stats-breakdown-${group.id}`}
                  className="min-w-0 rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel"
                >
                  <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                    {group.mono}
                  </div>
                  <h2
                    id={`stats-breakdown-${group.id}`}
                    className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                  >
                    {group.title}
                  </h2>
                  {group.items.length === 0 ? (
                    <p className="mt-4 border-t border-line pt-4 text-[10.5px] text-muted">
                      暂无足够阅读记录。
                    </p>
                  ) : (
                    <div className="mt-4 space-y-3 border-t border-line pt-4">
                      {group.items.map(item => {
                        const percent =
                          group.total > 0 ? (item.seconds / group.total) * 100 : 0
                        const color = group.colorFor(item.key)
                        return (
                          <div key={item.key}>
                            <div className="flex items-center justify-between gap-3 text-[10.5px]">
                              <span className="flex min-w-0 items-center gap-1.5 text-ink-2">
                                {group.id === 'tags' && (
                                  <span
                                    aria-hidden="true"
                                    className="size-2 flex-none rounded-full border border-line-2/70"
                                    style={{
                                      backgroundColor: color ?? 'transparent'
                                    }}
                                  />
                                )}
                                <span className="truncate">{item.label}</span>
                              </span>
                              <span className="flex-none font-mono text-[9px] tabular-nums text-muted">
                                {formatDuration(item.seconds)} · {Math.round(percent)}%
                              </span>
                            </div>
                            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${Math.max(2, percent)}%`,
                                  backgroundColor: color ?? 'var(--color-tea, #9a6b4f)'
                                }}
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              ))}
            </div>

            <div className="mt-5 grid gap-5 xl:grid-cols-[1.3fr_1fr]">
              <section
                aria-labelledby="stats-recent-heading"
                className="min-w-0 rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                      RECENT
                    </div>
                    <h2
                      id="stats-recent-heading"
                      className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                    >
                      最近阅读
                    </h2>
                  </div>
                  <span className="font-mono text-[9px] text-muted">
                    近一年
                  </span>
                </div>

                {recent.length === 0 ? (
                  <div className="mt-4 flex min-h-[210px] flex-col items-center justify-center rounded-[4px] border border-dashed border-line px-6 py-8 text-center">
                    <CatStamp className="size-10" />
                    <p className="mt-4 text-[11.5px] text-ink-2">还没有阅读记录</p>
                    <p className="mt-1.5 max-w-[300px] text-[10px] leading-5 text-muted">
                      打开任意一卷开始阅读，阅读器可见且窗口聚焦时的时长会记在这里。
                    </p>
                  </div>
                ) : (
                  <ul className="mt-4 divide-y divide-line border-t border-line">
                    {recent.map((item, index) => {
                      const volume = comicByPath.get(item.volumePath)
                      const seriesItem = seriesByPath.get(item.seriesPath)
                      const title = volume
                        ? comicDisplayTitle(volume)
                        : (item.volumePath.split(/[\\/]/).filter(Boolean).pop() ??
                          item.volumePath)
                      const seriesTitle = seriesItem
                        ? seriesDisplayTitle(seriesItem)
                        : ''
                      const canOpen = Boolean(
                        volume && !volume.isMissing && !volume.issue
                      )
                      const unavailable = volume
                        ? volume.isMissing
                          ? '已丢失'
                          : '无法打开'
                        : '已移除'
                      const label = `${seriesTitle ? `${seriesTitle} · ` : ''}${title}`
                      return (
                        <li key={`${item.startedAt}-${index}`}>
                          <button
                            type="button"
                            disabled={!canOpen}
                            onClick={event =>
                              canOpen && onOpenVolume(item.volumePath, event.currentTarget)
                            }
                            aria-label={
                              canOpen ? `打开 ${label}` : `${label}，${unavailable}`
                            }
                            title={canOpen ? '打开这一卷' : item.volumePath}
                            className={cn(
                              'group flex w-full items-center gap-3 py-2.5 text-left transition-colors',
                              canOpen ? 'hover:bg-ink/[.03]' : 'cursor-default'
                            )}
                          >
                            <span className="w-5 flex-none font-mono text-[9px] text-muted/70">
                              {twoDigits(index + 1)}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span
                                className={cn(
                                  'block truncate text-[12px] transition-colors',
                                  canOpen
                                    ? 'text-ink-2 group-hover:text-ink'
                                    : 'text-muted'
                                )}
                              >
                                {seriesTitle ? `${seriesTitle} · ` : ''}
                                {title}
                              </span>
                              <span className="mt-0.5 block truncate font-mono text-[9px] text-muted/75">
                                {formatRelative(item.endedAt)}
                              </span>
                            </span>
                            {!canOpen && (
                              <span className="flex-none text-[9.5px] text-muted">
                                {unavailable}
                              </span>
                            )}
                            <span className="flex-none font-mono text-[10px] tabular-nums text-ink-2">
                              {formatDuration(item.seconds)}
                            </span>
                            {canOpen && (
                              <ArrowUpRight
                                aria-hidden="true"
                                strokeWidth={1.8}
                                className="size-3 flex-none text-muted opacity-0 transition-opacity group-hover:opacity-100"
                              />
                            )}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>

              <section
                aria-labelledby="stats-shelf-heading"
                className="min-w-0 rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                      SHELF
                    </div>
                    <h2
                      id="stats-shelf-heading"
                      className="mt-1 font-display text-[18px] font-semibold tracking-[.05em] text-ink"
                    >
                      书架概览
                    </h2>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 border-t border-line pt-4">
                  <div>
                    <div className="font-mono text-[8px] tracking-[.18em] text-muted">
                      SERIES
                    </div>
                    <div className="mt-1.5 font-display text-[22px] font-semibold leading-none text-ink">
                      {shelfCounts.total}
                    </div>
                    <div className="mt-1 text-[9.5px] text-muted">个系列</div>
                  </div>
                  <div>
                    <div className="font-mono text-[8px] tracking-[.18em] text-muted">
                      VOLUMES
                    </div>
                    <div className="mt-1.5 font-display text-[22px] font-semibold leading-none text-ink">
                      {totalVolumes}
                    </div>
                    <div className="mt-1 text-[9.5px] text-muted">卷</div>
                  </div>
                  <div>
                    <div className="font-mono text-[8px] tracking-[.18em] text-muted">
                      READING
                    </div>
                    <div className="mt-1.5 font-display text-[22px] font-semibold leading-none text-ink">
                      {shelfCounts.reading}
                    </div>
                    <div className="mt-1 text-[9.5px] text-muted">个在读系列</div>
                  </div>
                  <div>
                    <div className="font-mono text-[8px] tracking-[.18em] text-muted">
                      FINISHED
                    </div>
                    <div className="mt-1.5 font-display text-[22px] font-semibold leading-none text-ink">
                      {finishedCount}
                    </div>
                    <div className="mt-1 text-[9.5px] text-muted">卷已读完</div>
                  </div>
                </div>

                <div className="mt-5">
                  <div className="flex items-baseline justify-between gap-3 text-[10px] text-muted">
                    <span>书架读完进度</span>
                    <span className="font-mono text-[9px] tabular-nums">
                      {finishedCount} / {totalVolumes} 卷
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full rounded-full bg-tea transition-[width]"
                      style={{ width: `${finishedPercent}%` }}
                    />
                  </div>
                </div>
              </section>
            </div>

            <p className="mt-5 text-[10px] leading-[1.8] text-muted">
              计时只在阅读器可见且窗口聚焦时累计；单次采样最多 60 秒，不足 5 秒的片段不记录。临时压缩包不计入统计；按系列/标签统计使用最近一年记录。
            </p>
          </>
        )}
      </div>
    </div>
  )
}
