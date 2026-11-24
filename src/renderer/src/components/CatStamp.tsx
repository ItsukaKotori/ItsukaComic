import { Cat } from 'lucide-react'
import { cn } from '../lib/cn'

export function CatStamp({ className }: { className?: string }) {
  return (
    <Cat
      aria-hidden="true"
      strokeWidth={1.25}
      className={cn('size-14 text-tea/80', className)}
    />
  )
}
