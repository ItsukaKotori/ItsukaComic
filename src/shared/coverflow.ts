export const FLOW_ITEM_WIDTH = 132
export const FLOW_STEP = 136

export interface CoverflowTransform {
  y: number
  z: number
  rotate: number
  scale: number
  opacity: number
  zIndex: number
}

export function nearestVolumeIndex(position: number, count: number): number {
  if (count <= 0) return 0
  return Math.max(0, Math.min(count - 1, Math.round(position)))
}

export function clampVolumePosition(position: number, count: number): number {
  if (count <= 0) return 0
  return Math.max(0, Math.min(count - 1, position))
}

export function coverflowTransform(
  index: number,
  position: number
): CoverflowTransform {
  const delta = index - position
  const abs = Math.abs(delta)
  return {
    y: Math.min(28, abs * 12),
    z: abs === 0 ? 0 : -Math.min(150, abs * 55),
    rotate: delta === 0 ? 0 : Math.max(-32, Math.min(32, delta * -24)),
    scale: Math.max(0.58, 1.16 - abs * 0.28),
    opacity: Math.max(0.3, 1 - abs * 0.28),
    zIndex: 100 - Math.round(abs * 10)
  }
}
