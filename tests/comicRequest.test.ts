import { describe, it, expect } from 'vitest'
import { parseComicRequest } from '../src/main/comicRequest'
import { archivePageRef, pdfPageRef } from '@shared/pageRef'

describe('parseComicRequest', () => {
  it('parses comic://f/ absolute paths', () => {
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png')).toEqual({
      kind: 'file',
      filePath: '/tmp/a.png'
    })
  })

  it('parses file tile queries', () => {
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png?tile=2')).toEqual({
      kind: 'file',
      filePath: '/tmp/a.png',
      tile: 2
    })
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png?tile=-1')).toEqual({
      status: 400
    })
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png?tile=1.5')).toEqual({
      status: 400
    })
    expect(parseComicRequest('comic://f/%2Ftmp%2Fa.png?tile=nope')).toEqual({
      status: 400
    })
  })

  it('parses document refs, tile and width', () => {
    const ref = pdfPageRef('/tmp/a b.pdf', 1)
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}`)
    ).toEqual({ kind: 'asset', ref })
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}?tile=2`)
    ).toEqual({ kind: 'asset', ref, tile: 2 })
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}?w=480`)
    ).toEqual({ kind: 'asset', ref, width: 480 })
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}?tile=0&w=480`)
    ).toEqual({ kind: 'asset', ref, tile: 0, width: 480 })
  })

  it('parses archive refs', () => {
    const ref = archivePageRef('session-1', 2)
    expect(parseComicRequest(`comic://d/${encodeURIComponent(ref)}`)).toEqual({
      kind: 'asset',
      ref
    })
  })

  it('rejects invalid document refs and widths', () => {
    expect(parseComicRequest('comic://d/not-a-ref')).toEqual({ status: 400 })
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent('pdf:%zz#0')}`)
    ).toEqual({ status: 400 })
    const ref = pdfPageRef('/tmp/a.pdf', 0)
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}?w=0`)
    ).toEqual({ status: 400 })
    expect(
      parseComicRequest(`comic://d/${encodeURIComponent(ref)}?w=99999`)
    ).toEqual({ status: 400 })
  })

  it('rejects other hosts and non-absolute file paths', () => {
    expect(parseComicRequest('comic://other/%2Ftmp%2Fa.png')).toEqual({
      status: 400
    })
    expect(parseComicRequest('comic://f/relative.png')).toEqual({ status: 400 })
  })

  it('returns 400 for malformed percent encoding', () => {
    expect(parseComicRequest('comic://f/%')).toEqual({ status: 400 })
    expect(parseComicRequest('comic://f/%zz')).toEqual({ status: 400 })
    expect(parseComicRequest('comic://d/%')).toEqual({ status: 400 })
  })
})
