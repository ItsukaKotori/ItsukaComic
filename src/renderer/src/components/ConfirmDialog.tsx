import { useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { Button } from './ui/Button'

export function ConfirmDialog(props: {
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm(): void | Promise<void>
  onClose(): void
}) {
  const { title, description, confirmLabel, onConfirm, onClose } = props
  const [busy, setBusy] = useState(false)

  async function confirm(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await onConfirm()
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !busy) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-50 w-[380px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <Dialog.Title className="font-display text-[22px] font-semibold leading-tight tracking-[.05em] text-ink">
              {title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭确认窗口" disabled={busy}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-3 text-[11.5px] leading-[1.8] text-muted">
            {description}
          </Dialog.Description>

          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button variant="ink" type="button" onClick={() => void confirm()} disabled={busy}>
              {busy ? '处理中…' : confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
