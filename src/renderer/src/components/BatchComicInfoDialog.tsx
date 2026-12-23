import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { buildBatchComicInfoPatch, comicInfoValidationError, patchIsEmpty } from '@shared/comicInfoEdit'
import { EMPTY_COMIC_INFO_FORM, type ComicInfoFormValues } from '@shared/comicInfoFields'
import { api } from '../api'
import { Button } from './ui/Button'
import { ComicInfoFieldsForm } from './ComicInfoFieldsForm'

export function BatchComicInfoDialog(props: {
  volumePaths: string[]
  onClose(): void
  onDone(message: string): void
}) {
  const { volumePaths, onClose, onDone } = props
  const [form, setForm] = useState<ComicInfoFormValues>(EMPTY_COMIC_INFO_FORM)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<{
    written: number
    unchanged: number
    failed: number
  } | null>(null)

  async function submit(): Promise<void> {
    if (busy) return
    const message = comicInfoValidationError(form)
    if (message) {
      setError(message)
      return
    }
    const patch = buildBatchComicInfoPatch(form)
    if (patchIsEmpty(patch)) {
      setError('至少填写一个字段。')
      return
    }
    setBusy(true)
    setError(null)
    let written = 0
    let unchanged = 0
    let failed = 0
    for (const path of volumePaths) {
      try {
        const result = await api.writeComicInfo(path, patch)
        if (result.failed.length > 0) failed += result.failed.length
        else if (result.written.length > 0) written += result.written.length
        else unchanged += result.unchanged.length
      } catch {
        failed++
      }
    }
    setReport({ written, unchanged, failed })
    setBusy(false)
  }

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !busy) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] flex max-h-[calc(100vh-64px)] w-[620px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4 px-6 pt-5">
            <div>
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                BATCH COMICINFO
              </div>
              <Dialog.Title className="font-display text-[22px] font-semibold leading-none tracking-[.04em] text-ink">
                批量写入 ComicInfo.xml
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[11px] leading-5 text-muted">
                为所选 {volumePaths.length} 个图片卷写入相同字段；留空的字段保持各卷原值。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭批量写入" disabled={busy}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line px-6 py-4">
            {report ? (
              <div className="space-y-2 py-2 text-[12px] text-ink-2">
                <p>
                  写入完成：成功{' '}
                  <strong className="font-mono text-tea">{report.written}</strong> 卷，无需修改{' '}
                  <strong className="font-mono">{report.unchanged}</strong> 卷，失败{' '}
                  <strong className="font-mono">{report.failed}</strong> 卷。
                </p>
                <p className="text-[10.5px] leading-5 text-muted">
                  书库会自动刷新自动作者、年份和标签。
                </p>
              </div>
            ) : (
              <ComicInfoFieldsForm values={form} onChange={setForm} mode="batch" />
            )}
            {error && (
              <p
                role="alert"
                className="mt-3 rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
              >
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-4">
            {report ? (
              <Button
                variant="ink"
                onClick={() => {
                  onDone(
                    `已写入 ${report.written} 卷，无需修改 ${report.unchanged} 卷，失败 ${report.failed} 卷`
                  )
                  onClose()
                }}
              >
                完成
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={onClose} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="ink"
                  onClick={() => void submit()}
                  disabled={busy}
                >
                  {busy ? '写入中…' : `写入 ${volumePaths.length} 卷`}
                </Button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
