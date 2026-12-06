import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'
import { UpdateStateStore, type CachedUpdate } from '../src/main/updateState'
import {
  UpdateService,
  type FetchLike,
  type UpdateServiceOptions
} from '../src/main/updateService'
import type { UpdateStatus } from '@shared/update'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const RECENT_CHECK = '2026-12-04T10:00:00.000Z'
const API_URL =
  'https://api.github.com/repos/ItsukaKotori/ItsukaComic/releases/latest'
const FALLBACK_URL = 'https://github.com/ItsukaKotori/ItsukaComic/releases'
const DMG_NAME = 'ItsukaComic-mac-arm64.dmg'
const SHA_NAME = `${DMG_NAME}.sha256`
const RELEASE_URL =
  'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.1'
const ZIP_URL = `https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.3.1/${DMG_NAME}`
const SHA_URL = `${ZIP_URL}.sha256`

const REFRESHED_TAG = 'v0.3.2'
const REFRESHED_RELEASE_URL =
  'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.2'
const REFRESHED_ZIP_URL = `https://github.com/ItsukaKotori/ItsukaComic/releases/download/${REFRESHED_TAG}/${DMG_NAME}`
const REFRESHED_SHA_URL = `${REFRESHED_ZIP_URL}.sha256`
const REFRESHED_PUBLIC_RELEASE = {
  version: '0.3.2',
  tag: REFRESHED_TAG,
  name: 'ItsukaComic 0.3.2',
  releaseUrl: REFRESHED_RELEASE_URL,
  publishedAt: '2026-12-01T08:00:00Z',
  assetName: DMG_NAME,
  checksumName: SHA_NAME,
  notes: ''
}

const ZIP_BYTES = Buffer.from(
  'PK fake ItsukaComic update package contents for download tests'
)
const REFRESHED_ZIP_BYTES = Buffer.from(
  'PK refreshed ItsukaComic update package contents for download tests'
)

const PUBLIC_RELEASE = {
  version: '0.3.1',
  tag: 'v0.3.1',
  name: 'ItsukaComic 0.3.1',
  releaseUrl: RELEASE_URL,
  publishedAt: '2026-11-30T08:00:00Z',
  assetName: DMG_NAME,
  checksumName: SHA_NAME,
  notes: ''
}

const CACHED_RELEASE: CachedUpdate = {
  ...PUBLIC_RELEASE,
  notes: '',
  zipUrl: ZIP_URL,
  sha256Url: SHA_URL
}

const ZIP_ASSET = { name: DMG_NAME, browser_download_url: ZIP_URL }
const SHA_ASSET = { name: SHA_NAME, browser_download_url: SHA_URL }

interface FetchCall {
  url: string
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
}

let root: string
let statePath: string

beforeEach(() => {
  root = makeTempRoot()
  statePath = join(root, 'update-state.json')
})

function releasePayload(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    tag_name: 'v0.3.1',
    name: 'ItsukaComic 0.3.1',
    html_url: RELEASE_URL,
    published_at: '2026-11-30T08:00:00Z',
    draft: false,
    prerelease: false,
    assets: [ZIP_ASSET, SHA_ASSET],
    ...overrides
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function fakeFetch(...queue: Array<Response | Error>): {
  impl: FetchLike
  calls: FetchCall[]
} {
  const calls: FetchCall[] = []
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init })
    const next = queue.shift()
    if (!next) throw new Error('unexpected fetch')
    if (next instanceof Error) throw next
    return next
  }
  return { impl, calls }
}

function writeState(
  options: {
    autoCheck?: boolean
    lastCheckAt?: string | null
    latest?: CachedUpdate | null
  } = {}
): void {
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      autoCheck: options.autoCheck ?? true,
      lastCheckAt: options.lastCheckAt ?? null,
      latest: options.latest ?? null
    })
  )
}

function readPersistedState(): ReturnType<UpdateStateStore['get']> {
  return new UpdateStateStore(statePath).get()
}

function makeService(
  fetchImpl: FetchLike,
  overrides: Partial<UpdateServiceOptions> = {}
): UpdateService {
  return new UpdateService({
    currentVersion: '0.3.0',
    statePath,
    downloadsDir: join(root, 'downloads'),
    repo: { owner: 'ItsukaKotori', name: 'ItsukaComic' },
    fetchImpl,
    now: () => NOW,
    packaged: true,
    ...overrides
  })
}

function refreshedPayload(): Record<string, unknown> {
  return releasePayload({
    tag_name: REFRESHED_TAG,
    name: REFRESHED_PUBLIC_RELEASE.name,
    html_url: REFRESHED_RELEASE_URL,
    published_at: REFRESHED_PUBLIC_RELEASE.publishedAt,
    assets: [
      { name: DMG_NAME, browser_download_url: REFRESHED_ZIP_URL },
      { name: SHA_NAME, browser_download_url: REFRESHED_SHA_URL }
    ]
  })
}

function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function checksumResponse(bytes: Buffer): Response {
  return new Response(`${sha256Of(bytes)}  ${DMG_NAME}\n`, { status: 200 })
}

function zipResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-length': String(bytes.byteLength) }
  })
}

function downloadPath(tag: string): string {
  return join(root, 'downloads', `ItsukaComic-${tag}-mac-arm64.dmg`)
}

