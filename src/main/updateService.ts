import {
  isNewerVersion,
  parseVersion,
  type UpdateDownloaded,
  type UpdateDownloadProgress,
  type UpdatePhase,
  type UpdateRelease,
  type UpdateStatus
} from '@shared/update'
import { UpdateStateStore, type CachedUpdate } from './updateState'

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<Response>

export interface UpdateServiceOptions {
  currentVersion: string
  statePath: string
  downloadsDir: string
  repo: { owner: string; name: string }
  fetchImpl?: FetchLike
  now?: () => Date
  packaged?: boolean
  openExternal?: (url: string) => Promise<void>
  showItemInFolder?: (path: string) => void
}

const DAY_MS = 24 * 60 * 60 * 1000
const ZIP_ASSET_NAME = 'ItsukaComic-mac-arm64.zip'
const SHA256_ASSET_NAME = `${ZIP_ASSET_NAME}.sha256`

class CheckFailure extends Error {}

export class UpdateService {
  private readonly currentVersion: string
  private readonly downloadsDir: string
  private readonly state: UpdateStateStore
  private readonly repo: { owner: string; name: string }
  private readonly fetchImpl: FetchLike
  private readonly now: () => Date
  private readonly packaged: boolean
  private readonly openExternal?: (url: string) => Promise<void>
  private readonly showItemInFolder?: (path: string) => void

  private phase: UpdatePhase = 'idle'
  private autoCheck: boolean
  private latest: CachedUpdate | null = null
  private download: UpdateDownloadProgress | null = null
  private downloaded: UpdateDownloaded | null = null
  private error: string | undefined
  private listeners = new Set<(status: UpdateStatus) => void>()
  private inflight: Promise<UpdateStatus> | null = null

  constructor(options: UpdateServiceOptions) {
    this.currentVersion = options.currentVersion
    this.downloadsDir = options.downloadsDir
    this.repo = { owner: options.repo.owner, name: options.repo.name }
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.now = options.now ?? (() => new Date())
    this.packaged = options.packaged === true
    this.openExternal = options.openExternal
    this.showItemInFolder = options.showItemInFolder
    this.state = new UpdateStateStore(options.statePath)

    const cached = this.state.get()
    this.autoCheck = cached.autoCheck
    if (
      cached.latest &&
      isNewerVersion(this.currentVersion, cached.latest.version)
    ) {
      this.latest = { ...cached.latest }
      this.phase = 'available'
    } else if (parseTimestamp(cached.lastCheckAt) !== null) {
      this.phase = 'up-to-date'
    }
  }

  getStatus(): UpdateStatus {
    const status: UpdateStatus = {
      phase: this.phase,
      currentVersion: this.currentVersion,
      autoCheck: this.autoCheck
    }
    if (this.latest) {
      status.latest = toPublicRelease(this.latest)
    }
    if (this.download) {
      status.download = { ...this.download }
    }
    if (this.downloaded) {
      status.downloaded = { ...this.downloaded }
    }
    if (this.error !== undefined) {
      status.error = this.error
    }
    return status
  }

  check(options?: { auto?: boolean }): Promise<UpdateStatus> {
    const auto = options?.auto === true
    if (this.inflight) return this.inflight

    if (auto) {
      if (!this.packaged) return Promise.resolve(this.getStatus())
      if (!this.autoCheck) return Promise.resolve(this.getStatus())
      if (this.checkedRecently()) {
        return Promise.resolve(this.getStatus())
      }
    }

    const running = this.runCheck()
    const tracked = running.then(status => {
      if (this.inflight === tracked) this.inflight = null
      return status
    })
    this.inflight = tracked
    return tracked
  }

  async setAutoCheck(enabled: boolean): Promise<UpdateStatus> {
    const next = enabled === true
    this.state.setAutoCheck(next)
    this.autoCheck = next
    this.emit()
    return this.getStatus()
  }

  async openRelease(): Promise<void> {
    if (!this.openExternal) return
    const url =
      this.latest?.releaseUrl ??
      `https://github.com/${this.repo.owner}/${this.repo.name}/releases`
    await this.openExternal(url)
  }

