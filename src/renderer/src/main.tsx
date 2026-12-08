import React from 'react'
import ReactDOM from 'react-dom/client'
import './styles.css'

async function bootstrap(): Promise<void> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    const { installTauriBridge } = await import('./tauri/bridge')
    await installTauriBridge()
  }

  // Imported only after the bridge exists: `api.ts` captures `window.comic` at
  // module load time, so a static import would see `undefined` under Tauri.
  const { App } = await import('./App')

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

void bootstrap()
