import { useState } from 'react'
import { useLibrary, api } from './api'
import type { OpenComicResult } from '@shared/types'
import { LibraryView } from './components/LibraryView'
import { ReaderView } from './components/ReaderView'
import { SettingsView } from './components/SettingsView'

type Route = { view: 'library' } | { view: 'reader'; detail: OpenComicResult }

export function App() {
  const { snapshot } = useLibrary()
  const [route, setRoute] = useState<Route>({ view: 'library' })
  const [settingsOpen, setSettingsOpen] = useState(false)

  if (route.view === 'reader') {
    return <ReaderView detail={route.detail} onExit={() => setRoute({ view: 'library' })} />
  }

  return (
    <div className="app">
      <LibraryView
        comics={snapshot?.comics ?? []}
        onSettings={() => setSettingsOpen(true)}
        onOpen={async folderPath => {
          const detail = await api.openComic(folderPath)
          if (detail) setRoute({ view: 'reader', detail })
        }}
      />
      {settingsOpen && (
        <SettingsView snapshot={snapshot} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  )
}
