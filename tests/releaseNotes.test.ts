import { describe, expect, it } from 'vitest'
import { parseNoteInline, parseReleaseNotes } from '@shared/releaseNotes'

describe('parseNoteInline', () => {
  it('splits text, strong and inline code', () => {
    expect(parseNoteInline('a **b** `c`')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'strong', text: 'b' },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'c' }
    ])
  })

  it('keeps unmatched markers as plain text', () => {
    expect(parseNoteInline('**未闭合')).toEqual([{ type: 'text', text: '**未闭合' }])
  })
})

describe('parseReleaseNotes', () => {
  it('parses headings, paragraphs, quotes and lists', () => {
    const blocks = parseReleaseNotes(
      ['# 标题', '', '一段说明。', '', '> 提示内容', '', '- 第一项', '- 第二项'].join('\n')
    )
    expect(blocks).toEqual([
      { type: 'heading', level: 1, text: '标题' },
      { type: 'paragraph', inline: [{ type: 'text', text: '一段说明。' }] },
      { type: 'quote', inline: [{ type: 'text', text: '提示内容' }] },
      {
        type: 'list',
        ordered: false,
        items: [
          [{ type: 'text', text: '第一项' }],
          [{ type: 'text', text: '第二项' }]
        ]
      }
    ])
  })

  it('joins consecutive lines of the same block', () => {
    expect(parseReleaseNotes('第一行\n第二行')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '第一行 第二行' }] }
    ])
  })

  it('parses numbered lists separately from bullet lists', () => {
    const blocks = parseReleaseNotes('1. 第一步\n2. 第二步')
    expect(blocks).toEqual([
      {
        type: 'list',
        ordered: true,
        items: [
          [{ type: 'text', text: '第一步' }],
          [{ type: 'text', text: '第二步' }]
        ]
      }
    ])
  })

  it('parses fenced code blocks and drops the info string', () => {
    expect(parseReleaseNotes('```bash\nxattr -dr com.apple.quarantine /Applications/ItsukaComic.app\n```')).toEqual([
      {
        type: 'code',
        code: 'xattr -dr com.apple.quarantine /Applications/ItsukaComic.app'
      }
    ])
  })

  it('treats four hashes and raw html as text', () => {
    expect(parseReleaseNotes('#### 不是标题')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '#### 不是标题' }] }
    ])
    expect(parseReleaseNotes('<b>粗体</b>')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '<b>粗体</b>' }] }
    ])
  })

  it('handles CRLF and empty input', () => {
    expect(parseReleaseNotes('# 标题\r\n')).toEqual([
      { type: 'heading', level: 1, text: '标题' }
    ])
    expect(parseReleaseNotes('')).toEqual([])
  })

  it('takes the rest of the document for an unclosed fence', () => {
    expect(parseReleaseNotes('```bash\necho one')).toEqual([
      { type: 'code', code: 'echo one' }
    ])
  })

  it('keeps an ordered list apart from an adjacent bullet list', () => {
    expect(parseReleaseNotes('- a\n1. b')).toEqual([
      { type: 'list', ordered: false, items: [[{ type: 'text', text: 'a' }]] },
      { type: 'list', ordered: true, items: [[{ type: 'text', text: 'b' }]] }
    ])
  })

  it('joins consecutive quote lines with a space', () => {
    expect(parseReleaseNotes('> 第一行\n> 第二行')).toEqual([
      { type: 'quote', inline: [{ type: 'text', text: '第一行 第二行' }] }
    ])
  })

  it('keeps a link as literal text', () => {
    expect(parseReleaseNotes('[文字](https://example.com)')).toEqual([
      {
        type: 'paragraph',
        inline: [{ type: 'text', text: '[文字](https://example.com)' }]
      }
    ])
  })
})
