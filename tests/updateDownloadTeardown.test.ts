import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'

const mocks = vi.hoisted(() => ({ events: [] as string[] }))

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    createWriteStream: (...args: Parameters<typeof actual.createWriteStream>) => {
      const stream = actual.createWriteStream(...args)
      stream.on('close', () => mocks.events.push('close'))
      return stream
    },
    rmSync: (
      path: Parameters<typeof actual.rmSync>[0],
      options?: Parameters<typeof actual.rmSync>[1]
    ) => {
      if (String(path).endsWith('.part')) mocks.events.push('rm')
      return actual.rmSync(path, options)
    }
  }
})

import { UpdateService, type FetchLike } from '../src/main/updateService'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const ZIP_BYTES = Buffer.from('PK fake ItsukaComic update package contents')
const ZIP_URL = 'https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.3.2/ItsukaComic-mac-arm64.zip'
const SHA_URL = `${ZIP_URL}.sha256`
const RELEASE_URL = 'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.2'

let root: string
let statePath: string

beforeEach(() => {
  mocks.events.length = 0
  root = makeTempRoot()
  statePath = join(root, 'update-state.json')
  // 缓存一个更新的 release,download() 才有东西可下
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      autoCheck: true,
      lastCheckAt: null,
      latest: {
        version: '0.3.2',
        tag: 'v0.3.2',
        name: 'ItsukaComic 0.3.2',
        releaseUrl: RELEASE_URL,
        publishedAt: '2026-12-01T08:00:00Z',
        assetName: 'ItsukaComic-mac-arm64.zip',
        checksumName: 'ItsukaComic-mac-arm64.zip.sha256',
        zipUrl: ZIP_URL,
        sha256Url: SHA_URL
      }
    })
  )
})

function advancingNow(): () => Date {
  let offset = 0
  return () => new Date(NOW.getTime() + (offset += 1000))
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function slowZipResponse(firstChunk: Buffer): Response {
  let sent = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(new Uint8Array(firstChunk))
      }
      return new Promise<void>(() => {})
    }
  })
  return new Response(body, {
    status: 200,
    headers: { 'content-length': String(firstChunk.byteLength + 1) }
  })
}

describe('UpdateService download teardown', () => {
  it('removes the part file only after the write stream closed', async () => {
    const impl: FetchLike = async url => {
      if (url === SHA_URL) {
        return new Response(`${sha256Of(ZIP_BYTES)}  ItsukaComic-mac-arm64.zip\n`, {
          status: 200
        })
      }
      return slowZipResponse(Buffer.from('partial download bytes'))
    }
    const service = new UpdateService({
      currentVersion: '0.3.0',
      statePath,
      downloadsDir: join(root, 'downloads'),
      repo: { owner: 'ItsukaKotori', name: 'ItsukaComic' },
      fetchImpl: impl,
      now: advancingNow(),
      packaged: true
    })

    let notifyStreamed: () => void = () => {}
    const streamed = new Promise<void>(resolve => {
      notifyStreamed = resolve
    })
    service.onChange(status => {
      if (status.download && status.download.received > 0) notifyStreamed()
    })

    const pending = service.download()
    await streamed
    service.cancel()
    await pending

    expect(mocks.events).toEqual(['close', 'rm'])
    expect(service.getStatus().phase).toBe('available')
  })
})
