import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ComicSummary } from '@shared/types'
import { volumeDisplayTitle } from '@shared/comicMeta'
import { cn } from '../lib/cn'

export function ReaderVolumeDrawer(props: {
  open: boolean
  volumes: ComicSummary[]
  currentPath: string
  seriesTitle?: string
  onClose(): void
  onSwitch(volumePath: string): void
}) {
  const { open, volumes, currentPath, seriesTitle, onClose, onSwitch } = props
  return (
    <Dialog.Root
      open={open}
      onOpenChange={value => {
        if (!value) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content
          className="paper-grain fixed inset-y-0 right-0 z-[70] flex w-[320px] max-w-[calc(100vw-32px)] flex-col border-l border-line-2 bg-paper-2 text-ink shadow-sheet data-[state=open]:animate-sheet-in"
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
                VOLUMES
              </div>
              <Dialog.Title className="mt-1 font-display text-[20px] font-semibold leading-none tracking-[.04em]">
                卷
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭卷列表"
                className="flex size-8 items-center justify-center rounded-full border border-line bg-paper text-muted transition-colors hover:border-tea hover:text-tea"
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto py-2">
            {volumes.map((volume, index) => {
              const title = volumeDisplayTitle(volume, index, seriesTitle)
              const current = volume.folderPath === currentPath
              const disabled = volume.isMissing || Boolean(volume.issue)
              return (
                <button
                  key={volume.folderPath}
                  type="button"
                  disabled={disabled}
                  aria-current={current ? 'page' : undefined}
                  onClick={() => {
                    if (current) {
                      onClose()
                      return
                    }
                    onSwitch(volume.folderPath)
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 px-5 py-3 text-left transition-colors disabled:cursor-default disabled:opacity-45',
                    current
                      ? 'bg-tea/10 text-ink'
                      : 'text-ink-2 hover:bg-paper-3/60 hover:text-ink'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 flex-none rounded-full',
                      current ? 'bg-tea' : 'bg-transparent'
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{title}</span>
                  {current && (
                    <span className="flex-none font-mono text-[8.5px] tracking-[.1em] text-tea">
                      当前
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
