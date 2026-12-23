import type { ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { clampZoom } from '@shared/readerMath'
import {
  DEFAULT_READER_PREFS,
  type EpubColumns,
  type EpubFlow,
  type EpubTextTheme,
  type ReaderDefaults,
  type ReadingDirection,
  type ReadingMode
} from '@shared/readerPrefs'
import { cn } from '../lib/cn'

interface Option<T extends string> {
  value: T
  label: string
}

function ControlShell(props: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-[4px] border border-line/75 bg-paper-3/35 px-3.5 py-3">
      <div className="min-w-0">
        <div className="text-[11px] font-medium tracking-[.02em] text-ink">
          {props.label}
        </div>
        {props.hint && (
          <div className="mt-0.5 text-[9.5px] leading-[1.55] text-muted">
            {props.hint}
          </div>
        )}
      </div>
      <div className="flex flex-none items-center">{props.children}</div>
    </div>
  )
}

function Segmented<T extends string>(props: {
  value: T
  options: readonly Option<T>[]
  ariaLabel: string
  onChange(value: T): void
}) {
  const { value, options, ariaLabel, onChange } = props
  return (
    <span
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-[3px] border border-line bg-paper p-0.5"
    >
      {options.map(option => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-[2px] px-2 py-1 text-[10px] transition-colors focus-visible:outline-tea',
              active
                ? 'bg-tea text-paper-2'
                : 'text-muted hover:text-ink'
            )}
          >
            {option.label}
          </button>
        )
      })}
    </span>
  )
}

function Stepper(props: {
  label: string
  value: string
  canDecrease: boolean
  canIncrease: boolean
  onDecrease(): void
  onIncrease(): void
}) {
  const stepButton =
    'flex size-7 items-center justify-center rounded-[2px] text-[12px] leading-none text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-tea'
  return (
    <span
      role="group"
      aria-label={props.label}
      className="inline-flex items-center rounded-[3px] border border-line bg-paper p-0.5"
    >
      <button
        type="button"
        aria-label={`${props.label}减小`}
        disabled={!props.canDecrease}
        onClick={props.onDecrease}
        className={stepButton}
      >
        −
      </button>
      <span className="min-w-[48px] px-1 text-center font-mono text-[10px] tabular-nums text-ink">
        {props.value}
      </span>
      <button
        type="button"
        aria-label={`${props.label}增大`}
        disabled={!props.canIncrease}
        onClick={props.onIncrease}
        className={stepButton}
      >
        +
      </button>
    </span>
  )
}

function Toggle(props: {
  checked: boolean
  label: string
  onChange(checked: boolean): void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      onClick={() => props.onChange(!props.checked)}
      className={cn(
        'relative h-5 w-9 rounded-full border transition-colors focus-visible:outline-tea',
        props.checked
          ? 'border-tea bg-tea'
          : 'border-line-2 bg-paper-3'
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full bg-paper shadow-sm transition-transform',
          props.checked ? 'translate-x-[18px]' : 'translate-x-[1px]'
        )}
      />
    </button>
  )
}

const MODE_OPTIONS: readonly Option<ReadingMode>[] = [
  { value: 'scroll', label: '连续滚动' },
  { value: 'page', label: '单页' },
  { value: 'double', label: '双页' }
]

const DIRECTION_OPTIONS: readonly Option<ReadingDirection>[] = [
  { value: 'rtl', label: '右开' },
  { value: 'ltr', label: '左开' }
]

const THEME_OPTIONS: readonly Option<EpubTextTheme>[] = [
  { value: 'paper', label: '纸白' },
  { value: 'sepia', label: '米黄' },
  { value: 'night', label: '夜间' }
]

const FLOW_OPTIONS: readonly Option<EpubFlow>[] = [
  { value: 'paginated', label: '分页' },
  { value: 'scrolled', label: '连续滚动' }
]

const COLUMN_OPTIONS: readonly Option<EpubColumns>[] = [
  { value: 'auto', label: '自动' },
  { value: 'single', label: '单栏' },
  { value: 'double', label: '双栏' }
]

function GroupLabel(props: { children: ReactNode }) {
  return (
    <div className="col-span-full mt-1 flex items-center gap-2 first:mt-0">
      <span className="font-mono text-[8.5px] tracking-[.18em] text-muted">
        {props.children}
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-line/70" />
    </div>
  )
}

