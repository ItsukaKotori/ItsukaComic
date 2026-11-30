import { statSync } from 'fs'
import { isAbsolute, relative, resolve, sep } from 'path'

const DOC_PAGE_PREFIXES = ['pdf:', 'epub:'] as const
const EPUB_COVER_PREFIX = 'epubcover:'

/** `dev:ino` of a directory, using bigint so large inodes keep their precision. */
export function folderIdFor(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true })
    return `${stat.dev}:${stat.ino}`
  } catch {
    return null
  }
}

/** POSIX-relative volume key inside a series, or null when the volume is outside it. */
export function relativeVolumePath(
  seriesPath: string,
  volumePath: string
): string | null {
  const rel = relative(resolve(seriesPath), resolve(volumePath))
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

function rootWithoutTrailingSlash(path: string): string {
  let root = path
  while (root.length > 1 && root.endsWith('/')) root = root.slice(0, -1)
  return root
}

function isInsidePath(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`)
}

function replacePathPrefix(
  path: string,
  oldSeriesPath: string,
  newSeriesPath: string
): string | null {
  const oldRoot = rootWithoutTrailingSlash(oldSeriesPath)
  const newRoot = rootWithoutTrailingSlash(newSeriesPath)
  if (!isInsidePath(path, oldRoot)) return null
  return newRoot + path.slice(oldRoot.length)
}

function rewriteEncodedPath(
  encoded: string,
  prefix: string,
  suffix: string,
  oldSeriesPath: string,
  newSeriesPath: string
): string | null {
  let path: string
  try {
    path = decodeURIComponent(encoded)
  } catch {
    return null
  }
  const replaced = replacePathPrefix(path, oldSeriesPath, newSeriesPath)
  if (replaced === null) return null
  return `${prefix}${encodeURIComponent(replaced)}${suffix}`
}

/**
 * Rewrites a stored page/cover reference from one path root to another.
 * Image refs are raw paths; PDF/EPUB refs encode the path and keep `#page` verbatim.
 */
export function rewritePageRef(
  ref: string,
  oldSeriesPath: string,
  newSeriesPath: string
): string {
  const plain = replacePathPrefix(ref, oldSeriesPath, newSeriesPath)
  if (plain !== null) return plain

  for (const prefix of DOC_PAGE_PREFIXES) {
    if (!ref.startsWith(prefix)) continue
    const body = ref.slice(prefix.length)
    const hash = body.lastIndexOf('#')
    if (hash < 0) return ref
    const rewritten = rewriteEncodedPath(
      body.slice(0, hash),
      prefix,
      body.slice(hash),
      oldSeriesPath,
      newSeriesPath
    )
    return rewritten ?? ref
  }

  if (ref.startsWith(EPUB_COVER_PREFIX)) {
    const rewritten = rewriteEncodedPath(
      ref.slice(EPUB_COVER_PREFIX.length),
      EPUB_COVER_PREFIX,
      '',
      oldSeriesPath,
      newSeriesPath
    )
    return rewritten ?? ref
  }

  return ref
}