function listing(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

interface SlowZip {
  response: Response
}

function slowZipResponse(firstChunk: Buffer): SlowZip {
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
  return {
    response: new Response(body, {
      status: 200,
      headers: { 'content-length': String(firstChunk.byteLength + 1) }
    })
  }
}

function advancingNow(): () => Date {
  let offset = 0
  return () => new Date(NOW.getTime() + (offset += 1000))
}

describe('UpdateService status', () => {
  it('starts idle with the injected current version', () => {
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)

    expect(service.getStatus()).toEqual({
      phase: 'idle',
      currentVersion: '0.3.0',
      autoCheck: true
    })
    expect(calls).toHaveLength(0)
  })

  it('hydrates a newer cached release without using the network', () => {
    writeState({
      autoCheck: false,
      lastCheckAt: '2026-12-04T11:00:00.000Z',
      latest: CACHED_RELEASE
    })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)

    expect(service.getStatus()).toEqual({
      phase: 'available',
      currentVersion: '0.3.0',
      autoCheck: false,
      latest: PUBLIC_RELEASE
    })
    expect(calls).toHaveLength(0)
  })

  it('ignores a cached release that is not newer', () => {
    writeState({
      lastCheckAt: '2026-12-04T11:00:00.000Z',
      latest: { ...CACHED_RELEASE, version: '0.3.0', tag: 'v0.3.0' }
    })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)

    expect(service.getStatus()).toEqual({
      phase: 'up-to-date',
      currentVersion: '0.3.0',
      autoCheck: true
    })
    expect(calls).toHaveLength(0)
  })

  it('hydrates up to date from a valid lastCheckAt without a cached release', () => {
    writeState({ lastCheckAt: RECENT_CHECK })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)

    expect(service.getStatus()).toEqual({
      phase: 'up-to-date',
      currentVersion: '0.3.0',
      autoCheck: true
    })
    expect(calls).toHaveLength(0)
  })

  it('stays idle when lastCheckAt is invalid and there is no cached release', () => {
    writeState({ lastCheckAt: 'not-a-date' })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)

    expect(service.getStatus().phase).toBe('idle')
    expect(calls).toHaveLength(0)
  })

  it('returns defensive copies without leaking asset URLs', async () => {
    const { impl } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)
    const received: UpdateStatus[] = []
    service.onChange(status => {
      received.push(status)
      if (status.latest) status.latest.version = 'mutated'
    })

    const status = await service.check()
    expect(status.latest).not.toHaveProperty('zipUrl')
    expect(status.latest).not.toHaveProperty('sha256Url')
    status.latest!.version = '9.9.9'
    status.currentVersion = '9.9.9'
    status.autoCheck = false

    expect(received).toHaveLength(2)
    expect(service.getStatus()).toEqual({
      phase: 'available',
      currentVersion: '0.3.0',
      autoCheck: true,
      latest: PUBLIC_RELEASE
    })
  })
})

describe('UpdateService.check', () => {
  it('stores a newer release and persists the successful check', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('available')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.error).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(API_URL)
    expect(calls[0].init?.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ItsukaComic/0.3.0'
    })
    expect(calls[0].init?.headers).not.toHaveProperty('Authorization')

    const persisted = readPersistedState()
    expect(persisted.lastCheckAt).toBe(NOW.toISOString())
    expect(persisted.latest).toEqual(CACHED_RELEASE)
  })

  it.each(['v0.3.0', 'v0.2.9'])(
    'reports %s as up to date and clears cached update state',
    async tag => {
      writeState({
        lastCheckAt: '2026-11-01T00:00:00.000Z',
        latest: CACHED_RELEASE
      })
      const { impl } = fakeFetch(
        jsonResponse(releasePayload({ tag_name: tag }))
      )
      const service = makeService(impl)

      const status = await service.check()

      expect(status.phase).toBe('up-to-date')
      expect(status.latest).toBeUndefined()
      expect(status.error).toBeUndefined()
      expect(readPersistedState().latest).toBeNull()
      expect(readPersistedState().lastCheckAt).toBe(NOW.toISOString())
    }
  )

  it('accepts a release without draft or prerelease flags', async () => {
    const payload = releasePayload()
    delete payload.draft
    delete payload.prerelease
    const { impl } = fakeFetch(jsonResponse(payload))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('available')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
  })

  it('falls back to the tag when the release name is empty', async () => {
    const { impl } = fakeFetch(
      jsonResponse(releasePayload({ name: '   ' }))
    )
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('available')
    expect(status.latest?.name).toBe('v0.3.1')
  })

  it('emits checking before fetching and clears a previous error', async () => {
    let call = 0
    let resolveThird!: (response: Response) => void
    const impl: FetchLike = () => {
      call++
      if (call === 1) return Promise.resolve(jsonResponse(releasePayload()))
      if (call === 2) return Promise.reject(new Error('offline'))
      return new Promise(resolve => {
        resolveThird = resolve
      })
    }
    const service = makeService(impl)

    await service.check()
    const failed = await service.check()
    expect(failed.phase).toBe('available')
    expect(failed.latest).toEqual(PUBLIC_RELEASE)
    expect(failed.error).toBe('无法连接 GitHub 检查更新')

    const checking: UpdateStatus[] = []
    service.onChange(status => {
      if (status.phase === 'checking') checking.push(status)
    })
    const pending = service.check()

    expect(checking).toHaveLength(1)
    expect(checking[0].error).toBeUndefined()
    expect(checking[0].latest).toEqual(PUBLIC_RELEASE)

    resolveThird(jsonResponse(releasePayload()))
    await pending
  })

  it('shares one in-flight request between concurrent checks', async () => {
    let resolveFetch!: (response: Response) => void
    let calls = 0
    const impl: FetchLike = () => {
      calls++
      return new Promise(resolve => {
        resolveFetch = resolve
      })
    }
    const service = makeService(impl)

    const first = service.check()
    const second = service.check({ auto: false })
    expect(calls).toBe(1)

    resolveFetch(jsonResponse(releasePayload()))
    const [a, b] = await Promise.all([first, second])

    expect(a).toEqual(b)
    expect(a.phase).toBe('available')
  })

  it('does not start a second request when a listener re-enters check()', async () => {
    let calls = 0
    let resolveFetch!: (response: Response) => void
    const impl: FetchLike = () => {
      calls += 1
      return new Promise(resolve => {
        resolveFetch = resolve
      })
    }
    const service = makeService(impl)

    const reentered: Array<Promise<UpdateStatus>> = []
    service.onChange(status => {
      if (status.phase === 'checking' || status.phase === 'available') {
        reentered.push(service.check())
      }
    })

    const first = service.check()
    expect(calls).toBe(1)
    expect(reentered).toHaveLength(1)
    expect(reentered[0]).toBe(first)

    resolveFetch(jsonResponse(releasePayload()))
    const status = await first
    await flush()

    expect(calls).toBe(1)
    expect(status.phase).toBe('available')
    expect(reentered).toHaveLength(2)
    expect(reentered[1]).toBe(first)
  })

  it('captures the release body as notes', async () => {
    const body = ['# ItsukaComic 0.3.2', '', '- 第一项', '- 第二项'].join('\n')
    const { impl } = fakeFetch(jsonResponse(releasePayload({ body })))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.latest?.notes).toBe(body)
  })

  it('caps very long release bodies', async () => {
    const body = 'x'.repeat(25000)
    const { impl } = fakeFetch(jsonResponse(releasePayload({ body })))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.latest?.notes).toHaveLength(20000)
  })

  it('treats a missing release body as empty notes', async () => {
    const { impl } = fakeFetch(jsonResponse(releasePayload({ body: null })))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.latest?.notes).toBe('')
  })
})

