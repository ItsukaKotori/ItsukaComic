import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode
} from 'react'
import {
  Archive,
  BookOpen,
  Download,
  Folder,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2
} from 'lucide-react'
import type {
  BackupEntry,
  CacheStatus,
  LibrarySnapshot
} from '@shared/types'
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
import { countSeriesByFolder } from '@shared/seriesView'
import { clampScrollStep, DEFAULT_SCROLL_STEP } from '@shared/readerMath'
import {
  DEFAULT_READER_PREFS,
  getReaderDefaults,
  resetReaderDefaults,
  writeReaderDefault,
  type ReaderDefaults
} from '@shared/readerPrefs'
import { parseReleaseNotes } from '@shared/releaseNotes'
import changelogText from '../../../../CHANGELOG.md?raw'
import { api } from '../api'
import { cn } from '../lib/cn'
import type { UpdateController } from '../lib/useUpdateStatus'
import { useMediaQuery } from '../lib/useMediaQuery'
import { CatStamp } from './CatStamp'
import { ConfirmDialog } from './ConfirmDialog'
import { PageHeader } from './PageHeader'
import { ReaderDefaultsControls } from './ReaderDefaultsControls'
import { ReleaseNotesDialog } from './ReleaseNotesDialog'
import { ScrollStepControls } from './ScrollStepControls'
import { Button } from './ui/Button'

type SettingsSectionKey = 'library' | 'reading' | 'backup' | 'cache' | 'update'

interface SettingsSection {
  key: SettingsSectionKey
  icon: typeof FolderOpen
  eyebrow: string
  title: string
  indexHint: string
  description: string
}

const SECTIONS: SettingsSection[] = [
  {
    key: 'library',
    icon: FolderOpen,
    eyebrow: '01 · FOLDERS',
    title: '书库来源',
    indexHint: '监控文件夹与缺失清理',
    description:
      '监控下列文件夹。一个系列文件夹下，每个直接包含图片的子文件夹、单个 PDF 或单个 EPUB 都会被识别为一卷；文件夹本身直接包含这些内容时视为单卷系列。'
  },
  {
    key: 'reading',
    icon: BookOpen,
    eyebrow: '02 · READING',
    title: '阅读',
    indexHint: '默认阅读偏好',
    description:
      '设置阅读模式、翻页方向、缩放与文字 EPUB 的默认排版；阅读器内按卷修改后会记住该卷，未单独设置或恢复默认的卷跟随这里。'
  },
  {
    key: 'backup',
    icon: Archive,
    eyebrow: '03 · BACKUP',
    title: '备份与恢复',
    indexHint: '备份、恢复与安全备份',
    description:
      '备份阅读进度、标签、书签、隐藏页、卷顺序和偏好设置；恢复前会先为当前书库生成安全备份。漫画文件本身不在备份里。'
  },
  {
    key: 'cache',
    icon: HardDrive,
    eyebrow: '04 · CACHE',
    title: '页面缓存',
    indexHint: '占用、上限与清空',
    description:
      'PDF 渲染页、超长图切片和 EPUB 图片缓存；可随时清空，阅读时会重新生成。'
  },
  {
    key: 'update',
    icon: Download,
    eyebrow: '05 · ABOUT',
    title: '更新与关于',
    indexHint: '版本、更新与日志',
    description:
      '检查新版本并在应用内下载、校验更新；ItsukaComic 只把数据保存在本机。'
  }
]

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

function initialReaderDefaults(): ReaderDefaults {
  try {
    return getReaderDefaults(localStorage)
  } catch {
    return DEFAULT_READER_PREFS
  }
}

function SectionIntro(props: {
  eyebrow: string
  title: string
  description: string
  aside?: ReactNode
}) {
  const { eyebrow, title, description, aside } = props
  return (
    <div className="mb-5">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
            {eyebrow}
          </div>
          <h2 className="mt-2 font-display text-[24px] font-semibold tracking-[.04em] text-ink">
            {title}
          </h2>
        </div>
        {aside}
      </div>
      <p className="mt-2 max-w-[680px] text-[11px] leading-[1.85] text-muted">
        {description}
      </p>
    </div>
  )
}

