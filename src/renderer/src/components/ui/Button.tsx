import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

export type ButtonVariant = 'primary' | 'ink' | 'outline' | 'ghost' | 'icon'

const variants: Record<ButtonVariant, string> = {
  primary:
    'h-9 rounded-button bg-tea px-3.5 text-[11.5px] font-medium text-paper-2 transition-colors hover:bg-tea-hi active:translate-y-px',
  ink:
    'h-11 rounded-button bg-ink px-5 text-[12px] font-medium text-paper-2 transition-colors hover:bg-ink-2 active:translate-y-px',
  outline:
    'h-9 rounded-button border border-line-2 bg-transparent px-3.5 text-[11.5px] text-ink-2 transition-colors hover:border-ink/40 hover:bg-ink/5 hover:text-ink active:translate-y-px',
  ghost:
    'h-9 rounded-button px-3 text-[12px] text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink active:translate-y-px',
  icon:
    'size-9 rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink active:translate-y-px'
}

const base =
  'app-no-drag inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:pointer-events-none disabled:opacity-50'

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }
>(function Button({ className, variant = 'primary', type = 'button', ...props }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(base, variants[variant], className)}
      {...props}
    />
  )
})
