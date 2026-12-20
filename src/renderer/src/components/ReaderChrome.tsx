import { Fragment, type ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ArrowLeft, ChevronDown, MoreHorizontal, X } from 'lucide-react'
import { cn } from '../lib/cn'

export function readerChromeButton(className?: string): string {
  return cn(
    'app-no-drag flex size-[28px] flex-none items-center justify-center rounded-[3px] border border-paper/15 bg-reader/35 text-paper/70 transition-colors hover:border-paper/25 hover:bg-paper/10 hover:text-paper focus-visible:outline-paper disabled:pointer-events-none disabled:opacity-35',
    className
  )
}

export function readerSegmentedButton(active: boolean): string {
  return cn(
    'rounded-[2px] px-2.5 py-1 text-[9.5px] transition-colors focus-visible:outline-paper',
    active ? 'bg-paper/15 text-paper' : 'text-paper/45 hover:text-paper/75'
  )
}

export function readerBottomButton(className?: string): string {
  return cn(
    'app-no-drag flex h-7 items-center gap-1.5 rounded-[3px] px-2 text-[9.5px] text-[#B7AA96] transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper',
    className
  )
}

export function ReaderTopBar(props: {
  title: string
  subtitle?: string
  badge?: ReactNode
  titleAriaLabel?: string
  onTitleClick?(): void
  exitLabel: string
  onExit(): void
  children?: ReactNode
}): JSX.Element {
  const {
    title,
    subtitle,
    badge,
    titleAriaLabel,
    onTitleClick,
    exitLabel,
    onExit,
    children
  } = props
  return (
    <div
      className="app-drag absolute inset-x-0 top-0 z-10 flex h-[72px] items-center gap-4 bg-gradient-to-b from-reader/95 via-reader/75 to-transparent pl-24 pr-7 pt-2"
      onClick={event => event.stopPropagation()}
    >
      <button
        type="button"
        className={readerChromeButton('size-[34px] flex-none rounded-full text-paper')}
        aria-label={exitLabel}
        title={exitLabel}
        onClick={event => {
          event.stopPropagation()
          onExit()
        }}
      >
        <ArrowLeft aria-hidden="true" strokeWidth={1.7} className="size-4" />
      </button>

      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          {onTitleClick ? (
            <button
              type="button"
              onClick={onTitleClick}
              aria-label={titleAriaLabel}
              title={title}
              className="app-no-drag group flex min-w-0 items-center gap-1.5 text-left font-display text-[15px] tracking-[.08em] text-paper transition-colors hover:text-tea-soft focus-visible:outline-paper"
            >
              <span className="truncate">{title}</span>
              <ChevronDown
                aria-hidden="true"
                strokeWidth={1.8}
                className="size-3 flex-none text-paper/40 transition-colors group-hover:text-paper/70"
              />
            </button>
          ) : (
            <span
              title={title}
              className="min-w-0 truncate font-display text-[15px] tracking-[.08em] text-paper"
            >
              {title}
            </span>
          )}
          {badge}
        </span>
        {subtitle && (
          <span title={subtitle} className="truncate text-[10px] text-[#B7AA96]">
            {subtitle}
          </span>
        )}
      </span>

      <div className="app-no-drag ml-auto flex flex-none items-center gap-2.5 text-[11.5px]">
        {children}
      </div>
    </div>
  )
}

