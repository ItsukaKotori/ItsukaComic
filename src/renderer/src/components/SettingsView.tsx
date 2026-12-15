import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Archive,
  Download,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react'
import type {
  BackupEntry,
  CacheStatus,
  LibrarySnapshot,
  ReadingSession
} from '@shared/types'
import { comicDisplayTitle, seriesDisplayTitle } from '@shared/comicMeta'
import {
  READING_CHART_DAYS,
  formatDuration,
  startOfLocalDay,
  summarizeReading,
  type ReadingSummary
} from '@shared/readingStats'
import {
  CACHE_LIMIT_OPTIONS,
  applyPreferences,
  backupStats,
  cacheLimitLabel,
  collectPreferences,
  formatBackupDate,
  formatBytes,
  isPreRestoreBackup
} from '@shared/backup'
import { countSeriesByFolder, formatRelative } from '@shared/seriesView'
import { parseReleaseNotes } from '@shared/releaseNotes'
import changelogText from '../../../../CHANGELOG.md?raw'
import { api } from '../api'
import { cn } from '../lib/cn'
import type { UpdateController } from '../lib/useUpdateStatus'
import { CatStamp } from './CatStamp'
import { ConfirmDialog } from './ConfirmDialog'
import { ReleaseNotesDialog } from './ReleaseNotesDialog'
import { Button } from './ui/Button'

