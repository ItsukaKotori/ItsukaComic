import { useMemo } from 'react'
import type { LibrarySnapshot } from '@shared/types'
import { api } from '../api'

export function SettingsView(props: {
  snapshot: LibrarySnapshot | null
  onClose(): void
}) {
  const { snapshot, onClose } = props

  const counts = useMemo(() => {
    const map = new Map<string, number>()
    const folders = snapshot?.watchedFolders ?? []
    for (const folder of folders) map.set(folder, 0)
    for (const comic of snapshot?.comics ?? []) {
      for (const folder of folders) {
        if (
          comic.folderPath === folder ||
          comic.folderPath.startsWith(folder.endsWith('/') ? folder : folder + '/')
        ) {
          map.set(folder, (map.get(folder) ?? 0) + 1)
          break
        }
      }
    }
    return map
  }, [snapshot])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>监控文件夹</h2>
        <p className="modal-hint">每个监控文件夹下的子文件夹(直接含图片)会被识别为一部漫画。</p>
        <ul className="folder-list">
          {(snapshot?.watchedFolders ?? []).map(folder => (
            <li key={folder}>
              <span className="folder-path" title={folder}>{folder}</span>
              <span className="folder-count">{counts.get(folder) ?? 0} 部</span>
              <button className="btn-danger" onClick={() => void api.removeWatchedFolder(folder)}>
                移除
              </button>
            </li>
          ))}
          {(snapshot?.watchedFolders.length ?? 0) === 0 && (
            <li className="folder-empty">还没有监控文件夹</li>
          )}
        </ul>
        <div className="modal-actions">
          <button className="btn-primary" onClick={() => void api.addWatchedFolder()}>
            添加文件夹…
          </button>
          <button onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
