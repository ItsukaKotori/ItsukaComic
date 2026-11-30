import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'

export interface VolumeMetadata {
  year: number | null
  author: string
  tags: string[]
}

export interface VolumeMetadataInput {
  year?: number | string | null
  author?: string | null
  tags?: readonly string[] | string | null
}

export const MIN_YEAR = 1900
export const MAX_YEAR = 2100
export const MAX_TAGS = 30
export const MAX_TAG_LENGTH = 32
export const MAX_AUTHOR_LENGTH = 120

const parser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true
})

export function emptyVolumeMetadata(): VolumeMetadata {
  return { year: null, author: '', tags: [] }
}

/** 按逗号/分号拆分标签；全角标点一并处理 */
export function splitTagList(value: string): string[] {
  return value.split(/[,;，；]/)
}

export function normalizeVolumeMetadata(
  input?: VolumeMetadataInput | null
): VolumeMetadata {
  const value = input ?? {}
  const rawTags =
    typeof value.tags === 'string'
      ? splitTagList(value.tags)
      : Array.isArray(value.tags)
        ? value.tags
        : []

  const tags: string[] = []
  const seen = new Set<string>()
  for (const rawTag of rawTags) {
    if (typeof rawTag !== 'string') continue
    const tag = normalizeTag(rawTag)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= MAX_TAGS) break
  }

  return {
    year: normalizeYear(value.year),
    author: normalizeAuthor(value.author),
    tags
  }
}

export function normalizeYear(value: unknown): number | null {
  let year: number | null = null
  if (typeof value === 'number') {
    if (Number.isInteger(value)) year = value
  } else if (typeof value === 'string') {
    const match = /\d{4}/.exec(value)
    if (match) year = Number(match[0])
  }
  if (year === null || year < MIN_YEAR || year > MAX_YEAR) return null
  return year
}

export function parseFolderYear(name: string): number | null {
  if (typeof name !== 'string') return null
  const match = /(?:19|20)\d{2}/.exec(name)
  if (!match) return null
  const year = Number(match[0])
  return year >= MIN_YEAR && year <= MAX_YEAR ? year : null
}

/** 文件夹名年份只作为结构化年份缺失时的兜底 */
export function applyFolderYear(
  metadata: VolumeMetadata,
  folderName: string
): VolumeMetadata {
  if (metadata.year !== null) return metadata
  const year = parseFolderYear(folderName)
  if (year === null) return metadata
  return { ...metadata, year }
}

/** 合并两组元数据；主值优先，标签取并集 */
export function mergeVolumeMetadata(
  primary: VolumeMetadata,
  fallback: Partial<VolumeMetadataInput>
): VolumeMetadata {
  return normalizeVolumeMetadata({
    year: primary.year ?? fallback.year ?? null,
    author: primary.author || fallback.author || '',
    tags: [...primary.tags, ...tagsFromInput(fallback.tags)]
  })
}

export interface EpubMetadataSource {
  author?: string | null
  year?: number | string | null
  tags?: readonly string[] | string | null
  metadata?: VolumeMetadataInput | null
}

export function metadataFromEpubPackage(
  pkg?: EpubMetadataSource | null
): VolumeMetadata {
  if (!pkg) return emptyVolumeMetadata()
  if (pkg.metadata) return normalizeVolumeMetadata(pkg.metadata)
  return normalizeVolumeMetadata({
    year: pkg.year,
    author: pkg.author,
    tags: pkg.tags
  })
}

export function readComicInfoMetadata(dir: string): VolumeMetadata | null {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return null
  }

  const fileName = entries.find(
    name => name.toLowerCase() === 'comicinfo.xml'
  )
  if (!fileName) return null

  let xml: string
  try {
    xml = readFileSync(join(dir, fileName), 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return null
  }

  try {
    if (XMLValidator.validate(xml) !== true) return null
    const parsed: unknown = parser.parse(xml)
    const root = findField(parsed, 'ComicInfo')
    if (root === undefined) return null
    if (!isRecord(root)) {
      return typeof root === 'string' ? emptyVolumeMetadata() : null
    }

    return normalizeVolumeMetadata({
      year: normalizeYear(findField(root, 'Year')),
      author: firstTextValue(findField(root, 'Writer')),
      tags: [
        ...textValues(findField(root, 'Genre')).flatMap(splitTagList),
        ...textValues(findField(root, 'Tags')).flatMap(splitTagList)
      ]
    })
  } catch {
    return null
  }
}

/** 收集 XML 解析结果中的文本；兼容数组和带 #text 的节点 */
export function textValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'number' || typeof value === 'boolean') {
    return [String(value)]
  }
  if (Array.isArray(value)) return value.flatMap(textValues)
  if (isRecord(value)) return textValues(value['#text'])
  return []
}

function firstTextValue(value: unknown): string {
  return textValues(value).find(text => text.trim().length > 0) ?? ''
}

function tagsFromInput(
  tags: VolumeMetadataInput['tags']
): readonly string[] {
  if (typeof tags === 'string') return splitTagList(tags)
  return Array.isArray(tags) ? tags : []
}

function normalizeTag(value: string): string {
  let tag = stripEdgePunctuation(value.replace(/\s+/g, ' ').trim())
  if (!tag) return ''
  const chars = Array.from(tag)
  if (chars.length > MAX_TAG_LENGTH) {
    tag = chars.slice(0, MAX_TAG_LENGTH).join('')
  }
  return stripEdgePunctuation(tag)
}

function stripEdgePunctuation(value: string): string {
  let current = value
  while (current.length > 0) {
    const next = current
      .replace(/^[\s\p{P}]+/u, '')
      .replace(/[\s\p{P}]+$/u, '')
    if (next === current) break
    current = next
  }
  return current
}

function normalizeAuthor(value: unknown): string {
  if (typeof value !== 'string') return ''
  const author = value.replace(/\s+/g, ' ').trim()
  const chars = Array.from(author)
  if (chars.length <= MAX_AUTHOR_LENGTH) return author
  return chars.slice(0, MAX_AUTHOR_LENGTH).join('').trim()
}

function findField(value: unknown, name: string): unknown {
  if (!isRecord(value)) return undefined
  const key = Object.keys(value).find(
    candidate => candidate.toLowerCase() === name.toLowerCase()
  )
  return key === undefined ? undefined : value[key]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
