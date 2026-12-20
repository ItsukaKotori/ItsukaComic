import type { ReactNode } from 'react'
import {
  COMIC_INFO_EDIT_FIELDS,
  COMIC_INFO_GROUPS,
  type ComicInfoFieldDef
} from '@shared/comicInfoFields'
import {
  dayError,
  monthError,
  yearError,
  type ComicInfoFormValues
} from '@shared/comicInfoEdit'
import { cn } from '../lib/cn'

const inputClass =
  'h-9 w-full rounded-[3px] border border-line bg-paper px-2.5 text-[12px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-tea'

function Label(props: {
  label: string
  hint?: string
  error?: string | null
  className?: string
  children: ReactNode
}) {
  return (
    <label className={cn('block min-w-0', props.className)}>
      <span className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[10px] tracking-[.12em] text-muted">{props.label}</span>
        {props.hint && <span className="text-[9px] text-muted/70">{props.hint}</span>}
      </span>
      {props.children}
      {props.error && (
        <span className="mt-1 block text-[10px] text-tea">{props.error}</span>
      )}
    </label>
  )
}

function placeholderFor(field: ComicInfoFieldDef): string | undefined {
  switch (field.key) {
    case 'year':
      return '如 2017'
    case 'month':
      return '1–12'
    case 'day':
      return '1–31'
    case 'language':
      return '如 ja'
    case 'format':
      return '如 Comic'
    case 'genre':
      return '如 恋爱, 喜剧'
    case 'tags':
      return '如 校园'
    case 'web':
      return 'https://…'
    default:
      return undefined
  }
}

export function ComicInfoFieldsForm(props: {
  values: ComicInfoFormValues
  onChange(values: ComicInfoFormValues): void
  mode: 'single' | 'batch'
}) {
  const { values, onChange, mode } = props
  const batch = mode === 'batch'
  const set = (key: keyof ComicInfoFormValues, value: string): void =>
    onChange({ ...values, [key]: value })
  const errors: Partial<Record<string, string | null>> = {
    year: yearError(values.year),
    month: monthError(values.month),
    day: dayError(values.day)
  }

  function renderField(field: ComicInfoFieldDef): ReactNode {
    if (batch && 'singleOnly' in field && field.singleOnly) return null
    const key = field.key as keyof ComicInfoFormValues
    const value = values[key] ?? ''
    const error = errors[field.key] ?? null
    const placeholder = batch ? '保持不变' : placeholderFor(field)
    const aria = `ComicInfo ${field.label}`
    const textarea = field.control === 'textarea'
    const list = field.control === 'list'
    let control: ReactNode

    if (field.control === 'select') {
      const options = field.options ?? []
      const known = value === '' || options.includes(value)
      control = (
        <select
          className={cn(inputClass, 'appearance-none')}
          value={value}
          onChange={event => set(key, event.target.value)}
          aria-label={aria}
        >
          <option value="">{batch ? '保持不变' : '未设置'}</option>
          {!known && <option value={value}>{value}</option>}
          {options.map(option => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      )
    } else if (textarea) {
      control = (
        <textarea
          className={cn(inputClass, 'h-24 resize-none py-2 leading-5')}
          value={value}
          onChange={event => set(key, event.target.value)}
          placeholder={placeholder}
          aria-label={aria}
        />
      )
    } else {
      control = (
        <input
          className={cn(inputClass, error && 'border-tea')}
          value={value}
          onChange={event => set(key, event.target.value)}
          placeholder={placeholder}
          aria-label={aria}
          aria-invalid={error ? true : undefined}
        />
      )
    }

    return (
      <Label
        key={field.key}
        label={field.label}
        hint={list ? '逗号分隔' : undefined}
        error={error}
        className={cn(textarea && 'col-span-2')}
      >
        {control}
      </Label>
    )
  }

  return (
    <div className="space-y-5">
      {COMIC_INFO_GROUPS.map(group => {
        const fields = COMIC_INFO_EDIT_FIELDS.filter(
          field => field.group === group.id
        )
        const visible = batch
          ? fields.filter(
              field => !('singleOnly' in field && field.singleOnly)
            )
          : fields
        if (visible.length === 0) return null
        return (
          <section key={group.id} className="space-y-2">
            <div className="font-mono text-[9px] tracking-[.16em] text-muted">
              {group.label}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {visible.map(field => renderField(field))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
