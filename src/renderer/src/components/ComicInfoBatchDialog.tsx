import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, X } from 'lucide-react'
import type { ComicInfoWritePreview, ComicInfoWriteReport } from '@shared/types'
import {
  EMPTY_COMIC_INFO_FORM,
  buildBatchComicInfoPatch,
  comicInfoValidationError,
  formatChange,
  patchIsEmpty,
  previewErrorText,
  writeErrorText,
  type ComicInfoFormValues
} from '@shared/comicInfoEdit'
import { api } from '../api'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'
import { ComicInfoFieldsForm } from './ComicInfoFieldsForm'

type Step = 'form' | 'preview' | 'report'

export function ComicInfoBatchDialog(props: {
  seriesPath: string
  onClose(): void
}) {
  const { seriesPath, onClose } = props
  const [step, setStep] = useState<Step>('form')
  const [form, setForm] = useState<ComicInfoFormValues>(EMPTY_COMIC_INFO_FORM)
  const [autoNumber, setAutoNumber] = useState(false)
  const [previews, setPreviews] = useState<ComicInfoWritePreview[]>([])
  const [report, setReport] = useState<ComicInfoWriteReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const writable = previews.filter(row => row.status === 'write').length

  async function loadPreview(): Promise<void> {
    const message = comicInfoValidationError(form)
    if (message) {
      setError(message)
      return
    }
    const patch = buildBatchComicInfoPatch(form)
    if (patchIsEmpty(patch) && !autoNumber) {
      setError('至少填写一个字段，或勾选「按卷顺序写入卷号」。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      setPreviews(await api.previewSeriesComicInfo(seriesPath, patch, autoNumber))
      setStep('preview')
    } catch (reason) {
      setError(writeErrorText(String(reason)))
    } finally {
      setBusy(false)
    }
  }

  async function apply(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await api.writeSeriesComicInfo(
        seriesPath,
        buildBatchComicInfoPatch(form),
        autoNumber
      )
      setReport(next)
      setStep('report')
    } catch (reason) {
      setError(writeErrorText(String(reason)))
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] flex max-h-[calc(100vh-64px)] w-[620px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4 px-6 pt-5">
            <div>
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                COMICINFO
              </div>
              <Dialog.Title className="font-display text-[22px] font-semibold leading-none tracking-[.04em] text-ink">
                把元数据写入全部卷
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[11px] leading-5 text-muted">
                {step === 'form'
                  ? '留空的字段保持各卷原值；标题、编号、总数、卷号、简介仍按卷单独编辑；月份 1–12、日期 1–31。'
                  : step === 'preview'
                    ? '确认每卷要写入的字段；有错误的卷不会写入。'
                    : '写入完成，书库会自动刷新自动作者、年份和标签。'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭批量写入" disabled={busy}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line px-6 py-4">
            {step === 'form' ? (
              <div className="space-y-4">
                <ComicInfoFieldsForm values={form} onChange={setForm} mode="batch" />
                <label className="flex items-center gap-2 text-[11px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={autoNumber}
                    onChange={event => setAutoNumber(event.target.checked)}
                    className="size-3.5 accent-tea"
                  />
                  按卷顺序写入卷号（Number / Count）
                </label>
              </div>
            ) : step === 'preview' ? (
              <PreviewList previews={previews} />
            ) : report ? (
              <ReportView report={report} />
            ) : null}

            {error && (
              <p
                role="alert"
                className="mt-3 rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
              >
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-line px-6 py-4">
            <span className="text-[10px] text-muted">
              {step === 'form'
                ? autoNumber
                  ? '将为每卷写入编号与总数'
                  : ''
                : step === 'preview'
                  ? `共 ${previews.length} 卷 · 写入 ${writable} 卷`
                  : report
                    ? `成功 ${report.written.length} 卷 · 失败 ${report.failed.length} 卷 · 无需修改 ${report.unchanged.length} 卷`
                    : ''}
            </span>
            <div className="flex flex-none items-center gap-2">
              {step === 'form' && (
                <>
                  <Button variant="ghost" onClick={onClose} disabled={busy}>
                    取消
                  </Button>
                  <Button variant="ink" onClick={() => void loadPreview()} disabled={busy}>
                    {busy ? '读取中…' : '预览改动'}
                  </Button>
                </>
              )}
              {step === 'preview' && (
                <>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setError(null)
                      setStep('form')
                    }}
                    disabled={busy}
                  >
                    返回修改
                  </Button>
                  <Button
                    variant="ink"
                    onClick={() => void apply()}
                    disabled={busy || writable === 0}
                  >
                    {busy ? '写入中…' : `写入 ${writable} 卷`}
                  </Button>
                </>
              )}
              {step === 'report' && (
                <Button variant="ink" onClick={onClose}>
                  完成
                </Button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PreviewList(props: { previews: ComicInfoWritePreview[] }) {
  if (props.previews.length === 0) {
    return (
      <p className="flex h-[160px] items-center justify-center px-6 text-center text-[11.5px] leading-6 text-muted">
        这个系列没有图片卷。只有图片卷可以写入 ComicInfo.xml。
      </p>
    )
  }
  return (
    <ul className="divide-y divide-line">
      {props.previews.map(row => {
        const errorText = previewErrorText(row)
        return (
          <li key={row.folderPath} className="flex items-start gap-3 py-3">
            <span
              className="min-w-0 flex-[0_0_38%] truncate font-mono text-[11px] text-ink-2"
              title={row.folderPath}
            >
              {row.folderName}
            </span>
            <span
              className={cn(
                'min-w-0 flex-1 text-right text-[10.5px] leading-5',
                row.status === 'error' ? 'text-tea' : 'text-muted'
              )}
            >
              {row.status === 'write' &&
                (row.changes.length === 0
                  ? '写入（整理重复或空白元素）'
                  : row.changes.map(change => formatChange(change)).join(' · '))}
              {row.status === 'unchanged' && '无需修改'}
              {row.status === 'error' && (errorText ?? '无法写入')}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function ReportView(props: { report: ComicInfoWriteReport }) {
  const { report } = props
  return (
    <div className="space-y-4 py-1">
      {report.written.length > 0 && (
        <ul className="divide-y divide-line">
          {report.written.map(row => (
            <li key={row.folderPath} className="flex items-center gap-2 py-2.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate font-mono text-ink-2" title={row.folderPath}>
                {row.folderName}
              </span>
              <ArrowRight aria-hidden="true" className="size-3 flex-none text-muted" />
              <span className="flex-none text-muted">
                {row.created ? '新建 ComicInfo.xml' : `${row.changes.length} 项更新`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.unchanged.length > 0 && (
        <p className="text-[10.5px] text-muted">
          无需修改：{report.unchanged.map(row => row.folderName).join('、')}
        </p>
      )}
      {report.failed.length > 0 && (
        <ul className="divide-y divide-line rounded-[3px] border border-tea/30 bg-tea/5 px-3">
          {report.failed.map(row => (
            <li key={row.folderPath} className="py-2.5 text-[11px] text-tea">
              <span className="font-mono">{row.folderName}</span>
              <span className="ml-2">{previewErrorText(row)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
