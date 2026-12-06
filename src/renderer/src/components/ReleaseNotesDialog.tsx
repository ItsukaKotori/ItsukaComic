import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { parseNoteInline, type NoteBlock, type NoteInline } from '@shared/releaseNotes'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'

/**
 * 行内内容:纯文本、粗体和行内代码,都按文字渲染。
 * muted 表示文字不单独上色,跟随容器的颜色:引用是容器的灰色,标题是标题自己的墨色。
 */
function renderInline(inline: NoteInline[], muted: boolean): ReactNode[] {
  return inline.map((node, index) => {
    switch (node.type) {
      case 'code':
        return (
          <code
            key={index}
            className="rounded-[3px] bg-paper-3 px-1 py-0.5 font-mono text-[10.5px] text-ink-2"
          >
            {node.text}
          </code>
        )
      case 'strong':
        return (
          <strong
            key={index}
            className={muted ? 'font-semibold' : 'font-semibold text-ink'}
          >
            {node.text}
          </strong>
        )
      default:
        return (
          <span key={index} className={muted ? undefined : 'text-ink-2'}>
            {node.text}
          </span>
        )
    }
  })
}

function renderBlock(block: NoteBlock, key: number): JSX.Element | null {
  switch (block.type) {
    case 'heading': {
      // 标题里的行内标记(粗体、代码)也按文字渲染,不露出星号;
      // 文字跟随标题自己的墨色,不套正文的灰色
      const inline = renderInline(parseNoteInline(block.text), true)
      // 三级标题是小节标题,用小一号字;其余按二级标题显示
      if (block.level === 3) {
        return (
          <h4 key={key} className="text-[12.5px] font-semibold text-ink-2 mt-4 first:mt-0">
            {inline}
          </h4>
        )
      }
      return (
        <h3 key={key} className="font-display text-[16px] font-semibold tracking-[.04em] text-ink mt-5 first:mt-0">
          {inline}
        </h3>
      )
    }
    case 'paragraph':
      return (
        <p key={key} className="text-[12px] leading-[1.85] text-ink-2 mt-2">
          {renderInline(block.inline, false)}
        </p>
      )
    case 'quote':
      return (
        <blockquote
          key={key}
          className="mt-3 border-l-2 border-tea-soft bg-paper-3/70 px-3 py-2 text-[11.5px] leading-[1.8] text-muted"
        >
          {renderInline(block.inline, true)}
        </blockquote>
      )
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={index}>{renderInline(item, false)}</li>
      ))
      if (block.ordered) {
        return (
          <ol
            key={key}
            className={cn(
              'mt-2 space-y-1 pl-5 text-[12px] leading-[1.8] text-ink-2',
              'list-decimal'
            )}
          >
            {items}
          </ol>
        )
      }
      return (
        <ul
          key={key}
          className={cn(
            'mt-2 space-y-1 pl-5 text-[12px] leading-[1.8] text-ink-2',
            'list-disc'
          )}
        >
          {items}
        </ul>
      )
    }
    case 'code':
      return (
        <pre
          key={key}
          className="mt-3 overflow-x-auto rounded-[3px] bg-paper-3/70 px-3 py-2 font-mono text-[11px] leading-[1.7] text-ink-2"
        >
          <code>{block.code}</code>
        </pre>
      )
    default:
      return null
  }
}

export function ReleaseNotesContent(props: { blocks: NoteBlock[] }): JSX.Element {
  const { blocks } = props

  // 开头的一级标题和对话框标题重复,不再显示;去掉后没有内容也算没有更新说明
  const [first, ...rest] = blocks
  const visible =
    first !== undefined && first.type === 'heading' && first.level === 1
      ? rest
      : blocks

  if (visible.length === 0) {
    return (
      <p className="text-[12px] leading-[1.85] text-muted">
        这个版本没有提供更新内容。
      </p>
    )
  }

  return (
    <div>
      {visible.map((block, index) => renderBlock(block, index))}
    </div>
  )
}

export function ReleaseNotesDialog(props: {
  open: boolean
  title: string
  description?: string
  blocks: NoteBlock[]
  onOpenChange(open: boolean): void
  footer?: ReactNode
}): JSX.Element {
  const { open, title, description, blocks, onOpenChange, footer } = props

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content
          // 没有说明文字时显式置空,Radix 才不会报缺少 Description 的警告;
          // 有说明文字时由 Dialog.Description 自动关联
          {...(description === undefined && { 'aria-describedby': undefined })}
          className="paper-grain fixed left-1/2 top-1/2 z-50 flex max-h-[min(76vh,680px)] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in"
        >
          <div className="flex items-start justify-between gap-4">
            <Dialog.Title className="font-display text-[22px] font-semibold tracking-[.05em] text-ink">
              {title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭更新说明">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          {description !== undefined && (
            <Dialog.Description className="mt-3 text-[11.5px] leading-[1.8] text-muted">
              {description}
            </Dialog.Description>
          )}

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-2">
            <ReleaseNotesContent blocks={blocks} />
          </div>

          {footer !== undefined && (
            <div className="mt-6 flex justify-end gap-2">{footer}</div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
