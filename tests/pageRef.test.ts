import { describe, it, expect } from 'vitest'
import {
  archivePageRef,
  comicUrl,
  epubCoverRef,
  epubPageRef,
  isDocRef,
  parseAssetRef,
  pdfPageRef
} from '@shared/pageRef'

describe('pageRef', () => {
  it('round-trips pdf pages with spaces, unicode and hash', () => {
    expect(parseAssetRef(pdfPageRef('/a b/漫画#1.pdf', 3))).toEqual({
      kind: 'pdf',
      path: '/a b/漫画#1.pdf',
      page: 3
    })
  })

  it('round-trips epub pages and covers', () => {
    expect(parseAssetRef(epubPageRef('/a.epub', 0))).toEqual({
      kind: 'epub',
      path: '/a.epub',
      page: 0
    })
    expect(parseAssetRef(epubCoverRef('/a b.epub'))).toEqual({
      kind: 'epubcover',
      path: '/a b.epub'
    })
  })

  it('rejects plain image paths and malformed refs', () => {
    expect(parseAssetRef('/plain/image.webp')).toBeNull()
    expect(parseAssetRef('pdf:%zz#0')).toBeNull()
    expect(parseAssetRef('pdf:/a.pdf#-1')).toBeNull()
    expect(parseAssetRef('pdf:/a.pdf#1.5')).toBeNull()
    expect(parseAssetRef('pdf:/a.pdf')).toBeNull()
    expect(parseAssetRef('epubcover:')).toBeNull()
    expect(parseAssetRef('')).toBeNull()
  })

  it('round-trips archive pages', () => {
    const ref = archivePageRef('session-1', 4)
    expect(ref).toBe('archive:session-1#4')
    expect(parseAssetRef(ref)).toEqual({
      kind: 'archive',
      sessionId: 'session-1',
      page: 4
    })
  })

  it('rejects malformed archive refs', () => {
    expect(parseAssetRef('archive:#0')).toBeNull()
    expect(parseAssetRef('archive:s#-1')).toBeNull()
    expect(parseAssetRef('archive:s#1.5')).toBeNull()
    expect(parseAssetRef('archive:s')).toBeNull()
  })

  it('uses the document host for archive refs', () => {
    const ref = archivePageRef('session-1', 0)
    expect(isDocRef(ref)).toBe(true)
    expect(comicUrl(ref, { tile: 1 })).toBe(
      `comic://localhost/d/${encodeURIComponent(ref)}?tile=1`
    )
  })

  it('identifies document refs', () => {
    expect(isDocRef(pdfPageRef('/a.pdf', 0))).toBe(true)
    expect(isDocRef(epubPageRef('/a.epub', 2))).toBe(true)
    expect(isDocRef(epubCoverRef('/a.epub'))).toBe(true)
    expect(isDocRef('/a.webp')).toBe(false)
  })
})

describe('comicUrl', () => {
  it('keeps the legacy image/tile form', () => {
    expect(comicUrl('/a.webp')).toBe('comic://localhost/f/%2Fa.webp')
    expect(comicUrl('/a.webp', 2)).toBe('comic://localhost/f/%2Fa.webp?tile=2')
    expect(comicUrl('/a.webp', { tile: 0 })).toBe('comic://localhost/f/%2Fa.webp?tile=0')
    expect(comicUrl('/a.webp', { width: 480 })).toBe('comic://localhost/f/%2Fa.webp')
  })

  it('uses the document host for pdf/epub refs', () => {
    const pdf = pdfPageRef('/a b.pdf', 1)
    expect(comicUrl(pdf)).toBe(`comic://localhost/d/${encodeURIComponent(pdf)}`)
    expect(comicUrl(pdf, { tile: 2 })).toBe(
      `comic://localhost/d/${encodeURIComponent(pdf)}?tile=2`
    )

    const cover = epubCoverRef('/a.epub')
    expect(comicUrl(cover, { width: 480 })).toBe(
      `comic://localhost/d/${encodeURIComponent(cover)}?w=480`
    )
    expect(comicUrl(cover, { tile: 0, width: 480 })).toBe(
      `comic://localhost/d/${encodeURIComponent(cover)}?tile=0&w=480`
    )
  })
})
