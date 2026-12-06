import { ChevronLeft, ChevronRight, X } from 'lucide-react'

/**
 * 卷边界提示:读到卷首/卷末时,在底部工具栏上方浮出相邻卷入口。
 * 卡片本身不判断位置,由阅读器根据当前页/位置决定 previous/next 与 visible。
 */
export function VolumeBoundaryPrompt(props: {
  previous: { folderPath: string; title: string } | null
  next: { folderPath: string; title: string } | null
  visible: boolean
  onOpen(folderPath: string): void
  onDismiss(): void
}): JSX.Element | null {
  const { previous, next, visible, onOpen, onDismiss } = props

  if (!visible || (!previous && !next)) return null

  return (
    <div
      role="group"
      aria-label="卷切换提示"
      className="app-no-drag absolute bottom-[104px] left-1/2 z-20 flex max-w-[80vw] -translate-x-1/2 animate-fade-in items-center gap-1 rounded-[4px] border border-paper/15 bg-reader/85 p-1 shadow-menu backdrop-blur-sm"
      onClick={event => event.stopPropagation()}
    >
      {previous && (
        <button
          type="button"
          title={`上一卷：${previous.title}`}
          onClick={() => onOpen(previous.folderPath)}
          className="flex h-8 min-w-0 items-center gap-1 rounded-[3px] border border-tea-soft/35 bg-tea/15 px-2.5 text-[10.5px] text-tea-soft transition-colors hover:bg-tea/30 focus-visible:outline-paper"
        >
          <ChevronLeft aria-hidden="true" strokeWidth={1.8} className="size-3.5 flex-none" />
          <span className="truncate">上一卷：{previous.title}</span>
        </button>
      )}
      {next && (
        <button
          type="button"
          title={`下一卷：${next.title}`}
          onClick={() => onOpen(next.folderPath)}
          className="flex h-8 min-w-0 items-center gap-1 rounded-[3px] border border-tea-soft/35 bg-tea/15 px-2.5 text-[10.5px] text-tea-soft transition-colors hover:bg-tea/30 focus-visible:outline-paper"
        >
          <span className="truncate">下一卷：{next.title}</span>
          <ChevronRight aria-hidden="true" strokeWidth={1.8} className="size-3.5 flex-none" />
        </button>
      )}
      <span aria-hidden="true" className="h-4 w-px flex-none bg-paper/15" />
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭卷切换提示"
        className="flex size-7 flex-none items-center justify-center rounded-[3px] text-paper/45 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
      >
        <X aria-hidden="true" strokeWidth={1.7} className="size-3.5" />
      </button>
    </div>
  )
}
