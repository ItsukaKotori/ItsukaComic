import type { ReactNode } from 'react'
import type { ComicInfoFormValues } from '@shared/comicInfoEdit'
import { COMIC_INFO_STATUS_OPTIONS, yearError } from '@shared/comicInfoEdit'
import { cn } from '../lib/cn'

const inputClass =
  'h-9 w-full rounded-[3px] border border-line bg-paper px-2.5 text-[12px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-tea'

function Label(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[10px] tracking-[.12em] text-muted">{props.label}</span>
        {props.hint && <span className="text-[9px] text-muted/70">{props.hint}</span>}
      </span>
      {props.children}
    </label>
  )
}

export function ComicInfoFieldsForm(props: {
  values: ComicInfoFormValues
  onChange(values: ComicInfoFormValues): void
  mode: 'single' | 'batch'
}) {
  const { values, onChange, mode } = props
  const batch = mode === 'batch'
  const placeholder = batch ? '保持不变' : undefined
  const set = (patch: Partial<ComicInfoFormValues>): void => onChange({ ...values, ...patch })
  const yearMessage = yearError(values.year)
  const statusKnown =
    values.status === '' ||
    (COMIC_INFO_STATUS_OPTIONS as readonly string[]).includes(values.status)

  return (
    <div className="space-y-3">
      {!batch && (
        <Label label="标题">
          <input
            className={inputClass}
            value={values.title}
            onChange={event => set({ title: event.target.value })}
            placeholder={placeholder}
            aria-label="ComicInfo 标题"
          />
        </Label>
      )}

      <Label label="系列">
        <input
          className={inputClass}
          value={values.series}
          onChange={event => set({ series: event.target.value })}
          placeholder={placeholder}
          aria-label="ComicInfo 系列"
        />
      </Label>

      {!batch && (
        <div className="grid grid-cols-3 gap-3">
          <Label label="编号">
            <input
              className={inputClass}
              value={values.number}
              onChange={event => set({ number: event.target.value })}
              aria-label="ComicInfo 编号"
            />
          </Label>
          <Label label="总数">
            <input
              className={inputClass}
              value={values.count}
              onChange={event => set({ count: event.target.value })}
              aria-label="ComicInfo 总数"
            />
          </Label>
          <Label label="卷号">
            <input
              className={inputClass}
              value={values.volume}
              onChange={event => set({ volume: event.target.value })}
              aria-label="ComicInfo 卷号"
            />
          </Label>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Label label="作者">
          <input
            className={inputClass}
            value={values.writer}
            onChange={event => set({ writer: event.target.value })}
            placeholder={placeholder}
            aria-label="ComicInfo 作者"
          />
        </Label>
        <Label label="作画">
          <input
            className={inputClass}
            value={values.penciller}
            onChange={event => set({ penciller: event.target.value })}
            placeholder={placeholder}
            aria-label="ComicInfo 作画"
          />
        </Label>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Label label="出版社">
          <input
            className={inputClass}
            value={values.publisher}
            onChange={event => set({ publisher: event.target.value })}
            placeholder={placeholder}
            aria-label="ComicInfo 出版社"
          />
        </Label>
        <Label label="年份">
          <input
            className={cn(inputClass, yearMessage && 'border-tea')}
            value={values.year}
            onChange={event => set({ year: event.target.value })}
            placeholder={batch ? '保持不变' : '如 2017'}
            aria-label="ComicInfo 年份"
            aria-invalid={yearMessage ? true : undefined}
          />
          {yearMessage && <span className="mt-1 block text-[10px] text-tea">{yearMessage}</span>}
        </Label>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Label label="语言">
          <input
            className={inputClass}
            value={values.language}
            onChange={event => set({ language: event.target.value })}
            placeholder={batch ? '保持不变' : '如 ja'}
            aria-label="ComicInfo 语言"
          />
        </Label>
        <Label label="状态">
          <select
            className={cn(inputClass, 'appearance-none')}
            value={values.status}
            onChange={event => set({ status: event.target.value })}
            aria-label="ComicInfo 状态"
          >
            <option value="">{batch ? '保持不变' : '未设置'}</option>
            {!statusKnown && <option value={values.status}>{values.status}</option>}
            {COMIC_INFO_STATUS_OPTIONS.map(option => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </Label>
        <Label label="格式">
          <input
            className={inputClass}
            value={values.format}
            onChange={event => set({ format: event.target.value })}
            placeholder={batch ? '保持不变' : '如 Comic'}
            aria-label="ComicInfo 格式"
          />
        </Label>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Label label="类型" hint="逗号分隔">
          <input
            className={inputClass}
            value={values.genre}
            onChange={event => set({ genre: event.target.value })}
            placeholder={batch ? '保持不变' : '如 恋爱, 喜剧'}
            aria-label="ComicInfo 类型"
          />
        </Label>
        <Label label="标签" hint="逗号分隔">
          <input
            className={inputClass}
            value={values.tags}
            onChange={event => set({ tags: event.target.value })}
            placeholder={batch ? '保持不变' : '如 校园'}
            aria-label="ComicInfo 标签"
          />
        </Label>
      </div>

      {!batch && (
        <Label label="简介">
          <textarea
            className={cn(inputClass, 'h-24 resize-none py-2 leading-5')}
            value={values.summary}
            onChange={event => set({ summary: event.target.value })}
            aria-label="ComicInfo 简介"
          />
        </Label>
      )}
    </div>
  )
}