interface PendingRestore {
  path: string
  createdAt: string
  appVersion: string
  seriesCount: number
  volumeCount: number
  bookmarkCount: number
  preRestore: boolean
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

function formatPublishedAt(value: string): string {
  const datePart = /^\d{4}-\d{2}-\d{2}/.exec(value)
  if (datePart) return datePart[0]
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().slice(0, 10)
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const CLOSE_ANIMATION_MS = 300

export function SettingsView(props: {
  snapshot: LibrarySnapshot | null
  update: UpdateController
  onClose(): void
  onLibraryRestored(): void
}) {
  const { snapshot, update, onClose, onLibraryRestored } = props
  const folders = snapshot?.watchedFolders ?? []
  const updateStatus = update.status
  const latest = updateStatus?.latest
  const downloaded = updateStatus?.downloaded
  const progress = updateStatus?.download
  const checking = updateStatus?.phase === 'checking'
  const downloading =
    updateStatus?.phase === 'downloading' || progress !== undefined
  const autoCheck = updateStatus?.autoCheck ?? true
  const downloadedMatchesLatest =
    latest !== undefined &&
    downloaded !== undefined &&
    downloaded.tag === latest.tag
  const downloadPercent =
    progress && progress.total !== null && progress.total > 0
      ? Math.min(100, Math.round((progress.received / progress.total) * 100))
      : null
  // 只播报阶段变化,不播报下载百分比:进度每秒变化多次,会淹没屏幕阅读器。
  const liveMessage = ((): string => {
    if (updateStatus?.error) return updateStatus.error
    switch (updateStatus?.phase) {
      case 'checking':
        return '正在检查更新'
      case 'up-to-date':
        return '当前已是最新版本'
      case 'available':
        return latest ? `发现新版本 ${latest.tag}` : ''
      case 'downloading':
        return '正在下载更新'
      case 'downloaded':
        return downloaded ? `已下载 ${downloaded.tag}` : '更新已下载'
      default:
        return ''
    }
  })()
  const [closing, setClosing] = useState(false)
  const [confirmingFolder, setConfirmingFolder] = useState<string | null>(null)
  const [confirmingMissing, setConfirmingMissing] = useState(false)
  const [notesView, setNotesView] = useState<'release' | 'changelog' | null>(null)
  const [backups, setBackups] = useState<BackupEntry[] | null>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupError, setBackupError] = useState<string | null>(null)
  const [backupNotice, setBackupNotice] = useState<string | null>(null)
  const [showAllBackups, setShowAllBackups] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [pendingRestore, setPendingRestore] = useState<PendingRestore | null>(null)
  const [reading, setReading] = useState<ReadingSummary | null>(null)
  const [recentSessions, setRecentSessions] = useState<ReadingSession[]>([])
  const [cache, setCache] = useState<CacheStatus | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [cacheError, setCacheError] = useState<string | null>(null)
  const [cacheNotice, setCacheNotice] = useState<string | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const statusRef = useRef<HTMLDivElement>(null)
  const lastFocusedRef = useRef<HTMLElement | null>(null)

  const counts = useMemo(
    () => countSeriesByFolder(snapshot?.series ?? [], folders),
    [folders, snapshot]
  )
  const missingCount = useMemo(
    () => snapshot?.comics.filter(comic => comic.isMissing).length ?? 0,
    [snapshot]
  )
  const finishedCount = useMemo(
    () => snapshot?.comics.filter(comic => comic.isFinished && !comic.isMissing).length ?? 0,
    [snapshot]
  )
  const maxDaySeconds = Math.max(1, ...(reading?.days.map(day => day.seconds) ?? [1]))
  // 正文不变就不重新解析:更新状态每次变化都会重画设置面板
  const changelogBlocks = useMemo(
    () => parseReleaseNotes(changelogText),
    [changelogText]
  )
  const releaseBlocks = useMemo(
    () => parseReleaseNotes(latest?.notes ?? ''),
    [latest?.notes]
  )

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current)
    }
  }, [])

  async function refreshBackups(): Promise<void> {
    try {
      setBackups(await api.listBackups())
    } catch {
      setBackupError('无法读取备份列表。')
    }
  }

  async function refreshCache(): Promise<void> {
    try {
      setCache(await api.getCacheStatus())
    } catch {
      setCacheError('无法读取缓存状态。')
    }
  }

  async function refreshReading(): Promise<void> {
    try {
      const now = new Date()
      const since = startOfLocalDay(
        new Date(now.getTime() - (READING_CHART_DAYS - 1) * 86_400_000)
      ).toISOString()
      const stats = await api.getReadingStats(since)
      setReading(summarizeReading(stats.sessions, stats.totalSeconds, now))
      setRecentSessions(stats.sessions.slice(0, 5))
    } catch {
      setReading(null)
      setRecentSessions([])
    }
  }

  useEffect(() => {
    void refreshReading()
    void refreshBackups()
    void refreshCache()
  }, [])

  function currentPreferences(): Record<string, string> {
    try {
      return collectPreferences(localStorage)
    } catch {
      return {}
    }
  }

  function errorText(reason: unknown, fallback: string): string {
    const text = String(reason ?? '').trim()
    return text.length > 0 ? text : fallback
  }

  async function createBackup(): Promise<void> {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    try {
      const entry = await api.createBackup(currentPreferences())
      setBackupNotice(`已创建备份 ${entry.fileName}`)
      await refreshBackups()
    } catch (reason) {
      setBackupError(errorText(reason, '创建备份失败，请重试。'))
    } finally {
      setBackupBusy(false)
    }
  }

  async function pickRestore(): Promise<void> {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    try {
      const inspection = await api.pickBackupFile()
      if (!inspection) return
      const manifest = inspection.manifest
      setPendingRestore({
        path: inspection.path,
        createdAt: manifest.createdAt,
        appVersion: manifest.appVersion,
        seriesCount: manifest.seriesCount,
        volumeCount: manifest.volumeCount,
        bookmarkCount: manifest.bookmarkCount,
        preRestore: false
      })
    } catch (reason) {
      setBackupError(errorText(reason, '这个备份无法读取或校验失败。'))
    } finally {
      setBackupBusy(false)
    }
  }

  function askRestore(entry: BackupEntry): void {
    setBackupError(null)
    setBackupNotice(null)
    setPendingRestore({
      path: entry.path,
      createdAt: entry.createdAt,
      appVersion: entry.appVersion,
      seriesCount: entry.seriesCount,
      volumeCount: entry.volumeCount,
      bookmarkCount: entry.bookmarkCount,
      preRestore: isPreRestoreBackup(entry)
    })
  }

  async function restore(pending: PendingRestore): Promise<void> {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    try {
      const result = await api.restoreBackup(pending.path, currentPreferences())
      try {
        applyPreferences(localStorage, result.preferences)
      } catch {
        // localStorage 不可用时仅保留本次会话状态
      }
      onLibraryRestored()
      const safety = result.safetyBackup
        ? `安全备份 ${result.safetyBackup.fileName}`
        : result.safetyBackupDir
          ? '安全备份（原始文件）'
          : ''
      setBackupNotice(
        `已恢复备份${safety ? `；${safety}` : ''}`
      )
      await Promise.all([refreshBackups(), refreshCache()])
    } catch (reason) {
      setBackupError(errorText(reason, '恢复失败。'))
    } finally {
      setBackupBusy(false)
    }
  }

  async function removeBackup(path: string): Promise<void> {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError(null)
    setBackupNotice(null)
    try {
      await api.deleteBackup(path)
      setConfirmDelete(null)
      await refreshBackups()
    } catch (reason) {
      setBackupError(errorText(reason, '删除备份失败。'))
    } finally {
      setBackupBusy(false)
    }
  }

  async function revealBackup(path: string): Promise<void> {
    try {
      await api.revealBackup(path)
    } catch (reason) {
      setBackupError(errorText(reason, '无法在 Finder 中显示。'))
    }
  }

  async function changeCacheLimit(limitBytes: number): Promise<void> {
    if (cacheBusy) return
    const before = cache?.bytes ?? 0
    setCacheBusy(true)
    setCacheError(null)
    setCacheNotice(null)
    try {
      const status = await api.setCacheLimit(limitBytes)
      setCache(status)
      const freed = before - status.bytes
      setCacheNotice(
        freed > 0
          ? `容量上限已设为 ${cacheLimitLabel(limitBytes)}，已释放 ${formatBytes(freed)}`
          : `容量上限已设为 ${cacheLimitLabel(limitBytes)}`
      )
    } catch (reason) {
      setCacheError(errorText(reason, '无法修改缓存上限。'))
    } finally {
      setCacheBusy(false)
    }
  }

  async function clearCache(): Promise<void> {
    if (cacheBusy) return
    setCacheBusy(true)
    setCacheError(null)
    setCacheNotice(null)
    try {
      const result = await api.clearCache()
      setCache(result.status)
      setCacheNotice(
        result.removedFiles > 0
          ? `已清理 ${result.removedFiles} 个文件，释放 ${formatBytes(result.freedBytes)}`
          : '缓存已经是空的'
      )
    } catch (reason) {
      setCacheError(errorText(reason, '清空缓存失败。'))
    } finally {
      setCacheBusy(false)
    }
  }

  // 记录更新区里最后获得焦点的控件,状态切换导致它消失时把焦点接回来
  const trackFocus = (event: FocusEvent<HTMLDivElement>): void => {
    lastFocusedRef.current = event.target instanceof HTMLElement ? event.target : null
  }

  useLayoutEffect(() => {
    const root = statusRef.current
    if (!root) return
    const active = document.activeElement
    if (active instanceof HTMLElement && root.contains(active)) return
    // 焦点被用户移到了更新区之外的其它控件:不再接管
    if (active instanceof HTMLElement && active !== document.body) {
      lastFocusedRef.current = null
      return
    }
    const last = lastFocusedRef.current
    if (!last) return
    const gone =
      !last.isConnected || (last instanceof HTMLButtonElement && last.disabled)
    if (!gone) return
    // 上次聚焦的控件被卸载或禁用(取消/重试/下载后卡片重建):
    // 交给区内下一个可用按钮;暂时没有可用的就保留记录,等结果卡片出现再接管
    const next = root.querySelector<HTMLButtonElement>('button:not([disabled])')
    if (next) {
      lastFocusedRef.current = null
      next.focus()
    }
  }, [updateStatus])

  function requestClose(): void {
    if (closing) return
    setClosing(true)
    closeTimer.current = setTimeout(() => {
      onClose()
      requestAnimationFrame(() => document.getElementById('settings-trigger')?.focus())
    }, CLOSE_ANIMATION_MS)
  }

  async function removeFolder(folder: string): Promise<void> {
    await api.removeWatchedFolder(folder)
    setConfirmingFolder(null)
  }

  async function cleanMissing(): Promise<void> {
    await api.removeMissingComics()
    setConfirmingMissing(false)
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) requestClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px]',
            closing ? 'animate-fade-out' : 'data-[state=open]:animate-fade-in'
          )}
        />
        <Dialog.Content
          className={cn(
            'paper-grain fixed right-0 top-0 z-40 flex h-full w-[460px] max-w-[calc(100vw-24px)] flex-col border-l border-line-2 bg-paper-2 px-[38px] pb-[26px] pt-[34px] shadow-sheet',
            closing ? 'animate-sheet-out' : 'data-[state=open]:animate-sheet-in'
          )}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="mb-2 font-mono text-[8.5px] tracking-[.2em] text-muted">
                MY SHELF
              </div>
              <Dialog.Title className="font-display text-[28px] font-semibold leading-none tracking-[.05em] text-ink">
                书架设置
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭设置">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 max-w-[330px] text-[11.5px] leading-[1.75] text-muted">
            监控下列文件夹。一个系列文件夹下，每个直接包含图片的子文件夹、单个 PDF 或单个 EPUB 都会被识别为一卷；文件夹本身直接包含这些内容时视为单卷系列。
          </Dialog.Description>

          {missingCount > 0 && (
            <div className="mt-4 rounded-[3px] border border-line bg-paper-3 px-3 py-2.5 text-[9.5px] leading-5 text-muted">
              {!confirmingMissing ? (
                <div className="flex items-center justify-between gap-3">
                  <span>
                    <strong className="font-semibold text-ink-2">
                      {missingCount} 卷
                    </strong>
                    的文件夹已丢失
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingMissing(true)}
                    className="flex-none text-tea transition-colors hover:text-tea-hi hover:underline underline-offset-2"
                  >
                    清理记录
                  </button>
                </div>
              ) : (
                <>
                  <p>只移除书架记录，不删除磁盘文件；进度和元数据会一起删除。</p>
                  <div className="mt-2 flex justify-end gap-4">
                    <button
                      type="button"
                      onClick={() => setConfirmingMissing(false)}
                      className="text-muted transition-colors hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void cleanMissing()}
                      className="text-tea transition-colors hover:text-tea-hi"
                    >
                      确认清理
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="mt-6 flex-1 overflow-y-auto">
            <ul>
              {folders.map(folder => (
                <li key={folder} className="border-b border-line first:border-t">
                  <div className="flex items-center gap-3 py-3.5">
                    <Folder
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-[18px] flex-none text-tea/80"
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[12.5px] leading-snug text-ink"
                        title={folder}
                      >
                        {folderName(folder)}
                      </span>
                      <span
                        className="mt-0.5 block truncate font-mono text-[9px] text-muted"
                        title={folder}
                      >
                        {folder}
                      </span>
                    </span>
                    <span className="flex flex-none flex-col items-end gap-1">
                      <span className="text-[10px] text-muted">
                        {counts.get(folder) ?? 0} 本
                      </span>
                      {confirmingFolder !== folder ? (
                        <button
                          type="button"
                          onClick={() => setConfirmingFolder(folder)}
                          aria-label={`移除 ${folderName(folder)}`}
                          className="text-[10px] text-tea/80 transition-colors hover:text-tea hover:underline underline-offset-2"
                        >
                          移除
                        </button>
                      ) : (
                        <span className="flex items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setConfirmingFolder(null)}
                            aria-label={`取消移除 ${folderName(folder)}`}
                            className="text-muted transition-colors hover:text-ink"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeFolder(folder)}
                            aria-label={`确认移除 ${folderName(folder)}`}
                            className="text-tea transition-colors hover:text-tea-hi"
                          >
                            确认
                          </button>
                        </span>
                      )}
                    </span>
                  </div>
                  {confirmingFolder === folder && (
                    <p className="pb-3 text-[9.5px] leading-5 text-muted">
                      会同时移除该文件夹下的系列记录（仍被其他监控文件夹覆盖的除外），不会删除磁盘文件。
                    </p>
                  )}
                </li>
              ))}
              {folders.length === 0 && (
                <li className="border-y border-line py-6 text-center text-[11px] text-muted">
                  还没有监控文件夹
                </li>
              )}
            </ul>

            <Button
              variant="ink"
              className="mt-5 w-full"
              onClick={() => void api.addWatchedFolder()}
            >
              <Plus aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
              添加监控文件夹
            </Button>

            <div className="mt-4 flex items-center gap-2 rounded-[3px] border border-line bg-paper-3 px-3 py-2.5 text-[9.5px] leading-5 text-muted">
              <span className="size-1.5 flex-none rounded-full bg-tea" />
              <span>
                <strong className="font-semibold text-ink-2">自动扫描已开启</strong>
                {' · '}文件夹变化会实时更新书架
              </span>
            </div>

            <section
              aria-labelledby="settings-reading-heading"
              className="mt-7 border-t border-line pt-5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="settings-reading-heading"
                  className="font-display text-[16px] font-semibold tracking-[.08em] text-ink"
                >
                  阅读统计
                </h2>
                <span className="font-mono text-[9px] text-muted">
                  {reading ? `今日 ${formatDuration(reading.todaySeconds)}` : ''}
                </span>
              </div>
              {reading ? (
                <>
                  <p className="mt-2 text-[10.5px] leading-5 text-ink-2">
                    本周 {formatDuration(reading.weekSeconds)}
                    <span className="mx-1.5 text-muted">·</span>
                    累计 {formatDuration(reading.totalSeconds)}
                    <span className="mx-1.5 text-muted">·</span>
                    读完 {finishedCount} 卷
                  </p>
                  <div
                    role="img"
                    aria-label={`最近 ${READING_CHART_DAYS} 天每天的阅读时长`}
                    className="mt-3 flex h-12 items-end gap-[3px]"
                  >
                    {reading.days.map(day => (
                      <div
                        key={day.date}
                        title={`${day.date} · ${formatDuration(day.seconds)}`}
                        className="flex-1 rounded-[1px] bg-tea/70 transition-[height]"
                        style={{
                          height: day.seconds > 0 ? `${Math.max(8, (day.seconds / maxDaySeconds) * 100)}%` : '2px',
                          opacity: day.seconds > 0 ? 1 : 0.25
                        }}
                      />
                    ))}
                  </div>
                  <div className="mt-1 flex justify-between font-mono text-[8px] text-muted/70">
                    <span>{reading.days[0]?.date.slice(5)}</span>
                    <span>今天</span>
                  </div>
                  {recentSessions.length > 0 && (
                    <ul className="mt-3 divide-y divide-line border-y border-line">
                      {recentSessions.map((item, index) => {
                        const volume = snapshot?.comics.find(
                          comic => comic.folderPath === item.volumePath
                        )
                        const series = snapshot?.series.find(
                          entry => entry.seriesPath === item.seriesPath
                        )
                        const title = volume
                          ? comicDisplayTitle(volume)
                          : item.volumePath.split(/[\\/]/).filter(Boolean).pop() ?? item.volumePath
                        return (
                          <li
                            key={`${item.startedAt}-${index}`}
                            className="flex items-baseline justify-between gap-3 py-1.5 text-[9.5px]"
                          >
                            <span className="min-w-0 truncate text-ink-2">
                              {series ? `${seriesDisplayTitle(series)} · ` : ''}
                              {title}
                            </span>
                            <span className="flex-none text-muted">
                              {formatRelative(item.endedAt)} · {formatDuration(item.seconds)}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </>
              ) : (
                <p className="mt-2 text-[10px] text-muted">正在读取阅读统计…</p>
              )}
            </section>

            <section
              aria-labelledby="settings-backup-heading"
              className="mt-7 border-t border-line pt-5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="settings-backup-heading"
                  className="font-display text-[16px] font-semibold tracking-[.08em] text-ink"
                >
                  备份与恢复
                </h2>
                <span className="font-mono text-[9px] text-muted">
                  {backups ? `${backups.length} 份备份` : ''}
                </span>
              </div>
              <p className="mt-2 text-[10px] leading-5 text-muted">
                备份阅读进度、标签、书签、隐藏页、卷顺序和偏好设置；漫画文件本身不在备份里。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="ink"
                  className="h-8 gap-1.5 px-2.5 text-[10.5px]"
                  disabled={backupBusy}
                  onClick={() => void createBackup()}
                >
                  <Archive aria-hidden="true" strokeWidth={1.7} className="size-3" />
                  {backupBusy ? '处理中…' : '立即备份'}
                </Button>
                <Button
                  variant="ghost"
                  className="h-8 gap-1.5 border border-line px-2.5 text-[10.5px]"
                  disabled={backupBusy}
                  onClick={() => void pickRestore()}
                >
                  <RotateCcw aria-hidden="true" strokeWidth={1.7} className="size-3" />
                  从文件恢复…
                </Button>
              </div>
              {(backupError || backupNotice) && (
                <p
                  role="status"
                  className={cn(
                    'mt-2 rounded-[3px] border px-2.5 py-2 text-[10px] leading-[1.7]',
                    backupError
                      ? 'border-tea/30 bg-tea/[.05] text-tea'
                      : 'border-line bg-paper-3 text-muted'
                  )}
                >
                  {backupError ?? backupNotice}
                </p>
              )}

              <ul className="mt-3 divide-y divide-line border-y border-line">
                {(showAllBackups ? backups : backups?.slice(0, 5))?.map(entry => (
                  <li key={entry.path} className="py-2.5" title={entry.fileName}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="flex flex-wrap items-baseline gap-2 text-[10.5px] text-ink-2">
                        {formatBackupDate(entry.createdAt)}
                        {isPreRestoreBackup(entry) && (
                          <span className="rounded-[2px] border border-line px-1 py-0.5 font-mono text-[8px] tracking-[.04em] text-muted">
                            恢复前自动备份
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[9px] text-muted">
                        {formatBytes(entry.sizeBytes)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[9.5px] text-muted">
                        {backupStats(entry)} · v{entry.appVersion}
                      </span>
                      <span className="flex flex-none items-center gap-2.5 text-[9.5px]">
                        <button
                          type="button"
                          disabled={backupBusy}
                          onClick={() => void revealBackup(entry.path)}
                          className="text-muted transition-colors hover:text-ink disabled:opacity-40"
                        >
                          定位
                        </button>
                        <button
                          type="button"
                          disabled={backupBusy}
                          onClick={() => askRestore(entry)}
                          className="text-muted transition-colors hover:text-ink disabled:opacity-40"
                        >
                          恢复
                        </button>
                        {confirmDelete === entry.path ? (
                          <>
                            <button
                              type="button"
                              disabled={backupBusy}
                              onClick={() => void removeBackup(entry.path)}
                              className="text-tea transition-colors hover:text-tea-hi disabled:opacity-40"
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(null)}
                              className="text-muted transition-colors hover:text-ink"
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={backupBusy}
                            onClick={() => setConfirmDelete(entry.path)}
                            aria-label={`删除备份 ${entry.fileName}`}
                            className="text-muted transition-colors hover:text-tea disabled:opacity-40"
                          >
                            <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3" />
                          </button>
                        )}
                      </span>
                    </div>
                  </li>
                ))}
                {backups?.length === 0 && (
                  <li className="py-4 text-center text-[10.5px] text-muted">
                    还没有备份
                  </li>
                )}
                {!backups && (
                  <li className="py-4 text-center text-[10.5px] text-muted">
                    正在读取备份…
                  </li>
                )}
              </ul>
              {backups && backups.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllBackups(value => !value)}
                  className="mt-1.5 text-[9.5px] text-muted transition-colors hover:text-tea"
                >
                  {showAllBackups ? '收起备份列表' : `显示全部 ${backups.length} 份`}
                </button>
              )}
            </section>

            <section
              aria-labelledby="settings-cache-heading"
              className="mt-7 border-t border-line pt-5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="settings-cache-heading"
                  className="font-display text-[16px] font-semibold tracking-[.08em] text-ink"
                >
                  页面缓存
                </h2>
                <span className="font-mono text-[9px] text-muted">
                  {cache ? formatBytes(cache.bytes) : ''}
                </span>
              </div>
              <p className="mt-2 text-[10px] leading-5 text-muted">
                PDF 渲染页、超长图切片和 EPUB 图片缓存；可随时清空，阅读时会重新生成。
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-[10px] text-muted">
                  容量上限
                  <select
                    value={cache?.limitBytes ?? 512 * 1024 * 1024}
                    disabled={cacheBusy || !cache}
                    onChange={event => void changeCacheLimit(Number(event.target.value))}
                    className="h-7 rounded-[2px] border border-line bg-paper px-2 text-[10px] text-ink-2 outline-none focus:border-tea"
                  >
                    {CACHE_LIMIT_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                    {cache &&
                      !CACHE_LIMIT_OPTIONS.some(option => option.value === cache.limitBytes) && (
                        <option value={cache.limitBytes}>
                          {cacheLimitLabel(cache.limitBytes)}
                        </option>
                      )}
                  </select>
                </label>
                <Button
                  variant="ghost"
                  className="h-7 gap-1.5 px-2 text-[10px]"
                  disabled={cacheBusy || !cache || cache.bytes === 0}
                  onClick={() => void clearCache()}
                >
                  <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3" />
                  清空缓存
                </Button>
              </div>
              <p className="mt-1.5 text-[9px] text-muted">
                {cache
                  ? `${cache.fileCount} 个文件 · ${formatBytes(cache.bytes)} / ${cacheLimitLabel(cache.limitBytes)}`
                  : '正在读取缓存…'}
              </p>
              {(cacheError || cacheNotice) && (
                <p
                  role="status"
                  className={cn(
                    'mt-2 rounded-[3px] border px-2.5 py-2 text-[10px] leading-[1.7]',
                    cacheError
                      ? 'border-tea/30 bg-tea/[.05] text-tea'
                      : 'border-line bg-paper-3 text-muted'
                  )}
                >
                  {cacheError ?? cacheNotice}
                </p>
              )}
            </section>

            <section
              aria-labelledby="settings-update-heading"
              className="mt-7 border-t border-line pt-5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="settings-update-heading"
                  className="font-display text-[16px] font-semibold tracking-[.08em] text-ink"
                >
                  更新
                </h2>
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-[9px] text-muted">
                    当前版本 {updateStatus?.currentVersion ?? '…'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotesView('changelog')}
                    className="font-mono text-[9px] text-muted transition-colors hover:text-tea hover:underline underline-offset-2"
                  >
                    更新日志
                  </button>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoCheck}
                  aria-busy={update.autoCheckPending}
                  aria-disabled={update.autoCheckPending}
                  onClick={() => {
                    if (update.autoCheckPending) return
                    void update.setAutoCheck(!autoCheck)
                  }}
                  className={cn(
                    'flex items-center gap-2 text-[10.5px] text-muted transition-colors hover:text-ink',
                    update.autoCheckPending && 'opacity-60'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'relative h-4 w-7 rounded-full transition-colors',
                      autoCheck ? 'bg-tea' : 'bg-line-2'
                    )}
                  >
                    <span
                      className={cn(
                        'absolute left-0.5 top-0.5 size-3 rounded-full bg-paper-2 transition-transform',
                        autoCheck ? 'translate-x-3' : 'translate-x-0'
                      )}
                    />
                  </span>
                  启动时检查更新
                </button>

                <Button
                  variant="ghost"
                  className="h-8 gap-1.5 border border-line px-2.5 text-[10.5px]"
                  disabled={checking || downloading}
                  aria-busy={checking}
                  onClick={() => void update.check()}
                >
                  <RefreshCw
                    aria-hidden="true"
                    strokeWidth={1.7}
                    className={cn('size-3', checking && 'animate-spin')}
                  />
                  {checking ? '正在检查…' : '检查更新'}
                </Button>
              </div>

              <div
                ref={statusRef}
                className="mt-3 space-y-2.5"
                onFocus={trackFocus}
              >
                <span role="status" aria-live="polite" className="sr-only">
                  {liveMessage}
                </span>

                {updateStatus?.phase === 'up-to-date' && (
                  <p className="text-[10.5px] text-muted">当前已是最新版本</p>
                )}

                {latest && (
                  <div className="rounded-[3px] border border-line bg-paper-3 px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="text-[10.5px] text-ink-2">
                        发现{' '}
                        <strong className="font-semibold text-tea">{latest.tag}</strong>
                      </span>
                      <span className="font-mono text-[9px] text-muted">
                        发布于 {formatPublishedAt(latest.publishedAt)}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {!downloadedMatchesLatest && (
                        <Button
                          variant="primary"
                          className="h-8 gap-1.5 px-2.5 text-[10.5px]"
                          disabled={downloading}
                          onClick={() => void update.download()}
                        >
                          <Download
                            aria-hidden="true"
                            strokeWidth={1.7}
                            className="size-3"
                          />
                          下载更新
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className="h-8 gap-1.5 border border-line px-2.5 text-[10.5px]"
                        onClick={() => setNotesView('release')}
                      >
                        更新内容
                      </Button>
                    </div>
                  </div>
                )}

                {downloading && (
                  <div className="rounded-[3px] border border-line bg-paper-3 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[10.5px] text-ink-2">
                        下载中{downloadPercent !== null ? ` ${downloadPercent}%` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => void update.cancel()}
                        className="flex-none text-[10px] text-tea transition-colors hover:text-tea-hi hover:underline underline-offset-2"
                      >
                        取消
                      </button>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="更新下载进度"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={downloadPercent ?? undefined}
                      className="mt-2 h-1 overflow-hidden rounded-full bg-line"
                    >
                      <div
                        className={cn(
                          'h-full rounded-full bg-tea transition-[width] duration-200',
                          downloadPercent === null && 'animate-pulse'
                        )}
                        style={{
                          width:
                            downloadPercent !== null ? `${downloadPercent}%` : '35%'
                        }}
                      />
                    </div>
                    <div className="mt-1.5 font-mono text-[9px] text-muted">
                      {progress
                        ? progress.total !== null && downloadPercent !== null
                          ? `${formatMegabytes(progress.received)} / ${formatMegabytes(progress.total)}`
                          : `已接收 ${formatMegabytes(progress.received)}`
                        : '正在准备下载…'}
                    </div>
                  </div>
                )}

                {downloaded && (
                  <div className="rounded-[3px] border border-line bg-paper-3 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10.5px] font-medium text-ink">
                        已下载并校验{' '}
                        <strong className="font-semibold text-tea">
                          {downloaded.tag}
                        </strong>
                      </span>
                      <Button
                        variant="ghost"
                        className="h-7 gap-1.5 px-2 text-[10px]"
                        onClick={() => void update.showDownload()}
                      >
                        <FolderOpen
                          aria-hidden="true"
                          strokeWidth={1.7}
                          className="size-3"
                        />
                        在 Finder 中显示
                      </Button>
                    </div>
                    <p className="mt-1.5 text-[9.5px] leading-[1.7] text-muted">
                      退出 ItsukaComic 后打开 dmg，把 ItsukaComic 拖进「应用程序」并替换旧版本。
                    </p>
                  </div>
                )}

                {updateStatus?.error && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-tea/30 bg-tea/[.05] px-2.5 py-2 text-[10px] leading-[1.7] text-tea">
                    <span>{updateStatus.error}</span>
                    {!latest && (
                      <button
                        type="button"
                        onClick={() => void update.check()}
                        className="flex-none underline underline-offset-2 transition-colors hover:text-tea-hi"
                      >
                        重试
                      </button>
                    )}
                  </div>
                )}
              </div>
            </section>

            {pendingRestore && (
              <ConfirmDialog
                title="恢复这个备份？"
                description={
                  <>
                    备份时间 {formatBackupDate(pendingRestore.createdAt)} · v
                    {pendingRestore.appVersion} · {pendingRestore.seriesCount} 系列 ·{' '}
                    {pendingRestore.volumeCount} 卷 · {pendingRestore.bookmarkCount} 书签。
                    <br />
                    恢复会用备份里的书库替换当前书库；替换前会自动为当前书库生成一份
                    {pendingRestore.preRestore ? '新的' : ''}安全备份。漫画文件不会被改动。
                  </>
                }
                confirmLabel="恢复"
                onConfirm={async () => {
                  await restore(pendingRestore)
                }}
                onClose={() => setPendingRestore(null)}
              />
            )}

            <ReleaseNotesDialog
              open={notesView !== null}
              title={notesView === 'changelog' ? '更新日志' : (latest?.tag ?? '更新内容')}
              description={
                notesView === 'changelog'
                  ? `当前版本 ${updateStatus?.currentVersion ?? '…'}`
                  : latest
                    ? `${latest.name} · 发布于 ${formatPublishedAt(latest.publishedAt)}`
                    : undefined
              }
              blocks={notesView === 'changelog' ? changelogBlocks : releaseBlocks}
              onOpenChange={open => {
                if (!open) setNotesView(null)
              }}
              footer={
                <Button variant="ghost" className="h-8 px-2.5 text-[10.5px]" onClick={() => void update.openRelease()}>
                  {notesView === 'changelog' ? '在 GitHub 查看 Release 页面' : '在 GitHub 打开发布页'}
                </Button>
              }
            />
          </div>

          <div className="mt-auto flex items-end justify-between gap-3 border-t border-line pt-5 text-[9.5px] leading-[1.7] text-muted">
            <span>
              ItsukaComic {updateStatus?.currentVersion ?? '…'}
              <br />
              数据仅保存在本机
            </span>
            <CatStamp className="size-[22px]" />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
