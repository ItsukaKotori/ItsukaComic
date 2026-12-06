import { describe, it, expect } from 'vitest'
import {
  compareVersions,
  isHttpsUrl,
  isNewerVersion,
  parseChecksum,
  parseVersion,
  type UpdateRelease,
  type UpdateStatus
} from '@shared/update'

describe('parseVersion', () => {
  it('accepts an optional leading v', () => {
    expect(parseVersion('v0.3.1')).toEqual([0, 3, 1])
  })

  it('parses multi-digit components numerically', () => {
    expect(parseVersion('0.10.0')).toEqual([0, 10, 0])
  })

  it('requires exactly three numeric components', () => {
    expect(parseVersion('v0.3')).toBeNull()
  })

  it('rejects non-numeric versions', () => {
    expect(parseVersion('nightly')).toBeNull()
  })

  it('ignores prerelease and build suffixes', () => {
    expect(parseVersion('v1.2.3-beta.1')).toEqual([1, 2, 3])
    expect(parseVersion('1.2.3+build.5')).toEqual([1, 2, 3])
  })
})

describe('compareVersions', () => {
  it('sorts older versions before newer ones', () => {
    expect(compareVersions('0.3.0', '0.3.1')).toBeLessThan(0)
  })

  it('compares components numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0)
  })

  it('treats v-prefixed and plain versions as equal', () => {
    expect(compareVersions('v0.3.1', '0.3.1')).toBe(0)
  })
})

describe('isNewerVersion', () => {
  it('reports a newer latest version', () => {
    expect(isNewerVersion('0.3.0', '0.3.1')).toBe(true)
  })

  it('reports the same version as not newer', () => {
    expect(isNewerVersion('v0.3.1', '0.3.1')).toBe(false)
  })

  it('reports an older latest version as not newer', () => {
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(false)
  })
})

describe('parseChecksum', () => {
  it('finds the first sha256 token in a shasum line', () => {
    expect(parseChecksum('a'.repeat(64) + '  ItsukaComic.zip')).toBe('a'.repeat(64))
  })

  it('lowercases an uppercase hash', () => {
    expect(parseChecksum('A'.repeat(64))).toBe('a'.repeat(64))
  })

  it('rejects text without a hash', () => {
    expect(parseChecksum('not-a-hash')).toBeNull()
  })
})

describe('isHttpsUrl', () => {
  it('accepts absolute https urls', () => {
    expect(isHttpsUrl('https://github.com/ItsukaKotori/ItsukaComic/releases')).toBe(true)
    expect(isHttpsUrl('HTTPS://api.github.com/repos')).toBe(true)
  })

  it('rejects values that only carry the prefix or are not https', () => {
    expect(isHttpsUrl('https://')).toBe(false)
    expect(isHttpsUrl('https:// ')).toBe(false)
    expect(isHttpsUrl('http://github.com')).toBe(false)
    expect(isHttpsUrl('github.com')).toBe(false)
    expect(isHttpsUrl('')).toBe(false)
    expect(isHttpsUrl(42)).toBe(false)
  })
})

describe('update status types', () => {
  it('models an available release', () => {
    const release: UpdateRelease = {
      version: '0.4.0',
      tag: 'v0.4.0',
      name: 'ItsukaComic v0.4.0',
      releaseUrl: 'https://example.com/releases/v0.4.0',
      publishedAt: '2026-12-04T00:00:00Z',
      assetName: 'ItsukaComic.zip',
      checksumName: 'ItsukaComic.zip.sha256',
      notes: ''
    }
    const status: UpdateStatus = {
      phase: 'available',
      currentVersion: '0.3.0',
      autoCheck: true,
      latest: release
    }
    expect(status.latest?.version).toBe('0.4.0')
  })
})
