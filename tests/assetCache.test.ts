import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync } from 'fs'
import { join } from 'path'
import sharp from 'sharp'
import {
  assetCacheDir,
  cachedWebp,
  clearAssetCache,
  configureAssetCache
} from '../src/main/assetCache'
import { makeTempRoot } from './helpers/fixtures'

async function webp(): Promise<Buffer> {
  return sharp({
    create: { width: 4, height: 4, channels: 3, background: '#9F4F48' }
  })
    .webp()
    .toBuffer()
}

beforeEach(() => {
  configureAssetCache(join(makeTempRoot(), 'cache'))
})

afterEach(() => {
  clearAssetCache()
})

describe('assetCache', () => {
  it('writes a valid webp and reuses it', async () => {
    const produce = vi.fn(webp)
    const first = await cachedWebp(['a', 1], produce)
    const second = await cachedWebp(['a', 1], produce)
    expect(second).toBe(first)
    expect(produce).toHaveBeenCalledTimes(1)
    expect(existsSync(first)).toBe(true)
    expect((await sharp(first).metadata()).format).toBe('webp')
    expect(first.startsWith(assetCacheDir())).toBe(true)
  })

  it('deduplicates concurrent producers', async () => {
    let resolveProducer!: (value: Buffer) => void
    const produce = vi.fn(
      () => new Promise<Buffer>(resolve => (resolveProducer = resolve))
    )
    const one = cachedWebp(['concurrent'], produce)
    const two = cachedWebp(['concurrent'], produce)
    resolveProducer(await webp())
    const [first, second] = await Promise.all([one, two])
    expect(second).toBe(first)
    expect(produce).toHaveBeenCalledTimes(1)
  })

  it('regenerates after clearing the cache', async () => {
    const produce = vi.fn(webp)
    const first = await cachedWebp(['clear'], produce)
    clearAssetCache()
    expect(existsSync(first)).toBe(false)
    const second = await cachedWebp(['clear'], produce)
    expect(second).toBe(first)
    expect(produce).toHaveBeenCalledTimes(2)
  })
})
