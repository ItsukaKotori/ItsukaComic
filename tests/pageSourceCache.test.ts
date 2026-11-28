import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { clearAssetCache, configureAssetCache } from '../src/main/assetCache'
import { epubPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'

const mocks = vi.hoisted(() => ({
  extractPage: vi.fn(),
  extractCover: vi.fn()
}))

vi.mock('../src/main/epubReader', () => ({
  extractEpubPage: mocks.extractPage,
  extractEpubCover: mocks.extractCover
}))

import { getAssetSize, resolveAsset } from '../src/main/pageSource'

beforeEach(() => {
  configureAssetCache(join(makeTempRoot(), 'cache'))
  mocks.extractPage.mockReset()
  mocks.extractCover.mockReset()
})

afterEach(() => {
  clearAssetCache()
})

async function webp(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 12, channels: 3, background: '#9F4F48' }
  })
    .webp()
    .toBuffer()
}

describe('page source caching', () => {
  it('does not re-extract an epub page on cache hits', async () => {
    mocks.extractPage.mockResolvedValue({
      data: await webp(),
      width: 8,
      height: 12
    })
    const ref = epubPageRef('/tmp/cache-book.epub', 0)

    expect(await getAssetSize(ref)).toEqual({ width: 8, height: 12 })
    const first = await resolveAsset(ref)
    const second = await resolveAsset(ref)

    expect(second?.filePath).toBe(first?.filePath)
    expect(mocks.extractPage).toHaveBeenCalledTimes(1)
  })
})
