export const PRELOAD_AHEAD = 2
export const PRELOAD_BEHIND = 1
export const MAX_PRELOAD_CACHE = 6

/** 规划当前页之后（默认后 2 页）与之前（默认前 1 页）要预加载的页下标 */
export function planPreloadTargets(
  centerIndex: number,
  total: number,
  ahead = PRELOAD_AHEAD,
  behind = PRELOAD_BEHIND
): number[] {
  if (!Number.isFinite(total) || total <= 0) return []
  if (!Number.isFinite(centerIndex)) return []
  const center = Math.min(Math.max(Math.trunc(centerIndex), 0), total - 1)
  const targets: number[] = []
  const push = (index: number): void => {
    if (index < 0 || index >= total || index === center) return
    if (!targets.includes(index)) targets.push(index)
  }
  for (let offset = 1; offset <= Math.max(0, ahead); offset += 1) push(center + offset)
  for (let offset = 1; offset <= Math.max(0, behind); offset += 1) push(center - offset)
  return targets
}

/**
 * 清理过时或超出上限的预加载缓存，返回被移除的键（按移除顺序）。
 * 先移除不在 keep 中的条目，再从最旧条目开始裁剪到 maxEntries。
 */
export function trimPreloadCache<T>(
  cache: Map<string, T>,
  keep: ReadonlySet<string>,
  maxEntries = MAX_PRELOAD_CACHE,
  onEvict?: (key: string, value: T) => void
): string[] {
  const removed: string[] = []
  for (const key of [...cache.keys()]) {
    if (!keep.has(key)) {
      const value = cache.get(key)
      cache.delete(key)
      if (onEvict && value !== undefined) onEvict(key, value)
      removed.push(key)
    }
  }
  const limit = Math.max(1, maxEntries)
  while (cache.size > limit) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    const value = cache.get(oldest)
    cache.delete(oldest)
    if (onEvict && value !== undefined) onEvict(oldest, value)
    removed.push(oldest)
  }
  return removed
}
