import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { FileText, Upload, X } from 'lucide-react'
import type { ComicInfoImportPreview, ComicInfoWriteError } from '@shared/types'
import type { ComicInfoFieldDef } from '@shared/comicInfoFields'
import {
  comicInfoDisplayValuesFromForm,
  hasComicInfoDisplayValue,
  type ComicInfoDisplayValue,
  type ComicInfoDisplayValues
} from '@shared/comicInfoView'
import {
  comicInfoImportStatusText,
  formatByteSize,
  formatImportFieldStats,
  formatRawDiffStats,
  importFieldStats,
  removedUnknownElements
} from '@shared/comicInfoImport'
import {
  renderedDiffGroups,
  type RenderedDiffGroup,
  type RenderedDiffStatus
} from '@shared/comicInfoImportDiff'
import { writeErrorText } from '@shared/comicInfoEdit'
import { diffXmlLines, type XmlDiffLine } from '@shared/xmlDiff'
import { api } from '../api'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'
import { ComicInfoReadOnly, ComicInfoValue } from './ComicInfoReadOnly'

type ImportTab = 'rendered' | 'raw'

function previewErrorSummary(preview: ComicInfoImportPreview): string {
  if (preview.message) return preview.message
  if (preview.error) return writeErrorText(preview.error)
  return '内容需要修正'
}

