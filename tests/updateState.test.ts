import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'
import { UpdateStateStore, type CachedUpdate } from '../src/main/updateState'

let root: string
let file: string

const release: CachedUpdate = {
  version: '0.4.0',
  tag: 'v0.4.0',
  name: 'ItsukaComic 0.4.0',
  releaseUrl: 'https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.4.0',
  publishedAt: '2026-12-01T00:00:00.000Z',
  assetName: 'ItsukaComic-0.4.0-arm64.dmg',
  checksumName: 'ItsukaComic-0.4.0-arm64.dmg.sha256',
  notes: '',
  zipUrl:
    'https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.4.0/update.zip',
  sha256Url:
    'https://github.com/ItsukaKotori/ItsukaComic/releases/download/v0.4.0/update.zip.sha256'
}

const defaults = {
  version: 1,
  autoCheck: true,
  lastCheckAt: null,
  latest: null
}

const checkedAt = '2026-12-02T08:30:00.000Z'

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'update-state.json')
})

function store(): UpdateStateStore {
  return new UpdateStateStore(file)
}

function readState(): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function corruptBackups(): string[] {
  return readdirSync(root).filter(name => name.includes('.corrupt-'))
}

describe('UpdateStateStore', () => {
  it('returns defaults when the state file is missing', () => {
    expect(store().get()).toEqual(defaults)
  })

  it('persists autoCheck and reloads it', () => {
    const s = store()
    s.setAutoCheck(false)
    expect(readState()).toEqual({ ...defaults, autoCheck: false })

    expect(store().get()).toEqual({ ...defaults, autoCheck: false })
  })

  it('records a check result and persists it', () => {
    const s = store()
    s.recordCheck(release, checkedAt)

    const expected = {
      version: 1,
      autoCheck: true,
      lastCheckAt: checkedAt,
      latest: release
    }
    expect(s.get()).toEqual(expected)
    expect(readState()).toEqual(expected)
    expect(store().get()).toEqual(expected)
  })

  it('clears latest on a null check but keeps autoCheck', () => {
    const s = store()
    s.setAutoCheck(false)
    s.recordCheck(release, checkedAt)
    s.recordCheck(null, '2026-12-03T09:00:00.000Z')

    const expected = {
      version: 1,
      autoCheck: false,
      lastCheckAt: '2026-12-03T09:00:00.000Z',
      latest: null
    }
    expect(s.get()).toEqual(expected)
    expect(store().get()).toEqual(expected)
  })

  it('backs up corrupt JSON and starts from defaults', () => {
    writeFileSync(file, '{not-json')
    const s = store()

    expect(s.get()).toEqual(defaults)
    expect(existsSync(file)).toBe(false)
    expect(corruptBackups()).toHaveLength(1)
    expect(corruptBackups()[0]).toMatch(/^update-state\.json\.corrupt-\d+$/)
    expect(readFileSync(join(root, corruptBackups()[0]), 'utf8')).toBe(
      '{not-json'
    )
  })

  it('backs up an unknown file version and starts from defaults', () => {
    writeFileSync(
      file,
      JSON.stringify({ version: 2, autoCheck: false, lastCheckAt: null, latest: null })
    )
    const s = store()

    expect(s.get()).toEqual(defaults)
    expect(corruptBackups()).toHaveLength(1)
  })

  it('creates parent directories, writes atomically, and reloads values', () => {
    const nested = join(root, 'nested', 'deeper', 'update-state.json')
    const s = new UpdateStateStore(nested)
    s.recordCheck(release, checkedAt)

    expect(existsSync(nested)).toBe(true)
    expect(existsSync(`${nested}.tmp`)).toBe(false)
    const reloaded = new UpdateStateStore(nested)
    expect(reloaded.get()).toEqual({
      version: 1,
      autoCheck: true,
      lastCheckAt: checkedAt,
      latest: release
    })
  })

  it('returns a defensive copy including latest', () => {
    const s = store()
    s.recordCheck(release, checkedAt)

    const copy = s.get()
    copy.autoCheck = false
    copy.lastCheckAt = null
    copy.latest!.version = '9.9.9'
    copy.latest!.tag = 'tampered'
    copy.latest = null

    expect(s.get()).toEqual({
      version: 1,
      autoCheck: true,
      lastCheckAt: checkedAt,
      latest: release
    })
  })

  it('loads a valid cached latest and sanitizes lastCheckAt', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        autoCheck: false,
        lastCheckAt: 42,
        latest: release
      })
    )

    expect(store().get()).toEqual({
      version: 1,
      autoCheck: false,
      lastCheckAt: null,
      latest: release
    })
  })

  it('keeps the notes of a cached release', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        autoCheck: true,
        lastCheckAt: null,
        latest: { ...release, notes: '## 更新内容\n\n- 一项' }
      })
    )
    expect(store().get().latest?.notes).toBe('## 更新内容\n\n- 一项')
  })

  it('treats a cached release without notes as empty notes', () => {
    const { notes: _notes, ...withoutNotes } = release
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        autoCheck: true,
        lastCheckAt: null,
        latest: withoutNotes
      })
    )
    expect(store().get().latest?.notes).toBe('')
  })

  it('caps the notes of a cached release', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        autoCheck: true,
        lastCheckAt: null,
        latest: { ...release, notes: 'x'.repeat(25000) }
      })
    )
    expect(store().get().latest?.notes).toHaveLength(20000)
  })

  it('keeps other fields when latest is invalid', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        autoCheck: false,
        lastCheckAt: checkedAt,
        latest: { version: '0.4.0' }
      })
    )

    expect(store().get()).toEqual({
      version: 1,
      autoCheck: false,
      lastCheckAt: checkedAt,
      latest: null
    })
  })

  it('drops invalid latest entries on load', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      {},
      { ...release, version: missing() },
      { ...release, tag: 42 },
      { ...release, name: '' },
      { ...release, releaseUrl: missing() },
      { ...release, releaseUrl: 'http://github.com/release' },
      { ...release, publishedAt: null },
      { ...release, assetName: 7 },
      { ...release, checksumName: missing() },
      { ...release, zipUrl: 'http://github.com/update.zip' },
      { ...release, zipUrl: 'https://' },
      { ...release, sha256Url: 123 }
    ]

    for (const latest of invalid) {
      writeFileSync(
        file,
        JSON.stringify({ version: 1, autoCheck: true, lastCheckAt: null, latest })
      )
      expect(store().get().latest).toBeNull()
    }
  })

  it('rejects invalid releases passed to recordCheck', () => {
    const s = store()
    s.recordCheck({ ...release, zipUrl: 'http://insecure.test/update.zip' }, checkedAt)

    expect(s.get()).toEqual({
      version: 1,
      autoCheck: true,
      lastCheckAt: checkedAt,
      latest: null
    })
    expect(readState().latest).toBeNull()
  })

  it('keeps in-memory state and never throws when writing fails', () => {
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, 'x')
    const s = new UpdateStateStore(join(blocker, 'update-state.json'))

    expect(() => s.setAutoCheck(false)).not.toThrow()
    expect(() => s.recordCheck(release, checkedAt)).not.toThrow()
    expect(() => s.flush()).not.toThrow()
    expect(s.get()).toEqual({
      version: 1,
      autoCheck: false,
      lastCheckAt: checkedAt,
      latest: release
    })
  })
})

/** Sentinel omitted from a spread so the property is absent. */
function missing(): undefined {
  return undefined
}
