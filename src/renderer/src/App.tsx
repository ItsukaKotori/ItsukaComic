import { useEffect, useMemo, useRef, useState } from 'react'
import { useLibrary, api } from './api'
import type {
  ArchiveFailureReason,
  ComicSummary,
  OpenArchiveResponse,
  OpenComicResult,
  SeriesRelinkResult,
  SeriesSummary
} from '@shared/types'
import { comicDisplayTitle } from '@shared/comicMeta'
import { AppRail, type AppPage } from './components/AppRail'
import { EpubReaderView } from './components/EpubReaderView'
import { LibraryView } from './components/LibraryView'
import { ReaderView } from './components/ReaderView'
import { StatsView } from './components/StatsView'
import { TemporaryView } from './components/TemporaryView'
import { VolumeInfoDialog } from './components/VolumeInfoDialog'
import { SettingsView } from './components/SettingsView'
import { MetadataDialog } from './components/MetadataDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { useUpdateStatus } from './lib/useUpdateStatus'

type Route = { view: 'library' } | { view: 'reader'; detail: OpenComicResult }

const ARCHIVE_MESSAGES: Record<Exclude<ArchiveFailureReason, 'canceled'>, string> = {
  missing: '文件已移动或删除。',
  unsupported: '仅支持 CBZ/ZIP/CBR/RAR/7z/TAR 漫画压缩包。',
  'not-zip': '这个压缩包无法读取，可能格式不受支持或已损坏。',
  corrupt: '这个压缩包无法读取，可能已损坏。',
  encrypted: '加密压缩包需要密码，暂不支持直接打开。',
  'no-images': '压缩包里没有可读图片。',
  'too-many-entries': '压缩包条目过多，暂不支持。',
  epub: '这是 EPUB，请作为 EPUB 卷打开。'
}

