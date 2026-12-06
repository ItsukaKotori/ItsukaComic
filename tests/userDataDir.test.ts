import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import { DEV_DATA_DIR_SUFFIX, resolveUserDataDir } from '../src/main/userDataDir'

const DEFAULT = '/Users/u/Library/Application Support/ItsukaComic'

describe('resolveUserDataDir', () => {
  it('appends the dev suffix to the default userData path when unpackaged', () => {
    expect(DEV_DATA_DIR_SUFFIX).toBe('-dev')
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: undefined })
    ).toBe(`${DEFAULT}-dev`)
  })

  it('keeps the default userData path when packaged', () => {
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: undefined })
    ).toBe(DEFAULT)
  })

  it('lets ITSUKA_DATA_DIR win in both modes and resolves it to an absolute path', () => {
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: '/tmp/lib' })
    ).toBe('/tmp/lib')
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: 'rel/data' })
    ).toBe(resolve('rel/data'))
  })

  it('treats a blank ITSUKA_DATA_DIR as unset', () => {
    expect(
      resolveUserDataDir({ packaged: false, defaultPath: DEFAULT, envDir: '   ' })
    ).toBe(`${DEFAULT}-dev`)
    expect(
      resolveUserDataDir({ packaged: true, defaultPath: DEFAULT, envDir: '' })
    ).toBe(DEFAULT)
  })
})
