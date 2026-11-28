import { useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { SeriesSummary } from '@shared/types'
import { api } from '../api'
import { Button } from './ui/Button'

export function MetadataDialog(props: {
  series: SeriesSummary
  onClose(): void
}) {
  const { series, onClose } = props
  const [title, setTitle] = useState(series.customTitle ?? '')
  const [author, setAuthor] = useState(series.author ?? '')
  const [saving, setSaving] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    try {
      await api.updateSeries(series.seriesPath, {
        customTitle: title.trim() ? title.trim() : null,
        author: author.trim()
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-40 w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="mb-2 font-mono text-[8.5px] tracking-[.2em] text-muted">
                METADATA
              </div>
              <Dialog.Title className="font-display text-[24px] font-semibold leading-none tracking-[.05em] text-ink">
                编辑系列
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭编辑窗口">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 text-[11.5px] leading-[1.75] text-muted">
            系列名会替换文件夹名显示；作者会参与搜索。卷按顺序显示为第 1 卷、第 2 卷…
          </Dialog.Description>

          <form onSubmit={event => void save(event)} className="mt-5 space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">系列名</span>
              <input
                autoFocus
                value={title}
                onChange={event => setTitle(event.target.value)}
                placeholder={series.title}
                maxLength={120}
                autoComplete="off"
                className="h-10 w-full rounded-[3px] border border-line bg-paper px-3 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-tea"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">作者</span>
              <input
                value={author}
                onChange={event => setAuthor(event.target.value)}
                placeholder="可选"
                maxLength={80}
                autoComplete="off"
                className="h-10 w-full rounded-[3px] border border-line bg-paper px-3 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-tea"
              />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" type="button" onClick={onClose}>
                取消
              </Button>
              <Button variant="ink" type="submit" disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