const INVALID_CASES: Array<[string, unknown, string]> = [
  [
    'a draft release',
    releasePayload({ draft: true }),
    '最新 Release 不是正式版本'
  ],
  [
    'a prerelease',
    releasePayload({ prerelease: true }),
    '最新 Release 不是正式版本'
  ],
  [
    'a non-semver tag',
    releasePayload({ tag_name: 'nightly' }),
    'Release 版本号无法解析'
  ],
  [
    'a missing zip asset',
    releasePayload({ assets: [SHA_ASSET] }),
    '最新 Release 缺少更新文件'
  ],
  [
    'a missing checksum asset',
    releasePayload({ assets: [ZIP_ASSET] }),
    '最新 Release 缺少更新文件'
  ],
  [
    'a non-https asset url',
    releasePayload({
      assets: [ZIP_ASSET, { ...SHA_ASSET, browser_download_url: 'http://x' }]
    }),
    '最新 Release 缺少更新文件'
  ],
  [
    'a non-https release url',
    releasePayload({ html_url: 'http://example.test/release' }),
    'GitHub 返回的数据不完整'
  ],
  [
    'an empty publish date',
    releasePayload({ published_at: '' }),
    'GitHub 返回的数据不完整'
  ],
  ['a non-object payload', ['nope'], 'GitHub 返回的数据无法解析']
]

describe('UpdateService check failures', () => {
  it.each(INVALID_CASES)(
    'reports an error for %s without caching a release',
    async (_label, payload, message) => {
      const { impl } = fakeFetch(jsonResponse(payload))
      const service = makeService(impl)

      const status = await service.check()

      expect(status.phase).toBe('error')
      expect(status.latest).toBeUndefined()
      expect(status.error).toBe(message)
      expect(readPersistedState().lastCheckAt).toBeNull()
      expect(readPersistedState().latest).toBeNull()
    }
  )

  it('reports a non-ok HTTP status', async () => {
    const { impl } = fakeFetch(jsonResponse({ message: 'rate limited' }, 403))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('error')
    expect(status.error).toBe('GitHub 返回 HTTP 403')
    expect(readPersistedState().lastCheckAt).toBeNull()
  })

  it('reports malformed JSON without crashing', async () => {
    const { impl } = fakeFetch(new Response('{not-json', { status: 200 }))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('error')
    expect(status.error).toBe('GitHub 返回的数据无法解析')
    expect(readPersistedState().lastCheckAt).toBeNull()
  })

  it('reports a network rejection without crashing', async () => {
    const { impl } = fakeFetch(new Error('offline'))
    const service = makeService(impl)

    const status = await service.check()

    expect(status.phase).toBe('error')
    expect(status.error).toBe('无法连接 GitHub 检查更新')
    expect(readPersistedState().lastCheckAt).toBeNull()
  })

  it('preserves a cached release on failure and does not advance lastCheckAt', async () => {
    const stale = '2026-12-03T00:00:00.000Z'
    writeState({ lastCheckAt: stale, latest: CACHED_RELEASE })
    const { impl } = fakeFetch(new Error('offline'))
    const service = makeService(impl)

    const status = await service.check({ auto: true })

    expect(status.phase).toBe('available')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.error).toBe('无法连接 GitHub 检查更新')
    expect(readPersistedState().lastCheckAt).toBe(stale)
    expect(readPersistedState().latest).toEqual(CACHED_RELEASE)
  })

  it('advances lastCheckAt only after a valid successful response', async () => {
    const stale = '2026-12-03T00:00:00.000Z'
    writeState({ lastCheckAt: stale })
    const { impl } = fakeFetch(
      new Error('offline'),
      jsonResponse(releasePayload())
    )
    const service = makeService(impl)

    await service.check()
    expect(readPersistedState().lastCheckAt).toBe(stale)

    await service.check()
    expect(readPersistedState().lastCheckAt).toBe(NOW.toISOString())
  })
})

