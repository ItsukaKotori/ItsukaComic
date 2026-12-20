import { useEffect, useRef, useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronDown, X } from 'lucide-react'
import type {
  SeriesMetadataDetail,
  SeriesStatus,
  SeriesSummary
} from '@shared/types'
import { api } from '../api'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'
import { TagInput, type TagInputHandle } from './TagInput'
import { ComicInfoBatchDialog } from './ComicInfoBatchDialog'
import { VolumeRenameDialog } from './VolumeRenameDialog'

const YEAR_MIN = 1900
const YEAR_MAX = 2100

function statusFromValue(value: string): SeriesStatus {
  return value === 'ongoing' || value === 'completed' ? value : null
}

const inputClass =
  'h-10 w-full rounded-[3px] border border-line bg-paper px-3 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/70 focus:border-tea'

export function MetadataDialog(props: {
  series: SeriesSummary
  tagSuggestions: string[]
  onClose(): void
}) {
  const { series, tagSuggestions, onClose } = props
  const [detail, setDetail] = useState<SeriesMetadataDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [title, setTitle] = useState(series.customTitle ?? '')
  const [author, setAuthor] = useState('')
  const [yearText, setYearText] = useState('')
  const [status, setStatus] = useState<SeriesStatus>(null)
  const [useAutoTags, setUseAutoTags] = useState(true)
  const [tags, setTags] = useState<string[]>([])

  const [yearError, setYearError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const tagInputRef = useRef<TagInputHandle>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(null)
    setDetail(null)
    void api
      .getSeriesMetadata(series.seriesPath)
      .then(value => {
        if (!active) return
        if (!value) {
          setLoadError('找不到这个系列。')
          setLoading(false)
          return
        }
        setDetail(value)
        setTitle(value.customTitle ?? '')
        setAuthor(value.author)
        setYearText(value.year === null ? '' : String(value.year))
        setStatus(value.status)
        setUseAutoTags(!value.tagsManual)
        setTags(value.tagsManual ? value.tags : value.autoTags)
        setYearError(null)
        setSaveError(null)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setLoadError('无法读取系列元数据。')
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [series.seriesPath, reloadKey])

  function retryLoad(): void {
    if (loading) return
    setReloadKey(key => key + 1)
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (saving || !detail) return

    const trimmedYear = yearText.trim()
    let year: number | null = null
    if (trimmedYear.length > 0) {
      const parsed = Number(trimmedYear)
      if (!Number.isInteger(parsed) || parsed < YEAR_MIN || parsed > YEAR_MAX) {
        setYearError(`年份需在 ${YEAR_MIN}–${YEAR_MAX} 之间`)
        return
      }
      year = parsed
    }

    setYearError(null)
    setSaveError(null)
    setSaving(true)
    const finalTags = useAutoTags
      ? detail.autoTags
      : (tagInputRef.current?.flush() ?? tags)
    try {
      await api.updateSeries(series.seriesPath, {
        customTitle: title.trim() ? title.trim() : null,
        author: author.trim(),
        year,
        status,
        tags: finalTags,
        tagsMode: useAutoTags ? 'auto' : 'manual'
      })
      onClose()
    } catch {
      setSaveError('保存失败，请重试。')
      setSaving(false)
    }
  }

  function toggleAutoTags(next: boolean): void {
    setUseAutoTags(next)
    if (!next && detail) setTags(detail.autoTags)
  }

  const autoSummary = detail
    ? [
        detail.autoYear !== null ? String(detail.autoYear) : null,
        detail.autoAuthor.trim() || null,
        detail.autoTags.length > 0 ? detail.autoTags.join('、') : null
      ]
        .filter((part): part is string => part !== null)
        .join(' · ')
    : ''

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !saving) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed left-1/2 top-1/2 z-40 max-h-[calc(100vh-48px)] w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in">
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
              <Button variant="icon" aria-label="关闭编辑窗口" disabled={saving}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 text-[11.5px] leading-[1.75] text-muted">
            系列名会替换文件夹名显示；作者、年份和标签会参与搜索与筛选。卷标题优先显示 ComicInfo 卷号（支持 1.5、Extra 等），无卷号时按顺序显示为第 1 卷、第 2 卷…
          </Dialog.Description>

          {loading ? (
            <div
              role="status"
              className="mt-8 flex items-center justify-center gap-2 pb-2 text-[11px] text-muted"
            >
              <span
                aria-hidden="true"
                className="size-3.5 animate-spin rounded-full border border-line-2 border-t-tea"
              />
              正在读取元数据…
            </div>
          ) : loadError ? (
            <div className="mt-6">
              <p
                role="alert"
                className="rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
              >
                {loadError}
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" type="button" onClick={onClose}>
                  取消
                </Button>
                <Button variant="ink" type="button" onClick={retryLoad}>
                  重试
                </Button>
              </div>
            </div>
          ) : detail ? (
            <form onSubmit={event => void save(event)} className="mt-5 space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">
                  系列名
                </span>
                <input
                  autoFocus
                  value={title}
                  onChange={event => setTitle(event.target.value)}
                  placeholder={series.title}
                  maxLength={120}
                  autoComplete="off"
                  className={inputClass}
                />
              </label>

              <label className="block">
                <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">
                  作者
                </span>
                <input
                  value={author}
                  onChange={event => setAuthor(event.target.value)}
                  placeholder={
                    detail.autoAuthor.trim()
                      ? `自动：${detail.autoAuthor}`
                      : '可选'
                  }
                  maxLength={80}
                  autoComplete="off"
                  className={inputClass}
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">
                    年份
                  </span>
                  <input
                    value={yearText}
                    onChange={event => {
                      setYearText(event.target.value.replace(/[^0-9]/g, '').slice(0, 4))
                      setYearError(null)
                    }}
                    placeholder={
                      detail.autoYear === null ? '可选' : `自动：${detail.autoYear}`
                    }
                    inputMode="numeric"
                    maxLength={4}
                    autoComplete="off"
                    aria-invalid={yearError ? true : undefined}
                    aria-describedby={yearError ? 'metadata-year-error' : undefined}
                    className={inputClass}
                  />
                  {yearError && (
                    <span
                      id="metadata-year-error"
                      className="mt-1 block text-[10px] text-tea"
                    >
                      {yearError}
                    </span>
                  )}
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[10px] tracking-[.12em] text-muted">
                    系列状态
                  </span>
                  <span className="relative block">
                    <select
                      value={status ?? ''}
                      onChange={event => setStatus(statusFromValue(event.target.value))}
                      className={cn(inputClass, 'appearance-none pr-8')}
                    >
                      <option value="">未设置</option>
                      <option value="ongoing">连载中</option>
                      <option value="completed">已完结</option>
                    </select>
                    <ChevronDown
                      aria-hidden="true"
                      strokeWidth={1.7}
                      className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-muted"
                    />
                  </span>
                </label>
              </div>

              {autoSummary && (
                <p className="rounded-[3px] bg-paper/70 px-3 py-2 text-[10px] leading-[1.7] text-muted">
                  <span className="tracking-[.08em]">自动：</span>
                  {autoSummary}
                </p>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-3">
                  <span className="text-[10px] tracking-[.12em] text-muted">标签</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={useAutoTags}
                    onClick={() => toggleAutoTags(!useAutoTags)}
                    className="flex items-center gap-2 text-[10px] text-muted transition-colors hover:text-ink"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'relative h-4 w-7 rounded-full transition-colors',
                        useAutoTags ? 'bg-tea' : 'bg-line-2'
                      )}
                    >
                      <span
                        className={cn(
                          'absolute left-0.5 top-0.5 size-3 rounded-full bg-paper-2 transition-transform',
                          useAutoTags ? 'translate-x-3' : 'translate-x-0'
                        )}
                      />
                    </span>
                    使用自动标签
                  </button>
                </div>

                {useAutoTags ? (
                  detail.autoTags.length > 0 ? (
                    <ul
                      aria-label="自动标签"
                      className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-[3px] border border-line bg-paper px-2 py-1.5"
                    >
                      {detail.autoTags.map(tag => (
                        <li
                          key={tag}
                          className="max-w-full truncate rounded-[3px] bg-paper-3 px-2 py-1 text-[11px] leading-none text-ink-2"
                        >
                          {tag}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="flex min-h-10 items-center rounded-[3px] border border-line bg-paper px-3 text-[11px] text-muted/70">
                      暂无自动标签
                    </p>
                  )
                ) : (
                  <TagInput
                    ref={tagInputRef}
                    value={tags}
                    onChange={setTags}
                    suggestions={tagSuggestions}
                    ariaLabel="标签"
                  />
                )}
              </div>

              <div className="rounded-[3px] border border-line bg-paper/70 px-3 py-2.5">
                <div className="text-[10px] tracking-[.12em] text-muted">卷目录与 ComicInfo</div>
                <p className="mt-1 text-[10px] leading-[1.7] text-muted">
                  按每卷 ComicInfo.xml 的 &lt;Title&gt; 重命名；缺少 Title 或目录名冲突的卷会报错。
                </p>
                <Button
                  variant="ghost"
                  className="mt-1.5 h-8 px-0 text-[10.5px] text-tea hover:bg-transparent hover:text-tea-hi"
                  onClick={() => setRenameOpen(true)}
                >
                  全部卷按 ComicInfo 重命名…
                </Button>
                <p className="mt-1.5 text-[10px] leading-[1.7] text-muted">
                  也可以把系列名、作者、出版社、年份等字段一次写进每卷的 ComicInfo.xml。
                </p>
                <Button
                  variant="ghost"
                  className="mt-1 h-8 px-0 text-[10.5px] text-tea hover:bg-transparent hover:text-tea-hi"
                  onClick={() => setBatchOpen(true)}
                >
                  把元数据写入全部卷…
                </Button>
              </div>

              {saveError && (
                <p
                  role="alert"
                  className="rounded-[3px] border border-tea/35 bg-tea/10 px-3 py-2 text-[10.5px] text-tea"
                >
                  {saveError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" type="button" onClick={onClose} disabled={saving}>
                  取消
                </Button>
                <Button variant="ink" type="submit" disabled={saving}>
                  {saving ? '保存中…' : '保存'}
                </Button>
              </div>
            </form>
          ) : null}
          {renameOpen && (
            <VolumeRenameDialog
              seriesPath={series.seriesPath}
              onClose={() => setRenameOpen(false)}
            />
          )}
          {batchOpen && (
            <ComicInfoBatchDialog
              seriesPath={series.seriesPath}
              onClose={() => setBatchOpen(false)}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
