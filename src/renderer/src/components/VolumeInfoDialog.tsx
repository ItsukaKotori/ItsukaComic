import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ComicInfoForm, VolumeInfo } from '@shared/types'
import {
  buildComicInfoPatch,
  patchIsEmpty,
  pickSingleWrite,
  previewErrorText,
  writeErrorText,
  yearError,
  type ComicInfoFormValues
} from '@shared/comicInfoEdit'
import { api } from '../api'
import { ComicInfoFieldsForm } from './ComicInfoFieldsForm'
import { Button } from './ui/Button'

function formValues(form: ComicInfoForm): ComicInfoFormValues {
  return {
    title: form.title,
    series: form.series,
    number: form.number,
    count: form.count,
    volume: form.volume,
    writer: form.writer,
    penciller: form.penciller,
    publisher: form.publisher,
    year: form.year,
    summary: form.summary,
    genre: form.genre,
    tags: form.tags,
    language: form.language,
    status: form.status,
    format: form.format
  }
}

function Field(props: { label: string; value: string | null | undefined }) {
  if (!props.value) return null
  return (
    <div className="min-w-0">
      <dt className="font-mono text-[8.5px] tracking-[.14em] text-muted">{props.label}</dt>
      <dd className="mt-1 break-words text-[12px] leading-5 text-ink-2">{props.value}</dd>
    </div>
  )
}