describe('UpdateService automatic checks', () => {
  const recent = RECENT_CHECK

  it('skips the network within 24 hours when a release is cached', async () => {
    writeState({ lastCheckAt: recent, latest: CACHED_RELEASE })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)
    const events: UpdateStatus[] = []
    service.onChange(status => events.push(status))

    const status = await service.check({ auto: true })

    expect(status.phase).toBe('available')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(calls).toHaveLength(0)
    expect(events).toHaveLength(0)
  })

  it('reports up to date from cache within 24 hours without emitting', async () => {
    writeState({ lastCheckAt: recent })
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)
    const events: UpdateStatus[] = []
    service.onChange(status => events.push(status))

    const status = await service.check({ auto: true })

    expect(status.phase).toBe('up-to-date')
    expect(status.latest).toBeUndefined()
    expect(calls).toHaveLength(0)
    expect(events).toHaveLength(0)
    expect(service.getStatus().phase).toBe('up-to-date')
  })

  it('preserves a recent failure when skipping within 24 hours', async () => {
    const { impl, calls } = fakeFetch(
      jsonResponse(releasePayload({ tag_name: 'v0.3.0' })),
      new Error('offline')
    )
    const service = makeService(impl)

    const clean = await service.check()
    expect(clean.phase).toBe('up-to-date')
    expect(clean.error).toBeUndefined()

    const failed = await service.check()
    expect(failed.phase).toBe('error')
    expect(failed.error).toBe('无法连接 GitHub 检查更新')
    expect(readPersistedState().lastCheckAt).toBe(NOW.toISOString())

    const events: UpdateStatus[] = []
    service.onChange(status => events.push(status))
    const skipped = await service.check({ auto: true })

    expect(calls).toHaveLength(2)
    expect(skipped.phase).toBe('error')
    expect(skipped.error).toBe('无法连接 GitHub 检查更新')
    expect(skipped).toEqual(service.getStatus())
    expect(events).toHaveLength(0)
  })

  it('treats an invalid lastCheckAt as stale', async () => {
    writeState({ lastCheckAt: 'not-a-date' })
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)

    const status = await service.check({ auto: true })

    expect(calls).toHaveLength(1)
    expect(status.phase).toBe('available')
  })

  it('treats a check exactly 24 hours old as stale', async () => {
    writeState({
      lastCheckAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString()
    })
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)

    await service.check({ auto: true })

    expect(calls).toHaveLength(1)
  })

  it('does not run automatic checks in development builds', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl, { packaged: false })

    const skipped = await service.check({ auto: true })

    expect(skipped.phase).toBe('idle')
    expect(calls).toHaveLength(0)

    const manual = await service.check()
    expect(calls).toHaveLength(1)
    expect(manual.phase).toBe('available')
  })

  it('does not run automatic checks when autoCheck is off', async () => {
    writeState({ autoCheck: false })
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)

    const skipped = await service.check({ auto: true })

    expect(skipped.autoCheck).toBe(false)
    expect(skipped.phase).toBe('idle')
    expect(calls).toHaveLength(0)

    const manual = await service.check()
    expect(calls).toHaveLength(1)
    expect(manual.phase).toBe('available')
  })

  it('always fetches for manual checks, even when a recent check is cached', async () => {
    writeState({ lastCheckAt: recent })
    const { impl, calls } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl)

    const status = await service.check()

    expect(calls).toHaveLength(1)
    expect(status.phase).toBe('available')
  })
})

describe('UpdateService settings and lifecycle', () => {
  it('persists autoCheck, emits, and resolves with the new status', async () => {
    const { impl } = fakeFetch()
    const service = makeService(impl)
    const events: UpdateStatus[] = []
    service.onChange(status => events.push(status))

    const status = await service.setAutoCheck(false)

    expect(status).toEqual({
      phase: 'idle',
      currentVersion: '0.3.0',
      autoCheck: false
    })
    expect(events).toHaveLength(1)
    expect(events[0].autoCheck).toBe(false)
    expect(readPersistedState().autoCheck).toBe(false)
    expect(makeService(impl).getStatus().autoCheck).toBe(false)
  })

  it('opens the release page, falling back to the repository releases page', async () => {
    const opened: string[] = []
    const { impl } = fakeFetch(jsonResponse(releasePayload()))
    const service = makeService(impl, {
      openExternal: async url => {
        opened.push(url)
      }
    })

    await service.openRelease()
    expect(opened).toEqual([FALLBACK_URL])

    await service.check()
    await service.openRelease()
    expect(opened).toEqual([FALLBACK_URL, RELEASE_URL])
  })

  it('does nothing when no external opener is injected', async () => {
    const service = makeService(fakeFetch().impl)

    await expect(service.openRelease()).resolves.toBeUndefined()
  })

  it('isolates listener errors, supports unsubscribe, and survives dispose', async () => {
    const service = makeService(fakeFetch().impl)
    const received: string[] = []
    service.onChange(() => {
      throw new Error('listener failed')
    })
    const unsubscribe = service.onChange(status => received.push(status.phase))

    await service.setAutoCheck(false)
    expect(received).toEqual(['idle'])

    unsubscribe()
    await service.setAutoCheck(true)
    expect(received).toEqual(['idle'])

    service.dispose()
    await service.setAutoCheck(false)
    expect(received).toEqual(['idle'])
    expect(service.getStatus()).toEqual({
      phase: 'idle',
      currentVersion: '0.3.0',
      autoCheck: false
    })
  })
})

