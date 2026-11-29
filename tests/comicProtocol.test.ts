import { describe, it, expect, vi, beforeEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { archivePageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

const mocks = vi.hoisted(() => {
  let handler: ((req: { url: string }) => Promise<Response>) | null = null
  const fetchMock = vi.fn(
    async () =>
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'image/webp' }
      })
  )
  const resolveAsset = vi.fn()
  const getAssetSlice = vi.fn()
  return {
    setHandler: (h: (req: { url: string }) => Promise<Response>) => {
      handler = h
    },
    getHandler: () => handler!,
    fetchMock,
    resolveAsset,
    getAssetSlice
  }
})

vi.mock('electron', () => ({
  protocol: {
    handle: (_scheme: string, handler: (req: { url: string }) => Promise<Response>) =>
      mocks.setHandler(handler)
  },
  net: { fetch: mocks.fetchMock }
}))

vi.mock('../src/main/pageSource', () => ({
  resolveAsset: mocks.resolveAsset,
  getAssetSlice: mocks.getAssetSlice
}))

import { installComicProtocol } from '../src/main/comicProtocol'

let imagePath: string
let cachedPage: string
let allowed: Set<string>
let covers: Set<string>

beforeEach(async () => {
  const root = makeTempRoot()
  const dir = makeComicDir(root, 'Comic', ['1.webp'])
  imagePath = join(dir, '1.webp')
  cachedPage = join(root, 'page.webp')
  await sharp({
    create: { width: 8, height: 12, channels: 3, background: '#9F4F48' }
  })
    .webp()
    .toFile(cachedPage)
  allowed = new Set([imagePath])
  covers = new Set()
  mocks.resolveAsset.mockReset()
  mocks.getAssetSlice.mockReset()
  mocks.fetchMock.mockClear()
  mocks.resolveAsset.mockResolvedValue({
    filePath: cachedPage,
    width: 8,
    height: 12
  })
  mocks.getAssetSlice.mockImplementation(async (_ref: string, tile: number) =>
    tile === 0
      ? { data: Buffer.from('slice'), contentType: 'image/webp' }
      : null
  )
  installComicProtocol({
    hasPage: ref => allowed.has(ref),
    hasCover: ref => covers.has(ref)
  })
})

function request(rawUrl: string): Promise<Response> {
  return mocks.getHandler()({ url: rawUrl })
}

describe('comic protocol', () => {
  it('serves library images', async () => {
    const res = await request(`comic://f/${encodeURIComponent(imagePath)}`)
    expect(res.status).toBe(200)
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects paths outside the library', async () => {
    const res = await request(`comic://f/${encodeURIComponent('/etc/passwd')}`)
    expect(res.status).toBe(403)
    expect(mocks.fetchMock).not.toHaveBeenCalled()
  })

  it('returns 404 for an allowed but missing file', async () => {
    allowed.add('/tmp/itsuka-missing-xyz.png')
    const res = await request(
      `comic://f/${encodeURIComponent('/tmp/itsuka-missing-xyz.png')}`
    )
    expect(res.status).toBe(404)
  })

  it('serves sliced images for tall pages', async () => {
    const root = makeTempRoot()
    const tall = join(root, 'tall.png')
    await sharp({
      create: { width: 300, height: 18000, channels: 3, background: '#9F4F48' }
    })
      .png()
      .toFile(tall)
    allowed.add(tall)

    const res = await request(`comic://f/${encodeURIComponent(tall)}?tile=0`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect(mocks.fetchMock).not.toHaveBeenCalled()

    const missingTile = await request(`comic://f/${encodeURIComponent(tall)}?tile=9`)
    expect(missingTile.status).toBe(404)
  })

  it('serves authorized document assets and cover thumbnails', async () => {
    const ref = pdfPageRef('/tmp/book.pdf', 0)
    allowed.add(ref)
    const res = await request(`comic://d/${encodeURIComponent(ref)}?w=480`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(mocks.resolveAsset).toHaveBeenCalledWith(ref, { width: 480 })
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1)

    covers.add(ref)
    const cover = await request(`comic://d/${encodeURIComponent(ref)}`)
    expect(cover.status).toBe(200)
  })

  it('serves authorized archive refs through the document host', async () => {
    const ref = archivePageRef('session-1', 0)
    allowed.add(ref)
    const res = await request(`comic://d/${encodeURIComponent(ref)}`)
    expect(res.status).toBe(200)
    expect(mocks.resolveAsset).toHaveBeenCalledWith(ref, {})
  })

  it('rejects unauthorized document refs', async () => {
    const ref = pdfPageRef('/tmp/book.pdf', 0)
    const res = await request(`comic://d/${encodeURIComponent(ref)}`)
    expect(res.status).toBe(403)
    expect(mocks.resolveAsset).not.toHaveBeenCalled()
  })

  it('serves document slices without file passthrough', async () => {
    const ref = pdfPageRef('/tmp/book.pdf', 0)
    allowed.add(ref)
    const res = await request(
      `comic://d/${encodeURIComponent(ref)}?tile=0&w=480`
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(mocks.getAssetSlice).toHaveBeenCalledWith(ref, 0, 480)
    expect(mocks.fetchMock).not.toHaveBeenCalled()

    const missing = await request(`comic://d/${encodeURIComponent(ref)}?tile=9`)
    expect(missing.status).toBe(404)
  })

  it('returns 400 for malformed urls', async () => {
    expect((await request('comic://f/%')).status).toBe(400)
    expect((await request('comic://f/%zz')).status).toBe(400)
    expect((await request('comic://other/%2Ftmp%2Fa.png')).status).toBe(400)
  })
})
