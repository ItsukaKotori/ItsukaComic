import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { dirname } from 'path'
import {
  isHttpsUrl,
  MAX_RELEASE_NOTES_LENGTH,
  type UpdateRelease
} from '@shared/update'

export interface CachedUpdate extends UpdateRelease {
  zipUrl: string
  sha256Url: string
}

export interface UpdateStateFile {
  version: 1
  autoCheck: boolean
  lastCheckAt: string | null
  latest: CachedUpdate | null
}

const DEFAULT_STATE: UpdateStateFile = {
  version: 1,
  autoCheck: true,
  lastCheckAt: null,
  latest: null
}

const REQUIRED_FIELDS = [
  'version',
  'tag',
  'name',
  'releaseUrl',
  'publishedAt',
  'assetName',
  'checksumName',
  'zipUrl',
  'sha256Url'
] as const

type RequiredField = (typeof REQUIRED_FIELDS)[number]

const URL_FIELDS: ReadonlyArray<RequiredField> = [
  'releaseUrl',
  'zipUrl',
  'sha256Url'
]

export class UpdateStateStore {
  private readonly filePath: string
  private state: UpdateStateFile

  constructor(filePath: string) {
    this.filePath = filePath
    this.state = { ...DEFAULT_STATE }
    this.load()
  }

  get(): UpdateStateFile {
    return {
      version: 1,
      autoCheck: this.state.autoCheck,
      lastCheckAt: this.state.lastCheckAt,
      latest: this.state.latest ? { ...this.state.latest } : null
    }
  }

  setAutoCheck(enabled: boolean): void {
    this.state.autoCheck = enabled === true
    this.flush()
  }

  recordCheck(result: CachedUpdate | null, at: string): void {
    this.state.latest = sanitizeCachedUpdate(result)
    this.state.lastCheckAt = typeof at === 'string' ? at : null
    this.flush()
  }

  flush(): void {
    const payload = this.get()
    let tempPath: string | null = null
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      tempPath = `${this.filePath}.tmp`
      writeFileSync(tempPath, JSON.stringify(payload), 'utf8')
      renameSync(tempPath, this.filePath)
    } catch {
      if (tempPath !== null) {
        try {
          rmSync(tempPath, { force: true })
        } catch {
          // 清理临时文件失败时忽略,内存状态仍然可用
        }
      }
      // 写入失败时保留内存状态
    }
  }

  private load(): void {
    if (!existsSync(this.filePath)) return

    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch {
      this.backupCorrupt()
      return
    }

    if (!isObject(parsed) || parsed.version !== 1) {
      this.backupCorrupt()
      return
    }

    this.state = {
      version: 1,
      autoCheck:
        typeof parsed.autoCheck === 'boolean'
          ? parsed.autoCheck
          : DEFAULT_STATE.autoCheck,
      lastCheckAt:
        typeof parsed.lastCheckAt === 'string' ? parsed.lastCheckAt : null,
      latest: sanitizeCachedUpdate(parsed.latest)
    }
  }

  private backupCorrupt(): void {
    this.state = { ...DEFAULT_STATE }
    try {
      renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
    } catch {
      // 无法改名时保留原文件
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeCachedUpdate(value: unknown): CachedUpdate | null {
  if (!isObject(value)) return null

  const strings = {} as Record<RequiredField, string>
  for (const field of REQUIRED_FIELDS) {
    const fieldValue = value[field]
    if (typeof fieldValue !== 'string' || fieldValue.length === 0) return null
    strings[field] = fieldValue
  }

  for (const field of URL_FIELDS) {
    if (!isHttpsUrl(strings[field])) return null
  }

  return {
    version: strings.version,
    tag: strings.tag,
    name: strings.name,
    releaseUrl: strings.releaseUrl,
    publishedAt: strings.publishedAt,
    assetName: strings.assetName,
    checksumName: strings.checksumName,
    // 老版本写下的缓存没有这一项,当作空更新说明
    notes:
      typeof value.notes === 'string'
        ? value.notes.slice(0, MAX_RELEASE_NOTES_LENGTH)
        : '',
    zipUrl: strings.zipUrl,
    sha256Url: strings.sha256Url
  }
}
