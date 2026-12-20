import { useEffect, useState } from 'react'
import {
  clampScrollStep,
  MAX_SCROLL_STEP,
  MIN_SCROLL_STEP
} from '@shared/readerMath'
import { cn } from '../lib/cn'

export function ScrollStepControls(props: {
  value: number
  onChange(value: number): void
  theme: 'light' | 'dark'
  resetLabel?: string
  resetDisabled?: boolean
  onReset?(): void
}) {
  const { value, onChange, theme, resetLabel, resetDisabled, onReset } = props
  const dark = theme === 'dark'
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  function commit(raw: string): void {
    if (raw.trim() === '') {
      setDraft(String(value))
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const next = clampScrollStep(parsed)
    onChange(next)
    setDraft(String(next))
  }

  function handleDraft(raw: string): void {
    setDraft(raw)
    if (raw.trim() === '') return
    const parsed = Number(raw)
    if (
      Number.isFinite(parsed) &&
      parsed >= MIN_SCROLL_STEP &&
      parsed <= MAX_SCROLL_STEP
    ) {
      onChange(clampScrollStep(parsed))
    }
  }

  const stepButton = cn(
    'flex h-8 w-8 flex-none items-center justify-center rounded-[3px] border text-[13px] leading-none transition-colors disabled:opacity-30',
    dark
      ? 'border-paper/20 text-paper/75 hover:bg-paper/10 hover:text-paper focus-visible:outline-paper'
      : 'border-line bg-paper text-ink-2 hover:border-line-2 hover:text-ink'
  )

  return (
    <div>
      <input
        type="range"
        min={MIN_SCROLL_STEP}
        max={MAX_SCROLL_STEP}
        step={1}
        value={value}
        aria-label="滚动步长百分比"
        aria-valuetext={`${value}%`}
        onChange={event => onChange(Number(event.target.value))}
        className={cn('w-full', dark ? 'accent-[#D9A096]' : 'accent-tea')}
      />
      <div
        className={cn(
          'mt-1 flex justify-between font-mono text-[8.5px]',
          dark ? 'text-[#8C8272]' : 'text-muted'
        )}
      >
        <span>{MIN_SCROLL_STEP}%</span>
        <span>{MAX_SCROLL_STEP}%</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(clampScrollStep(value - 1))}
          disabled={value <= MIN_SCROLL_STEP}
          aria-label="步长减小 1%"
          title="减小 1%"
          className={stepButton}
        >
          −
        </button>
        <label
          className={cn(
            'flex h-8 items-center gap-1 rounded-[3px] border px-2',
            dark
              ? 'border-paper/20 bg-paper/10 focus-within:border-tea-soft'
              : 'border-line bg-paper focus-within:border-tea'
          )}
        >
          <input
            type="number"
            min={MIN_SCROLL_STEP}
            max={MAX_SCROLL_STEP}
            step={1}
            value={draft}
            onChange={event => handleDraft(event.target.value)}
            onBlur={event => commit(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commit(draft)
              }
            }}
            aria-label="滚动步长（百分比）"
            className={cn(
              'w-11 bg-transparent text-center text-[11.5px] tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
              dark ? 'text-paper' : 'text-ink'
            )}
          />
          <span className={cn('text-[10px]', dark ? 'text-[#B7AA96]' : 'text-muted')}>
            %
          </span>
        </label>
        <button
          type="button"
          onClick={() => onChange(clampScrollStep(value + 1))}
          disabled={value >= MAX_SCROLL_STEP}
          aria-label="步长增大 1%"
          title="增大 1%"
          className={stepButton}
        >
          +
        </button>
        {resetLabel && onReset && (
          <button
            type="button"
            onClick={onReset}
            disabled={resetDisabled}
            className={cn(
              'ml-auto text-[10px] transition-colors disabled:cursor-default disabled:opacity-40',
              dark
                ? 'text-[#D9A096] hover:text-paper focus-visible:outline-paper'
                : 'text-tea hover:text-tea-hi hover:underline underline-offset-2'
            )}
          >
            {resetLabel}
          </button>
        )}
      </div>
    </div>
  )
}
