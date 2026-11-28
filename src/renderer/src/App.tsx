import { useRef, useState } from 'react'
import { useLibrary, api } from './api'
import type { ComicSummary, OpenComicResult } from '@shared/types'
import { isArchivePath } from '@shared/archive'
import { comicDisplayTitle } from '@shared/comicMeta'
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
  const [editingComic, setEditingComic] = useState<ComicSummary | null>(null)
  const [removingComic, setRemovingComic] = useState<ComicSummary | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const metadataFocusRef = useRef<HTMLElement | null>(null)

  async function openComic(folderPath: string): Promise<void> {
    const active = document.activeElement
    returnFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    setSettingsOpen(false)
    const detail = await api.openComic(folderPath)
    if (detail) setRoute({ view: 'reader', detail })
  }

  function closeReader(): void {
    setRoute({ view: 'library' })
    requestAnimationFrame(() => returnFocusRef.current?.focus())
  }

  function editComic(comic: ComicSummary): void {
    const active = document.activeElement
    metadataFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null
    setEditingComic(comic)
  }

  function closeMetadata(): void {
    setEditingComic(null)
    requestAnimationFrame(() => metadataFocusRef.current?.focus())
  }

  return (
    <>
      <div className={route.view === 'reader' ? 'hidden' : 'h-full'}>
        <LibraryView
          comics={snapshot?.comics ?? []}
          loading={snapshot === null}
          settingsOpen={settingsOpen}
          onSettings={() => setSettingsOpen(true)}
          onOpen={folderPath => void openComic(folderPath)}
          onEdit={editComic}
          onRemove={setRemovingComic}
        />
      </div>
      {route.view === 'reader' && (
        <ReaderView detail={route.detail} onExit={closeReader} />
      )}
      {settingsOpen && (
        <SettingsView snapshot={snapshot} onClose={() => setSettingsOpen(false)} />
      )}
      {editingComic && (
        <MetadataDialog comic={editingComic} onClose={closeMetadata} />
      )}
      {removingComic && (
        <ConfirmDialog
          title="移除书架记录"
          description={`《${comicDisplayTitle(removingComic)}》的${
            isArchivePath(removingComic.folderPath) ? '压缩包文件' : '文件夹'
          }已丢失。移除后，这本书的阅读进度和自定义书名/作者会一起删除；磁盘文件不会被删除。`}
          confirmLabel="移除记录"
          onConfirm={() => api.removeComic(removingComic.folderPath)}
          onClose={() => setRemovingComic(null)}
        />
      )}
    </>
  )
}
