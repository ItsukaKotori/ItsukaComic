import { useEffect, useState } from 'react'
import { Archive, FileArchive, Trash2 } from 'lucide-react'
import type { RecentArchive } from '@shared/types'
import { formatRelative } from '@shared/seriesView'
import { api } from '../api'
import { CatStamp } from './CatStamp'
import { PageHeader } from './PageHeader'
import { Button } from './ui/Button'

export function TemporaryView(props: {
  revision: number
  onOpenArchive(path: string, returnFocus?: HTMLElement): void
  onOpenPicker(returnFocus?: HTMLElement): void
}) {
  const { revision, onOpenArchive, onOpenPicker } = props
  const [entries, setEntries] = useState<RecentArchive[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    let mounted = true
    void api
      .getRecentArchives()
      .then(list => {
        if (!mounted) return
        setEntries(list)
        setError(null)
      })
      .catch(() => {
        if (!mounted) return
        setEntries(null)
        setError('无法读取最近记录。')
      })
    return () => {
      mounted = false
    }
  }, [revision])

  async function retry(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setEntries(null)
    try {
      setEntries(await api.getRecentArchives())
    } catch {
      setEntries(null)
      setError('无法读取最近记录。')
    } finally {
      setBusy(false)
    }
  }

  async function reload(): Promise<void> {
    setEntries(await api.getRecentArchives())
  }

  async function remove(path: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.removeRecentArchive(path)
      await reload()
    } catch {
      setError('无法更新最近记录。')
    } finally {
      setBusy(false)
    }
  }

  async function clearAll(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.clearRecentArchives()
      await reload()
      setConfirmClear(false)
    } catch {
      setError('无法更新最近记录。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full animate-enter flex-col overflow-hidden paper-grain">
      <PageHeader
        eyebrow="TEMPORARY"
        title="临时查看"
        meta="压缩包只在这里临时查看，不会加入书架。也可以把 CBZ / ZIP / CBR / RAR / 7z / TAR 拖进窗口。"
        actions={
          <Button
            variant="ink"
            className="h-9 gap-1.5 px-3.5 text-[11.5px]"
            onClick={event => onOpenPicker(event.currentTarget)}
          >
            <Archive aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
            打开压缩包…
          </Button>
        }
      />

      <div className="library-scroll min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-1">
        {error && (
          <div
            role="alert"
            className="mb-4 flex items-center justify-between gap-3 rounded-[4px] border border-tea/35 bg-tea/[.06] px-4 py-2.5 text-[11px] text-tea"
          >
            <span>{error}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void retry()}
              className="flex-none text-[10px] underline underline-offset-2 transition-colors hover:text-tea-hi disabled:pointer-events-none disabled:opacity-50"
            >
              重试
            </button>
          </div>
        )}

        {entries === null ? (
          error ? null : (
            <div className="flex min-h-[320px] items-center justify-center rounded-[6px] border border-line-2/70 bg-paper-2/60">
              <span className="font-display text-[13px] tracking-[.08em] text-muted">
                正在读取最近记录…
              </span>
            </div>
          )
        ) : entries.length === 0 ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-[6px] border border-line-2/70 bg-paper-2/60 px-8 py-12 text-center shadow-panel">
            <CatStamp className="size-12" />
            <h2 className="mt-5 font-display text-[22px] font-semibold tracking-[.06em] text-ink">
              还没有临时打开过压缩包
            </h2>
            <p className="mt-2.5 max-w-[380px] text-[11.5px] leading-[1.85] text-muted">
              把 CBZ / ZIP / CBR / RAR / 7z / TAR 拖进窗口，或点右上角「打开压缩包…」。临时查看不会把文件加入书架，也不会出现在搜索与统计里。
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-[6px] border border-line-2/70 bg-paper-2 shadow-panel">
            <ul className="divide-y divide-line">
              {entries.map(entry => (
                <li
                  key={entry.path}
                  className="group flex items-center gap-2 pl-5 pr-3 transition-colors hover:bg-paper"
                >
                  <button
                    type="button"
                    onClick={event => onOpenArchive(entry.path, event.currentTarget)}
                    className="flex min-w-0 flex-1 items-center gap-4 py-4 text-left"
                  >
                    <span className="flex size-11 flex-none items-center justify-center rounded-[4px] border border-line bg-paper-3/55 text-tea/80 transition-colors group-hover:border-tea/25 group-hover:text-tea">
                      <FileArchive
                        aria-hidden="true"
                        strokeWidth={1.4}
                        className="size-[20px]"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span
                          className="truncate font-display text-[15px] font-semibold tracking-[.02em] text-ink"
                          title={entry.displayName}
                        >
                          {entry.displayName}
                        </span>
                        {entry.missing && (
                          <span className="flex-none rounded-[2px] border border-tea/35 px-1.5 py-0.5 text-[8.5px] leading-none tracking-[.08em] text-tea">
                            已丢失
                          </span>
                        )}
                      </span>
                      <span
                        className="mt-1 block truncate font-mono text-[9.5px] text-muted"
                        title={entry.path}
                      >
                        {entry.path}
                      </span>
                      <span className="mt-1.5 flex items-center gap-2 text-[10px] text-muted">
                        <span>
                          第{' '}
                          {entry.pageCount === 0
                            ? 0
                            : Math.min(entry.lastPageIndex + 1, entry.pageCount)}{' '}
                          / {entry.pageCount} 页
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatRelative(entry.lastOpenedAt)}</span>
                      </span>
                    </span>
                  </button>
                  <Button
                    variant="icon"
                    className="size-8 flex-none text-muted/70 hover:text-tea"
                    aria-label={`从最近临时打开中移除 ${entry.displayName}`}
                    disabled={busy}
                    onClick={event => {
                      event.stopPropagation()
                      void remove(entry.path)
                    }}
                  >
                    <Trash2 aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>

            <div className="border-t border-line bg-paper-2/70 px-5 py-3">
              {!confirmClear ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[10px] text-muted">
                    这份记录单独保存，不影响书架。
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="flex-none text-[10px] text-tea/85 transition-colors hover:text-tea hover:underline underline-offset-2"
                  >
                    清空最近临时打开
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[10px] leading-5 text-muted">
                    只清空这份记录和临时页，不删除原文件。
                  </p>
                  <span className="flex flex-none items-center gap-3 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="text-muted transition-colors hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void clearAll()}
                      className="text-tea transition-colors hover:text-tea-hi disabled:pointer-events-none disabled:opacity-50"
                    >
                      确认清空
                    </button>
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