export function App() {
  const { snapshot } = useLibrary()
  const update = useUpdateStatus()
  const [route, setRoute] = useState<Route>({ view: 'library' })
  const [page, setPage] = useState<AppPage>('library')
  const [settingsVisited, setSettingsVisited] = useState(false)
  const [editingSeries, setEditingSeries] = useState<SeriesSummary | null>(null)
  const [removingVolume, setRemovingVolume] = useState<ComicSummary | null>(null)
  const [volumeInfoPath, setVolumeInfoPath] = useState<string | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [openNotice, setOpenNotice] = useState<string | null>(null)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const [dataRevision, setDataRevision] = useState(0)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const metadataFocusRef = useRef<HTMLElement | null>(null)
  const archiveOpeningRef = useRef(false)
  const tagSuggestions = useMemo(() => {
    const tags = new Set<string>()
    for (const item of snapshot?.series ?? []) {
      for (const tag of item.tags) tags.add(tag)
    }
    return [...tags].sort((a, b) => a.localeCompare(b, 'zh-Hans'))
  }, [snapshot])

  useEffect(() => {
    if (!openNotice) return
    const timer = window.setTimeout(() => setOpenNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [openNotice])

  function blockedNotice(): string {
    return route.view === 'reader' && route.detail.temporary
      ? '请先退出当前临时阅读。'
      : '请先退出当前阅读。'
  }

  function navigate(next: AppPage): void {
    if (next === 'settings') setSettingsVisited(true)
    setPage(next)
  }

  async function openVolume(
    folderPath: string,
    returnFocus?: HTMLElement
  ): Promise<void> {
    const active = returnFocus ?? document.activeElement
    returnFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null
    const detail = await api.openComic(folderPath)
    if (detail) {
      setRoute({ view: 'reader', detail })
      return
    }
    setOpenNotice('这一卷无法打开，可能已损坏或受 DRM 保护。')
  }

  async function openArchive(
    response: Promise<OpenArchiveResponse>,
    returnFocus?: HTMLElement
  ): Promise<void> {
    if (route.view === 'reader') {
      setOpenNotice(blockedNotice())
      return
    }
    if (archiveOpeningRef.current) return
    archiveOpeningRef.current = true
    setEditingSeries(null)
    setRemovingVolume(null)
    try {
      const result = await response
      if (!result.ok) {
        if (result.reason !== 'canceled') {
          setOpenNotice(ARCHIVE_MESSAGES[result.reason])
        }
        return
      }
      const active = returnFocus ?? document.activeElement
      returnFocusRef.current =
        active instanceof HTMLElement && active !== document.body ? active : null
      setRoute({ view: 'reader', detail: result.detail })
    } catch {
      setOpenNotice('无法打开压缩包。')
    } finally {
      archiveOpeningRef.current = false
    }
  }

  async function openArchivePath(
    path: string,
    returnFocus?: HTMLElement
  ): Promise<void> {
    if (route.view === 'reader') {
      setOpenNotice(blockedNotice())
      return
    }
    if (archiveOpeningRef.current) return
    await openArchive(api.openArchivePath(path), returnFocus)
  }

  async function openArchivePicker(returnFocus?: HTMLElement): Promise<void> {
    if (route.view === 'reader') {
      setOpenNotice(blockedNotice())
      return
    }
    if (archiveOpeningRef.current) return
    await openArchive(api.openArchiveDialog(), returnFocus)
  }

  function closeReader(): void {
    if (route.view === 'reader' && route.detail.temporary && route.detail.sessionId) {
      void api.closeArchive(route.detail.sessionId).catch(() => {})
    }
    restoreFocusRef.current = returnFocusRef.current
    setDataRevision(revision => revision + 1)
    setRoute({ view: 'library' })
  }

  useEffect(() => {
    if (route.view !== 'library') return
    const target = restoreFocusRef.current
    if (!target) return
    restoreFocusRef.current = null
    requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true })
    })
  }, [route])

  useEffect(() => {
    return api.onArchiveCommand(command => {
      if (route.view === 'reader') {
        setOpenNotice(blockedNotice())
        return
      }
      if (command === 'open') void openArchivePicker()
      else navigate('temporary')
    })
  }, [route])

  useEffect(() => {
    const offDragActive = api.onFileDragActive(setDropActive)
    const offFileDrop = api.onFileDrop(paths => {
      setDropActive(false)
      if (route.view === 'reader') {
        setOpenNotice(blockedNotice())
        return
      }
      if (paths.length === 0) return
      if (paths.length > 1) {
        setOpenNotice('一次只能打开一个压缩包。')
        return
      }
      void openArchivePath(paths[0])
    })
    return () => {
      offDragActive()
      offFileDrop()
    }
  }, [route])

  function relinkSeries(seriesPath: string): Promise<SeriesRelinkResult> {
    return api.relinkSeries(seriesPath)
  }

  function editSeries(series: SeriesSummary): void {
    const active = document.activeElement
    metadataFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null
    setEditingSeries(series)
  }

  function closeMetadata(): void {
    setEditingSeries(null)
    requestAnimationFrame(() => metadataFocusRef.current?.focus())
  }

  const readerSeries =
    route.view === 'reader' && !route.detail.temporary
      ? snapshot?.series.find(item => item.seriesPath === route.detail.seriesPath)
      : undefined
  const readerVolumes = readerSeries?.volumes ?? []
  const readerExitLabel =
    page === 'library'
      ? '返回书架'
      : page === 'stats'
        ? '返回统计'
        : page === 'temporary'
          ? '返回临时查看'
          : '返回设置'

  return (
    <>
      <div
        className={
          route.view === 'reader'
            ? 'pointer-events-none invisible absolute inset-0 flex'
            : 'absolute inset-0 flex'
        }
        aria-hidden={route.view === 'reader'}
      >
        <AppRail
          page={page}
          hasUpdate={update.status?.phase === 'available'}
          onNavigate={navigate}
        />
        <div className="relative h-full min-w-0 flex-1">
          <div
            className={
              page === 'library'
                ? 'absolute inset-0'
                : 'pointer-events-none invisible absolute inset-0'
            }
            aria-hidden={page !== 'library'}
          >
            <LibraryView
              key={libraryRevision}
              series={snapshot?.series ?? []}
              loading={snapshot === null}
              active={page === 'library' && route.view !== 'reader'}
              onSettings={() => navigate('settings')}
              onOpenInfo={setVolumeInfoPath}
              onOpenVolume={(folderPath, returnFocus) =>
                void openVolume(folderPath, returnFocus)
              }
              onEditSeries={editSeries}
              onRemoveVolume={setRemovingVolume}
              onRelinkSeries={relinkSeries}
            />
          </div>
          {page === 'stats' && (
            <StatsView
              snapshot={snapshot}
              revision={dataRevision}
              onOpenVolume={(folderPath, returnFocus) =>
                void openVolume(folderPath, returnFocus)
              }
            />
          )}
          {page === 'temporary' && (
            <TemporaryView
              revision={dataRevision}
              onOpenArchive={(path, returnFocus) =>
                void openArchivePath(path, returnFocus)
              }
              onOpenPicker={returnFocus => void openArchivePicker(returnFocus)}
            />
          )}
          {settingsVisited && (
            <div
              className={
                page === 'settings'
                  ? 'absolute inset-0'
                  : 'pointer-events-none invisible absolute inset-0'
              }
              aria-hidden={page !== 'settings'}
            >
              <SettingsView
                snapshot={snapshot}
                update={update}
                onLibraryRestored={() => {
                  setLibraryRevision(revision => revision + 1)
                  setDataRevision(revision => revision + 1)
                }}
              />
            </div>
          )}
        </div>
      </div>
      {route.view === 'reader' &&
        (route.detail.reader === 'epub' ? (
          <EpubReaderView
            key={route.detail.folderPath}
            detail={route.detail}
            volumes={readerVolumes}
            exitLabel={readerExitLabel}
            onExit={closeReader}
            onOpenVolume={folderPath =>
              void openVolume(folderPath, returnFocusRef.current ?? undefined)
            }
          />
        ) : (
          <ReaderView
            key={route.detail.folderPath}
            detail={route.detail}
            volumes={readerVolumes}
            exitLabel={readerExitLabel}
            onExit={closeReader}
            onOpenVolume={folderPath =>
              void openVolume(folderPath, returnFocusRef.current ?? undefined)
            }
          />
        ))}
      {volumeInfoPath && (
        <VolumeInfoDialog
          folderPath={volumeInfoPath}
          onClose={() => setVolumeInfoPath(null)}
          onRead={path => {
            setVolumeInfoPath(null)
            void openVolume(path, returnFocusRef.current ?? undefined)
          }}
        />
      )}
      {editingSeries && (
        <MetadataDialog
          series={editingSeries}
          tagSuggestions={tagSuggestions}
          onClose={closeMetadata}
        />
      )}
      {removingVolume && (
        <ConfirmDialog
          title="移除卷记录"
          description={`《${comicDisplayTitle(removingVolume)}》的文件夹已丢失。移除后，这一卷的阅读进度和自定义信息会一起删除；磁盘文件不会被删除。`}
          confirmLabel="移除记录"
          onConfirm={() => api.removeComic(removingVolume.folderPath)}
          onClose={() => setRemovingVolume(null)}
        />
      )}
      {dropActive && (
        <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-ink/60">
          <div className="rounded-[4px] border border-paper/30 bg-paper-2 px-10 py-8 text-center shadow-sheet">
            <div className="font-display text-[24px] text-ink">松开以临时查看压缩包</div>
            <div className="mt-2 text-[11px] text-muted">支持 CBZ / ZIP / CBR / RAR / 7z / TAR，不会加入书架</div>
          </div>
        </div>
      )}
      {openNotice && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-[70] -translate-x-1/2 rounded-[3px] border border-line-2 bg-paper-2 px-4 py-2.5 text-[11px] text-ink shadow-menu"
        >
          {openNotice}
        </div>
      )}
    </>
  )
}