/** 设置页的全局默认阅读偏好中心；按卷覆盖优先于这里，阅读器内可重置回默认。 */
export function ReaderDefaultsControls(props: {
  defaults: ReaderDefaults
  onChange<K extends keyof ReaderDefaults>(key: K, value: ReaderDefaults[K]): void
  onReset(): void
}) {
  const { defaults, onChange, onReset } = props
  const atDefaults =
    JSON.stringify(defaults) === JSON.stringify(DEFAULT_READER_PREFS)

  function roundPercent(value: number): number {
    return clampZoom(Math.round(value * 100) / 100)
  }

  return (
    <div className="mt-4 rounded-[6px] border border-line-2/70 bg-paper-2 p-5 shadow-panel">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[8.5px] tracking-[.2em] text-muted">
            READER DEFAULTS
          </div>
          <h3 className="mt-1.5 font-display text-[18px] font-semibold tracking-[.04em] text-ink">
            默认阅读偏好
          </h3>
          <p className="mt-1.5 max-w-[560px] text-[10px] leading-[1.75] text-muted">
            新开或未单独设置过的卷会使用这里的默认值；阅读器里按卷修改后会记住该卷，并在「更多」里提供恢复默认。
          </p>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={atDefaults}
          className="inline-flex h-8 items-center gap-1.5 rounded-[3px] border border-line bg-paper px-2.5 text-[10px] text-ink-2 transition-colors hover:border-line-2 hover:text-ink disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-tea"
        >
          <RotateCcw aria-hidden="true" strokeWidth={1.7} className="size-3" />
          恢复内置默认
        </button>
      </div>

      <div className="mt-4 grid gap-x-4 gap-y-3 md:grid-cols-2">
        <GroupLabel>漫画 / PDF</GroupLabel>
        <ControlShell label="默认阅读模式">
          <Segmented
            ariaLabel="默认阅读模式"
            value={defaults.mode}
            options={MODE_OPTIONS}
            onChange={value => onChange('mode', value)}
          />
        </ControlShell>
        <ControlShell
          label="翻页方向"
          hint="单页与双页模式的方向键、点击区域与横向滑动"
        >
          <Segmented
            ariaLabel="默认翻页方向"
            value={defaults.direction}
            options={DIRECTION_OPTIONS}
            onChange={value => onChange('direction', value)}
          />
        </ControlShell>
        <ControlShell label="默认缩放" hint="单页 / 双页模式，50%–400%">
          <Stepper
            label="默认缩放"
            value={`${Math.round(defaults.zoom * 100)}%`}
            canDecrease={defaults.zoom > 0.5}
            canIncrease={defaults.zoom < 4}
            onDecrease={() => onChange('zoom', roundPercent(defaults.zoom - 0.25))}
            onIncrease={() => onChange('zoom', roundPercent(defaults.zoom + 0.25))}
          />
        </ControlShell>
        <ControlShell
          label="点击左右两侧翻页"
          hint="中间区域切换工具栏；关闭后点击画面仅切换工具栏"
        >
          <Toggle
            label="点击左右两侧翻页"
            checked={defaults.clickPaging}
            onChange={value => onChange('clickPaging', value)}
          />
        </ControlShell>

        <GroupLabel>文字 EPUB</GroupLabel>
        <ControlShell label="默认主题">
          <Segmented
            ariaLabel="默认 EPUB 主题"
            value={defaults.epubTheme}
            options={THEME_OPTIONS}
            onChange={value => onChange('epubTheme', value)}
          />
        </ControlShell>
        <ControlShell label="默认字号" hint="80%–160%">
          <Stepper
            label="默认 EPUB 字号"
            value={`${defaults.epubFontSize}%`}
            canDecrease={defaults.epubFontSize > 80}
            canIncrease={defaults.epubFontSize < 160}
            onDecrease={() => onChange('epubFontSize', defaults.epubFontSize - 10)}
            onIncrease={() => onChange('epubFontSize', defaults.epubFontSize + 10)}
          />
        </ControlShell>
        <ControlShell label="默认行高" hint="1.2–2.4">
          <Stepper
            label="默认 EPUB 行高"
            value={defaults.epubLineHeight.toFixed(1)}
            canDecrease={defaults.epubLineHeight > 1.2}
            canIncrease={defaults.epubLineHeight < 2.4}
            onDecrease={() =>
              onChange(
                'epubLineHeight',
                Math.max(1.2, Math.round((defaults.epubLineHeight - 0.1) * 10) / 10)
              )
            }
            onIncrease={() =>
              onChange(
                'epubLineHeight',
                Math.min(2.4, Math.round((defaults.epubLineHeight + 0.1) * 10) / 10)
              )
            }
          />
        </ControlShell>
        <ControlShell label="默认页边距" hint="正文两侧留白 0–80px">
          <Stepper
            label="默认 EPUB 页边距"
            value={`${defaults.epubMargin}px`}
            canDecrease={defaults.epubMargin > 0}
            canIncrease={defaults.epubMargin < 80}
            onDecrease={() => onChange('epubMargin', Math.max(0, defaults.epubMargin - 8))}
            onIncrease={() => onChange('epubMargin', Math.min(80, defaults.epubMargin + 8))}
          />
        </ControlShell>
        <ControlShell label="翻页方式">
          <Segmented
            ariaLabel="默认 EPUB 翻页方式"
            value={defaults.epubFlow}
            options={FLOW_OPTIONS}
            onChange={value => onChange('epubFlow', value)}
          />
        </ControlShell>
        <ControlShell label="默认分栏" hint="自动按窗口宽度切换单栏 / 双栏">
          <Segmented
            ariaLabel="默认 EPUB 分栏"
            value={defaults.epubColumns}
            options={COLUMN_OPTIONS}
            onChange={value => onChange('epubColumns', value)}
          />
        </ControlShell>
      </div>
    </div>
  )
}