describe('UpdateService.download', () => {
  it('downloads, verifies, reveals, and reports the downloaded file', async () => {
    writeState({ latest: CACHED_RELEASE })
    const revealed: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })

    const status = await service.download()

    const target = downloadPath('v0.3.1')
    expect(status.phase).toBe('downloaded')
    expect(status.downloaded).toEqual({ tag: 'v0.3.1', path: target })
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(status.error).toBeUndefined()
    expect(existsSync(target)).toBe(true)
    expect(statSync(target).size).toBe(ZIP_BYTES.byteLength)
    expect(readFileSync(target).equals(ZIP_BYTES)).toBe(true)
    expect(sha256Of(readFileSync(target))).toBe(sha256Of(ZIP_BYTES))
    expect(existsSync(`${target}.part`)).toBe(false)
    expect(revealed).toEqual([target])
    expect(calls.map(call => call.url)).toEqual([SHA_URL, ZIP_URL])
    expect(calls[1].init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('emits progress with received bytes and content-length', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl)
    const progress: Array<{
      fileName: string
      received: number
      total: number | null
    }> = []
    service.onChange(status => {
      if (status.download) progress.push({ ...status.download })
    })

    await service.download()

    expect(progress.length).toBeGreaterThanOrEqual(2)
    expect(progress[0]).toEqual({
      fileName: 'ItsukaComic-v0.3.1-mac-arm64.dmg',
      received: 0,
      total: null
    })
    expect(progress[progress.length - 1]).toEqual({
      fileName: 'ItsukaComic-v0.3.1-mac-arm64.dmg',
      received: ZIP_BYTES.byteLength,
      total: ZIP_BYTES.byteLength
    })
    for (let index = 1; index < progress.length; index++) {
      expect(progress[index].received).toBeGreaterThanOrEqual(
        progress[index - 1].received
      )
    }
  })

  it('leaves total null when content-length is unavailable', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response(new Uint8Array(ZIP_BYTES), { status: 200 })
    )
    const service = makeService(impl)
    const progress: Array<{ received: number; total: number | null }> = []
    service.onChange(status => {
      if (status.download) {
        progress.push({
          received: status.download.received,
          total: status.download.total
        })
      }
    })

    await service.download()

    expect(progress[progress.length - 1]).toEqual({
      received: ZIP_BYTES.byteLength,
      total: null
    })
  })

  it('returns an existing download for the same tag without fetching again', async () => {
    writeState({ latest: CACHED_RELEASE })
    const revealed: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })

    const first = await service.download()
    const second = await service.download()

    expect(second).toEqual(first)
    expect(second.phase).toBe('downloaded')
    expect(calls).toHaveLength(2)
    expect(revealed).toEqual([downloadPath('v0.3.1')])
    expect(listing(join(root, 'downloads'))).toEqual([
      'ItsukaComic-v0.3.1-mac-arm64.dmg'
    ])
  })

  it('reports no downloadable update when latest is missing', async () => {
    const { impl, calls } = fakeFetch()
    const service = makeService(impl)
    const events: UpdateStatus[] = []
    service.onChange(status => events.push(status))

    const status = await service.download()

    expect(status.phase).toBe('error')
    expect(status.error).toBe('当前没有可下载的更新')
    expect(status.latest).toBeUndefined()
    expect(status.download).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(calls).toHaveLength(0)
    expect(events).toHaveLength(1)
  })

  it('rejects a checksum mismatch and keeps the available release', async () => {
    writeState({ latest: CACHED_RELEASE })
    const tampered = Buffer.from('tampered update package')
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(tampered)
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件校验失败')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(calls).toHaveLength(2)
    expect(listing(join(root, 'downloads'))).toEqual([])
    expect(existsSync(downloadPath('v0.3.1'))).toBe(false)
  })

  it('reports invalid checksum information for an unparseable body without downloading the zip', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl, calls } = fakeFetch(
      new Response('no hash in this file', { status: 200 })
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件校验信息无效')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(calls.map(call => call.url)).toEqual([SHA_URL])
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('refreshes a missing checksum asset and downloads the refreshed release', async () => {
    writeState({ latest: CACHED_RELEASE })
    const revealed: string[] = []
    const { impl, calls } = fakeFetch(
      new Response('missing', { status: 404 }),
      jsonResponse(refreshedPayload()),
      checksumResponse(REFRESHED_ZIP_BYTES),
      zipResponse(REFRESHED_ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })

    const status = await service.download()

    const target = downloadPath(REFRESHED_TAG)
    expect(calls.map(call => call.url)).toEqual([
      SHA_URL,
      API_URL,
      REFRESHED_SHA_URL,
      REFRESHED_ZIP_URL
    ])
    expect(status.phase).toBe('downloaded')
    expect(status.latest).toEqual(REFRESHED_PUBLIC_RELEASE)
    expect(status.downloaded).toEqual({ tag: REFRESHED_TAG, path: target })
    expect(status.download).toBeUndefined()
    expect(status.error).toBeUndefined()
    expect(readFileSync(target).equals(REFRESHED_ZIP_BYTES)).toBe(true)
    expect(revealed).toEqual([target])
    expect(readPersistedState().latest?.tag).toBe(REFRESHED_TAG)
    expect(readPersistedState().lastCheckAt).toBe(NOW.toISOString())
  })

  it('re-fetches the checksum after a 404 even when the refreshed URL is unchanged', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl, calls } = fakeFetch(
      new Response('missing', { status: 404 }),
      jsonResponse(releasePayload({ name: 'rebuilt release' })),
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(calls.map(call => call.url)).toEqual([
      SHA_URL,
      API_URL,
      SHA_URL,
      ZIP_URL
    ])
    expect(status.phase).toBe('downloaded')
  })

  it('reports a stale update when the zip retry after a checksum refresh is missing', async () => {
    writeState({ latest: CACHED_RELEASE })
    const opened: string[] = []
    const { impl, calls } = fakeFetch(
      new Response('missing', { status: 404 }),
      jsonResponse(refreshedPayload()),
      checksumResponse(REFRESHED_ZIP_BYTES),
      new Response('gone', { status: 404 })
    )
    const service = makeService(impl, {
      openExternal: async url => {
        opened.push(url)
      }
    })

    const status = await service.download()

    expect(calls.map(call => call.url)).toEqual([
      SHA_URL,
      API_URL,
      REFRESHED_SHA_URL,
      REFRESHED_ZIP_URL
    ])
    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件已失效，请重新检查更新')
    expect(status.latest).toEqual(REFRESHED_PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(opened).toEqual([REFRESHED_RELEASE_URL])
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it.each(['v0.3.0', 'v0.2.9'])(
    'reports up to date when a missing checksum refreshes to %s',
    async tag => {
      writeState({
        lastCheckAt: '2026-11-01T00:00:00.000Z',
        latest: CACHED_RELEASE
      })
      const { impl, calls } = fakeFetch(
        new Response('missing', { status: 404 }),
        jsonResponse(releasePayload({ tag_name: tag }))
      )
      const service = makeService(impl)

      const status = await service.download()

      expect(calls.map(call => call.url)).toEqual([SHA_URL, API_URL])
      expect(status.phase).toBe('up-to-date')
      expect(status.error).toBeUndefined()
      expect(status.latest).toBeUndefined()
      expect(status.downloaded).toBeUndefined()
      expect(status.download).toBeUndefined()
      expect(readPersistedState().latest).toBeNull()
      expect(readPersistedState().lastCheckAt).toBe(NOW.toISOString())
      expect(listing(join(root, 'downloads'))).toEqual([])
    }
  )

  it('reports up to date when a missing zip refreshes to a non-newer release', async () => {
    writeState({ latest: CACHED_RELEASE })
    const opened: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response('gone', { status: 404 }),
      jsonResponse(releasePayload({ tag_name: 'v0.3.0' }))
    )
    const service = makeService(impl, {
      openExternal: async url => {
        opened.push(url)
      }
    })

    const status = await service.download()

    expect(calls.map(call => call.url)).toEqual([SHA_URL, ZIP_URL, API_URL])
    expect(status.phase).toBe('up-to-date')
    expect(status.error).toBeUndefined()
    expect(status.latest).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(status.download).toBeUndefined()
    expect(opened).toEqual([])
    expect(readPersistedState().latest).toBeNull()
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('re-queries the latest release once and retries with refreshed URLs', async () => {
    writeState({ latest: CACHED_RELEASE })
    const revealed: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response('gone', { status: 404 }),
      jsonResponse(refreshedPayload()),
      checksumResponse(REFRESHED_ZIP_BYTES),
      zipResponse(REFRESHED_ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })

    const status = await service.download()

    const target = downloadPath(REFRESHED_TAG)
    expect(calls.map(call => call.url)).toEqual([
      SHA_URL,
      ZIP_URL,
      API_URL,
      REFRESHED_SHA_URL,
      REFRESHED_ZIP_URL
    ])
    expect(status.phase).toBe('downloaded')
    expect(status.latest).toEqual(REFRESHED_PUBLIC_RELEASE)
    expect(status.downloaded).toEqual({ tag: REFRESHED_TAG, path: target })
    expect(status.error).toBeUndefined()
    expect(readFileSync(target).equals(REFRESHED_ZIP_BYTES)).toBe(true)
    expect(revealed).toEqual([target])
  })

  it('reports a stale update when the refreshed lookup fails', async () => {
    writeState({ latest: CACHED_RELEASE })
    const opened: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response('gone', { status: 404 }),
      new Error('offline')
    )
    const service = makeService(impl, {
      openExternal: async url => {
        opened.push(url)
      }
    })

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件已失效，请重新检查更新')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(calls).toHaveLength(3)
    expect(opened).toEqual([RELEASE_URL])
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('reports a stale update when the refreshed retry still returns 404', async () => {
    writeState({ latest: CACHED_RELEASE })
    const opened: string[] = []
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response('gone', { status: 404 }),
      jsonResponse(releasePayload()),
      new Response('gone', { status: 404 })
    )
    const service = makeService(impl, {
      openExternal: async url => {
        opened.push(url)
      }
    })

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件已失效，请重新检查更新')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(calls.map(call => call.url)).toEqual([
      SHA_URL,
      ZIP_URL,
      API_URL,
      ZIP_URL
    ])
    expect(opened).toEqual([RELEASE_URL])
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('reports a GitHub HTTP error for a non-404 zip response', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl, calls } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response('server error', { status: 500 })
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('GitHub 返回 HTTP 500')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(calls).toHaveLength(2)
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('reports a download failure when the zip request rejects', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Error('offline')
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件下载失败')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('reports a download failure when the zip response has no body', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      new Response(null, { status: 200 })
    )
    const service = makeService(impl)

    const status = await service.download()

    expect(status.phase).toBe('available')
    expect(status.error).toBe('更新文件下载失败')
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(status.download).toBeUndefined()
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('cancels a slow stream, removes the part file, and keeps the release', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { response } = slowZipResponse(
      Buffer.from('partial download bytes')
    )
    const { impl } = fakeFetch(checksumResponse(ZIP_BYTES), response)
    const service = makeService(impl, { now: advancingNow() })
    const events: UpdateStatus[] = []
    let notifyStreamed: () => void = () => {}
    const streamed = new Promise<void>(resolve => {
      notifyStreamed = resolve
    })
    service.onChange(status => {
      events.push(status)
      if (status.download && status.download.received > 0) notifyStreamed()
    })

    const pending = service.download()
    await streamed
    service.cancel()
    const status = await pending

    expect(status.phase).toBe('available')
    expect(status.error).toBeUndefined()
    expect(status.download).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(status.latest).toEqual(PUBLIC_RELEASE)
    expect(events[events.length - 1].phase).toBe('available')
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('does not run a GitHub check while a download is in flight', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { response } = slowZipResponse(Buffer.from('partial download bytes'))
    const { impl, calls } = fakeFetch(checksumResponse(ZIP_BYTES), response)
    const service = makeService(impl, { now: advancingNow() })
    let notifyStreamed: () => void = () => {}
    const streamed = new Promise<void>(resolve => {
      notifyStreamed = resolve
    })
    service.onChange(status => {
      if (status.download && status.download.received > 0) notifyStreamed()
    })

    const pending = service.download()
    await streamed
    const during = service.getStatus()
    const checked = await service.check()

    expect(calls.map(call => call.url)).toEqual([SHA_URL, ZIP_URL])
    expect(checked.phase).toBe('downloading')
    expect(checked.download).toEqual(during.download)
    expect(service.getStatus().phase).toBe('downloading')
    expect(service.getStatus().download).toEqual(during.download)

    service.cancel()
    const status = await pending

    expect(status.phase).toBe('available')
    expect(status.download).toBeUndefined()
  })

  it('waits for an in-flight check and downloads the release it finds', async () => {
    writeState({ latest: CACHED_RELEASE })
    const calls: FetchCall[] = []
    let resolveRelease!: (response: Response) => void
    let notifyCheck!: () => void
    const checkStarted = new Promise<void>(resolve => {
      notifyCheck = resolve
    })
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      if (calls.length === 1) {
        notifyCheck()
        return new Promise<Response>(resolve => {
          resolveRelease = resolve
        })
      }
      if (calls.length === 2) {
        return Promise.resolve(checksumResponse(REFRESHED_ZIP_BYTES))
      }
      return Promise.resolve(zipResponse(REFRESHED_ZIP_BYTES))
    }
    const service = makeService(impl)

    const checking = service.check()
    await checkStarted
    const downloading = service.download()
    resolveRelease(jsonResponse(refreshedPayload()))

    const status = await downloading
    const checked = await checking

    expect(calls.map(call => call.url)).toEqual([
      API_URL,
      REFRESHED_SHA_URL,
      REFRESHED_ZIP_URL
    ])
    expect(checked.phase).toBe('available')
    expect(status.phase).toBe('downloaded')
    expect(status.latest).toEqual(REFRESHED_PUBLIC_RELEASE)
    expect(status.downloaded).toEqual({
      tag: REFRESHED_TAG,
      path: downloadPath(REFRESHED_TAG)
    })
    expect(status.download).toBeUndefined()
  })

  it('reports no downloadable update when an awaited check is up to date', async () => {
    writeState({ latest: CACHED_RELEASE })
    const calls: FetchCall[] = []
    let resolveRelease!: (response: Response) => void
    let notifyCheck!: () => void
    const checkStarted = new Promise<void>(resolve => {
      notifyCheck = resolve
    })
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      if (calls.length === 1) {
        notifyCheck()
        return new Promise<Response>(resolve => {
          resolveRelease = resolve
        })
      }
      throw new Error('unexpected fetch')
    }
    const service = makeService(impl)

    const checking = service.check()
    await checkStarted
    const downloading = service.download()
    resolveRelease(jsonResponse(releasePayload({ tag_name: 'v0.3.0' })))

    const status = await downloading
    await checking

    expect(calls.map(call => call.url)).toEqual([API_URL])
    expect(status.phase).toBe('error')
    expect(status.error).toBe('当前没有可下载的更新')
    expect(status.latest).toBeUndefined()
    expect(status.downloaded).toBeUndefined()
    expect(status.download).toBeUndefined()
  })

  it('does not adopt a refreshed release after the download is cancelled', async () => {
    writeState({ latest: CACHED_RELEASE })
    const calls: FetchCall[] = []
    let resolveRelease!: (response: Response) => void
    let notifyApi!: () => void
    const apiStarted = new Promise<void>(resolve => {
      notifyApi = resolve
    })
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init })
      if (calls.length === 1) {
        return Promise.resolve(new Response('missing', { status: 404 }))
      }
      if (calls.length === 2) {
        notifyApi()
        return new Promise<Response>(resolve => {
          resolveRelease = resolve
        })
      }
      throw new Error('unexpected fetch')
    }
    const service = makeService(impl)

    const pending = service.download()
    await apiStarted
    service.cancel()
    resolveRelease(jsonResponse(refreshedPayload()))
    const status = await pending
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(calls.map(call => call.url)).toEqual([SHA_URL, API_URL])
    expect(status.phase).toBe('available')
    expect(status.error).toBeUndefined()
    expect(status.download).toBeUndefined()
    expect(service.getStatus().latest).toEqual(PUBLIC_RELEASE)
    expect(readPersistedState().latest?.tag).toBe('v0.3.1')
  })

  it('aborts an in-flight download when disposed', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { response } = slowZipResponse(Buffer.from('partial bytes'))
    const { impl } = fakeFetch(checksumResponse(ZIP_BYTES), response)
    const service = makeService(impl, { now: advancingNow() })
    let notifyStreamed: () => void = () => {}
    const streamed = new Promise<void>(resolve => {
      notifyStreamed = resolve
    })
    service.onChange(status => {
      if (status.download && status.download.received > 0) notifyStreamed()
    })

    const pending = service.download()
    await streamed
    service.dispose()
    const status = await pending

    expect(status.phase).toBe('available')
    expect(status.error).toBeUndefined()
    expect(status.download).toBeUndefined()
    expect(listing(join(root, 'downloads'))).toEqual([])
  })

  it('shares one in-flight download between concurrent calls', async () => {
    writeState({ latest: CACHED_RELEASE })
    const { response } = slowZipResponse(Buffer.from('partial bytes'))
    const calls: FetchCall[] = []
    let notifyZip: () => void = () => {}
    const zipStarted = new Promise<void>(resolve => {
      notifyZip = resolve
    })
    const impl: FetchLike = async (url, init) => {
      calls.push({ url, init })
      if (calls.length === 1) return checksumResponse(ZIP_BYTES)
      notifyZip()
      return response
    }
    const service = makeService(impl)

    const first = service.download()
    const second = service.download()
    expect(second).toBe(first)

    await zipStarted
    service.cancel()
    const [a, b] = await Promise.all([first, second])

    expect(a).toEqual(b)
    expect(a.phase).toBe('available')
    expect(calls.map(call => call.url)).toEqual([SHA_URL, ZIP_URL])
  })

  it('adds -2 and -3 suffixes when target names already exist', async () => {
    writeState({ latest: CACHED_RELEASE })
    const downloads = join(root, 'downloads')
    mkdirSync(downloads, { recursive: true })
    const base = downloadPath('v0.3.1')
    const second = join(downloads, 'ItsukaComic-v0.3.1-mac-arm64-2.dmg')
    writeFileSync(base, 'existing download')
    writeFileSync(second, 'existing second download')
    const revealed: string[] = []
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })

    const status = await service.download()

    const third = join(downloads, 'ItsukaComic-v0.3.1-mac-arm64-3.dmg')
    expect(status.downloaded).toEqual({ tag: 'v0.3.1', path: third })
    expect(revealed).toEqual([third])
    expect(readFileSync(base, 'utf8')).toBe('existing download')
    expect(readFileSync(second, 'utf8')).toBe('existing second download')
    expect(readFileSync(third).equals(ZIP_BYTES)).toBe(true)
    expect(listing(downloads)).toEqual([
      'ItsukaComic-v0.3.1-mac-arm64-2.dmg',
      'ItsukaComic-v0.3.1-mac-arm64-3.dmg',
      'ItsukaComic-v0.3.1-mac-arm64.dmg'
    ])
  })

  it('reveals the downloaded file and swallows reveal callback errors', async () => {
    const revealed: string[] = []
    const idle = makeService(fakeFetch().impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })
    idle.showDownload()
    expect(revealed).toEqual([])

    writeState({ latest: CACHED_RELEASE })
    const { impl } = fakeFetch(
      checksumResponse(ZIP_BYTES),
      zipResponse(ZIP_BYTES)
    )
    const service = makeService(impl, {
      showItemInFolder: path => {
        revealed.push(path)
      }
    })
    await service.download()
    revealed.length = 0

    service.showDownload()
    expect(revealed).toEqual([downloadPath('v0.3.1')])

    const failing = makeService(
      fakeFetch(checksumResponse(ZIP_BYTES), zipResponse(ZIP_BYTES)).impl,
      {
        showItemInFolder: () => {
          throw new Error('Finder failed')
        }
      }
    )
    const status = await failing.download()
    expect(status.phase).toBe('downloaded')
    expect(() => failing.showDownload()).not.toThrow()
  })

  it('removes stale part files on startup without touching final downloads', () => {
    const downloads = join(root, 'downloads')
    mkdirSync(downloads, { recursive: true })
    const stalePart = join(downloads, 'ItsukaComic-v0.3.0-mac-arm64.dmg.part')
    // 0.5.0 及更早版本中断的下载留下的是 .zip.part,也要清掉
    const legacyPart = join(downloads, 'ItsukaComic-v0.3.0-mac-arm64.zip.part')
    const otherPart = join(downloads, 'notes.dmg.part')
    const finalFile = join(downloads, 'ItsukaComic-v0.3.1-mac-arm64.dmg')
    const legacyFinalFile = join(downloads, 'ItsukaComic-v0.3.1-mac-arm64.zip')
    writeFileSync(stalePart, 'stale')
    writeFileSync(legacyPart, 'legacy stale')
    writeFileSync(otherPart, 'other')
    writeFileSync(finalFile, 'final')
    writeFileSync(legacyFinalFile, 'legacy final')
    const { impl, calls } = fakeFetch()

    const service = makeService(impl)

    expect(existsSync(stalePart)).toBe(false)
    expect(existsSync(legacyPart)).toBe(false)
    expect(existsSync(otherPart)).toBe(true)
    expect(existsSync(finalFile)).toBe(true)
    expect(existsSync(legacyFinalFile)).toBe(true)
    expect(service.getStatus().phase).toBe('idle')
    expect(calls).toHaveLength(0)
  })
})

