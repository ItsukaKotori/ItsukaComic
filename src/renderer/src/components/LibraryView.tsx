import { useMemo, useState } from 'react'
import type { ComicRecord } from '@shared/types'
import { naturalCompare } from '@shared/naturalSort'
import { api } from '../api'
import { ComicCard } from './ComicCard'

type SortKey = 'lastRead' | 'addedAt' | 'title'

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'lastRead', label: '最近阅读' },
  { key: 'addedAt', label: '添加时间' },
  { key: 'title', label: '标题' }
]

export function LibraryView(props: {
  comics: ComicRecord[]
  onSettings(): void
  onOpen(folderPath: string): void
}) {
  const { comics, onSettings, onOpen } = props
  const [sort, setSort] = useState<SortKey>('lastRead')
  const [search, setSearch] = useState('')

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = comics.filter(c => !q || c.title.toLowerCase().includes(q))
    const sorted = [...list]
    if (sort === 'title') {
      sorted.sort((a, b) => naturalCompare(a.title, b.title))
    } else if (sort === 'addedAt') {
      sorted.sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    } else {
      sorted.sort(
        (a, b) =>
          (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? '') ||
          b.addedAt.localeCompare(a.addedAt)
      )
    }
    return sorted
  }, [comics, sort, search])

  return (
    <div className="library">
      <div className="toolbar">
        <input
          className="search"
          placeholder="搜索标题"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select value={sort} onChange={e => setSort(e.target.value as SortKey)}>
          {SORT_OPTIONS.map(o => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>
        <div className="toolbar-spacer" />
        <button onClick={() => void api.refreshAll()}>刷新</button>
        <button onClick={onSettings}>设置</button>
      </div>
      {visible.length === 0 ? (
        <div className="empty-state">
          {comics.length === 0 ? '还没有漫画,先在设置里添加监控文件夹' : '没有匹配的漫画'}
        </div>
      ) : (
        <div className="grid">
          {visible.map(comic => (
            <ComicCard key={comic.folderPath} comic={comic} onOpen={() => onOpen(comic.folderPath)} />
          ))}
        </div>
      )}
    </div>
  )
}
