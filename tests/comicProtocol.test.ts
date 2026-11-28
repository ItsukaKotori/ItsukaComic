import { describe, it, expect, vi, beforeEach } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { makeArchivePagePath } from '@shared/archive'
import { makeTempRoot, makeComicDir, makeArchive } from './helpers/fixtures'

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
  it('非法编码返回 400', async () => {
    expect((await request('comic://f/%')).status).toBe(400)
    expect((await request('comic://f/%zz')).status).toBe(400)
  })

  it('压缩包内条目返回内容和图片类型', async () => {
    const root = makeTempRoot()
    const cbz = await makeArchive(root, 'Vol.cbz', { 'dir/1.webp': 'hello' })
    const page = makeArchivePagePath(cbz, 'dir/1.webp')
    allowed.add(page)

    const res = await request(`comic://f/${encodeURIComponent(page)}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(await res.text()).toBe('hello')
    expect(mocks.fetchMock).not.toHaveBeenCalled()
  })

  it('库外压缩包页返回 403', async () => {
    const root = makeTempRoot()
    const cbz = await makeArchive(root, 'Vol.cbz', { '1.webp': 'x' })
    const page = makeArchivePagePath(cbz, '1.webp')

    const res = await request(`comic://f/${encodeURIComponent(page)}`)
    expect(res.status).toBe(403)
  })

  it('压缩包不存在或条目不存在返回 404', async () => {
    const missingPage = makeArchivePagePath('/tmp/itsuka-missing.cbz', '1.webp')
    allowed.add(missingPage)
    expect(
      (await request(`comic://f/${encodeURIComponent(missingPage)}`)).status
    ).toBe(404)

    const root = makeTempRoot()
    const cbz = await makeArchive(root, 'Vol.cbz', { '1.webp': 'x' })
    const missingEntry = makeArchivePagePath(cbz, 'nope.webp')
    allowed.add(missingEntry)
    expect(
      (await request(`comic://f/${encodeURIComponent(missingEntry)}`)).status
    ).toBe(404)
  })

  it('损坏压缩包返回 404', async () => {
    const root = makeTempRoot()
    const cbz = join(root, 'bad.cbz')
    writeFileSync(cbz, 'not a zip')
    const page = makeArchivePagePath(cbz, '1.webp')
    allowed.add(page)

    expect((await request(`comic://f/${encodeURIComponent(page)}`)).status).toBe(404)
  })
})
