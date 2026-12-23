import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { api } from '../api'
import { Button } from './ui/Button'
import { TagInput } from './TagInput'

export function BatchTagDialog(props: {
  mode: 'add' | 'remove'
  volumePaths: string[]
  suggestions: string[]
  onClose(): void
  onDone(message: string): void
}) {
  const { mode, volumePaths, suggestions, onClose, onDone } = props
  const [tags, setTags] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(): Promise<void> {
    if (busy || tags.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const report =
        mode === 'add'
          ? await api.batchAddTags(volumePaths, tags)
          : await api.batchRemoveTags(volumePaths, tags)
      onDone(
        mode === 'add'
          ? `已为 ${report.matchedVolumes} 卷添加标签`
          : `已从 ${report.matchedVolumes} 卷移除标签`
      )
      onClose()
    } catch {
      setError('批量更新标签失败，请重试。')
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
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                BATCH TAGS
              </div>
              <Dialog.Title className="font-display text-[22px] font-semibold leading-none tracking-[.04em] text-ink">
                {mode === 'add' ? '为所选卷添加标签' : '从所选卷移除标签'}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[11px] leading-5 text-muted">
                已选择 {volumePaths.length} 卷。{mode === 'add'
                  ? '新标签会追加到系列已有标签上。'
                  : '只移除匹配的标签，其余标签保留。'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭标签窗口" disabled={busy}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 rounded-[4px] border border-line bg-paper px-3 py-2.5">
            <TagInput
              value={tags}
              onChange={setTags}
              suggestions={suggestions}
              ariaLabel={mode === 'add' ? '要添加的标签' : '要移除的标签'}
              placeholder={
                mode === 'add'
                  ? '输入标签后按 Enter，可一次输入多个'
                  : '输入要移除的标签后按 Enter'
              }
            />
          </div>

          {error && (
            <p
              role="alert"
              className="mt-3 rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
            >
              {error}
            </p>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              variant="ink"
              className="h-10 px-4 text-[11.5px]"
              onClick={() => void submit()}
              disabled={busy || tags.length === 0}
            >
              {busy
                ? '处理中…'
                : mode === 'add'
                  ? `添加 ${tags.length} 个标签`
                  : `移除 ${tags.length} 个标签`}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
