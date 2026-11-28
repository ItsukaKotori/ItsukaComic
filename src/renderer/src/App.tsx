import { useEffect, useRef, useState } from 'react'
import { useLibrary, api } from './api'
import type { ComicSummary, OpenComicResult, SeriesSummary } from '@shared/types'
import { comicDisplayTitle } from '@shared/comicMeta'
import { EpubReaderView } from './components/EpubReaderView'
import { LibraryView } from './components/LibraryView'
import { ReaderView } from './components/ReaderView'
import { SettingsView } from './components/SettingsView'
import { MetadataDialog } from './components/MetadataDialog'
import { ConfirmDialog } from './components/ConfirmDialog'

type Route = { view: 'library' } | { view: 'reader'; detail: OpenComicResult }

export function App() {
  const { snapshot } = useLibrary()
  const [route, setRoute] = useState<Route>({ view: 'library' })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editingSeries, setEditingSeries] = useState<SeriesSummary | null>(null)
  const [removingVolume, setRemovingVolume] = useState<ComicSummary | null>(null)
  const [openNotice, setOpenNotice] = useState<string | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const metadataFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!openNotice) return
    const timer = window.setTimeout(() => setOpenNotice(null), 3200)
    return () => window.clearTimeout(timer)
  }, [openNotice])

  async function openVolume(
    folderPath: string,
    returnFocus?: HTMLElement
  ): Promise<void> {
    const active = returnFocus ?? document.activeElement
    returnFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null
    setSettingsOpen(false)
    const detail = await api.openComic(folderPath)
    if (detail) {
      setRoute({ view: 'reader', detail })
      return
    }
    setOpenNotice('这一卷无法打开，可能已损坏或受 DRM 保护。')
  }

  function closeReader(): void {
    restoreFocusRef.current = returnFocusRef.current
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

  return (
    <>
      <div className={route.view === 'reader' ? 'hidden' : 'h-full'}>
        <LibraryView
          series={snapshot?.series ?? []}
          loading={snapshot === null}
          settingsOpen={settingsOpen}
          onSettings={() => setSettingsOpen(true)}
          onOpenVolume={(folderPath, returnFocus) => void openVolume(folderPath, returnFocus)}
          onEditSeries={editSeries}
          onRemoveVolume={setRemovingVolume}
        />
      </div>
      {route.view === 'reader' &&
        (route.detail.reader === 'epub' ? (
          <EpubReaderView
            key={route.detail.folderPath}
            detail={route.detail}
            onExit={closeReader}
            onOpenVolume={folderPath =>
              void openVolume(folderPath, returnFocusRef.current ?? undefined)
            }
          />
        ) : (
          <ReaderView
            key={route.detail.folderPath}
            detail={route.detail}
            onExit={closeReader}
            onOpenVolume={folderPath =>
              void openVolume(folderPath, returnFocusRef.current ?? undefined)
            }
          />
        ))}
      {settingsOpen && (
        <SettingsView snapshot={snapshot} onClose={() => setSettingsOpen(false)} />
      )}
      {editingSeries && (
        <MetadataDialog series={editingSeries} onClose={closeMetadata} />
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
