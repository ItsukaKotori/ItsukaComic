export type NoteInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }

export type NoteBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; inline: NoteInline[] }
  | { type: 'quote'; inline: NoteInline[] }
  | { type: 'list'; ordered: boolean; items: NoteInline[][] }
  | { type: 'code'; code: string }

const FENCE = '```'
const HEADING_PATTERN = /^(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$/
const QUOTE_PATTERN = /^>[ \t]?(.*)$/
const UNORDERED_ITEM_PATTERN = /^[-*][ \t]+(.+)$/
const ORDERED_ITEM_PATTERN = /^\d+[.)][ \t]+(.+)$/

type LineKind =
  | { kind: 'blank' }
  | { kind: 'fence' }
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'item'; ordered: boolean; text: string }
  | { kind: 'text'; text: string }

/**
 * 解析行内标记:从左到右,**粗体** 与 `代码` 不嵌套,
 * 没有闭合的标记当作普通文字。
 */
export function parseNoteInline(text: string): NoteInline[] {
  const parts: NoteInline[] = []
  let buffer = ''

  function flush(): void {
    if (buffer === '') return
    parts.push({ type: 'text', text: buffer })
    buffer = ''
  }

  let index = 0
  while (index < text.length) {
    if (text.startsWith('**', index)) {
      const close = text.indexOf('**', index + 2)
      // 内容为空时不算成粗体
      if (close > index + 2) {
        flush()
        parts.push({ type: 'strong', text: text.slice(index + 2, close) })
        index = close + 2
        continue
      }
    } else if (text[index] === '`') {
      const close = text.indexOf('`', index + 1)
      if (close > index + 1) {
        flush()
        parts.push({ type: 'code', text: text.slice(index + 1, close) })
        index = close + 1
        continue
      }
    }
    buffer += text[index]
    index += 1
  }
  flush()

  return parts
}

/**
 * 解析 Release 正文用到的 Markdown 子集:标题、段落、引用、
 * 有序/无序列表和围栏代码块。原始 HTML 与链接都当普通文字。
 */
export function parseReleaseNotes(markdown: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let index = 0

  while (index < lines.length) {
    const line = classifyLine(lines[index])

    if (line.kind === 'blank') {
      index += 1
      continue
    }

    if (line.kind === 'fence') {
      const start = index + 1
      let end = start
      while (end < lines.length && !lines[end].startsWith(FENCE)) end += 1
      blocks.push({ type: 'code', code: lines.slice(start, end).join('\n') })
      // 围栏没有闭合时,剩下的内容都算代码
      index = end < lines.length ? end + 1 : end
      continue
    }

    if (line.kind === 'heading') {
      blocks.push({ type: 'heading', level: line.level, text: line.text })
      index += 1
      continue
    }

    if (line.kind === 'quote') {
      const quoted = [line.text]
      index += 1
      while (index < lines.length) {
        const next = classifyLine(lines[index])
        if (next.kind !== 'quote') break
        quoted.push(next.text)
        index += 1
      }
      blocks.push({ type: 'quote', inline: parseNoteInline(quoted.join(' ')) })
      continue
    }

    if (line.kind === 'item') {
      const items: NoteInline[][] = [parseNoteInline(line.text)]
      index += 1
      while (index < lines.length) {
        const next = classifyLine(lines[index])
        // 同一种列表才并成一段,空行也会打断列表
        if (next.kind !== 'item' || next.ordered !== line.ordered) break
        items.push(parseNoteInline(next.text))
        index += 1
      }
      blocks.push({ type: 'list', ordered: line.ordered, items })
      continue
    }

    // 段落:连续的行用空格连成一段
    const paragraph = [line.text]
    index += 1
    while (index < lines.length) {
      const next = classifyLine(lines[index])
      if (next.kind !== 'text') break
      paragraph.push(next.text)
      index += 1
    }
    blocks.push({ type: 'paragraph', inline: parseNoteInline(paragraph.join(' ')) })
  }

  return blocks
}

function classifyLine(line: string): LineKind {
  if (line.startsWith(FENCE)) return { kind: 'fence' }
  if (line.trim() === '') return { kind: 'blank' }

  const heading = HEADING_PATTERN.exec(line)
  if (heading) {
    return {
      kind: 'heading',
      level: heading[1].length as 1 | 2 | 3,
      text: heading[2]
    }
  }

  const quote = QUOTE_PATTERN.exec(line)
  if (quote) return { kind: 'quote', text: quote[1] }

  const unordered = UNORDERED_ITEM_PATTERN.exec(line)
  if (unordered) return { kind: 'item', ordered: false, text: unordered[1] }

  const ordered = ORDERED_ITEM_PATTERN.exec(line)
  if (ordered) return { kind: 'item', ordered: true, text: ordered[1] }

  return { kind: 'text', text: line }
}
