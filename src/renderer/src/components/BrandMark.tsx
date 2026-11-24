import { cn } from '../lib/cn'

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-[30px] flex-none items-center justify-center rounded-[1px] bg-tea font-display text-[16px] leading-none text-paper-2 shadow-[inset_0_0_0_1px_rgba(250,245,236,.24)]',
        className
      )}
    >
      逸
    </span>
  )
}
