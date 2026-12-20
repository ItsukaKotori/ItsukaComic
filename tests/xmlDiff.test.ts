import { describe, expect, it } from 'vitest'
import { diffXmlLines, formatRawDiffStats, normalizeXmlLines } from '@shared/xmlDiff'

describe('normalizeXmlLines', () => {
  it('strips BOM, normalizes CRLF and drops a trailing empty line', () => {
    expect(normalizeXmlLines('\uFEFF<ComicInfo>\r\n  <Title>A</Title>\r\n</ComicInfo>\r\n')).toEqual([
      '<ComicInfo>',
      '  <Title>A</Title>',
      '</ComicInfo>'
    ])
    expect(normalizeXmlLines('<ComicInfo></ComicInfo>')).toEqual(['<ComicInfo></ComicInfo>'])
    expect(normalizeXmlLines('')).toEqual([])
  })
})

describe('diffXmlLines', () => {
  it('returns all added lines when there is no previous file', () => {
    const lines = diffXmlLines(null, '<ComicInfo>\n  <Title>A</Title>\n</ComicInfo>\n')
    expect(lines).toEqual([
      { kind: 'add', text: '<ComicInfo>', oldLine: null, newLine: 1 },
      { kind: 'add', text: '  <Title>A</Title>', oldLine: null, newLine: 2 },
      { kind: 'add', text: '</ComicInfo>', oldLine: null, newLine: 3 }
    ])
    expect(formatRawDiffStats(lines)).toBe('+3 行 · -0 行')
  })

  it('marks unchanged lines as same with both line numbers', () => {
    const xml = '<ComicInfo>\n  <Title>A</Title>\n</ComicInfo>\n'
    const lines = diffXmlLines(xml, xml.replace(/\n/g, '\r\n'))
    expect(lines.every(line => line.kind === 'same')).toBe(true)
    expect(lines[1]).toEqual({
      kind: 'same',
      text: '  <Title>A</Title>',
      oldLine: 2,
      newLine: 2
    })
  })

  it('reports replaced line as remove + add and inserted line as add', () => {
    const before = '<ComicInfo>\n  <Title>A</Title>\n</ComicInfo>\n'
    const after = '<ComicInfo>\n  <Title>B</Title>\n  <Month>1</Month>\n</ComicInfo>\n'
    const lines = diffXmlLines(before, after)
    expect(lines.map(line => `${line.kind}:${line.text}:${line.oldLine}:${line.newLine}`)).toEqual([
      'same:<ComicInfo>:1:1',
      'remove:  <Title>A</Title>:2:null',
      'add:  <Title>B</Title>:null:2',
      'add:  <Month>1</Month>:null:3',
      'same:</ComicInfo>:3:4'
    ])
    expect(formatRawDiffStats(lines)).toBe('+2 行 · -1 行')
  })

  it('handles empty before, removed lines, and very long lines without cutting content', () => {
    const removed = diffXmlLines('<ComicInfo>\n  <Title>A</Title>\n</ComicInfo>', '<ComicInfo>\n</ComicInfo>')
    expect(removed.filter(line => line.kind === 'remove')).toHaveLength(1)

    const long = 'x'.repeat(12_000)
    const lines = diffXmlLines(long, `${long}y`)
    expect(lines.some(line => line.text === long)).toBe(true)
    expect(lines.some(line => line.text === `${long}y`)).toBe(true)
  })

  it('falls back deterministically for large complete rewrites', () => {
    const before = Array.from({ length: 600 }, (_, i) => `old-${i}`).join('\n')
    const after = Array.from({ length: 600 }, (_, i) => `new-${i}`).join('\n')
    const lines = diffXmlLines(before, after)
    expect(lines.filter(line => line.kind === 'remove')).toHaveLength(600)
    expect(lines.filter(line => line.kind === 'add')).toHaveLength(600)
    expect(lines.filter(line => line.kind === 'same')).toHaveLength(0)

    const hugeBefore = Array.from({ length: 2_100 }, (_, i) => `a-${i}`).join('\n')
    const hugeAfter = Array.from({ length: 2_100 }, (_, i) => `b-${i}`).join('\n')
    const huge = diffXmlLines(hugeBefore, hugeAfter)
    expect(huge.every(line => line.kind !== 'same')).toBe(true)
    expect(huge).toHaveLength(4_200)
  })
})
