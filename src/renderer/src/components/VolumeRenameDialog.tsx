import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, X } from 'lucide-react'
import type {
  VolumeRenamePreview,
  VolumeRenameReport
} from '@shared/types'
import { renameableCount, volumeRenameErrorText } from '@shared/volumeRename'
import { api } from '../api'
import { Button } from './ui/Button'
import { cn } from '../lib/cn'

export function VolumeRenameDialog(props: {
  seriesPath: string
  onClose(): void
}) {
  const { seriesPath, onClose } = props
  const [previews, setPreviews] = useState<VolumeRenamePreview[] | null>(null)
  const [report, setReport] = useState<VolumeRenameReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setPreviews(null)
    setReport(null)
    setError(null)
    void api
      .previewVolumeRenames(seriesPath)
      .then(rows => {
        if (!active) return
        setPreviews(rows)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setError('无法读取卷目录信息。')
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [seriesPath, reloadKey])

  async function apply(): Promise<void> {
    if (applying) return
    setApplying(true)
    setError(null)
    try {
      const next = await api.applyVolumeRenames(seriesPath)
      setReport(next)
    } catch {
      setError('重命名失败，请重试。')
    } finally {
      setApplying(false)
    }
  }

  const count = previews ? renameableCount(previews) : 0
  const busy = loading || applying

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !applying) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] flex max-h-[calc(100vh-64px)] w-[620px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4 px-6 pt-5">
            <div>
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                VOLUME FOLDERS
              </div>
              <Dialog.Title className="font-display text-[22px] font-semibold leading-none tracking-[.04em] text-ink">
                按 ComicInfo 重命名卷目录
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[11px] leading-5 text-muted">
                新目录名直接使用每卷 ComicInfo.xml 的 &lt;Title&gt;。有错误的卷不会执行。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭重命名预览" disabled={applying}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line px-6 py-3">
            {loading ? (
              <div className="flex h-[160px] items-center justify-center text-[12px] text-muted">
                正在读取卷目录…
              </div>
            ) : error && !previews ? (
              <div className="flex h-[160px] flex-col items-center justify-center gap-3 text-[12px] text-tea">
                {error}
                <Button
                  variant="ghost"
                  onClick={() => setReloadKey(key => key + 1)}
                >
                  重试
                </Button>
              </div>
            ) : report ? (
              <RenameReportView report={report} />
            ) : (
              <PreviewList previews={previews ?? []} />
            )}
          </div>
          {error && previews && !report && (
            <p role="alert" className="border-t border-tea/25 bg-tea/5 px-6 py-2 text-[11px] text-tea">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-4 border-t border-line px-6 py-4">
            <span className="text-[10px] text-muted">
              {report
                ? report.renamed.length > 0
                  ? '目录已更新，书库会自动刷新。'
                  : '没有目录被重命名。'
                : loading
                  ? ''
                  : `共 ${previews?.length ?? 0} 卷 · 可重命名 ${count} 卷`}
            </span>
            <div className="flex flex-none items-center gap-2">
              {report ? (
                <Button variant="ink" onClick={onClose}>
                  完成
                </Button>
              ) : (
                <>
                  <Button variant="ghost" onClick={onClose} disabled={applying}>
                    取消
                  </Button>
                  <Button variant="ink" onClick={() => void apply()} disabled={busy || count === 0}>
                    {applying ? '重命名中…' : `重命名 ${count} 卷`}
                  </Button>
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PreviewList(props: { previews: VolumeRenamePreview[] }) {
  if (props.previews.length === 0) {
    return (
      <p className="flex h-[160px] items-center justify-center px-6 text-center text-[11.5px] leading-6 text-muted">
        这个系列没有可处理的图片卷。只有带 ComicInfo.xml 的图片卷会参与重命名。
      </p>
    )
  }
  return (
    <ul className="divide-y divide-line">
      {props.previews.map(row => {
        const errorText = volumeRenameErrorText(row)
        return (
          <li key={row.folderPath} className="flex items-start gap-3 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-[11px] text-ink-2" title={row.folderPath}>
                {row.currentName}
              </span>
              {row.title && (
                <span className="mt-0.5 block truncate text-[10px] text-muted" title={row.title}>
                  {row.title}
                </span>
              )}
            </span>
            <span
              className={cn(
                'flex min-w-0 max-w-[52%] flex-none items-center justify-end gap-1.5 text-right text-[11px]',
                row.status === 'error' ? 'text-tea' : 'text-ink-2'
              )}
            >
              {row.status === 'rename' && (
                <>
                  <ArrowRight aria-hidden="true" className="size-3 flex-none text-muted" />
                  <span className="truncate font-mono" title={row.newName ?? undefined}>
                    {row.newName}
                  </span>
                </>
              )}
              {row.status === 'unchanged' && (
                <span className="text-muted">无需改名</span>
              )}
              {row.status === 'error' && (
                <span className="truncate" title={errorText ?? undefined}>
                  {errorText}
                </span>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function RenameReportView(props: { report: VolumeRenameReport }) {
  const { report } = props
  return (
    <div className="space-y-4 py-1">
      <p className="text-[11px] text-muted">
        成功 {report.renamed.length} 卷 · 失败 {report.failed.length} 卷 · 无需改名{' '}
        {report.unchanged.length} 卷
      </p>
      {report.renamed.length > 0 && (
        <ul className="divide-y divide-line">
          {report.renamed.map(row => (
            <li key={row.folderPath} className="flex items-center gap-2 py-2.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate font-mono text-muted" title={row.oldName}>
                {row.oldName}
              </span>
              <ArrowRight aria-hidden="true" className="size-3 flex-none text-muted" />
              <span className="min-w-0 flex-1 truncate font-mono text-ink-2" title={row.newName}>
                {row.newName}
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.failed.length > 0 && (
        <ul className="divide-y divide-line rounded-[3px] border border-tea/30 bg-tea/5 px-3">
          {report.failed.map(row => (
            <li key={row.folderPath} className="py-2.5 text-[11px] text-tea">
              <span className="font-mono">{row.currentName}</span>
              <span className="ml-2">{volumeRenameErrorText(row)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
