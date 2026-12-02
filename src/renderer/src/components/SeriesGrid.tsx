import type { ReactNode } from 'react'
import { VirtuosoGrid } from 'react-virtuoso'
import type { SeriesSummary } from '@shared/types'
import { seriesHasMissing } from '@shared/seriesView'
import { SeriesCard } from './SeriesCard'

/** Below this count the plain CSS grid is cheaper than setting up virtualization. */
const VIRTUALIZE_ABOVE = 200

/** Matches the original library grid: 2 / 3 / 4 responsive columns at 230px minimum. */
const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-[26px] gap-y-[32px]'

type SeriesGridProps = {
  series: SeriesSummary[]
  scrollParent: HTMLElement | null
  onOpenVolume(volumePath: string): void
  onEditSeries(series: SeriesSummary): void
  onOpenVolumes(
    series: SeriesSummary,
    anchor: HTMLElement,
    trigger: HTMLElement
  ): void
  onRelinkSeries(seriesPath: string): void
}

/**
 * SeriesCard renders the "全部 N 卷" row only for multi-volume or missing
 * series. VirtuosoGrid assumes every row has the same height, so single-volume
 * cards reserve the same row with an invisible stand-in.
 */
function VolumeActionSpacer({ count }: { count: number }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="invisible mt-1.5 flex items-center gap-1 px-1 py-0.5 text-[10px]"
    >
      全部 {count} 卷
    </span>
  )
}

function hasVolumeAction(series: SeriesSummary): boolean {
  return series.volumes.length > 1 || seriesHasMissing(series)
}

export function SeriesGrid({
  series,
  scrollParent,
  onOpenVolume,
  onEditSeries,
  onOpenVolumes,
  onRelinkSeries
}: SeriesGridProps) {
  function card(item: SeriesSummary): ReactNode {
    return (
      <SeriesCard
        key={item.seriesPath}
        series={item}
        onOpenVolume={onOpenVolume}
        onEdit={() => onEditSeries(item)}
        onOpenVolumes={(anchor, trigger) => onOpenVolumes(item, anchor, trigger)}
        onRelinkSeries={() => onRelinkSeries(item.seriesPath)}
      />
    )
  }

  if (series.length <= VIRTUALIZE_ABOVE) {
    return (
      <div className={`${GRID_CLASS} pt-[22px]`}>
        {series.map(item => card(item))}
      </div>
    )
  }

  // The scroll container lives in LibraryView. The callback ref that owns it
  // re-renders once it is attached, so this placeholder is only visible for a
  // single commit when the library already holds a large shelf.
  if (!scrollParent) return <div className="pt-[22px]" aria-hidden="true" />

  return (
    <div className="pt-[22px]">
      <VirtuosoGrid
        data={series}
        customScrollParent={scrollParent}
        computeItemKey={(_, item) => item.seriesPath}
        itemContent={(_, item) => (
          <div className="flex flex-col">
            {card(item)}
            {!hasVolumeAction(item) && (
              <VolumeActionSpacer count={item.volumes.length} />
            )}
          </div>
        )}
        listClassName={GRID_CLASS}
        itemClassName="min-w-0"
        increaseViewportBy={{ top: 600, bottom: 900 }}
      />
    </div>
  )
}
