/**
 * 页面可见性映射:隐藏页以稳定的 page ref 标识,
 * 所有「原始索引 ↔ 可见索引」换算都集中在这组纯函数里。
 */
export interface HiddenPage {
  pageRef: string
  label: string
  originalIndex: number
  hiddenAt: string
}

/** 过滤隐藏页后的可见页引用序列 */
export function visiblePageRefs(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>
): string[] {
  return pages.filter(page => !hiddenRefs.has(page))
}

/** 可见页数量 */
export function visiblePageCount(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>
): number {
  let count = 0
  for (const page of pages) {
    if (!hiddenRefs.has(page)) count += 1
  }
  return count
}

/** 原始索引之前(不含)的可见页数量 */
function visibleCountBefore(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>,
  raw: number
): number {
  let count = 0
  for (let i = 0; i < raw; i += 1) {
    if (!hiddenRefs.has(pages[i])) count += 1
  }
  return count
}

/**
 * 原始索引 → 可见索引:
 * 可见页返回它之前的可见页数量;隐藏页返回其后第一张可见页的索引,
 * 没有则返回前一张可见页的索引;越界夹进可见范围;全部隐藏返回 0。
 */
export function visibleIndexForRaw(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>,
  rawIndex: number
): number {
  const visibleCount = visiblePageCount(pages, hiddenRefs)
  if (visibleCount === 0 || pages.length === 0) return 0
  const raw = Math.min(Math.max(Math.trunc(rawIndex), 0), pages.length - 1)
  if (!hiddenRefs.has(pages[raw])) {
    return visibleCountBefore(pages, hiddenRefs, raw)
  }
  for (let i = raw + 1; i < pages.length; i += 1) {
    if (!hiddenRefs.has(pages[i])) return visibleCountBefore(pages, hiddenRefs, i)
  }
  for (let i = raw - 1; i >= 0; i -= 1) {
    if (!hiddenRefs.has(pages[i])) return visibleCountBefore(pages, hiddenRefs, i)
  }
  return 0
}

/**
 * 可见索引 → 原始索引:返回第 N 张可见页的原始索引,
 * 越界夹进 [0, 可见页数 - 1];没有可见页返回 0。
 */
export function rawIndexForVisible(
  pages: readonly string[],
  hiddenRefs: ReadonlySet<string>,
  visibleIndex: number
): number {
  const visibleCount = visiblePageCount(pages, hiddenRefs)
  if (visibleCount === 0) return 0
  const visible = Math.min(Math.max(Math.trunc(visibleIndex), 0), visibleCount - 1)
  let seen = 0
  for (let i = 0; i < pages.length; i += 1) {
    if (hiddenRefs.has(pages[i])) continue
    if (seen === visible) return i
    seen += 1
  }
  return 0
}
