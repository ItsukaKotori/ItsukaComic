import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { VolumeInfo } from '@shared/types'
import { api } from '../api'
import { Button } from './ui/Button'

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
            {loading ? (
              <p className="py-10 text-center text-[12px] text-muted">正在读取卷信息…</p>
            ) : error ? (
              <p role="alert" className="py-10 text-center text-[12px] text-tea">
                {error}
              </p>
            ) : info ? (
              <div className="space-y-4">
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

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
            {!disabled && (
              <Button variant="ink" onClick={() => onRead(folderPath)}>
                {readLabel}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
