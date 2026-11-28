import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Folder, Plus, X } from 'lucide-react'
import type { LibrarySnapshot } from '@shared/types'
import { countSeriesByFolder } from '@shared/seriesView'
import { api } from '../api'
import { cn } from '../lib/cn'
import { CatStamp } from './CatStamp'
import { Button } from './ui/Button'

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

const CLOSE_ANIMATION_MS = 300

export function SettingsView(props: {
  snapshot: LibrarySnapshot | null
  onClose(): void
}) {
  const { snapshot, onClose } = props
  const folders = snapshot?.watchedFolders ?? []
  const [closing, setClosing] = useState(false)
  const [confirmingFolder, setConfirmingFolder] = useState<string | null>(null)
  const [confirmingMissing, setConfirmingMissing] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const counts = useMemo(
    () => countSeriesByFolder(snapshot?.series ?? [], folders),
    [folders, snapshot]
  )
  const missingCount = useMemo(
    () => snapshot?.comics.filter(comic => comic.isMissing).length ?? 0,
    [snapshot]
  )

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current)
    }
  }, [])

  function requestClose(): void {
    if (closing) return
    setClosing(true)
    closeTimer.current = setTimeout(() => {
      onClose()
      requestAnimationFrame(() => document.getElementById('settings-trigger')?.focus())
    }, CLOSE_ANIMATION_MS)
  }

  async function removeFolder(folder: string): Promise<void> {
    await api.removeWatchedFolder(folder)
    setConfirmingFolder(null)
  }

  async function cleanMissing(): Promise<void> {
    await api.removeMissingComics()
    setConfirmingMissing(false)
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) requestClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px]',
            closing ? 'animate-fade-out' : 'data-[state=open]:animate-fade-in'
          )}
        />
        <Dialog.Content
          className={cn(
            'paper-grain fixed right-0 top-0 z-40 flex h-full w-[460px] max-w-[calc(100vw-24px)] flex-col border-l border-line-2 bg-paper-2 px-[38px] pb-[26px] pt-[34px] shadow-sheet',
            closing ? 'animate-sheet-out' : 'data-[state=open]:animate-sheet-in'
          )}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="mb-2 font-mono text-[8.5px] tracking-[.2em] text-muted">
                MY SHELF
              </div>
              <Dialog.Title className="font-display text-[28px] font-semibold leading-none tracking-[.05em] text-ink">
                书架设置
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭设置">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 max-w-[330px] text-[11.5px] leading-[1.75] text-muted">
            监控下列文件夹。一个系列文件夹下，每个直接包含图片的子文件夹、单个 PDF 或单个 EPUB 都会被识别为一卷；文件夹本身直接包含这些内容时视为单卷系列。
          </Dialog.Description>

          {missingCount > 0 && (
            <div className="mt-4 rounded-[3px] border border-line bg-paper-3 px-3 py-2.5 text-[9.5px] leading-5 text-muted">
              {!confirmingMissing ? (
                <div className="flex items-center justify-between gap-3">
                  <span>
                    <strong className="font-semibold text-ink-2">
                      {missingCount} 卷
                    </strong>
                    的文件夹已丢失
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingMissing(true)}
                    className="flex-none text-tea transition-colors hover:text-tea-hi hover:underline underline-offset-2"
                  >
                    清理记录
                  </button>
                </div>
              ) : (
                <>
                  <p>只移除书架记录，不删除磁盘文件；进度和元数据会一起删除。</p>
                  <div className="mt-2 flex justify-end gap-4">
                    <button
                      type="button"
                      onClick={() => setConfirmingMissing(false)}
                      className="text-muted transition-colors hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void cleanMissing()}
                      className="text-tea transition-colors hover:text-tea-hi"
                    >
                      确认清理
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="mt-6 flex-1 overflow-y-auto">
            <ul>
              {folders.map(folder => (
                <li key={folder} className="border-b border-line first:border-t">
                  <div className="flex items-center gap-3 py-3.5">
                    <Folder
                      aria-hidden="true"
                      strokeWidth={1.6}
                      className="size-[18px] flex-none text-tea/80"
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[12.5px] leading-snug text-ink"
                        title={folder}
                      >
                        {folderName(folder)}
                      </span>
                      <span
                        className="mt-0.5 block truncate font-mono text-[9px] text-muted"
                        title={folder}
                      >
                        {folder}
                      </span>
                    </span>
                    <span className="flex flex-none flex-col items-end gap-1">
                      <span className="text-[10px] text-muted">
                        {counts.get(folder) ?? 0} 本
                      </span>
                      {confirmingFolder !== folder ? (
                        <button
                          type="button"
                          onClick={() => setConfirmingFolder(folder)}
                          aria-label={`移除 ${folderName(folder)}`}
                          className="text-[10px] text-tea/80 transition-colors hover:text-tea hover:underline underline-offset-2"
                        >
                          移除
                        </button>
                      ) : (
                        <span className="flex items-center gap-2 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setConfirmingFolder(null)}
                            aria-label={`取消移除 ${folderName(folder)}`}
                            className="text-muted transition-colors hover:text-ink"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeFolder(folder)}
                            aria-label={`确认移除 ${folderName(folder)}`}
                            className="text-tea transition-colors hover:text-tea-hi"
                          >
                            确认
                          </button>
                        </span>
                      )}
                    </span>
                  </div>
                  {confirmingFolder === folder && (
                    <p className="pb-3 text-[9.5px] leading-5 text-muted">
                      会同时移除该文件夹下的系列记录（仍被其他监控文件夹覆盖的除外），不会删除磁盘文件。
                    </p>
                  )}
                </li>
              ))}
              {folders.length === 0 && (
                <li className="border-y border-line py-6 text-center text-[11px] text-muted">
                  还没有监控文件夹
                </li>
              )}
            </ul>

            <Button
              variant="ink"
              className="mt-5 w-full"
              onClick={() => void api.addWatchedFolder()}
            >
              <Plus aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
              添加监控文件夹
            </Button>

            <div className="mt-4 flex items-center gap-2 rounded-[3px] border border-line bg-paper-3 px-3 py-2.5 text-[9.5px] leading-5 text-muted">
              <span className="size-1.5 flex-none rounded-full bg-tea" />
              <span>
                <strong className="font-semibold text-ink-2">自动扫描已开启</strong>
                {' · '}文件夹变化会实时更新书架
              </span>
            </div>
          </div>

          <div className="mt-auto flex items-end justify-between gap-3 border-t border-line pt-5 text-[9.5px] leading-[1.7] text-muted">
            <span>
              ItsukaComic 0.1.0
              <br />
              数据仅保存在本机
            </span>
            <CatStamp className="size-[22px]" />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
