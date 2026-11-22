export function naturalCompare(a: string, b: string): number {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  let i = 0
  let j = 0
  while (i < la.length && j < lb.length) {
    const ca = la[i]
    const cb = lb[j]
    if (isDigit(ca) && isDigit(cb)) {
      let i2 = i
      let j2 = j
      while (i2 < la.length && isDigit(la[i2])) i2++
      while (j2 < lb.length && isDigit(lb[j2])) j2++
      const na = stripZeros(la.slice(i, i2))
      const nb = stripZeros(lb.slice(j, j2))
      if (na.length !== nb.length) return na.length < nb.length ? -1 : 1
      if (na !== nb) return na < nb ? -1 : 1
      // 数值相等:位数少(前导零多)者排后
      const rawA = i2 - i
      const rawB = j2 - j
      if (rawA !== rawB) return rawA < rawB ? -1 : 1
      i = i2
      j = j2
    } else if (ca !== cb) {
      return ca < cb ? -1 : 1
    } else {
      i++
      j++
    }
  }
  const restA = la.length - i
  const restB = lb.length - j
  if (restA === restB) return 0
  return restA < restB ? -1 : 1
}

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9'
}

function stripZeros(s: string): string {
  let k = 0
  while (k < s.length - 1 && s[k] === '0') k++
  return s.slice(k)
}

export function naturalSortStrings(items: string[]): string[] {
  return [...items].sort(naturalCompare)
}
