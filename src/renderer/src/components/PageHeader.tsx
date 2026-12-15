import type { ReactNode } from 'react'
import { cn } from '../lib/cn'

/** 所有主页面共用的页头：等宽小字眉题、宋体大标题、说明与右侧操作区。 */
export function PageHeader(props: {
  eyebrow: string
  title: string
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  const { eyebrow, title, meta, actions, className } = props
  return (
    <header
      className={cn(
        'app-drag flex flex-none items-end justify-between gap-6 px-12 pb-[18px] pt-[30px]',
        className
      )}
    >
      <div className="min-w-0">
        <div className="mb-2 font-mono text-[8.5px] tracking-[.22em] text-muted">
          {eyebrow}
        </div>
        <h1 className="font-display text-[42px] font-semibold leading-none tracking-[.03em] text-ink">
          {title}
        </h1>
        {meta && <p className="mt-2 text-[11.5px] text-muted">{meta}</p>}
      </div>
      {actions && (
        <div className="app-no-drag flex flex-none items-center gap-3 pb-1">
          {actions}
        </div>
      )}
    </header>
  )
}