function trackedResponse(status: number): {
  response: Response
  cancel: ReturnType<typeof vi.fn>
} {
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start() {},
    cancel
  })
  return { response: new Response(body, { status }), cancel }
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('UpdateService response cleanup', () => {
  it('cancels the body of a failed release lookup', async () => {
    const { response, cancel } = trackedResponse(503)
    const { impl } = fakeFetch(response)
    const service = makeService(impl)

    const status = await service.check()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 503')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('cancels the body of a missing checksum and of a missing zip', async () => {
    writeState({ latest: CACHED_RELEASE })
    const checksum = trackedResponse(404)
    const refreshed = jsonResponse(refreshedPayload())
    const zip = trackedResponse(404)
    // 顺序:旧校验 404 → 重新取 release → 新校验成功 → zip 404
    const { impl } = fakeFetch(
      checksum.response,
      refreshed,
      checksumResponse(ZIP_BYTES),
      zip.response
    )
    const service = makeService(impl)

    const status = await service.download()
    await flush()

    expect(status.error).toBe('更新文件已失效，请重新检查更新')
    expect(checksum.cancel).toHaveBeenCalledTimes(1)
    expect(zip.cancel).toHaveBeenCalledTimes(1)
  })

  it('cancels the body of a failed zip response', async () => {
    writeState({ latest: CACHED_RELEASE })
    const zip = trackedResponse(500)
    const { impl } = fakeFetch(checksumResponse(ZIP_BYTES), zip.response)
    const service = makeService(impl)

    const status = await service.download()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 500')
    expect(zip.cancel).toHaveBeenCalledTimes(1)
  })

  it('does not throw when a failed response has no body', async () => {
    const { impl } = fakeFetch(new Response(null, { status: 500 }))
    const service = makeService(impl)

    const status = await service.check()
    await flush()

    expect(status.error).toBe('GitHub 返回 HTTP 500')
  })
})
