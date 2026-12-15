import { cn } from '../lib/cn'

/** 「新卷」标记：自上次阅读该系列后加入、且还没打开过的卷。 */
export function NewBadge(props: { count?: number; className?: string }) {
  const label = props.count && props.count > 1 ? `新 ${props.count} 卷` : '新'
  return (
    <span
      className={cn(
        'inline-flex flex-none items-center rounded-[2px] border border-tea/35 bg-tea/[.06] px-1 py-0.5 font-mono text-[8px] leading-none tracking-[.06em] text-tea',
        props.className
      )}
    >
      {label}
    </span>
  )
}
