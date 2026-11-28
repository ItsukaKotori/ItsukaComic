import { describe, it, expect } from 'vitest'
import {
  FLOW_ITEM_WIDTH,
  FLOW_STEP,
  clampVolumePosition,
  coverflowTransform,
  nearestVolumeIndex
} from '@shared/coverflow'

describe('coverflow constants', () => {
  it('match the approved mockup sizing', () => {
    expect(FLOW_ITEM_WIDTH).toBe(132)
    expect(FLOW_STEP).toBe(136)
  })
})

describe('nearestVolumeIndex', () => {
  it('rounds to the nearest index', () => {
    expect(nearestVolumeIndex(1.49, 4)).toBe(1)
    expect(nearestVolumeIndex(1.5, 4)).toBe(2)
  })

  it('clamps to the available volumes', () => {
    expect(nearestVolumeIndex(-2, 4)).toBe(0)
    expect(nearestVolumeIndex(9, 4)).toBe(3)
    expect(nearestVolumeIndex(0, 0)).toBe(0)
  })
})

describe('clampVolumePosition', () => {
  it('flattens out-of-range positions', () => {
    expect(clampVolumePosition(-1, 4)).toBe(0)
    expect(clampVolumePosition(5, 4)).toBe(3)
    expect(clampVolumePosition(1.5, 4)).toBe(1.5)
    expect(clampVolumePosition(2, 0)).toBe(0)
  })
})

describe('coverflowTransform', () => {
  it('center volume is upright, full size and on top', () => {
    expect(coverflowTransform(2, 2)).toEqual({
      y: 0,
      z: 0,
      rotate: 0,
      scale: 1.16,
      opacity: 1,
      zIndex: 100
    })
  })

  it('side volumes recede and rotate', () => {
    const right = coverflowTransform(3, 2)
    expect(right.rotate).toBe(-24)
    expect(right.scale).toBeCloseTo(0.88)
    expect(right.z).toBe(-55)
    expect(right.y).toBe(12)
    expect(right.opacity).toBeCloseTo(0.72)
    expect(right.zIndex).toBe(90)

    const left = coverflowTransform(1, 2)
    expect(left.rotate).toBe(24)
    expect(left.scale).toBeCloseTo(0.88)
    expect(left.opacity).toBeCloseTo(0.72)
  })

  it('far volumes clamp and fade', () => {
    const far = coverflowTransform(0, 4)
    expect(far.rotate).toBe(32)
    expect(far.scale).toBeCloseTo(0.58)
    expect(far.z).toBe(-150)
    expect(far.y).toBe(28)
    expect(far.opacity).toBeCloseTo(0.3)
    expect(far.zIndex).toBe(60)
  })
})
