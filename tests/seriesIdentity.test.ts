import { describe, it, expect } from 'vitest'
import { mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { makeTempRoot } from './helpers/fixtures'
import {
  folderIdFor,
  relativeVolumePath,
  rewritePageRef
} from '../src/main/seriesIdentity'
import { epubCoverRef, epubPageRef, pdfPageRef } from '@shared/pageRef'

describe('folderIdFor', () => {
  it('returns dev:ino for an existing folder', () => {
    const root = makeTempRoot()
    expect(folderIdFor(root)).toMatch(/^\d+:\d+$/)
  })

  it('returns null for a missing path', () => {
    expect(folderIdFor('/definitely/not/a/real/path')).toBeNull()
  })

  it('returns distinct ids for different folders', () => {
    const root = makeTempRoot()
    const first = join(root, 'first')
    const second = join(root, 'second')
    mkdirSync(first)
    mkdirSync(second)
    expect(folderIdFor(first)).not.toBe(folderIdFor(second))
    rmSync(first, { recursive: true, force: true })
  })
})

describe('relativeVolumePath', () => {
  it('returns a POSIX relative key inside the series', () => {
    expect(relativeVolumePath('/r/Series', '/r/Series/Vol 1')).toBe('Vol 1')
    expect(relativeVolumePath('/r/Series', '/r/Series/Vol 1/Chapter 2')).toBe(
      'Vol 1/Chapter 2'
    )
    expect(relativeVolumePath('/r/Series/', '/r/Series/Vol 1/')).toBe('Vol 1')
  })

  it('allows a volume equal to the series folder', () => {
    expect(relativeVolumePath('/r/Series', '/r/Series')).toBe('')
  })

  it('rejects paths outside the series', () => {
    expect(relativeVolumePath('/r/Series', '/r/Series2/Vol 1')).toBeNull()
    expect(relativeVolumePath('/r/Series', '/r/Other/Vol 1')).toBeNull()
    expect(relativeVolumePath('/r/Series', '/r')).toBeNull()
  })
})

describe('rewritePageRef', () => {
  it('rewrites a plain image path', () => {
    expect(rewritePageRef('/old/A/1.webp', '/old/A', '/new/A')).toBe('/new/A/1.webp')
  })

  it('rewrites a PDF page ref and preserves the page number', () => {
    const oldRef = pdfPageRef('/old/A/a.pdf', 2)
    expect(rewritePageRef(oldRef, '/old/A', '/new/A')).toBe(
      pdfPageRef('/new/A/a.pdf', 2)
    )
    expect(rewritePageRef(oldRef, '/old/A', '/new/A')).toContain('#2')
  })

  it('rewrites an EPUB page ref and preserves the page number', () => {
    const oldRef = epubPageRef('/old/A/a.epub', 3)
    expect(rewritePageRef(oldRef, '/old/A', '/new/A')).toBe(
      epubPageRef('/new/A/a.epub', 3)
    )
    expect(rewritePageRef(oldRef, '/old/A', '/new/A')).toContain('#3')
  })

  it('rewrites an EPUB cover ref', () => {
    const oldRef = epubCoverRef('/old/A/a.epub')
    expect(rewritePageRef(oldRef, '/old/A', '/new/A')).toBe(
      epubCoverRef('/new/A/a.epub')
    )
  })

  it('round-trips encoded path characters', () => {
    const oldPath = '/old/A/第一卷 #1/a.epub'
    const newPath = '/new/A/第一卷 #1/a.epub'
    const ref = epubPageRef(oldPath, 7)
    expect(rewritePageRef(ref, '/old/A', '/new/A')).toBe(epubPageRef(newPath, 7))
  })

  it('rewrites a plain image path exactly equal to the old root', () => {
    expect(rewritePageRef('/old/A', '/old/A', '/new/A')).toBe('/new/A')
  })

  it('leaves refs outside the old series unchanged', () => {
    expect(rewritePageRef('/other/A/1.webp', '/old/A', '/new/A')).toBe(
      '/other/A/1.webp'
    )
    expect(rewritePageRef('/old/AB/1.webp', '/old/A', '/new/A')).toBe(
      '/old/AB/1.webp'
    )
    expect(rewritePageRef('archive:session-1#3', '/old/A', '/new/A')).toBe(
      'archive:session-1#3'
    )
  })

  it('leaves malformed encoded refs unchanged', () => {
    expect(rewritePageRef('pdf:%E0%A4%A#1', '/old/A', '/new/A')).toBe(
      'pdf:%E0%A4%A#1'
    )
  })
})
