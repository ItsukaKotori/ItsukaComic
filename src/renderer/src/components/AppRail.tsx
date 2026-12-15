import { BarChart3, Grid2X2, History, Settings } from 'lucide-react'
import { cn } from '../lib/cn'
import { BrandMark } from './BrandMark'

export type AppPage = 'library' | 'stats' | 'temporary' | 'settings'

function RailButton(props: {
  active: boolean
  label: string
  icon: typeof Grid2X2
  onClick(): void
  id?: string
  ariaLabel?: string
  dot?: boolean
}) {
  const { active, label, icon: Icon, onClick, id, ariaLabel, dot } = props
  return (
    <button
      type="button"
      id={id}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-label={ariaLabel ?? label}
      className={cn(
        'app-no-drag relative flex w-[78px] flex-col items-center gap-1.5 rounded-[4px] py-2.5 text-[9.5px] tracking-[.12em] transition-colors focus-visible:outline-paper',
        active
          ? 'bg-paper/[.07] text-paper'
          : 'text-paper/45 hover:bg-paper/[.04] hover:text-paper/85'
      )}
    >
      <span className="relative flex">
        <Icon aria-hidden="true" strokeWidth={1.6} className="size-[19px]" />
        {dot && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 size-1.5 rounded-full bg-tea-soft ring-2 ring-ink"
          />
        )}
      </span>
      <span>{label}</span>
      {active && (
        <span
          aria-hidden="true"
          className="absolute right-[-3px] top-1/2 h-[26px] w-[2px] -translate-y-1/2 rounded-full bg-tea-soft"
        />
      )}
    </button>
  )
}

/** 应用主导航：书架 / 统计 / 临时，以及固定在底部的设置。 */
export function AppRail(props: {
  page: AppPage
  hasUpdate: boolean
  onNavigate(page: AppPage): void
}) {
  const { page, hasUpdate, onNavigate } = props
  return (
    <aside className="app-drag flex w-[84px] flex-none flex-col items-center bg-ink pb-[22px] pt-[54px] text-paper/60">
      <button
        type="button"
        onClick={() => onNavigate('library')}
        aria-label="回到书架"
        title="ItsukaComic"
        className="app-no-drag rounded-[6px] transition-transform hover:scale-[1.03] active:translate-y-px"
      >
        <BrandMark />
      </button>

      <nav
        aria-label="主导航"
        className="flex min-h-0 w-full flex-1 flex-col items-center"
      >
        <div className="my-auto flex flex-col items-center gap-[6px]">
          <RailButton
            id="nav-library"
            active={page === 'library'}
            label="书架"
            icon={Grid2X2}
            onClick={() => onNavigate('library')}
          />
          <RailButton
            id="nav-stats"
            active={page === 'stats'}
            label="统计"
            icon={BarChart3}
            onClick={() => onNavigate('stats')}
          />
          <RailButton
            id="nav-temporary"
            active={page === 'temporary'}
            label="临时"
            icon={History}
            onClick={() => onNavigate('temporary')}
          />
        </div>

        <div className="flex w-full justify-center">
          <RailButton
            id="settings-trigger"
            active={page === 'settings'}
            label="设置"
            icon={Settings}
            onClick={() => onNavigate('settings')}
            ariaLabel={hasUpdate ? '打开设置，有新版本' : '打开设置'}
            dot={hasUpdate}
          />
        </div>
      </nav>
    </aside>
  )
}
