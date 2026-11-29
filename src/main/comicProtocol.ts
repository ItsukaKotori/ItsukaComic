import { statSync } from 'fs'
import { protocol, net } from 'electron'
import { pathToFileURL } from 'url'
import { parseComicRequest } from './comicRequest'
import { sliceImage } from './imageSlicer'
import { getAssetSlice, resolveAsset } from './pageSource'

const SCHEME = 'comic'

export interface ComicAccess {
  hasPage(ref: string): boolean
  hasCover(ref: string): boolean
}

/** 必须在 app ready 之前调用 */
export function registerComicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { stream: true, supportFetchAPI: true } }
  ])
}

/** app ready 之后调用;access 覆盖库内页面/封面和活跃临时压缩包页面 */
export function installComicProtocol(access: ComicAccess): void {
  protocol.handle(SCHEME, async req => {
    const parsed = parseComicRequest(req.url)
    if ('status' in parsed) {
      return new Response('bad request', { status: parsed.status })
    }

    if (parsed.kind === 'file') {
      if (!access.hasPage(parsed.filePath)) {
        return new Response('forbidden', { status: 403 })
      }
      if (!isFile(parsed.filePath)) {
        return new Response('not found', { status: 404 })
      }
      if (parsed.tile !== undefined) {
        const slice = await sliceImage(parsed.filePath, parsed.tile)
        if (!slice) return new Response('not found', { status: 404 })
        return webpResponse(slice.data)
      }
      return net.fetch(pathToFileURL(parsed.filePath).toString())
    }

    if (!access.hasPage(parsed.ref) && !access.hasCover(parsed.ref)) {
      return new Response('forbidden', { status: 403 })
    }

    if (parsed.tile !== undefined) {
      const slice = await getAssetSlice(
        parsed.ref,
        parsed.tile,
        parsed.width
      )
      if (!slice) return new Response('not found', { status: 404 })
      return new Response(new Uint8Array(slice.data), {
        headers: {
          'content-type': slice.contentType,
          'cache-control': 'public, max-age=3600'
        }
      })
    }

    const resolved = await resolveAsset(
      parsed.ref,
      parsed.width === undefined ? {} : { width: parsed.width }
    )
    if (!resolved || !isFile(resolved.filePath)) {
      return new Response('not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(resolved.filePath).toString())
  })
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function webpResponse(data: Buffer): Response {
  return new Response(new Uint8Array(data), {
    headers: {
      'content-type': 'image/webp',
      'cache-control': 'public, max-age=3600'
    }
  })
}
