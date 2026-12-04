import { beforeEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'fs'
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
const ZIP_NAME = 'ItsukaComic-mac-arm64.zip'
const SHA_NAME = `${ZIP_NAME}.sha256`
const RELEASE_URL =
  'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.3.1'
const ZIP_URL = `https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.3.1/${ZIP_NAME}`
const SHA_URL = `${ZIP_URL}.sha256`

const PUBLIC_RELEASE = {
  version: '0.3.1',
  tag: 'v0.3.1',
  name: 'ItsukaComic 0.3.1',
  releaseUrl: RELEASE_URL,
  publishedAt: '2026-11-30T08:00:00Z',
  assetName: ZIP_NAME,
  checksumName: SHA_NAME
}

const CACHED_RELEASE: CachedUpdate = {
  ...PUBLIC_RELEASE,
  zipUrl: ZIP_URL,
  sha256Url: SHA_URL
}

const ZIP_ASSET = { name: ZIP_NAME, browser_download_url: ZIP_URL }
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
