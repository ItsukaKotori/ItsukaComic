import { createHash } from 'crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync
} from 'fs'
import { basename, join } from 'path'
import { Readable, Transform, type Writable } from 'stream'
import { pipeline } from 'stream/promises'
import {
  isHttpsUrl,
  isNewerVersion,
  MAX_RELEASE_NOTES_LENGTH,
  parseChecksum,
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
// 资产名不带版本号,必须和 electron-builder.yml 的 artifactName 一致
const DMG_ASSET_NAME = 'ItsukaComic-mac-arm64.dmg'
const SHA256_ASSET_NAME = `${DMG_ASSET_NAME}.sha256`
const PROGRESS_EMIT_MS = 200

class CheckFailure extends Error {}
class DownloadFailure extends Error {}
class DownloadAssetMissing extends DownloadFailure {}
class DownloadCancelled extends Error {}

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
  private downloadProgress: UpdateDownloadProgress | null = null
  private downloaded: UpdateDownloaded | null = null
  private error: string | undefined
  private listeners = new Set<(status: UpdateStatus) => void>()
  private inflight: Promise<UpdateStatus> | null = null
  private downloadInflight: Promise<UpdateStatus> | null = null
  private downloadController: AbortController | null = null
  private activeSource: Readable | null = null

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

    this.cleanupStaleParts()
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
    if (this.downloadProgress) {
      status.download = { ...this.downloadProgress }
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
    if (this.downloadInflight) return Promise.resolve(this.getStatus())
    if (this.inflight) return this.inflight

    if (auto) {
      if (!this.packaged) return Promise.resolve(this.getStatus())
      if (!this.autoCheck) return Promise.resolve(this.getStatus())
      if (this.checkedRecently()) {
        return Promise.resolve(this.getStatus())
      }
    }

    const deferred = deferredStatus()
    const tracked = deferred.promise.finally(() => {
      if (this.inflight === tracked) this.inflight = null
    })
    this.inflight = tracked

    const running = this.runCheck()
    running.then(deferred.resolve, deferred.reject)
    return tracked
  }

  download(): Promise<UpdateStatus> {
    if (this.downloadInflight) return this.downloadInflight

    const controller = new AbortController()
    this.downloadController = controller

    const deferred = deferredStatus()
    const tracked = deferred.promise.finally(() => {
      if (this.downloadInflight === tracked) {
        this.downloadInflight = null
        this.downloadController = null
        this.activeSource = null
      }
    })
    this.downloadInflight = tracked

    const running = this.runDownloadWhenReady(controller)
    running.then(deferred.resolve, deferred.reject)
    return tracked
  }

  cancel(): void {
    const controller = this.downloadController
    if (!controller) return
    controller.abort()
    const source = this.activeSource
    if (source) {
      try {
        source.destroy(new Error('download cancelled'))
      } catch {
        // The stream may already be closed; cancellation still succeeds.
      }
    }
  }

  showDownload(): void {
    if (!this.downloaded) return
    this.revealInFolder(this.downloaded.path)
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
    this.cancel()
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
      discardBody(response)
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

  private async runDownloadWhenReady(
    controller: AbortController
  ): Promise<UpdateStatus> {
    if (this.inflight) {
      try {
        await this.inflight
      } catch {
        // The check reports its own failure; re-read latest below.
      }
    }

    if (controller.signal.aborted) {
      return this.finishDownloadCancelled(null)
    }

    const release = this.latest
    if (!release) {
      this.error = '当前没有可下载的更新'
      this.phase = this.completedPhase()
      this.emit()
      return this.getStatus()
    }

    if (this.downloaded?.tag === release.tag) {
      return this.getStatus()
    }

    return this.runDownload(release, controller)
  }

  private async refreshLatest(): Promise<CachedUpdate | null> {
    const controller = this.downloadController
    const refreshed = await this.fetchLatestRelease()
    if (controller?.signal.aborted) {
      throw new DownloadCancelled()
    }
    const nowIso = this.now().toISOString()

    if (!isNewerVersion(this.currentVersion, refreshed.version)) {
      this.latest = null
      this.downloaded = null
      this.phase = 'up-to-date'
      this.error = undefined
      this.state.recordCheck(null, nowIso)
      this.emit()
      return null
    }

    if (this.downloaded && this.downloaded.tag !== refreshed.tag) {
      this.downloaded = null
    }
    this.latest = refreshed
    this.phase = this.downloadInflight
      ? 'downloading'
      : this.downloaded?.tag === refreshed.tag
        ? 'downloaded'
        : 'available'
    this.error = undefined
    this.state.recordCheck(refreshed, nowIso)
    this.emit()
    return refreshed
  }

  private async runDownload(
    initialRelease: CachedUpdate,
    controller: AbortController
  ): Promise<UpdateStatus> {
    const signal = controller.signal
    let release = initialRelease
    let checksumUrl = release.sha256Url
    let expectedHash: string
    let targetPath: string
    let refreshedOnce = false

    try {
      mkdirSync(this.downloadsDir, { recursive: true })
      targetPath = resolveDownloadTarget(this.downloadsDir, release.tag)
    } catch {
      return this.finishDownloadFailure('更新文件下载失败', null)
    }
    let partPath = `${targetPath}.part`

    this.error = undefined
    this.phase = 'downloading'
    this.downloadProgress = {
      fileName: basename(targetPath),
      received: 0,
      total: null
    }
    this.emit()

    try {
      expectedHash = await this.fetchChecksum(checksumUrl, signal)
    } catch (error) {
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      if (!(error instanceof DownloadAssetMissing)) {
        return this.finishDownloadFailure(
          error instanceof DownloadFailure
            ? error.message
            : '更新文件下载失败',
          partPath
        )
      }

      let refreshed: CachedUpdate | null
      try {
        refreshed = await raceAbort(this.refreshLatest(), signal)
      } catch {
        if (signal.aborted) return this.finishDownloadCancelled(partPath)
        return this.finishDownloadStale(partPath)
      }
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      if (!refreshed) {
        this.removePart(partPath)
        this.downloadProgress = null
        this.emit()
        return this.getStatus()
      }
      refreshedOnce = true

      release = refreshed
      checksumUrl = release.sha256Url
      if (release.tag !== initialRelease.tag) {
        targetPath = resolveDownloadTarget(this.downloadsDir, release.tag)
        partPath = `${targetPath}.part`
        if (this.downloadProgress) {
          this.downloadProgress = {
            fileName: basename(targetPath),
            received: 0,
            total: null
          }
        }
      }

      try {
        expectedHash = await this.fetchChecksum(checksumUrl, signal)
      } catch (error) {
        if (signal.aborted) return this.finishDownloadCancelled(partPath)
        if (error instanceof DownloadAssetMissing) {
          return this.finishDownloadStale(partPath)
        }
        return this.finishDownloadFailure(
          error instanceof DownloadFailure
            ? error.message
            : '更新文件下载失败',
          partPath
        )
      }
    }

    if (!isHttpsUrl(release.zipUrl)) {
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }

    let response: Response
    try {
      response = await raceAbort(
        this.fetchImpl(release.zipUrl, { signal }),
        signal
      )
    } catch {
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }

    if (response.status === 404) {
      discardBody(response)
      if (refreshedOnce) {
        return this.finishDownloadStale(partPath)
      }

      let refreshed: CachedUpdate | null
      try {
        refreshed = await raceAbort(this.refreshLatest(), signal)
      } catch {
        if (signal.aborted) return this.finishDownloadCancelled(partPath)
        return this.finishDownloadStale(partPath)
      }
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      if (!refreshed) {
        this.removePart(partPath)
        this.downloadProgress = null
        this.emit()
        return this.getStatus()
      }
      refreshedOnce = true

      release = refreshed
      if (release.tag !== initialRelease.tag) {
        targetPath = resolveDownloadTarget(this.downloadsDir, release.tag)
        partPath = `${targetPath}.part`
        if (this.downloadProgress) {
          this.downloadProgress = {
            fileName: basename(targetPath),
            received: 0,
            total: null
          }
        }
      }

      if (release.sha256Url !== checksumUrl) {
        checksumUrl = release.sha256Url
        try {
          expectedHash = await this.fetchChecksum(checksumUrl, signal)
        } catch (error) {
          if (signal.aborted) return this.finishDownloadCancelled(partPath)
          if (error instanceof DownloadAssetMissing) {
            return this.finishDownloadStale(partPath)
          }
          return this.finishDownloadFailure(
            error instanceof DownloadFailure
              ? error.message
              : '更新文件下载失败',
            partPath
          )
        }
      }

      if (!isHttpsUrl(release.zipUrl)) {
        return this.finishDownloadFailure('更新文件下载失败', partPath)
      }

      try {
        response = await raceAbort(
          this.fetchImpl(release.zipUrl, { signal }),
          signal
        )
      } catch {
        if (signal.aborted) return this.finishDownloadCancelled(partPath)
        return this.finishDownloadFailure('更新文件下载失败', partPath)
      }

      if (response.status === 404) {
        discardBody(response)
        return this.finishDownloadStale(partPath)
      }
    }

    if (!response.ok) {
      discardBody(response)
      return this.finishDownloadFailure(
        `GitHub 返回 HTTP ${response.status}`,
        partPath
      )
    }

    const body = response.body
    if (!body) {
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }

    const total = parseContentLength(
      response.headers.get('content-length')
    )
    if (this.downloadProgress) {
      this.downloadProgress = { ...this.downloadProgress, total }
    }

    let source: Readable
    try {
      source = Readable.fromWeb(
        body as unknown as import('stream/web').ReadableStream
      )
    } catch {
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }
    this.activeSource = source
    let received = 0
    let lastProgressAt = this.now().getTime()
    const counter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        received += chunk.length
        const current = this.now().getTime()
        if (current - lastProgressAt >= PROGRESS_EMIT_MS) {
          lastProgressAt = current
          this.publishProgress(received, total)
        }
        callback(null, chunk)
      }
    })

    const sink = createWriteStream(partPath)
    const writing = pipeline(source, counter, sink)
    try {
      await raceAbort(writing, signal)
    } catch {
      try {
        source.destroy()
      } catch {
        // The source may already be closed.
      }
      // 取消时写入流可能还没关:等它关闭后再删 .part,否则文件会被延迟打开而残留
      await Promise.all([writing.catch(() => {}), closed(sink)])
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    } finally {
      if (this.activeSource === source) this.activeSource = null
    }

    if (signal.aborted) return this.finishDownloadCancelled(partPath)
    this.publishProgress(received, total)

    let actualHash: string
    try {
      actualHash = await hashFile(partPath)
    } catch {
      if (signal.aborted) return this.finishDownloadCancelled(partPath)
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }

    if (signal.aborted) return this.finishDownloadCancelled(partPath)
    if (actualHash !== expectedHash) {
      return this.finishDownloadFailure('更新文件校验失败', partPath)
    }

    try {
      renameSync(partPath, targetPath)
    } catch {
      return this.finishDownloadFailure('更新文件下载失败', partPath)
    }

    this.downloaded = { tag: release.tag, path: targetPath }
    this.latest = release
    this.downloadProgress = null
    this.phase = 'downloaded'
    this.error = undefined
    this.emit()
    this.revealInFolder(targetPath)
    return this.getStatus()
  }

  private async fetchChecksum(
    url: string,
    signal: AbortSignal
  ): Promise<string> {
    if (!isHttpsUrl(url)) {
      throw new DownloadFailure('更新文件校验信息无效')
    }

    let response: Response
    try {
      response = await raceAbort(this.fetchImpl(url, { signal }), signal)
    } catch (error) {
      if (error instanceof DownloadCancelled) throw error
      throw new DownloadFailure('更新文件下载失败')
    }

    if (!response.ok) {
      discardBody(response)
      if (response.status === 404) {
        throw new DownloadAssetMissing('更新文件已失效，请重新检查更新')
      }
      throw new DownloadFailure('更新文件校验信息无效')
    }

    let text: string
    try {
      text = await raceAbort(response.text(), signal)
    } catch (error) {
      if (error instanceof DownloadCancelled) throw error
      throw new DownloadFailure('更新文件校验信息无效')
    }

    const checksum = parseChecksum(text)
    if (!checksum) {
      throw new DownloadFailure('更新文件校验信息无效')
    }
    return checksum
  }

  private finishDownloadFailure(
    message: string,
    partPath: string | null
  ): UpdateStatus {
    this.removePart(partPath)
    this.downloadProgress = null
    this.error = message
    this.phase = this.completedPhase()
    this.emit()
    return this.getStatus()
  }

  private finishDownloadCancelled(partPath: string | null): UpdateStatus {
    this.removePart(partPath)
    this.downloadProgress = null
    this.error = undefined
    this.phase = this.completedPhase()
    this.emit()
    return this.getStatus()
  }

  private finishDownloadStale(partPath: string | null): UpdateStatus {
    this.removePart(partPath)
    this.downloadProgress = null
    this.error = '更新文件已失效，请重新检查更新'
    this.phase = this.completedPhase()
    this.emit()
    const releaseUrl = this.latest?.releaseUrl
    if (releaseUrl) this.openReleasePage(releaseUrl)
    return this.getStatus()
  }

  private publishProgress(received: number, total: number | null): void {
    if (!this.downloadProgress) return
    this.downloadProgress = { ...this.downloadProgress, received, total }
    this.emit()
  }

  private removePart(partPath: string | null): void {
    if (!partPath) return
    try {
      rmSync(partPath, { force: true })
    } catch {
      // Cleanup is best-effort; the download result is already decided.
    }
  }

  private revealInFolder(path: string): void {
    if (!this.showItemInFolder) return
    try {
      this.showItemInFolder(path)
    } catch {
      // Finder reveal must not fail the download.
    }
  }

  private openReleasePage(url: string): void {
    const opener = this.openExternal
    if (!opener) return
    try {
      void opener(url).catch(() => {
        // Best-effort fallback; the stale error is already visible.
      })
    } catch {
      // A synchronous opener failure must not break the download result.
    }
  }

  private cleanupStaleParts(): void {
    let entries: string[]
    try {
      entries = readdirSync(this.downloadsDir)
    } catch {
      return
    }
    for (const entry of entries) {
      // 0.5.0 及更早版本中断的下载会留下 .zip.part,和 .dmg.part 一起清理
      if (!entry.startsWith('ItsukaComic-') || !/\.(zip|dmg)\.part$/.test(entry)) {
        continue
      }
      try {
        rmSync(join(this.downloadsDir, entry), { force: true })
      } catch {
        // Startup cleanup is best-effort.
      }
    }
  }

  private completedPhase(): UpdatePhase {
    if (this.downloaded) return 'downloaded'
    if (this.latest) return 'available'
    return 'error'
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

/** 等待写入流真正关闭 */
function closed(stream: Writable): Promise<void> {
  return new Promise(resolve => {
    if (stream.closed) {
      resolve()
      return
    }
    stream.once('close', () => resolve())
  })
}

/** 响应体不再使用时立刻取消,避免连接悬着 */
function discardBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {})
  } catch {
    // 取消失败不影响结果
  }
}

