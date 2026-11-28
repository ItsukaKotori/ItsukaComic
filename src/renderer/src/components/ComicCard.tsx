import { useEffect, useState } from 'react'
import { BookOpen, FolderSearch, Pencil, Trash2 } from 'lucide-react'
import type { ComicSummary } from '@shared/types'
import { isArchivePath } from '@shared/archive'
import { comicDisplayAuthor, comicDisplayTitle } from '@shared/comicMeta'
import { comicUrl } from '../api'
import { formatRelative } from '@shared/libraryView'
import { cn } from '../lib/cn'

export function ComicCard({
  comic,
  onOpen,
  onEdit,
  onRelink,
  onRemove
}: {
  comic: ComicSummary
  onOpen(): void
  onEdit?(): void
  onRelink?(): void
  onRemove?(): void
}) {
  const [coverFailed, setCoverFailed] = useState(false)
  useEffect(() => {
    setCoverFailed(false)
  }, [comic.coverPath])
  const percent = Math.round(comic.progress * 100)
  const missing = comic.isMissing
  const archive = isArchivePath(comic.folderPath)
  const missingText = archive ? '文件已移走' : '文件夹已移走'
  const displayTitle = comicDisplayTitle(comic)
  const author = comicDisplayAuthor(comic)
  const meta = missing
    ? missingText
    : comic.isFinished
      ? `读完 · ${formatRelative(comic.lastReadAt)}`
      : comic.progress > 0
        ? `第 ${comic.lastPageIndex + 1} 页 · ${percent}%`
        : `未读 · ${formatRelative(comic.addedAt)}加入`
  const subtitle = author ? `${author} · ${meta}` : meta

  return (
    <div className="group relative">
      <button
        type="button"
        disabled={missing}
        onClick={onOpen}
        title={displayTitle}
        aria-label={
          missing
            ? `${displayTitle}，${missingText}`
            : `打开《${displayTitle}》${author ? `，${author}` : ''}，${meta}`
        }
        className={cn(
          'flex w-full flex-col text-left transition-transform duration-200 active:translate-y-0 disabled:cursor-default',
          !missing && 'hover:-translate-y-[3px]'
        )}
      >
        <span
          className={cn(
            'relative block aspect-[3/4] w-full overflow-hidden rounded-cover border border-line-2 bg-paper-3 shadow-cover transition-shadow duration-200',
            !missing && 'group-hover:shadow-cover-hover'
          )}
        >
          {comic.coverPath && !missing && !coverFailed ? (
            <img
              src={comicUrl(comic.coverPath)}
              alt={`《${displayTitle}》封面`}
              loading="lazy"
              draggable={false}
              onError={() => setCoverFailed(true)}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-muted/60">
              <BookOpen aria-hidden="true" strokeWidth={1.3} className="size-8" />
            </span>
          )}
          {comic.isFinished && !missing && (
            <span className="absolute right-2 top-2 rounded-stamp border border-tea bg-paper-2 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[.06em] text-tea">
              读完
            </span>
          )}
          {missing && (
            <span className="absolute right-2 top-2 rounded-stamp border border-line-2 bg-paper-2 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[.04em] text-muted">
              已丢失
            </span>
          )}
        </span>

        <span
          className={cn(
            'mt-2.5 truncate font-display text-[14px] font-semibold leading-snug tracking-[.03em]',
            missing ? 'text-muted' : 'text-ink group-hover:underline decoration-line-2 underline-offset-4'
          )}
        >
          {displayTitle}
        </span>
        <span className="mt-1 block truncate text-[10.5px] text-muted">{subtitle}</span>
        {!missing && !comic.isFinished && comic.progress > 0 && (
          <span className="mt-2 block h-0.5 w-full rounded-full bg-line">
            <span
              className="block h-full rounded-full bg-tea"
              style={{ width: `${percent}%` }}
            />
          </span>
        )}
      </button>

      {missing && (onRelink || onRemove) && (
        <div className="mt-2 flex items-center gap-2">
          {onRelink && !archive && (
            <button
              type="button"
              onClick={onRelink}
              aria-label={`重新定位《${displayTitle}》`}
              className="flex h-7 items-center gap-1.5 rounded-[3px] border border-line bg-paper-2 px-2 text-[10px] text-ink-2 transition-colors hover:border-tea/40 hover:text-tea focus-visible:outline-tea"
            >
              <FolderSearch aria-hidden="true" strokeWidth={1.7} className="size-3" />
              重新定位
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`移除《${displayTitle}》的书架记录`}
              className="flex h-7 items-center gap-1.5 rounded-[3px] border border-line bg-paper-2 px-2 text-[10px] text-muted transition-colors hover:border-tea/40 hover:text-tea focus-visible:outline-tea"
            >
              <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3" />
              删除记录
            </button>
          )}
        </div>
      )}

      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          aria-label={`编辑《${displayTitle}》的信息`}
          className="absolute left-2 top-2 z-10 flex size-7 items-center justify-center rounded-[3px] border border-line bg-paper-2/95 text-tea opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
        >
          <Pencil aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
        </button>
      )}
    </div>
  )
}
