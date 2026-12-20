import {
  COMIC_INFO_FIELDS,
  COMIC_INFO_GROUPS,
  type ComicInfoFieldDef
} from '@shared/comicInfoFields'
import {
  hasComicInfoDisplayValue,
  type ComicInfoDisplayValue,
  type ComicInfoDisplayValues
} from '@shared/comicInfoView'
import { cn } from '../lib/cn'

export function ComicInfoValue(props: {
  field: ComicInfoFieldDef
  value: ComicInfoDisplayValue
}) {
  const { field, value } = props
  if (Array.isArray(value)) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {value.map(item => (
          <span
            key={item}
            className="rounded-[2px] bg-paper-3 px-1.5 py-0.5 text-[10.5px] text-ink-2"
          >
            {item}
          </span>
        ))}
      </div>
    )
  }
  return (
    <div
      className={cn(
        'break-words text-[12px] leading-5 text-ink-2',
        field.control === 'textarea' && 'whitespace-pre-wrap'
      )}
    >
      {value}
    </div>
  )
}

export function ComicInfoReadOnly(props: {
  values: ComicInfoDisplayValues
  className?: string
}) {
  const { values, className } = props
  const groups = COMIC_INFO_GROUPS.map(group => ({
    group,
    fields: COMIC_INFO_FIELDS.filter(
      field =>
        field.group === group.id && hasComicInfoDisplayValue(values[field.key])
    )
  })).filter(group => group.fields.length > 0)
  if (groups.length === 0) return null
  return (
    <div className={cn('space-y-4', className)}>
      {groups.map(({ group, fields }) => (
        <section key={group.id}>
          <div className="font-mono text-[8.5px] tracking-[.14em] text-muted">
            {group.label}
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-6 gap-y-3">
            {fields.map(field => (
              <div
                key={field.key}
                className={cn(
                  'min-w-0',
                  field.control === 'textarea' && 'col-span-2'
                )}
              >
                <dt className="font-mono text-[8.5px] tracking-[.14em] text-muted/80">
                  {field.label}
                </dt>
                <dd className="mt-1">
                  <ComicInfoValue field={field} value={values[field.key]} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}
