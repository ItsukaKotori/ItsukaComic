import type { ComicRecord } from '@shared/types'
import { comicUrl } from '../api'

export function ComicCard(props: { comic: ComicRecord; onOpen(): void }) {
  const { comic, onOpen } = props
  const percent = Math.round(comic.progress * 100)
  return (
    <div className="card" onClick={onOpen} title={comic.title}>
      <div className={`cover${comic.isMissing ? ' cover-missing' : ''}`}>
        {comic.coverPath && !comic.isMissing && (
          <img src={comicUrl(comic.coverPath)} loading="lazy" alt={comic.title} />
        )}
        {comic.isMissing && <div className="badge badge-missing">已丢失</div>}
        {!comic.isMissing && comic.isFinished && <div className="badge badge-done">已读完</div>}
        {!comic.isMissing && !comic.isFinished && comic.progress > 0 && (
          <div className="badge badge-progress">{percent}%</div>
        )}
        <div className="cover-bar">
          <div className="cover-bar-fill" style={{ width: `${comic.progress * 100}%` }} />
        </div>
      </div>
      <div className="card-title">{comic.title}</div>
    </div>
  )
}
