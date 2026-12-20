export type XmlDiffLineKind = 'same' | 'add' | 'remove'

export interface XmlDiffLine {
  kind: XmlDiffLineKind
  text: string
  oldLine: number | null
  newLine: number | null
}

const MAX_MYERS_EDITS = 512
const MAX_MYERS_LINES = 4_000

export function normalizeXmlLines(xml: string): string[] {
  let text = xml.startsWith('\uFEFF') ? xml.slice(1) : xml
  text = text.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 1 && lines[0] === '') return []
  return lines
}

export function formatRawDiffStats(lines: { kind: string }[]): string {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.kind === 'add') added++
    else if (line.kind === 'remove') removed++
  }
  return `+${added} 行 · -${removed} 行`
}

interface Op {
  kind: XmlDiffLineKind
  oldIndex?: number
  newIndex?: number
}

function myers(a: string[], b: string[], limit: number): Op[] | null {
  const n = a.length
  const m = b.length
  const max = n + m
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  const maxDepth = Math.min(max, limit)
  for (let d = 0; d <= maxDepth; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) return backtrack(trace, a, b, d, offset)
    }
  }
  return null
}

function backtrack(
  trace: Int32Array[],
  a: string[],
  b: string[],
  depth: number,
  offset: number
): Op[] {
  let x = a.length
  let y = b.length
  const ops: Op[] = []
  for (let d = depth; d >= 0; d--) {
    const v = trace[d]
    const k = x - y
    let prevK: number
    if (
      k === -d ||
      (k !== d && v[offset + k - 1] < v[offset + k + 1])
    ) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = v[offset + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push({ kind: 'same', oldIndex: x - 1, newIndex: y - 1 })
      x--
      y--
    }
    if (d === 0) break
    if (x === prevX) {
      ops.push({ kind: 'add', newIndex: y - 1 })
      y--
    } else {
      ops.push({ kind: 'remove', oldIndex: x - 1 })
      x--
    }
  }
  return ops.reverse()
}

function buildLines(
  oldLines: string[],
  newLines: string[],
  oldBase: number,
  newBase: number,
  ops: Op[]
): XmlDiffLine[] {
  return ops.map(op => {
    if (op.kind === 'same') {
      const oldIdx = oldBase + op.oldIndex!
      const newIdx = newBase + op.newIndex!
      return {
        kind: 'same',
        text: oldLines[oldIdx],
        oldLine: oldIdx + 1,
        newLine: newIdx + 1
      }
    }
    if (op.kind === 'remove') {
      const oldIdx = oldBase + op.oldIndex!
      return { kind: 'remove', text: oldLines[oldIdx], oldLine: oldIdx + 1, newLine: null }
    }
    const newIdx = newBase + op.newIndex!
    return { kind: 'add', text: newLines[newIdx], oldLine: null, newLine: newIdx + 1 }
  })
}

export function diffXmlLines(before: string | null, after: string): XmlDiffLine[] {
  const oldLines = before === null ? [] : normalizeXmlLines(before)
  const newLines = normalizeXmlLines(after)
  if (oldLines.length === 0) {
    return newLines.map((text, index) => ({
      kind: 'add',
      text,
      oldLine: null,
      newLine: index + 1
    }))
  }
  if (newLines.length === 0) {
    return oldLines.map((text, index) => ({
      kind: 'remove',
      text,
      oldLine: index + 1,
      newLine: null
    }))
  }

  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const result: XmlDiffLine[] = []
  for (let i = 0; i < prefix; i++) {
    result.push({
      kind: 'same',
      text: oldLines[i],
      oldLine: i + 1,
      newLine: i + 1
    })
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix)
  const newMid = newLines.slice(prefix, newLines.length - suffix)
  const middleOps =
    oldMid.length + newMid.length <= MAX_MYERS_LINES
      ? myers(oldMid, newMid, MAX_MYERS_EDITS)
      : null
  const ops: Op[] =
    middleOps ??
    [
      ...oldMid.map((_, index): Op => ({ kind: 'remove', oldIndex: index })),
      ...newMid.map((_, index): Op => ({ kind: 'add', newIndex: index }))
    ]
  result.push(...buildLines(oldLines, newLines, prefix, prefix, ops))

  const oldSuffixBase = oldLines.length - suffix
  const newSuffixBase = newLines.length - suffix
  for (let i = 0; i < suffix; i++) {
    result.push({
      kind: 'same',
      text: oldLines[oldSuffixBase + i],
      oldLine: oldSuffixBase + i + 1,
      newLine: newSuffixBase + i + 1
    })
  }
  return result
}
