import { statSync } from 'fs'
import { posix } from 'path'
import { XMLParser } from 'fast-xml-parser'
import { open as openZip, type Entry, type ZipFile } from 'yauzl'
import {
  normalizeVolumeMetadata,
  normalizeYear,
  splitTagList,
  textValues,
  type VolumeMetadata
} from './volumeMetadata'

export interface EpubManifestItem {
  id: string
  href: string
  mediaType: string
  properties: string
  path: string
}

export interface EpubSpineItem {
  index: number
  idref: string
  item: EpubManifestItem
}

export interface EpubPackage {
  filePath: string
  opfPath: string
  opfDir: string
  manifest: EpubManifestItem[]
  spine: EpubSpineItem[]
  coverPath: string | null
  direction: 'rtl' | 'ltr' | null
  layout: 'pre-paginated' | 'reflowable' | null
  contentEncrypted: boolean
  author: string
  year: number | null
  tags: string[]
}

interface CachedPackage {
  mtimeMs: number
  size: number
  pkg: EpubPackage
}

const packageCache = new Map<string, CachedPackage>()

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseAttributeValue: false,
  trimValues: true
})

export function clearEpubPackageCache(): void {
  packageCache.clear()
}

export async function readEpubPackage(filePath: string): Promise<EpubPackage> {
  const stat = statSync(filePath)
  const cached = packageCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.pkg
  }

  const containerBuffer = await readEpubEntry(filePath, 'META-INF/container.xml')
  if (!containerBuffer) throw new Error('EPUB container.xml missing')
  const container = parser.parse(containerBuffer.toString('utf8'))
  const rootfile = first(container?.container?.rootfiles?.rootfile)
  const opfPath = rootfile?.['full-path']
  if (typeof opfPath !== 'string' || opfPath.length === 0) {
    throw new Error('EPUB package path missing')
  }

  const opfKey = normalizeEntryPath(opfPath)
  const packageEntries = await readEpubEntries(filePath, [
    opfKey,
    'META-INF/encryption.xml'
  ])
  const opfBuffer = packageEntries.get(opfKey)
  if (!opfBuffer) throw new Error('EPUB package document missing')
  const opf = parser.parse(opfBuffer.toString('utf8'))
  const pkgNode = opf?.package
  if (!pkgNode) throw new Error('EPUB package document invalid')

  const opfDir = posix.dirname(opfPath) === '.' ? '' : posix.dirname(opfPath)
  const manifest: EpubManifestItem[] = list(pkgNode.manifest?.item)
    .map(item => {
      const href = String(item.href ?? '')
      return {
        id: String(item.id ?? ''),
        href,
        mediaType: String(item['media-type'] ?? ''),
        properties: String(item.properties ?? ''),
        path: resolveEpubPath(opfDir, href)
      }
    })
    .filter(item => item.id.length > 0 && item.path.length > 0)

  const spine: EpubSpineItem[] = []
  for (const itemref of list(pkgNode.spine?.itemref)) {
    const idref = String(itemref.idref ?? '')
    const item = manifest.find(candidate => candidate.id === idref)
    if (item) {
      spine.push({ index: spine.length, idref, item })
    }
  }

  const coverPath = findCoverPath(manifest, pkgNode.metadata)
  const layout = findLayout(pkgNode.metadata)
  const direction = findDirection(pkgNode.spine)
  const metadata = readPackageMetadata(pkgNode.metadata)
  const encryption = packageEntries.get('META-INF/encryption.xml')
  const contentEncrypted = encryption
    ? hasContentEncryption(encryption.toString('utf8'), manifest)
    : false

  const pkg: EpubPackage = {
    filePath,
    opfPath,
    opfDir,
    manifest,
    spine,
    coverPath,
    direction,
    layout,
    contentEncrypted,
    author: metadata.author,
    year: metadata.year,
    tags: metadata.tags
  }
  packageCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, pkg })
  return pkg
}

export async function readEpubEntry(
  filePath: string,
  entryPath: string
): Promise<Buffer | null> {
  const target = normalizeEntryPath(entryPath)
  if (!target) return null
  const entries = await readEpubEntries(filePath, [target])
  return entries.get(target) ?? null
}