export function VolumeInfoDialog(props: {
  folderPath: string
  onClose(): void
  onRead(path: string): void
}) {
  const { folderPath, onClose, onRead } = props
  const [info, setInfo] = useState<VolumeInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [initialForm, setInitialForm] = useState<ComicInfoFormValues | null>(null)
  const [form, setForm] = useState<ComicInfoFormValues | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void api
      .getVolumeInfo(folderPath)
      .then(value => {
        if (!active) return
        setInfo(value)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setError('无法读取卷信息。')
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [folderPath])

  async function startEditing(): Promise<void> {
    setFormError(null)
    setNotice(null)
    try {
      const values = await api.readComicInfoForm(folderPath)
      if (values.error) {
        setFormError(writeErrorText(values.error))
        return
      }
      const next = formValues(values)
      setInitialForm(next)
      setForm(next)
      setEditing(true)
    } catch {
      setFormError('无法读取 ComicInfo.xml。')
    }
  }

  function cancelEditing(): void {
    setEditing(false)
    setForm(null)
    setInitialForm(null)
    setFormError(null)
  }

  async function save(): Promise<void> {
    if (!form || !initialForm || saving) return
    const yearMessage = yearError(form.year)
    if (yearMessage) {
      setFormError(yearMessage)
      return
    }
    const patch = buildComicInfoPatch(initialForm, form)
    if (patchIsEmpty(patch)) {
      setFormError('没有需要写入的改动。')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      const report = await api.writeComicInfo(folderPath, patch)
      const result = pickSingleWrite(report)
      if (!result || result.status === 'error') {
        setFormError(result ? previewErrorText(result) : '写入失败。')
        return
      }
      const next = await api.getVolumeInfo(folderPath)
      setInfo(next)
      setEditing(false)
      setForm(null)
      setInitialForm(null)
      setNotice(result.status === 'unchanged' ? '没有需要写入的改动。' : '已写入 ComicInfo.xml。')
    } catch {
      setFormError('写入失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  const number =
    info && (info.number || info.count || info.volume)
      ? [
          info.number ? `#${info.number}` : null,
          info.count ? `共 ${info.count}` : null,
          info.volume ? `第 ${info.volume} 卷` : null
        ]
          .filter(Boolean)
          .join(' · ')
      : null
  const disabled = Boolean(info?.isMissing || info?.issue)
  const editable = info?.kind === 'images' && !disabled
  const readLabel = info?.isFinished
    ? '重读这一卷'
    : info && info.progress > 0
      ? '继续阅读'
      : '开始阅读'

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/35 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-[60] flex max-h-[calc(100vh-64px)] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="mb-1.5 font-mono text-[8.5px] tracking-[.2em] text-muted">
                VOLUME INFO
              </div>
              <Dialog.Title className="truncate font-display text-[24px] font-semibold leading-none tracking-[.04em] text-ink">
                {info?.comicTitle ?? info?.title ?? '卷信息'}
              </Dialog.Title>
              <Dialog.Description className="mt-2 truncate text-[11px] text-muted">
                {info ? `${info.seriesTitle} · ${info.folderName}` : '正在读取…'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭卷信息">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-5 min-h-0 flex-1 overflow-y-auto border-t border-line pt-4">
            {editing && form ? (
              <div className="space-y-3">
                <ComicInfoFieldsForm values={form} onChange={setForm} mode="single" />
                {formError && (
                  <p role="alert" className="rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea">
                    {formError}
                  </p>
                )}
              </div>
            ) : loading ? (
              <p className="py-10 text-center text-[12px] text-muted">正在读取卷信息…</p>
            ) : error ? (
              <p role="alert" className="py-10 text-center text-[12px] text-tea">
                {error}
              </p>
            ) : info ? (
              <div className="space-y-4">
                {formError && (
                  <p
                    role="alert"
                    className="rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
                  >
                    {formError}
                  </p>
                )}
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
                  <Field label="系列" value={info.series} />
                  <Field label="编号" value={number} />
                  <Field label="作者" value={info.writer} />
                  <Field label="作画" value={info.penciller} />
                  <Field label="出版社" value={info.publisher} />
                  <Field label="年份" value={info.year ? String(info.year) : null} />
                  <Field label="语言" value={info.language} />
                  <Field label="状态" value={info.status} />
                  <Field label="格式" value={info.format} />
                  <Field
                    label="页数"
                    value={
                      info.comicInfoPageCount
                        ? `${info.comicInfoPageCount}（ComicInfo）`
                        : String(info.pageCount)
                    }
                  />
                  <Field label="目录名" value={info.folderName} />
                  <Field label="阅读进度" value={`${Math.round(info.progress * 100)}%`} />
                </dl>

                {info.summary && (
                  <div>
                    <div className="font-mono text-[8.5px] tracking-[.14em] text-muted">
                      简介
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-[12px] leading-6 text-ink-2">
                      {info.summary}
                    </p>
                  </div>
                )}

                {(info.genres.length > 0 || info.tags.length > 0) && (
                  <div className="space-y-2">
                    {info.genres.length > 0 && (
                      <div>
                        <div className="font-mono text-[8.5px] tracking-[.14em] text-muted">
                          GENRE
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {info.genres.map(value => (
                            <span
                              key={value}
                              className="rounded-[2px] bg-paper-3 px-1.5 py-0.5 text-[10.5px] text-ink-2"
                            >
                              {value}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {info.tags.length > 0 && (
                      <div>
                        <div className="font-mono text-[8.5px] tracking-[.14em] text-muted">
                          TAGS
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {info.tags.map(value => (
                            <span
                              key={value}
                              className="rounded-[2px] bg-paper-3 px-1.5 py-0.5 text-[10.5px] text-ink-2"
                            >
                              {value}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {info.comicInfoPresent && (
                  <p className="text-[10px] text-muted">
                    来自卷目录下的 ComicInfo.xml；其余信息来自书库与文件检测。
                  </p>
                )}
              </div>
            ) : null}
          </div>

          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
            <span role="status" className="min-w-0 truncate text-[10px] text-muted">
              {notice ?? (editing ? '只写入改动过的字段，其它元素原样保留。' : '')}
            </span>
            <div className="flex flex-none items-center gap-2">
              {editing ? (
                <>
                  <Button variant="ghost" onClick={cancelEditing} disabled={saving}>
                    取消
                  </Button>
                  <Button
                    variant="ink"
                    onClick={() => void save()}
                    disabled={
                      saving ||
                      !form ||
                      !initialForm ||
                      patchIsEmpty(buildComicInfoPatch(initialForm, form)) ||
                      Boolean(yearError(form.year))
                    }
                  >
                    {saving ? '保存中…' : '保存'}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={onClose}>
                    关闭
                  </Button>
                  {editable && (
                    <Button variant="ghost" onClick={() => void startEditing()}>
                      编辑
                    </Button>
                  )}
                  {!disabled && (
                    <Button variant="ink" onClick={() => onRead(folderPath)}>
                      {readLabel}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
