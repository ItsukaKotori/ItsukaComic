import { describe, it, expect, vi, beforeEach } from 'vitest'
import { join } from 'path'
import sharp from 'sharp'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

const mocks = vi.hoisted(() => {
  let handler: ((req: { url: string }) => Promise<Response>) | null = null
  const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
  return {
    setHandler: (h: (req: { url: string }) => Promise<Response>) => {
      handler = h
    },
    getHandler: () => handler!,
    fetchMock
  }
})

vi.mock('electron', () => ({
  protocol: {
    handle: (_scheme: string, handler: (req: { url: string }) => Promise<Response>) =>
      mocks.setHandler(handler)
  },
  net: { fetch: mocks.fetchMock }
}))

import { installComicProtocol } from '../src/main/comicProtocol'

let imagePath: string
let allowed: Set<string>

beforeEach(() => {
  const root = makeTempRoot()
  const dir = makeComicDir(root, 'Comic', ['1.webp'])
  imagePath = join(dir, '1.webp')
  allowed = new Set([imagePath])
  installComicProtocol(p => allowed.has(p))
  mocks.fetchMock.mockClear()
})

function request(rawUrl: string): Promise<Response> {
  return mocks.getHandler()({ url: rawUrl })
}

describe('comic protocol', () => {
  it('库内图片返回 200', async () => {
    const res = await request(`comic://f/${encodeURIComponent(imagePath)}`)
    expect(res.status).toBe(200)
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1)
  })
  it('库外路径返回 403,即使文件存在', async () => {
    const res = await request(`comic://f/${encodeURIComponent('/etc/passwd')}`)
    expect(res.status).toBe(403)
    expect(mocks.fetchMock).not.toHaveBeenCalled()
  })
  it('库内但已不存在的文件返回 404', async () => {
    const res = await request(`comic://f/${encodeURIComponent('/tmp/itsuka-missing-xyz.png')}`)
    expect(res.status).toBe(403)
    allowed.add('/tmp/itsuka-missing-xyz.png')
    const res2 = await request(`comic://f/${encodeURIComponent('/tmp/itsuka-missing-xyz.png')}`)
    expect(res2.status).toBe(404)
  })
  it('超高图切片返回 WebP 且不走文件直传', async () => {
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

  it('非法编码返回 400', async () => {
    expect((await request('comic://f/%')).status).toBe(400)
    expect((await request('comic://f/%zz')).status).toBe(400)
  })
})