  onChange(listener: (status: UpdateStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.listeners.clear()
  }

  private async runCheck(): Promise<UpdateStatus> {
    this.phase = 'checking'
    this.error = undefined
    this.emit()

    try {
      const release = await this.fetchLatestRelease()
      this.applyRelease(release)
    } catch (error) {
      this.error =
        error instanceof CheckFailure
          ? error.message
          : '无法连接 GitHub 检查更新'
      this.phase = this.downloaded
        ? 'downloaded'
        : this.latest
          ? 'available'
          : 'error'
      this.emit()
    }

    return this.getStatus()
  }

  private async fetchLatestRelease(): Promise<CachedUpdate> {
    let response: Response
    try {
      response = await this.fetchImpl(this.releaseApiUrl(), {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `ItsukaComic/${this.currentVersion}`
        }
      })
    } catch {
      throw new CheckFailure('无法连接 GitHub 检查更新')
    }

    if (!response.ok) {
      throw new CheckFailure(`GitHub 返回 HTTP ${response.status}`)
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new CheckFailure('GitHub 返回的数据无法解析')
    }

    return parseRelease(payload)
  }

  private applyRelease(release: CachedUpdate): void {
    const nowIso = this.now().toISOString()

    if (isNewerVersion(this.currentVersion, release.version)) {
      if (this.downloaded && this.downloaded.tag !== release.tag) {
        this.downloaded = null
      }
      this.latest = release
      this.phase =
        this.downloaded && this.downloaded.tag === release.tag
          ? 'downloaded'
          : 'available'
      this.error = undefined
      this.state.recordCheck(release, nowIso)
    } else {
      this.latest = null
      this.downloaded = null
      this.phase = 'up-to-date'
      this.error = undefined
      this.state.recordCheck(null, nowIso)
    }

    this.emit()
  }

  private checkedRecently(): boolean {
    const checkedAt = parseTimestamp(this.state.get().lastCheckAt)
    if (checkedAt === null) return false
    const age = this.now().getTime() - checkedAt
    return age >= 0 && age < DAY_MS
  }

  private releaseApiUrl(): string {
    return `https://api.github.com/repos/${this.repo.owner}/${this.repo.name}/releases/latest`
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(this.getStatus())
      } catch {
        // A broken listener must not prevent other listeners from running.
      }
    }
  }
}

function parseRelease(payload: unknown): CachedUpdate {
  if (!isObject(payload)) {
    throw new CheckFailure('GitHub 返回的数据无法解析')
  }

  if (payload.draft !== undefined && payload.draft !== false) {
    throw new CheckFailure('最新 Release 不是正式版本')
  }
  if (payload.prerelease !== undefined && payload.prerelease !== false) {
    throw new CheckFailure('最新 Release 不是正式版本')
  }

  const tag = payload.tag_name
  if (typeof tag !== 'string') {
    throw new CheckFailure('Release 版本号无法解析')
  }
  const parsed = parseVersion(tag)
  if (!parsed) {
    throw new CheckFailure('Release 版本号无法解析')
  }

  const releaseUrl = payload.html_url
  if (!isHttpsUrl(releaseUrl)) {
    throw new CheckFailure('GitHub 返回的数据不完整')
  }

  const publishedAt = payload.published_at
  if (typeof publishedAt !== 'string' || publishedAt.trim() === '') {
    throw new CheckFailure('GitHub 返回的数据不完整')
  }

  const name =
    typeof payload.name === 'string' && payload.name.trim() !== ''
      ? payload.name
      : tag

  const assets = Array.isArray(payload.assets) ? payload.assets : []
  const zipUrl = findAssetUrl(assets, ZIP_ASSET_NAME)
  const sha256Url = findAssetUrl(assets, SHA256_ASSET_NAME)
  if (!zipUrl || !sha256Url) {
    throw new CheckFailure('最新 Release 缺少更新文件')
  }

  return {
    version: `${parsed[0]}.${parsed[1]}.${parsed[2]}`,
    tag,
    name,
    releaseUrl,
    publishedAt,
    assetName: ZIP_ASSET_NAME,
    checksumName: SHA256_ASSET_NAME,
    zipUrl,
    sha256Url
  }
}

function findAssetUrl(assets: unknown[], name: string): string | null {
  for (const asset of assets) {
    if (!isObject(asset) || asset.name !== name) continue
    return isHttpsUrl(asset.browser_download_url)
      ? asset.browser_download_url
      : null
  }
  return null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHttpsUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith('https://') &&
    value.length > 'https://'.length
  )
}

function parseTimestamp(value: string | null): number | null {
  if (!value) return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function toPublicRelease(release: CachedUpdate): UpdateRelease {
  return {
    version: release.version,
    tag: release.tag,
    name: release.name,
    releaseUrl: release.releaseUrl,
    publishedAt: release.publishedAt,
    assetName: release.assetName,
    checksumName: release.checksumName
  }
}
