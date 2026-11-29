import { describe, it, expect, afterEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { archivePageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import {
  configureArchiveResolver,
  getAssetSize,
  resolveAsset
} from '../src/main/pageSource'

afterEach(() => configureArchiveResolver(null))

describe('archive page source', () => {
  it('resolves an archive page through the configured resolver', async () => {
    const root = makeTempRoot()
    const image = join(root, 'page.png')
    await sharp({
      create: { width: 2, height: 3, channels: 3, background: '#9F4F48' }
    })
      .png()
      .toFile(image)
    configureArchiveResolver(async () => image)

    const ref = archivePageRef('session-1', 0)
    expect(await resolveAsset(ref)).toMatchObject({
      filePath: image,
      width: 2,
      height: 3
    })
    expect(await getAssetSize(ref)).toEqual({ width: 2, height: 3 })
  })

  it('returns null when the session resolver rejects', async () => {
    configureArchiveResolver(async () => null)
    expect(await resolveAsset(archivePageRef('closed', 0))).toBeNull()
  })
})