/** 单次打开 zip 读取多个条目；用于 EPUB 扫描，避免每个 spine 都重开 zip */
export async function readEpubEntries(
  filePath: string,
  entryPaths: string[]
): Promise<Map<string, Buffer | null>> {
  const targets = [
    ...new Set(entryPaths.map(normalizeEntryPath).filter(Boolean))
  ]
  const out = new Map<string, Buffer | null>(targets.map(path => [path, null]))
  if (targets.length === 0) return out
  const targetSet = new Set(targets)

  return new Promise((resolve, reject) => {
    openZip(filePath, { lazyEntries: true }, (openError, zip) => {
      if (openError || !zip) {
        reject(openError ?? new Error('cannot open epub'))
        return
      }
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        zip.close()
        resolve(out)
      }
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        zip.close()
        reject(error)
      }

      zip.on('error', fail)
      zip.on('end', finish)
      zip.on('entry', (entry: Entry) => {
        const target = normalizeEntryPath(entry.fileName)
        if (!targetSet.has(target)) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(streamError ?? new Error('cannot read epub entry'))
            return
          }
          const chunks: Buffer[] = []
          stream.on('data', (chunk: Buffer) => chunks.push(chunk))
          stream.on('error', fail)
          stream.on('end', () => {
            out.set(target, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

/** 相对 OPF 目录解析 zip 内路径；越出 zip 根返回空串 */
export function resolveEpubPath(baseDir: string, href: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(href)
  } catch {
    return ''
  }
  const absolute = decoded.startsWith('/')
  const clean = decoded.split('#')[0].split('?')[0].replace(/^\/+/, '')
  if (!clean) return ''
  const joined = posix.normalize(
    absolute ? clean : posix.join(baseDir || '', clean)
  )
  if (!joined || joined === '.' || joined === '..' || joined.startsWith('../')) {
    return ''
  }
  return joined
}

export function extractImageHrefs(markup: string): string[] {
  const out: string[] = []
  const tagRe =
    /<(?:img|image)\b[^>]*?\b(?:xlink:href|href|src)\s*=\s*["']([^"']+)["']/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(markup)) !== null) {
    if (match[1]) out.push(match[1])
  }

  // 固定版式 EPUB 常见整页图放在 style / CSS 的 background-image 里
  const cssRe = /url\(\s*["']?([^"')]+)["']?\s*\)/gi
  while ((match = cssRe.exec(markup)) !== null) {
    const href = match[1]?.trim()
    if (href && isImageHref(href) && !out.includes(href)) out.push(href)
  }
  return out
}

function isImageHref(href: string): boolean {
  if (/^data:/i.test(href)) return false
  return /\.(?:png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(href)
}

export function visibleText(markup: string): string {
  const withoutHidden = markup
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const withoutTags = withoutHidden.replace(/<[^>]+>/g, ' ')
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim()
}

function normalizeEntryPath(path: string): string {
  const clean = path.replace(/^\/+/, '')
  const normalized = posix.normalize(clean)
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    return ''
  }
  return normalized
}

function first<T>(value: T | T[] | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : value
}

function list<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function findCoverPath(
  manifest: EpubManifestItem[],
  metadata: Record<string, unknown> | undefined
): string | null {
  const metas = list(metadata?.meta as Record<string, unknown> | Record<string, unknown>[])
  const coverMeta = metas.find(meta => String(meta.name ?? '') === 'cover')
  if (coverMeta) {
    const id = String(coverMeta.content ?? '')
    const item = manifest.find(candidate => candidate.id === id)
    if (item) return item.path
  }
  const propertyItem = manifest.find(item =>
    item.properties.split(/\s+/).includes('cover-image')
  )
  return propertyItem?.path ?? null
}

function findLayout(
  metadata: Record<string, unknown> | undefined
): 'pre-paginated' | 'reflowable' | null {
  const metas = list(metadata?.meta as Record<string, unknown> | Record<string, unknown>[])
  for (const meta of metas) {
    const property = String(meta.property ?? '')
    if (property === 'rendition:layout') {
      const value = String(meta['#text'] ?? meta.content ?? '').trim()
      if (value === 'pre-paginated' || value === 'reflowable') return value
    }
    if (String(meta.name ?? '') === 'fixed-layout') {
      const value = String(meta.content ?? meta['#text'] ?? '').toLowerCase()
      if (value === 'true' || value === 'yes') return 'pre-paginated'
    }
  }
  return null
}

function readPackageMetadata(
  metadata: Record<string, unknown> | undefined
): VolumeMetadata {
  const creator = textValues(metadata?.creator).find(
    value => value.trim().length > 0
  )
  const year = textValues(metadata?.date)
    .map(value => normalizeYear(value))
    .find(value => value !== null)
  const tags = textValues(metadata?.subject).flatMap(splitTagList)
  return normalizeVolumeMetadata({
    year: year ?? null,
    author: creator ?? '',
    tags
  })
}

function findDirection(
  spine: Record<string, unknown> | undefined
): 'rtl' | 'ltr' | null {
  const value = String(spine?.['page-progression-direction'] ?? '').toLowerCase()
  if (value === 'rtl' || value === 'ltr') return value
  return null
}

function hasContentEncryption(
  xml: string,
  manifest: EpubManifestItem[]
): boolean {
  const blocks = xml.match(/<EncryptedData\b[\s\S]*?<\/EncryptedData>/gi) ?? []
  for (const block of blocks) {
    const algorithm = /Algorithm\s*=\s*["']([^"']+)["']/i.exec(block)?.[1] ?? ''
    const uri = /CipherReference\b[^>]*\bURI\s*=\s*["']([^"']+)["']/i.exec(
      block
    )?.[1]
    if (
      algorithm === 'http://www.idpf.org/2008/embedding' ||
      algorithm === 'http://ns.adobe.com/pdf/enc#RC'
    ) {
      continue
    }
    const item = uri
      ? manifest.find(candidate => candidate.path === normalizeEntryPath(uri))
      : undefined
    if (item && isFontMediaType(item.mediaType)) continue
    return true
  }
  return false
}

function isFontMediaType(mediaType: string): boolean {
  const value = mediaType.toLowerCase()
  return (
    value.startsWith('font/') ||
    value === 'application/vnd.ms-opentype' ||
    value === 'application/font-woff' ||
    value === 'application/font-sfnt'
  )
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10))
    )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
}
