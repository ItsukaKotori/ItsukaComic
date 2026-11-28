import { describe, it, expect, beforeAll } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { getImageSize, sliceImage } from '../src/main/imageSlicer'
import { MAX_TILE_HEIGHT } from '@shared/tiles'
import { makeTempRoot } from './helpers/fixtures'

let imagePath: string

beforeAll(async () => {
  const root = makeTempRoot()
  imagePath = join(root, 'tall.png')
  await sharp({
    create: { width: 900, height: 20000, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toFile(imagePath)
})

describe('imageSlicer', () => {
  it('reads tall image dimensions', async () => {
    expect(await getImageSize(imagePath)).toEqual({ width: 900, height: 20000 })
  })

  it('slices the full tiles and the final shorter tile', async () => {
    const first = await sliceImage(imagePath, 0)
    expect(first?.contentType).toBe('image/webp')
    const firstMeta = await sharp(first!.data).metadata()
    expect(firstMeta.width).toBe(900)
    expect(firstMeta.height).toBe(MAX_TILE_HEIGHT)

    const last = await sliceImage(imagePath, 2)
    const lastMeta = await sharp(last!.data).metadata()
    expect(lastMeta.height).toBe(20000 - MAX_TILE_HEIGHT * 2)
  })

  it('returns null for out-of-range tiles and missing files', async () => {
    expect(await sliceImage(imagePath, 3)).toBeNull()
    expect(await sliceImage(imagePath, -1)).toBeNull()
    expect(await getImageSize('/tmp/itsuka-missing-image.xyz')).toBeNull()
  })
})
