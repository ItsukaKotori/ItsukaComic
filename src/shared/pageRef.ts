export type DocRefKind = 'pdf' | 'epub' | 'archive'

export interface DocPageRef {
  kind: Exclude<DocRefKind, 'archive'>
  path: string
  page: number
}

export interface EpubCoverRef {
  kind: 'epubcover'
  path: string
}

export interface ArchivePageRef {
  kind: 'archive'
  sessionId: string
  page: number
}

export type AssetRef = DocPageRef | EpubCoverRef | ArchivePageRef

export interface ComicUrlOptions {
  tile?: number
  width?: number
}

const DOC_PREFIXES = ['pdf:', 'epub:', 'epubcover:', 'archive:'] as const

export function pdfPageRef(path: string, page: number): string {
  return `pdf:${encodeURIComponent(path)}#${page}`
}

export function epubPageRef(path: string, index: number): string {
  return `epub:${encodeURIComponent(path)}#${index}`
}

export function epubCoverRef(path: string): string {
  return `epubcover:${encodeURIComponent(path)}`
}

export function archivePageRef(sessionId: string, page: number): string {
  return `archive:${sessionId}#${page}`
}

export function isDocRef(ref: string): boolean {
  return DOC_PREFIXES.some(prefix => ref.startsWith(prefix))
}

/** 解析文档页面/封面引用；图片绝对路径和其他输入返回 null */
export function parseAssetRef(ref: string): AssetRef | null {
  if (ref.startsWith('epubcover:')) {
    return parseCoverRef(ref)
  }
  if (ref.startsWith('pdf:')) return parsePageRef('pdf', ref)
  if (ref.startsWith('epub:')) return parsePageRef('epub', ref)
  if (ref.startsWith('archive:')) return parseArchivePageRef(ref)
  return null
}

function parseArchivePageRef(ref: string): ArchivePageRef | null {
  const body = ref.slice('archive:'.length)
  const hash = body.lastIndexOf('#')
  if (hash < 0) return null
  const sessionId = body.slice(0, hash)
  const rawPage = body.slice(hash + 1)
  if (!sessionId || !rawPage || sessionId.includes('#')) return null

  const page = Number(rawPage)
  if (!Number.isInteger(page) || page < 0) return null

  return { kind: 'archive', sessionId, page }
}

function parseCoverRef(ref: string): EpubCoverRef | null {
  const raw = ref.slice('epubcover:'.length)
  if (!raw) return null
  try {
    const path = decodeURIComponent(raw)
    return path.length > 0 ? { kind: 'epubcover', path } : null
  } catch {
    return null
  }
}

function parsePageRef(kind: DocPageRef['kind'], ref: string): DocPageRef | null {
  const body = ref.slice(kind.length + 1)
  const hash = body.lastIndexOf('#')
  if (hash < 0) return null
  const rawPath = body.slice(0, hash)
  const rawPage = body.slice(hash + 1)
  if (!rawPath || !rawPage) return null

  const page = Number(rawPage)
  if (!Number.isInteger(page) || page < 0) return null

  try {
    const path = decodeURIComponent(rawPath)
    return path.length > 0 ? { kind, path, page } : null
  } catch {
    return null
  }
}

/** 图片走 comic://f，文档/封面走 comic://d；数字参数等价于 { tile } */
export function comicUrl(
  ref: string,
  opts?: number | ComicUrlOptions
): string {
  const options: ComicUrlOptions =
    typeof opts === 'number' ? { tile: opts } : (opts ?? {})
  const doc = isDocRef(ref)
  const base = doc
    ? `comic://localhost/d/${encodeURIComponent(ref)}`
    : `comic://localhost/f/${encodeURIComponent(ref)}`

  const params: string[] = []
  if (options.tile !== undefined) params.push(`tile=${options.tile}`)
  if (doc && options.width !== undefined) params.push(`w=${options.width}`)
  return params.length > 0 ? `${base}?${params.join('&')}` : base
}