function DiffCell(props: {
  field: ComicInfoFieldDef
  side: 'old' | 'new'
  status: RenderedDiffStatus
  value: ComicInfoDisplayValue
}) {
  const { field, side, status, value } = props
  const isOld = side === 'old'
  const hasValue = hasComicInfoDisplayValue(value)
  let shell = 'border-transparent border-l-line/50 bg-paper/45'
  if (status === 'modified') {
    shell = isOld
      ? 'border-tea/30 border-l-tea bg-tea/5'
      : 'border-moss/30 border-l-moss bg-moss/5'
  } else if (status === 'added') {
    shell = isOld
      ? 'border-dashed border-line/70 border-l-line/50 bg-transparent'
      : 'border-moss/30 border-l-moss bg-moss/10'
  } else if (status === 'removed') {
    shell = isOld
      ? 'border-tea/30 border-l-tea bg-tea/10'
      : 'border-dashed border-line/70 border-l-line/50 bg-transparent'
  }
  const badge =
    status === 'modified'
      ? { text: '修改', className: 'bg-ink/5 text-ink-2' }
      : status === 'added' && !isOld
        ? { text: '新增', className: 'bg-moss/15 text-moss' }
        : status === 'removed' && isOld
          ? { text: '删除', className: 'bg-tea/10 text-tea' }
          : null

  return (
    <div className={cn('min-w-0 rounded-[3px] border border-l-2 px-2.5 py-2', shell)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-mono text-[8px] tracking-[.1em] text-muted/65 md:hidden">
            {isOld ? '当前' : '导入后'}
          </span>
          <span className="truncate font-mono text-[8.5px] tracking-[.14em] text-muted">
            {field.label}
          </span>
        </div>
        {badge && (
          <span
            className={cn(
              'flex-none rounded-[2px] px-1.5 py-0.5 font-mono text-[8.5px] leading-none',
              badge.className
            )}
          >
            {badge.text}
          </span>
        )}
      </div>
      <div className={cn('mt-1.5', isOld && status === 'modified' && 'opacity-80')}>
        {status === 'added' && isOld ? (
          <span className="text-[11px] text-muted/65">原先无此项</span>
        ) : status === 'removed' && !isOld ? (
          <span className="text-[11px] text-muted/65">将删除</span>
        ) : hasValue ? (
          <ComicInfoValue field={field} value={value} />
        ) : (
          <span className="text-[11px] text-muted/65">（未设置）</span>
        )}
      </div>
    </div>
  )
}

function RenderedPaired(props: {
  groups: RenderedDiffGroup[]
  oldValues: ComicInfoDisplayValues
  newValues: ComicInfoDisplayValues
}) {
  const { groups, oldValues, newValues } = props
  return (
    <div className="space-y-4">
      <div className="hidden grid-cols-2 gap-4 md:grid">
        <div className="border-b border-line pb-1.5 font-mono text-[9px] tracking-[.16em] text-muted">
          当前
        </div>
        <div className="border-b border-line pb-1.5 font-mono text-[9px] tracking-[.16em] text-muted">
          导入后
        </div>
      </div>
      {groups.map(group => (
        <section key={group.id}>
          <div className="mb-1.5 font-mono text-[9px] tracking-[.16em] text-muted">
            {group.label}
          </div>
          <div className="space-y-1.5">
            {group.rows.map(row => (
              <div
                key={row.field.key}
                className="grid gap-1.5 md:grid-cols-2 md:gap-4"
              >
                <DiffCell
                  field={row.field}
                  side="old"
                  status={row.status}
                  value={oldValues[row.field.key]}
                />
                <DiffCell
                  field={row.field}
                  side="new"
                  status={row.status}
                  value={newValues[row.field.key]}
                />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function RenderedSingle(props: {
  preview: ComicInfoImportPreview
  newValues: ComicInfoDisplayValues
}) {
  const { preview, newValues } = props
  const hasAny = Object.values(newValues).some(hasComicInfoDisplayValue)
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section>
        <div className="mb-2 font-mono text-[9px] tracking-[.16em] text-muted">当前</div>
        {preview.existingError ? (
          <div className="rounded-[4px] border border-tea/25 bg-tea/5 px-4 py-4">
            <p className="text-[12px] font-medium text-ink-2">
              当前文件无法解析，无法生成字段对比
            </p>
            <p className="mt-1 text-[10.5px] text-tea">
              {writeErrorText(preview.existingError)}
            </p>
            <p className="mt-2 text-[10px] leading-4 text-muted">
              仍可用合法的新内容整体替换它。
            </p>
          </div>
        ) : (
          <div className="flex min-h-[168px] flex-col items-center justify-center rounded-[4px] border border-dashed border-line-2 bg-paper/50 px-4 text-center">
            <FileText aria-hidden="true" strokeWidth={1.4} className="size-6 text-muted/60" />
            <p className="mt-2 text-[12px] text-ink-2">尚无 ComicInfo.xml</p>
            <p className="mt-1 text-[10px] text-muted">导入后会在卷目录创建该文件</p>
          </div>
        )}
      </section>
      <section>
        <div className="mb-2 font-mono text-[9px] tracking-[.16em] text-muted">导入后</div>
        {hasAny ? (
          <ComicInfoReadOnly values={newValues} />
        ) : (
          <p className="text-[11.5px] text-muted">
            新文件没有已知字段；仍会创建一个有效的 ComicInfo.xml。
          </p>
        )}
      </section>
    </div>
  )
}

function RawDiffRow({ line }: { line: XmlDiffLine }) {
  const marker = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '
  const label =
    line.kind === 'add' ? '新增行' : line.kind === 'remove' ? '删除行' : '未变化行'
  return (
    <div
      className={cn(
        'grid grid-cols-[36px_36px_18px_minmax(0,1fr)] border-l-2',
        line.kind === 'add'
          ? 'border-moss bg-moss/10'
          : line.kind === 'remove'
            ? 'border-tea bg-tea/10'
            : 'border-transparent'
      )}
    >
      <span className="select-none border-r border-line/50 px-1 py-0.5 text-right text-[9.5px] text-muted/55">
        {line.oldLine ?? ''}
      </span>
      <span className="select-none border-r border-line/50 px-1 py-0.5 text-right text-[9.5px] text-muted/55">
        {line.newLine ?? ''}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'select-none py-0.5 text-center',
          line.kind === 'add'
            ? 'text-moss'
            : line.kind === 'remove'
              ? 'text-tea'
              : 'text-muted/35'
        )}
      >
        {marker}
      </span>
      <span className="min-w-0 whitespace-pre-wrap break-all px-2 py-0.5 text-ink-2">
        <span className="sr-only">{label}：</span>
        {line.text || ' '}
      </span>
    </div>
  )
}

function RawDiff(props: {
  before: string | null
  after: string
  existingError: ComicInfoWriteError | null
  isNew: boolean
}) {
  const { before, after, existingError, isNew } = props
  const lines = diffXmlLines(before, after)
  const stats = formatRawDiffStats(lines)
  const oldUnreadable = before === null && !isNew
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-muted">
        <span>
          {isNew
            ? '新文件 · 全部内容将新增'
            : oldUnreadable
              ? `旧原文无法读取${existingError ? `（${writeErrorText(existingError)}）` : ''}，仅显示新内容`
              : '逐行对比（比较前统一换行与 BOM）'}
        </span>
        <span className="font-mono">{stats}</span>
      </div>
      <div className="max-h-[340px] overflow-auto rounded-[4px] border border-line bg-paper-3/40 font-mono text-[11px] leading-5">
        {lines.map((line, index) => (
          <RawDiffRow key={index} line={line} />
        ))}
      </div>
    </div>
  )
}

function UnknownNotices({ preview }: { preview: ComicInfoImportPreview }) {
  const removed = removedUnknownElements(preview.existingOther, preview.incomingOther)
  return (
    <>
      {preview.incomingOther.length > 0 && (
        <p className="mt-3 rounded-[3px] border border-moss/25 bg-moss/5 px-3 py-2 text-[10px] leading-4 text-ink-2">
          另有 {preview.incomingOther.length} 个未识别元素（
          {preview.incomingOther.join('、')}），将原样随导入内容写入；可在原文差异查看
        </p>
      )}
      {removed.length > 0 && (
        <p className="mt-2 rounded-[3px] border border-tea/25 bg-tea/5 px-3 py-2 text-[10px] leading-4 text-tea">
          现有文件中的 {removed.length} 个未识别元素将在替换后移除（{removed.join('、')}）
        </p>
      )}
    </>
  )
}

export function ComicInfoImportDialog(props: {
  folderPath: string
  seriesName: string
  volumeName: string
  folderName: string
  onClose(): void
  onImported(status: 'created' | 'replaced'): void
}) {
  const {
    folderPath,
    seriesName,
    volumeName,
    folderName,
    onClose,
    onImported
  } = props
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const renderedTabRef = useRef<HTMLButtonElement>(null)
  const rawTabRef = useRef<HTMLButtonElement>(null)
  const [xml, setXml] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [lastFileXml, setLastFileXml] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [pickerBusy, setPickerBusy] = useState(false)
  const [preview, setPreview] = useState<ComicInfoImportPreview | null>(null)
  const [previewXml, setPreviewXml] = useState('')
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [tab, setTab] = useState<ImportTab>('rendered')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (xml.trim().length === 0) {
      setPreview(null)
      setPreviewXml('')
      setPreviewError(null)
      setPreviewLoading(false)
      setSubmitError(null)
      return () => {
        cancelled = true
      }
    }
    setPreviewLoading(true)
    setPreviewError(null)
    setSubmitError(null)
    const snapshot = xml
    const timer = window.setTimeout(() => {
      void api
        .previewComicInfoImport(folderPath, snapshot)
        .then(next => {
          if (cancelled) return
          setPreview(next)
          setPreviewXml(snapshot)
          setPreviewLoading(false)
        })
        .catch(() => {
          if (cancelled) return
          setPreview(null)
          setPreviewXml('')
          setPreviewError('无法读取导入预览，请重试。')
          setPreviewLoading(false)
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [folderPath, xml])

  const previewReady =
    preview !== null &&
    previewXml === xml &&
    !previewLoading &&
    previewError === null
  const activePreview = previewReady ? preview : null
  const checking = xml.trim().length > 0 && activePreview === null && previewError === null
  const byteSize = useMemo(() => new TextEncoder().encode(xml).length, [xml])
  const sourcePill = fileName
    ? `${fileName}${lastFileXml !== null && xml !== lastFileXml ? ' · 已编辑' : ''}`
    : xml.trim().length > 0
      ? '手动粘贴'
      : null
  const oldValues = comicInfoDisplayValuesFromForm(activePreview?.existing ?? null)
  const newValues = comicInfoDisplayValuesFromForm(activePreview?.incoming ?? null)
  const groups =
    activePreview && activePreview.status !== 'error'
      ? renderedDiffGroups(oldValues, newValues, activePreview)
      : []
  const comparableExisting =
    activePreview !== null &&
    activePreview.status !== 'create' &&
    activePreview.existingError === null &&
    activePreview.existing !== null &&
    activePreview.incoming !== null
  const fieldStatsText = activePreview
    ? formatImportFieldStats(importFieldStats(activePreview.changes))
    : ''
  const canSubmit =
    !submitting &&
    !previewLoading &&
    fileError === null &&
    activePreview !== null &&
    (activePreview.status === 'create' || activePreview.status === 'replace')
  let primaryLabel = '创建 ComicInfo.xml'
  if (submitting) primaryLabel = '写入中…'
  else if (activePreview?.status === 'unchanged') primaryLabel = '无需修改'
  else if (activePreview?.status === 'replace') primaryLabel = '替换 ComicInfo.xml'
  const footerStatus = activePreview
    ? activePreview.status === 'error'
      ? previewErrorSummary(activePreview)
      : comicInfoImportStatusText(activePreview.status)
    : previewError
      ? previewError
      : xml.trim().length > 0
        ? '正在检查 XML…'
        : '等待导入内容'

  function switchTab(next: ImportTab): void {
    setTab(next)
    window.requestAnimationFrame(() => {
      ;(next === 'rendered' ? renderedTabRef : rawTabRef).current?.focus()
    })
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      switchTab(tab === 'rendered' ? 'raw' : 'rendered')
    } else if (event.key === 'Home') {
      event.preventDefault()
      switchTab('rendered')
    } else if (event.key === 'End') {
      event.preventDefault()
      switchTab('raw')
    }
  }

  async function pickFile(): Promise<void> {
    if (pickerBusy || submitting) return
    setPickerBusy(true)
    setFileError(null)
    try {
      const file = await api.pickComicInfoFile(folderPath)
      if (!file) return
      if (file.xml === null) {
        setFileError(
          `无法使用 ${file.fileName}：${file.message ?? (file.error ? writeErrorText(file.error) : '无法读取所选文件。')}`
        )
        return
      }
      setFileName(file.fileName)
      setLastFileXml(file.xml)
      setXml(file.xml)
      setFileError(null)
      setTab('rendered')
    } catch {
      setFileError('无法打开文件选择器，请重试。')
    } finally {
      setPickerBusy(false)
    }
  }

  async function submit(): Promise<void> {
    if (!activePreview || !canSubmit) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const report = await api.importComicInfo(folderPath, xml)
      if (report.status === 'error') {
        setSubmitError(
          report.message ??
            (report.error ? writeErrorText(report.error) : '写入失败，请重试。')
        )
        return
      }
      if (report.status === 'unchanged') {
        setSubmitError('内容与现有文件一致，未改动 ComicInfo.xml。')
        return
      }
      onImported(report.status)
    } catch {
      setSubmitError('写入失败，请重试。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !submitting) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] flex max-h-[calc(100vh-48px)] w-[900px] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[6px] border border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-fade-in">
          <header className="flex flex-none items-start justify-between gap-4 px-6 pt-5">
            <div className="min-w-0">
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                COMICINFO / IMPORT
              </div>
              <Dialog.Title className="font-display text-[24px] font-semibold leading-none tracking-[.04em] text-ink">
                导入 ComicInfo.xml
              </Dialog.Title>
              <Dialog.Description className="mt-2 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[11px] text-muted">
                <span className="min-w-0 truncate">
                  {seriesName} · {volumeName}
                </span>
                <span aria-hidden="true">·</span>
                <span className="min-w-0 truncate font-mono text-[10px]">{folderName}</span>
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                variant="icon"
                aria-label="关闭导入 ComicInfo.xml"
                disabled={submitting}
              >
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </header>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line px-6 py-4">
            <section aria-label="导入来源">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="ghost"
                  className="h-8 px-2.5"
                  onClick={() => textareaRef.current?.focus()}
                  disabled={submitting}
                >
                  粘贴
                </Button>
                <Button
                  variant="outline"
                  className="h-8 px-2.5"
                  onClick={() => void pickFile()}
                  disabled={pickerBusy || submitting}
                >
                  <Upload aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
                  {pickerBusy ? '读取中…' : '导入 XML 文件…'}
                </Button>
                {sourcePill && (
                  <span
                    className="max-w-[240px] truncate rounded-[2px] border border-line bg-paper px-2 py-1 font-mono text-[9.5px] text-muted"
                    title={fileName ?? sourcePill}
                  >
                    {sourcePill}
                  </span>
                )}
                <span className="ml-auto font-mono text-[9.5px] text-muted">
                  {formatByteSize(byteSize)}
                </span>
              </div>
              <textarea
                ref={textareaRef}
                autoFocus
                rows={11}
                spellCheck={false}
                value={xml}
                onChange={event => {
                  setXml(event.target.value)
                  setFileError(null)
                }}
                aria-label="ComicInfo.xml 内容"
                placeholder="粘贴 ComicInfo.xml 内容…"
                className="mt-2.5 min-h-[180px] max-h-[280px] w-full resize-y overflow-auto rounded-[4px] border border-line bg-paper-3/60 px-3 py-2.5 font-mono text-[11.5px] leading-5 text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-tea"
              />
              <div className="mt-2 min-h-[18px] text-[10.5px]">
                {fileError ? (
                  <p role="alert" className="text-tea">
                    {fileError}
                  </p>
                ) : xml.trim().length === 0 ? (
                  <p className="text-muted">
                    粘贴 ComicInfo.xml 内容，或选择本地 .xml 文件。
                  </p>
                ) : previewError ? (
                  <p role="alert" className="text-tea">
                    {previewError}
                  </p>
                ) : checking ? (
                  <p role="status" className="text-muted">
                    正在检查 XML…
                  </p>
                ) : activePreview ? (
                  activePreview.status === 'error' ? (
                    <p role="alert" className="text-tea">
                      {previewErrorSummary(activePreview)}
                    </p>
                  ) : (
                    <p
                      role="status"
                      className={cn(
                        activePreview.status === 'unchanged'
                          ? 'text-muted'
                          : 'text-moss'
                      )}
                    >
                      XML 有效 · {comicInfoImportStatusText(activePreview.status)}
                    </p>
                  )
                ) : null}
              </div>
            </section>

            <section className="mt-4" aria-label="导入预览">
              {xml.trim().length === 0 ? (
                <div className="flex min-h-[180px] flex-col items-center justify-center rounded-[4px] border border-dashed border-line-2 bg-paper/50 px-6 text-center">
                  <FileText
                    aria-hidden="true"
                    strokeWidth={1.4}
                    className="size-6 text-muted/60"
                  />
                  <p className="mt-2 text-[12px] text-ink-2">
                    粘贴 ComicInfo.xml 内容，或选择本地 .xml 文件
                  </p>
                </div>
              ) : previewError ? (
                <p
                  role="alert"
                  className="rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
                >
                  {previewError}
                </p>
              ) : !activePreview ? (
                <p role="status" className="py-10 text-center text-[11.5px] text-muted">
                  正在检查并生成预览…
                </p>
              ) : activePreview.status === 'error' ? (
                <div
                  role="alert"
                  className="rounded-[4px] border border-tea/30 bg-tea/5 px-4 py-5"
                >
                  <p className="font-display text-[14px] font-semibold text-ink">
                    新内容暂不能导入
                  </p>
                  <p className="mt-1.5 text-[11.5px] leading-5 text-tea">
                    {previewErrorSummary(activePreview)}
                  </p>
                  {activePreview.existingError && (
                    <p className="mt-2 text-[10.5px] text-muted">
                      当前 ComicInfo.xml：{writeErrorText(activePreview.existingError)}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line">
                    <div
                      role="tablist"
                      aria-label="预览方式"
                      className="flex items-center gap-5"
                    >
                      <button
                        ref={renderedTabRef}
                        type="button"
                        role="tab"
                        id="comicinfo-import-tab-rendered"
                        aria-selected={tab === 'rendered'}
                        aria-controls="comicinfo-import-panel-rendered"
                        tabIndex={tab === 'rendered' ? 0 : -1}
                        onClick={() => setTab('rendered')}
                        onKeyDown={handleTabKeyDown}
                        className={cn(
                          '-mb-px border-b-2 pb-2 font-display text-[13px] font-semibold tracking-[.04em] transition-colors',
                          tab === 'rendered'
                            ? 'border-tea text-ink'
                            : 'border-transparent text-muted hover:text-ink-2'
                        )}
                      >
                        预览差异
                      </button>
                      <button
                        ref={rawTabRef}
                        type="button"
                        role="tab"
                        id="comicinfo-import-tab-raw"
                        aria-selected={tab === 'raw'}
                        aria-controls="comicinfo-import-panel-raw"
                        tabIndex={tab === 'raw' ? 0 : -1}
                        onClick={() => setTab('raw')}
                        onKeyDown={handleTabKeyDown}
                        className={cn(
                          '-mb-px border-b-2 pb-2 font-display text-[13px] font-semibold tracking-[.04em] transition-colors',
                          tab === 'raw'
                            ? 'border-tea text-ink'
                            : 'border-transparent text-muted hover:text-ink-2'
                        )}
                      >
                        原文差异
                      </button>
                    </div>
                    {fieldStatsText && (
                      <span className="mb-2 font-mono text-[9px] text-muted">
                        {fieldStatsText}
                      </span>
                    )}
                  </div>

                  {tab === 'rendered' ? (
                    <div
                      role="tabpanel"
                      id="comicinfo-import-panel-rendered"
                      aria-labelledby="comicinfo-import-tab-rendered"
                      className="mt-3"
                    >
                      {comparableExisting ? (
                        <RenderedPaired
                          groups={groups}
                          oldValues={oldValues}
                          newValues={newValues}
                        />
                      ) : (
                        <RenderedSingle
                          preview={activePreview}
                          newValues={newValues}
                        />
                      )}
                    </div>
                  ) : (
                    <div
                      role="tabpanel"
                      id="comicinfo-import-panel-raw"
                      aria-labelledby="comicinfo-import-tab-raw"
                      className="mt-3"
                    >
                      <RawDiff
                        before={activePreview.existingText}
                        after={previewXml}
                        existingError={activePreview.existingError}
                        isNew={activePreview.status === 'create'}
                      />
                    </div>
                  )}
                  <UnknownNotices preview={activePreview} />
                </>
              )}
            </section>
          </div>

          <footer className="flex flex-none flex-wrap items-center justify-between gap-3 border-t border-line bg-paper-2 px-6 py-4">
            <div className="min-w-0 flex-1">
              {submitError ? (
                <p role="alert" className="text-[10.5px] leading-4 text-tea">
                  {submitError}
                </p>
              ) : (
                <p
                  role="status"
                  className={cn(
                    'truncate text-[10.5px]',
                    activePreview?.status === 'error' ? 'text-tea' : 'text-muted'
                  )}
                >
                  {footerStatus}
                </p>
              )}
            </div>
            <div className="flex flex-none items-center gap-2">
              <Button variant="ghost" onClick={onClose} disabled={submitting}>
                取消
              </Button>
              <Button
                variant="ink"
                onClick={() => void submit()}
                disabled={!canSubmit}
              >
                {primaryLabel}
              </Button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
