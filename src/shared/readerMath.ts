export const FALLBACK_PAGE_ASPECT = 4 / 3

export function pageProgress(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const denom = scrollHeight - clientHeight
  if (denom <= 0) return 0
  const p = scrollTop / denom
  return Math.min(Math.max(p, 0), 1)
}
