import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Archive, FileArchive, Trash2, X } from 'lucide-react'
import type { RecentArchive } from '@shared/types'
import { formatRelative } from '@shared/seriesView'
import { api } from '../api'
import { Button } from './ui/Button'

export function RecentArchivesDialog(props: {
  onClose(): void
  onOpenArchive(path: string): void
  onOpenPicker(): void
}) {
  const { onClose, onOpenArchive, onOpenPicker } = props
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
  }, [])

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
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-40 flex max-h-[calc(100vh-56px)] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4 px-6 pt-6">
            <div>
              <div className="mb-2 font-mono text-[8.5px] tracking-[.2em] text-muted">
                TEMPORARY
              </div>
              <Dialog.Title className="font-display text-[26px] font-semibold leading-none tracking-[.05em] text-ink">
                最近临时打开
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭最近临时打开">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 px-6 text-[11.5px] leading-[1.75] text-muted">
            压缩包只在这里临时查看，不会加入书架。
          </Dialog.Description>

          <div className="mt-4 flex items-center gap-3 px-6">
            <Button variant="ink" className="h-9" onClick={onOpenPicker}>
              打开压缩包…
            </Button>
            <span className="text-[10px] text-muted">也可以把 CBZ / ZIP 拖进窗口</span>
          </div>

          {error && (
            <div className="mx-6 mt-4 flex items-center justify-between gap-3 rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea">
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

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line">
            {entries === null ? (
              error ? null : (
                <div className="flex h-[184px] items-center justify-center font-display text-[13px] tracking-[.06em] text-muted">
                  正在读取最近记录…
                </div>
              )
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-10 py-12 text-center">
                <Archive
                  aria-hidden="true"
                  strokeWidth={1.3}
                  className="size-7 text-muted/60"
                />
                <p className="mt-3 max-w-[330px] text-[11.5px] leading-[1.9] text-muted">
                  还没有临时打开过压缩包。把 CBZ/ZIP 拖进窗口，或点上面的按钮。
                </p>
              </div>
            ) : (
              <ul className="px-6">
                {entries.map(entry => (
                  <li
                    key={entry.path}
                    className="group flex items-center gap-2 border-b border-line last:border-b-0"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenArchive(entry.path)}
                      className="flex min-w-0 flex-1 items-center gap-3 py-3.5 text-left"
                    >
                      <span className="flex size-10 flex-none items-center justify-center rounded-[3px] border border-line bg-paper-3/60 text-tea/80 transition-colors group-hover:border-tea/25 group-hover:text-tea">
                        <FileArchive
                          aria-hidden="true"
                          strokeWidth={1.4}
                          className="size-[19px]"
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span
                            className="truncate text-[12.5px] leading-snug text-ink"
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
                          className="mt-0.5 block truncate font-mono text-[9px] text-muted"
                          title={entry.path}
                        >
                          {entry.path}
                        </span>
                        <span className="mt-1 flex items-center gap-2 text-[10px] text-muted">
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
            )}
          </div>

          {entries !== null && entries.length > 0 && (
            <div className="border-t border-line px-6 py-3">
              {!confirmClear ? (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[9.5px] text-muted">
                    这份记录单独保存，不影响书架。
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="flex-none text-[10px] text-tea/80 transition-colors hover:text-tea hover:underline underline-offset-2"
                  >
                    清空最近临时打开
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-4">
                  <p className="text-[9.5px] leading-5 text-muted">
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
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