function StatusNotice(props: { tone: 'error' | 'info'; children: ReactNode }) {
  return (
    <p
      role="status"
      className={cn(
        'mt-3 rounded-[3px] border px-3 py-2 text-[10.5px] leading-[1.7]',
        props.tone === 'error'
          ? 'border-tea/30 bg-tea/[.05] text-tea'
          : 'border-line bg-paper-3 text-muted'
      )}
    >
      {props.children}
    </p>
  )
}

export function SettingsView(props: {
  snapshot: LibrarySnapshot | null
  update: UpdateController
  onLibraryRestored(): void
}) {
  const { snapshot, update, onLibraryRestored } = props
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

  const compact = useMediaQuery('(max-width: 960px)')
  const [section, setSection] = useState<SettingsSectionKey>('library')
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
  const [cache, setCache] = useState<CacheStatus | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [cacheError, setCacheError] = useState<string | null>(null)
  const [cacheNotice, setCacheNotice] = useState<string | null>(null)
  const [readerDefaults, setReaderDefaults] = useState<ReaderDefaults>(
    initialReaderDefaults
  )
  const scrollStepDefault = readerDefaults.scrollStep
  const statusRef = useRef<HTMLDivElement>(null)
  const contentScrollRef = useRef<HTMLDivElement>(null)
  const lastFocusedRef = useRef<HTMLElement | null>(null)

  const counts = useMemo(
    () => countSeriesByFolder(snapshot?.series ?? [], folders),
    [folders, snapshot]
  )
  const missingCount = useMemo(
    () => snapshot?.comics.filter(comic => comic.isMissing).length ?? 0,
    [snapshot]
  )

  // 正文不变就不重新解析:更新状态每次变化都会重画设置面板
  const changelogBlocks = useMemo(
    () => parseReleaseNotes(changelogText),
    [changelogText]
  )
  const releaseBlocks = useMemo(
    () => parseReleaseNotes(latest?.notes ?? ''),
    [latest?.notes]
  )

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

  useEffect(() => {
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
      setReaderDefaults(initialReaderDefaults())
      onLibraryRestored()
      const safety = result.safetyBackup
        ? `安全备份 ${result.safetyBackup.fileName}`
        : result.safetyBackupDir
          ? '安全备份（原始文件）'
          : ''
      setBackupNotice(`已恢复备份${safety ? `；${safety}` : ''}`)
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

  function selectSection(next: SettingsSectionKey): void {
    lastFocusedRef.current = null
    setSection(next)
    requestAnimationFrame(() => contentScrollRef.current?.scrollTo({ top: 0 }))
  }

  async function removeFolder(folder: string): Promise<void> {
    await api.removeWatchedFolder(folder)
    setConfirmingFolder(null)
  }

  async function cleanMissing(): Promise<void> {
    await api.removeMissingComics()
    setConfirmingMissing(false)
  }

  function changeReaderDefault<K extends keyof ReaderDefaults>(
    key: K,
    value: ReaderDefaults[K]
  ): void {
    setReaderDefaults(previous => ({ ...previous, [key]: value }))
    try {
      writeReaderDefault(localStorage, key, value)
    } catch {
      // localStorage 不可用时仅保留本次会话状态
    }
  }

  function changeScrollStepDefault(value: number): void {
    changeReaderDefault('scrollStep', clampScrollStep(value))
  }

  function resetAllReaderDefaults(): void {
    setReaderDefaults(DEFAULT_READER_PREFS)
    try {
      resetReaderDefaults(localStorage)
    } catch {
      // localStorage 不可用时仅恢复本次会话状态
    }
  }

  function sectionSummary(key: SettingsSectionKey): string {
    switch (key) {
      case 'library':
        return missingCount > 0
          ? `${folders.length} 个文件夹 · ${missingCount} 卷丢失`
          : `${folders.length} 个文件夹`
      case 'reading':
        return `${scrollStepDefault}%`
      case 'backup':
        return backups ? `${backups.length} 份备份` : '…'
      case 'cache':
        return cache ? formatBytes(cache.bytes) : '…'
      case 'update':
        return `v${updateStatus?.currentVersion ?? '…'}`
    }
  }

  function renderLibrarySection(): ReactNode {
    return (
      <div>
        <SectionIntro
          eyebrow="01 · FOLDERS"
          title="书库来源"
          description={SECTIONS[0].description}
          aside={
            <span className="font-mono text-[9px] text-muted">
              {folders.length} 个文件夹
            </span>
          }
        />

        {missingCount > 0 && (
          <div className="mb-4 rounded-[4px] border border-tea/25 bg-tea/[.05] px-4 py-3 text-[10.5px] leading-5 text-muted">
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

        <div className="overflow-hidden rounded-[6px] border border-line-2/70 bg-paper-2 shadow-panel">
          <ul className="divide-y divide-line">
            {folders.map(folder => (
              <li key={folder} className="px-5 py-4 transition-colors hover:bg-paper/60">
                <div className="flex items-center gap-3.5">
                  <span className="flex size-9 flex-none items-center justify-center rounded-[4px] border border-line bg-paper-3/55 text-tea/80">
                    <Folder
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-[17px]"
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-[12.5px] leading-snug text-ink"
                      title={folder}
                    >
                      {folderName(folder)}
                    </span>
                    <span
                      className="mt-1 block truncate font-mono text-[9.5px] text-muted"
                      title={folder}
                    >
                      {folder}
                    </span>
                  </span>
                  <span className="flex flex-none flex-col items-end gap-1.5">
                    <span className="font-mono text-[9.5px] text-muted">
                      {counts.get(folder) ?? 0} 个系列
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
                  <p className="mt-2 pl-[50px] text-[10px] leading-5 text-muted">
                    会同时移除该文件夹下的系列记录（仍被其他监控文件夹覆盖的除外），不会删除磁盘文件。
                  </p>
                )}
              </li>
            ))}
            {folders.length === 0 && (
              <li className="px-5 py-9 text-center text-[11px] text-muted">
                还没有监控文件夹
              </li>
            )}
          </ul>
          <div className="border-t border-line bg-paper-2/70 p-3">
            <Button
              variant="ink"
              className="h-10 w-full gap-2 text-[11.5px]"
              onClick={() => void api.addWatchedFolder()}
            >
              <Plus aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
              添加监控文件夹
            </Button>
          </div>
        </div>

        <div className="mt-4 flex items-center gap-2.5 rounded-[4px] border border-line bg-paper-3/55 px-4 py-3 text-[10px] leading-5 text-muted">
          <span className="size-1.5 flex-none rounded-full bg-tea" />
          <span>
            <strong className="font-semibold text-ink-2">自动扫描已开启</strong>
            {' · '}文件夹变化会实时更新书架
          </span>
        </div>
      </div>
    )
  }

  function renderReadingSection(): ReactNode {
    return (
      <div>
        <SectionIntro
          eyebrow="02 · READING"
          title="阅读"
          description={SECTIONS[1].description}
          aside={
            <span className="font-mono text-[9px] text-muted">
              默认 {scrollStepDefault}%
            </span>
          }
        />

        <div className="rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel">
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div>
              <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                SCROLL STEP
              </div>
              <div className="mt-2 font-display text-[32px] font-semibold leading-none tracking-[.02em] text-ink">
                {scrollStepDefault}%
              </div>
              <div className="mt-2 max-w-[420px] text-[10.5px] leading-[1.75] text-muted">
                连续滚动模式下，按方向键、PageUp/PageDown 或空格每次滚动的视口高度比例。
              </div>
            </div>
          </div>

          <div className="mt-5 max-w-[420px]">
            <ScrollStepControls
              value={scrollStepDefault}
              onChange={changeScrollStepDefault}
              theme="light"
              resetLabel={`恢复 ${DEFAULT_SCROLL_STEP}%`}
              resetDisabled={scrollStepDefault === DEFAULT_SCROLL_STEP}
              onReset={() => changeScrollStepDefault(DEFAULT_SCROLL_STEP)}
            />
          </div>
        </div>

        <p className="mt-4 text-[10px] leading-[1.85] text-muted">
          范围 5%–100%，每个百分点一档。阅读器连续模式顶部可按卷单独覆盖并记住；修改这里的默认值只影响未单独设置步长的卷。
        </p>

        <ReaderDefaultsControls
          defaults={readerDefaults}
          onChange={changeReaderDefault}
          onReset={resetAllReaderDefaults}
        />

        <p className="mt-4 text-[10px] leading-[1.85] text-muted">
          这里的默认值随偏好一起进入备份。阅读器「更多」菜单中的「恢复默认阅读设置」会清除当前卷的覆盖项，使其重新跟随默认。
        </p>
      </div>
    )
  }

  function renderBackupSection(): ReactNode {
    return (
      <div>
        <SectionIntro
          eyebrow="03 · BACKUP"
          title="备份与恢复"
          description={SECTIONS[2].description}
          aside={
            <span className="font-mono text-[9px] text-muted">
              {backups ? `${backups.length} 份备份` : ''}
            </span>
          }
        />

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="ink"
            className="h-9 gap-1.5 px-3.5 text-[11.5px]"
            disabled={backupBusy}
            onClick={() => void createBackup()}
          >
            <Archive aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
            {backupBusy ? '处理中…' : '立即备份'}
          </Button>
          <Button
            variant="outline"
            className="h-9 gap-1.5 px-3.5 text-[11.5px]"
            disabled={backupBusy}
            onClick={() => void pickRestore()}
          >
            <RotateCcw aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
            从文件恢复…
          </Button>
        </div>
        {(backupError || backupNotice) && (
          <StatusNotice tone={backupError ? 'error' : 'info'}>
            {backupError ?? backupNotice}
          </StatusNotice>
        )}

        <div className="mt-4 overflow-hidden rounded-[6px] border border-line-2/70 bg-paper-2 shadow-panel">
          <ul className="divide-y divide-line">
            {(showAllBackups ? backups : backups?.slice(0, 5))?.map(entry => (
              <li
                key={entry.path}
                className="px-5 py-4 transition-colors hover:bg-paper/60"
                title={entry.fileName}
              >
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-[15px] font-semibold tracking-[.02em] text-ink">
                        {formatBackupDate(entry.createdAt)}
                      </span>
                      {isPreRestoreBackup(entry) && (
                        <span className="rounded-[2px] border border-line px-1.5 py-0.5 font-mono text-[8px] tracking-[.04em] text-muted">
                          恢复前自动备份
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9.5px] text-muted">
                      <span>{formatBytes(entry.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{backupStats(entry)}</span>
                      <span aria-hidden="true">·</span>
                      <span>v{entry.appVersion}</span>
                    </div>
                  </div>
                  <span className="flex flex-none items-center gap-3 text-[10px]">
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
                        <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                      </button>
                    )}
                  </span>
                </div>
              </li>
            ))}
            {backups?.length === 0 && (
              <li className="px-5 py-9 text-center text-[11px] text-muted">
                还没有备份
              </li>
            )}
            {!backups && (
              <li className="px-5 py-9 text-center text-[11px] text-muted">
                正在读取备份…
              </li>
            )}
          </ul>
        </div>
        {backups && backups.length > 5 && (
          <button
            type="button"
            onClick={() => setShowAllBackups(value => !value)}
            className="mt-2 text-[10px] text-muted transition-colors hover:text-tea"
          >
            {showAllBackups ? '收起备份列表' : `显示全部 ${backups.length} 份`}
          </button>
        )}
      </div>
    )
  }

  function renderCacheSection(): ReactNode {
    const percent =
      cache && cache.limitBytes > 0
        ? Math.min(100, Math.round((cache.bytes / cache.limitBytes) * 100))
        : 0
    return (
      <div>
        <SectionIntro
          eyebrow="04 · CACHE"
          title="页面缓存"
          description={SECTIONS[3].description}
          aside={
            <span className="font-mono text-[9px] text-muted">
              {cache ? formatBytes(cache.bytes) : ''}
            </span>
          }
        />

        <div className="rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel">
          <div className="flex flex-wrap items-end justify-between gap-5">
            <div>
              <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                USED
              </div>
              <div className="mt-2 font-display text-[32px] font-semibold leading-none tracking-[.02em] text-ink">
                {cache ? formatBytes(cache.bytes) : '…'}
              </div>
              <div className="mt-2 text-[10.5px] text-muted">
                {cache
                  ? `${cache.fileCount} 个文件 · ${formatBytes(cache.bytes)} / ${cacheLimitLabel(cache.limitBytes)}`
                  : '正在读取缓存…'}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-2 text-[10.5px] text-muted">
                容量上限
                <select
                  value={cache?.limitBytes ?? 512 * 1024 * 1024}
                  disabled={cacheBusy || !cache}
                  onChange={event => void changeCacheLimit(Number(event.target.value))}
                  className="h-8 rounded-[3px] border border-line bg-paper px-2.5 text-[11px] text-ink-2 outline-none focus:border-tea"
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
                variant="outline"
                className="h-8 gap-1.5 px-3 text-[10.5px]"
                disabled={cacheBusy || !cache || cache.bytes === 0}
                onClick={() => void clearCache()}
              >
                <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                清空缓存
              </Button>
            </div>
          </div>

          {cache && cache.limitBytes > 0 && (
            <div className="mt-5">
              <div
                role="progressbar"
                aria-label="缓存占用比例"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-1.5 overflow-hidden rounded-full bg-line"
              >
                <div
                  className="h-full rounded-full bg-tea transition-[width]"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <div className="mt-1.5 flex justify-between font-mono text-[9px] text-muted">
                <span>已用 {percent}%</span>
                <span>上限 {cacheLimitLabel(cache.limitBytes)}</span>
              </div>
            </div>
          )}
          {cache && cache.limitBytes === 0 && (
            <p className="mt-4 text-[10px] leading-5 text-muted">
              当前不限制缓存上限，只清理崩溃残留的临时文件。
            </p>
          )}

          {(cacheError || cacheNotice) && (
            <StatusNotice tone={cacheError ? 'error' : 'info'}>
              {cacheError ?? cacheNotice}
            </StatusNotice>
          )}
        </div>

        <p className="mt-4 text-[10px] leading-[1.85] text-muted">
          命中缓存时按最近使用保留，超过上限自动淘汰最久未用的文件；清空后再次阅读会重新生成。
        </p>
      </div>
    )
  }

  function renderUpdateSection(): ReactNode {
    return (
      <div>
        <SectionIntro
          eyebrow="05 · ABOUT"
          title="更新与关于"
          description={SECTIONS[4].description}
          aside={
            <button
              type="button"
              onClick={() => setNotesView('changelog')}
              className="font-mono text-[9px] text-muted transition-colors hover:text-tea hover:underline underline-offset-2"
            >
              更新日志
            </button>
          }
        />

        <div className="rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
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
                'flex items-center gap-2 text-[11px] text-muted transition-colors hover:text-ink',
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
              variant="outline"
              className="h-8 gap-1.5 px-3 text-[10.5px]"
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
            className="mt-4 space-y-2.5 border-t border-line pt-4"
            onFocus={trackFocus}
          >
            <span role="status" aria-live="polite" className="sr-only">
              {liveMessage}
            </span>

            {updateStatus?.phase === 'up-to-date' && (
              <p className="text-[11px] text-muted">当前已是最新版本</p>
            )}

            {latest && (
              <div className="rounded-[4px] border border-line bg-paper-3/70 px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-[11.5px] text-ink-2">
                    发现{' '}
                    <strong className="font-semibold text-tea">{latest.tag}</strong>
                  </span>
                  <span className="font-mono text-[9px] text-muted">
                    发布于 {formatPublishedAt(latest.publishedAt)}
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {!downloadedMatchesLatest && (
                    <Button
                      variant="primary"
                      className="h-8 gap-1.5 px-3 text-[10.5px]"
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
                    variant="outline"
                    className="h-8 gap-1.5 px-3 text-[10.5px]"
                    onClick={() => setNotesView('release')}
                  >
                    更新内容
                  </Button>
                </div>
              </div>
            )}

            {downloading && (
              <div className="rounded-[4px] border border-line bg-paper-3/70 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-ink-2">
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
              <div className="rounded-[4px] border border-line bg-paper-3/70 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ink">
                    已下载并校验{' '}
                    <strong className="font-semibold text-tea">
                      {downloaded.tag}
                    </strong>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      className="h-7 gap-1.5 px-2.5 text-[10px]"
                      disabled={update.installing}
                      aria-busy={update.installing}
                      onClick={() => void update.install()}
                    >
                      <Download
                        aria-hidden="true"
                        strokeWidth={1.7}
                        className="size-3"
                      />
                      {update.installing ? '正在准备安装…' : '立即安装并重启'}
                    </Button>
                    <Button
                      variant="outline"
                      className="h-7 gap-1.5 px-2.5 text-[10px]"
                      disabled={update.installing}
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
                </div>
                <p className="mt-1.5 text-[9.5px] leading-[1.7] text-muted">
                  自动挂载安装包、替换应用并重启；若无法自动安装会改为在 Finder 中显示，也可手动拖动安装。
                </p>
                {update.installFallback && (
                  <p role="status" className="mt-1.5 text-[9.5px] leading-[1.7] text-tea">
                    {update.installFallback}
                  </p>
                )}
              </div>
            )}

            {updateStatus?.error && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-tea/30 bg-tea/[.05] px-3 py-2 text-[10px] leading-[1.7] text-tea">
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
        </div>

        <div className="mt-5 flex items-center gap-4 rounded-[6px] border border-line-2/70 bg-paper-2/70 px-5 py-4">
          <CatStamp className="size-11" />
          <div className="min-w-0 flex-1">
            <div className="font-display text-[16px] font-semibold tracking-[.04em] text-ink">
              ItsukaComic {updateStatus?.currentVersion ?? '…'}
            </div>
            <p className="mt-1 text-[10px] leading-[1.75] text-muted">
              本地漫画与文档阅读器 · 数据仅保存在本机 · MIT © ItsukaKotori
            </p>
          </div>
        </div>
      </div>
    )
  }

  function renderSection(): ReactNode {
    switch (section) {
      case 'library':
        return renderLibrarySection()
      case 'reading':
        return renderReadingSection()
      case 'backup':
        return renderBackupSection()
      case 'cache':
        return renderCacheSection()
      case 'update':
        return renderUpdateSection()
    }
  }

  const navItems = SECTIONS.map(item => {
    const Icon = item.icon
    const active = section === item.key
    if (compact) {
      return (
        <button
          key={item.key}
          type="button"
          aria-current={active ? 'page' : undefined}
          onClick={() => selectSection(item.key)}
          className={cn(
            'flex flex-none items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] transition-colors',
            active
              ? 'border-tea bg-tea text-paper-2'
              : 'border-line text-ink-2 hover:border-line-2 hover:text-ink'
          )}
        >
          <Icon aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
          {item.title}
        </button>
      )
    }
    return (
      <button
        key={item.key}
        type="button"
        aria-current={active ? 'page' : undefined}
        onClick={() => selectSection(item.key)}
        className={cn(
          'group flex w-full items-start gap-3 rounded-r-[4px] border-l-2 px-3 py-3 text-left transition-colors',
          active
            ? 'border-tea bg-paper-2/90 text-ink shadow-[inset_0_0_0_1px_rgba(33,28,23,0.06)]'
            : 'border-transparent text-ink-2 hover:border-line-2 hover:bg-paper-2/50'
        )}
      >
        <Icon
          aria-hidden="true"
          strokeWidth={1.7}
          className={cn(
            'mt-[2px] size-[15px] flex-none',
            active ? 'text-tea' : 'text-muted/80'
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[12.5px] font-medium tracking-[.02em]">
              {item.title}
            </span>
            <span className="flex-none font-mono text-[8.5px] text-muted">
              {sectionSummary(item.key)}
            </span>
          </span>
          <span className="mt-1 block text-[10px] leading-[1.6] text-muted">
            {item.indexHint}
          </span>
        </span>
      </button>
    )
  })

  return (
    <div className="flex h-full animate-enter flex-col overflow-hidden paper-grain">
      <PageHeader
        eyebrow="SETTINGS"
        title="设置"
        meta="管理阅读偏好、书库来源、备份与恢复、缓存和更新。"
        actions={
          <span className="rounded-full border border-line bg-paper-2 px-2.5 py-1 font-mono text-[9px] tracking-[.04em] text-muted">
            v{updateStatus?.currentVersion ?? '…'}
          </span>
        }
      />

      {compact ? (
        <div
          ref={contentScrollRef}
          className="library-scroll min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-1"
        >
          <nav
            aria-label="设置分类"
            className="flex gap-1.5 overflow-x-auto border-b border-line pb-3"
          >
            {navItems}
          </nav>
          <div className="mt-5">{renderSection()}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="w-[288px] flex-none overflow-y-auto pb-8 pl-12 pr-8 pt-5"
          >
            <div className="flex flex-col gap-1">{navItems}</div>
          </nav>
          <div
            ref={contentScrollRef}
            className="library-scroll min-h-0 flex-1 overflow-y-auto pb-10 pr-12 pt-5"
          >
            {renderSection()}
          </div>
        </div>
      )}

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
          <Button
            variant="outline"
            className="h-8 px-2.5 text-[10.5px]"
            onClick={() => void update.openRelease()}
          >
            {notesView === 'changelog'
              ? '在 GitHub 查看 Release 页面'
              : '在 GitHub 打开发布页'}
          </Button>
        }
      />
    </div>
  )
}
