import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, GitMerge, Palette, Pencil, Trash2, X } from 'lucide-react'
import type { TagMutationResult, TagOverview } from '@shared/types'
import { api } from '../api'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'

const PALETTE = [
  '#9F4F48',
  '#C48B3F',
  '#4E6B54',
  '#3E6C8E',
  '#7A5A8E',
  '#B5623C',
  '#5F7D6B',
  '#8A6D3B'
]

const ERROR_TEXT: Record<string, string> = {
  'not-found': '标签不存在，可能已被修改。',
  'invalid-name': '名称不能为空、过长或包含控制字符。',
  'invalid-color': '颜色格式无效。',
  duplicate: '已经存在同名标签。'
}

function errorText(reason: string): string {
  return ERROR_TEXT[reason] ?? '操作失败，请重试。'
}

type Action =
  | { tag: string; kind: 'color' | 'rename' | 'merge' | 'delete' }
  | null

export function TagManagerDialog(props: {
  onClose(): void
  onChanged(tags: TagOverview[]): void
}) {
  const { onClose, onChanged } = props
  const [tags, setTags] = useState<TagOverview[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [action, setAction] = useState<Action>(null)
  const [text, setText] = useState('')
  const [mergeTarget, setMergeTarget] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoadError(false)
    void api
      .getTagOverview()
      .then(list => {
        if (active) setTags(list)
      })
      .catch(() => {
        if (active) setLoadError(true)
      })
    return () => {
      active = false
    }
  }, [])

  function begin(next: Action): void {
    setError(null)
    setNotice(null)
    setAction(next)
    if (next?.kind === 'rename') setText(next.tag)
    if (next?.kind === 'merge') {
      setMergeTarget(tags?.find(tag => tag.name !== next.tag)?.name ?? '')
    }
  }

  async function apply(
    key: string,
    run: () => Promise<TagMutationResult>,
    successText: string
  ): Promise<void> {
    if (busy) return
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const result = await run()
      if (result.ok) {
        setTags(result.tags)
        onChanged(result.tags)
        setAction(null)
        setNotice(successText)
      } else {
        setError(errorText(result.reason))
      }
    } catch {
      setError('操作失败，请重试。')
    } finally {
      setBusy(null)
    }
  }

  function setColor(tag: string, color: string | null): void {
    void apply(
      `color:${tag}`,
      () => api.setTagColor(tag, color),
      color ? `已更新「${tag}」的颜色` : `已清除「${tag}」的颜色`
    )
  }

  function rename(tag: string): void {
    const nextName = text.trim()
    if (!nextName || nextName === tag) {
      setError('请输入新的标签名称。')
      return
    }
    void apply(
      `rename:${tag}`,
      () => api.renameTag(tag, nextName),
      `已将「${tag}」重命名为「${nextName}」`
    )
  }

  function merge(tag: string): void {
    if (!mergeTarget) {
      setError('请选择要合并到的目标标签。')
      return
    }
    void apply(
      `merge:${tag}`,
      () => api.mergeTags(tag, mergeTarget),
      `已将「${tag}」合并到「${mergeTarget}」`
    )
  }

  function remove(tag: string): void {
    void apply(
      `delete:${tag}`,
      () => api.deleteTag(tag),
      `已删除标签「${tag}」`
    )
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
                TAGS
              </div>
              <Dialog.Title className="font-display text-[22px] font-semibold leading-none tracking-[.04em] text-ink">
                标签管理
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-[11px] leading-5 text-muted">
                为标签设置颜色，或重命名、合并、删除标签；变更会同步到所有系列与卷。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭标签管理" disabled={Boolean(busy)}>
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line px-6 py-4">
            {loadError ? (
              <p role="alert" className="py-8 text-center text-[11px] text-tea">
                无法读取标签，请重试。
              </p>
            ) : !tags ? (
              <p className="py-8 text-center text-[11px] text-muted">正在读取标签…</p>
            ) : tags.length === 0 ? (
              <p className="py-8 text-center text-[11px] text-muted">
                还没有标签。先在系列编辑中手动添加，或扫描带标签的 ComicInfo。
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {tags.map(tag => {
                  const active = action?.tag === tag.name
                  return (
                    <li key={tag.name} className="py-3">
                      <div className="flex items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="size-3 flex-none rounded-full border border-line-2"
                          style={{
                            backgroundColor: tag.color ?? 'transparent'
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] font-medium text-ink">
                            {tag.name}
                          </div>
                          <div className="mt-0.5 font-mono text-[9px] text-muted">
                            {tag.seriesCount} 个系列 · {tag.volumeCount} 卷
                          </div>
                        </div>
                        <div className="flex flex-none items-center gap-1">
                          <button
                            type="button"
                            aria-label={`设置 ${tag.name} 的颜色`}
                            title="颜色"
                            onClick={() =>
                              begin(active && action?.kind === 'color' ? null : { tag: tag.name, kind: 'color' })
                            }
                            className="flex size-7 items-center justify-center rounded-[3px] text-muted transition-colors hover:bg-ink/5 hover:text-ink"
                          >
                            <Palette aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`重命名 ${tag.name}`}
                            title="重命名"
                            onClick={() =>
                              begin(active && action?.kind === 'rename' ? null : { tag: tag.name, kind: 'rename' })
                            }
                            className="flex size-7 items-center justify-center rounded-[3px] text-muted transition-colors hover:bg-ink/5 hover:text-ink"
                          >
                            <Pencil aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`合并 ${tag.name}`}
                            title="合并到其他标签"
                            disabled={tags.length < 2}
                            onClick={() =>
                              begin(active && action?.kind === 'merge' ? null : { tag: tag.name, kind: 'merge' })
                            }
                            className="flex size-7 items-center justify-center rounded-[3px] text-muted transition-colors hover:bg-ink/5 hover:text-ink disabled:opacity-35"
                          >
                            <GitMerge aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除 ${tag.name}`}
                            title="删除"
                            onClick={() =>
                              begin(active && action?.kind === 'delete' ? null : { tag: tag.name, kind: 'delete' })
                            }
                            className="flex size-7 items-center justify-center rounded-[3px] text-muted transition-colors hover:bg-tea/10 hover:text-tea"
                          >
                            <Trash2 aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
                          </button>
                        </div>
                      </div>

                      {active && action?.kind === 'color' && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[3px] bg-paper px-2.5 py-2">
                          <button
                            type="button"
                            onClick={() => setColor(tag.name, null)}
                            className="h-7 rounded-[3px] border border-line px-2 text-[10px] text-muted transition-colors hover:text-ink"
                          >
                            清除颜色
                          </button>
                          {PALETTE.map(color => {
                            const selected =
                              (tag.color ?? '').toLowerCase() === color.toLowerCase()
                            return (
                              <button
                                key={color}
                                type="button"
                                aria-label={`颜色 ${color}`}
                                aria-pressed={selected}
                                disabled={Boolean(busy)}
                                onClick={() => setColor(tag.name, color)}
                                className={cn(
                                  'flex size-6 items-center justify-center rounded-full border transition-transform hover:scale-110',
                                  selected ? 'border-ink' : 'border-line-2'
                                )}
                                style={{ backgroundColor: color }}
                              >
                                {selected && (
                                  <Check aria-hidden="true" strokeWidth={2.4} className="size-3 text-paper" />
                                )}
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {active && action?.kind === 'rename' && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-[3px] bg-paper px-2.5 py-2">
                          <input
                            value={text}
                            onChange={event => setText(event.target.value)}
                            onKeyDown={event => {
                              if (event.key === 'Enter') rename(tag.name)
                            }}
                            aria-label={`新的 ${tag.name} 名称`}
                            className="h-8 min-w-0 flex-1 rounded-[3px] border border-line bg-paper-2 px-2.5 text-[11.5px] text-ink outline-none focus:border-tea"
                          />
                          <Button
                            variant="ink"
                            className="h-8 px-3 text-[10.5px]"
                            disabled={Boolean(busy)}
                            onClick={() => rename(tag.name)}
                          >
                            保存名称
                          </Button>
                        </div>
                      )}

                      {active && action?.kind === 'merge' && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[3px] bg-paper px-2.5 py-2">
                          <span className="text-[10.5px] text-muted">合并到</span>
                          <select
                            value={mergeTarget}
                            onChange={event => setMergeTarget(event.target.value)}
                            aria-label={`合并 ${tag.name} 的目标标签`}
                            className="h-8 min-w-0 flex-1 rounded-[3px] border border-line bg-paper-2 px-2 text-[11px] text-ink outline-none focus:border-tea"
                          >
                            {tags
                              .filter(other => other.name !== tag.name)
                              .map(other => (
                                <option key={other.name} value={other.name}>
                                  {other.name}
                                </option>
                              ))}
                          </select>
                          <Button
                            variant="ink"
                            className="h-8 px-3 text-[10.5px]"
                            disabled={Boolean(busy) || !mergeTarget}
                            onClick={() => merge(tag.name)}
                          >
                            合并标签
                          </Button>
                        </div>
                      )}

                      {active && action?.kind === 'delete' && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-tea/30 bg-tea/[.06] px-2.5 py-2">
                          <span className="text-[10.5px] text-tea">
                            删除后，{tag.seriesCount} 个系列与 {tag.volumeCount} 卷会失去这个标签。
                          </span>
                          <Button
                            variant="primary"
                            className="h-8 px-3 text-[10.5px]"
                            disabled={Boolean(busy)}
                            onClick={() => remove(tag.name)}
                          >
                            {busy === `delete:${tag.name}` ? '删除中…' : '确认删除'}
                          </Button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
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

          <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-4">
            <span className="text-[10px] text-muted" role="status">
              {notice ?? (tags ? `共 ${tags.length} 个标签` : '')}
            </span>
            <Button variant="outline" className="h-8 px-3 text-[10.5px]" onClick={onClose} disabled={Boolean(busy)}>
              关闭
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