export function ReaderBottomBar(props: {
  left: ReactNode
  right?: ReactNode
}): JSX.Element {
  return (
    <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 flex h-[58px] items-center justify-between gap-5 bg-gradient-to-t from-reader/95 via-reader/75 to-transparent px-7 text-[10px] text-[#C9B9AC]">
      <div className="pointer-events-auto flex min-w-0 items-center gap-2.5">
        {props.left}
      </div>
      {props.right && (
        <div className="pointer-events-auto flex flex-none items-center gap-2">
          {props.right}
        </div>
      )}
    </div>
  )
}

export interface ReaderMenuItem {
  key: string
  label: string
  icon?: ReactNode
  shortcut?: string
  onSelect(): void
  disabled?: boolean
  separatorBefore?: boolean
}

export function ReaderOverflowMenu(props: {
  open: boolean
  onOpenChange(open: boolean): void
  items: ReaderMenuItem[]
  label?: string
}): JSX.Element | null {
  const { open, onOpenChange, items, label = '更多操作' } = props
  if (items.length === 0) return null

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={readerChromeButton()}
          aria-label={label}
          title={label}
        >
          <MoreHorizontal aria-hidden="true" strokeWidth={1.8} className="size-4" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          aria-label={label}
          className="z-50 w-[224px] rounded-[4px] border border-paper/15 bg-reader/95 p-[5px] text-paper shadow-menu backdrop-blur-md data-[state=open]:animate-menu-in"
        >
          {items.map(item => (
            <Fragment key={item.key}>
              {item.separatorBefore && (
                <DropdownMenu.Separator className="my-1 h-px bg-paper/10" />
              )}
              <DropdownMenu.Item
                disabled={item.disabled}
                onSelect={item.onSelect}
                className="flex cursor-pointer items-center gap-2.5 rounded-[3px] px-2.5 py-2 text-[11px] text-paper/80 outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-35 data-[highlighted]:bg-paper/10 data-[highlighted]:text-paper"
              >
                {item.icon && (
                  <span
                    aria-hidden="true"
                    className="flex size-3.5 flex-none items-center justify-center text-paper/55"
                  >
                    {item.icon}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.shortcut && (
                  <span className="flex-none font-mono text-[8.5px] text-[#8C8272]">
                    {item.shortcut}
                  </span>
                )}
              </DropdownMenu.Item>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export interface ReaderShortcut {
  keys: string[]
  label: string
}

export interface ReaderShortcutGroup {
  title?: string
  items: ReaderShortcut[]
}

export function ReaderShortcutSheet(props: {
  open: boolean
  onClose(): void
  groups: ReaderShortcutGroup[]
  note?: string
}): JSX.Element | null {
  const { open, onClose, groups, note } = props
  if (!open) return null

  return (
    <div
      className="absolute inset-0 z-30"
      onClick={event => {
        event.stopPropagation()
        onClose()
      }}
    >
      <div
        role="dialog"
        aria-label="快捷键"
        className="absolute bottom-[72px] left-1/2 w-[420px] max-w-[calc(100vw-48px)] -translate-x-1/2 rounded-[4px] border border-paper/15 bg-reader/95 p-4 text-paper shadow-menu"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[8.5px] tracking-[.16em] text-[#8C8272]">
            快捷键
          </span>
          <button
            type="button"
            aria-label="关闭快捷键"
            onClick={onClose}
            className="flex size-6 items-center justify-center rounded-[2px] text-paper/40 transition-colors hover:bg-paper/10 hover:text-paper focus-visible:outline-paper"
          >
            <X aria-hidden="true" strokeWidth={1.7} className="size-3" />
          </button>
        </div>
        <div className="mt-3 space-y-3">
          {groups.map((group, index) => (
            <div key={group.title ?? index}>
              {group.title && (
                <div className="mb-1.5 font-mono text-[8px] tracking-[.14em] text-[#8C8272]">
                  {group.title}
                </div>
              )}
              <div className="grid grid-cols-2 gap-x-5">
                {group.items.map(item => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-3 border-b border-paper/8 py-1.5 last:border-b-0"
                  >
                    <span className="min-w-0 truncate text-[10.5px] text-paper/80">
                      {item.label}
                    </span>
                    <span className="flex flex-none items-center gap-1">
                      {item.keys.map(key => (
                        <kbd
                          key={key}
                          className="rounded-[2px] border border-paper/20 px-1.5 py-0.5 font-mono text-[8px] text-[#B7AA96]"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[9px] text-[#8C8272]">
          {note ? `${note} · ` : ''}Esc 关闭
        </p>
      </div>
    </div>
  )
}