function deferredStatus(): {
  promise: Promise<UpdateStatus>
  resolve: (status: UpdateStatus) => void
  reject: (error: unknown) => void
} {
  let resolve!: (status: UpdateStatus) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<UpdateStatus>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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
  const zipUrl = findAssetUrl(assets, DMG_ASSET_NAME)
  const sha256Url = findAssetUrl(assets, SHA256_ASSET_NAME)
  if (!zipUrl || !sha256Url) {
    throw new CheckFailure('最新 Release 缺少更新文件')
  }

  // Release 正文就是更新说明,太长的截断后保存
  const notes =
    typeof payload.body === 'string'
      ? payload.body.slice(0, MAX_RELEASE_NOTES_LENGTH)
      : ''

  return {
    version: `${parsed[0]}.${parsed[1]}.${parsed[2]}`,
    tag,
    name,
    releaseUrl,
    publishedAt,
    assetName: DMG_ASSET_NAME,
    checksumName: SHA256_ASSET_NAME,
    notes,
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
    checksumName: release.checksumName,
    notes: release.notes
  }
}

function resolveDownloadTarget(dir: string, tag: string): string {
  const safeTag = tag.replace(/[^A-Za-z0-9._-]+/g, '-')
  const basePath = join(dir, `ItsukaComic-${safeTag}-mac-arm64.dmg`)
  if (!existsSync(basePath)) return basePath

  for (let suffix = 2; ; suffix++) {
    const candidate = join(
      dir,
      `ItsukaComic-${safeTag}-mac-arm64-${suffix}.dmg`
    )
    if (!existsSync(candidate)) return candidate
  }
}

function parseContentLength(value: string | null): number | null {
  if (value === null) return null
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DownloadCancelled())

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(new DownloadCancelled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}
