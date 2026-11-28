import { statSync } from 'fs'
import { protocol, net } from 'electron'
import { pathToFileURL } from 'url'
import { parseComicRequest } from './comicRequest'
import { sliceImage } from './imageSlicer'

const SCHEME = 'comic'

/** 必须在 app ready 之前调用 */
export function registerComicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { stream: true, supportFetchAPI: true } }
  ])
}

/** app ready 之后调用;isAllowed 限定为库内图片路径 */
export function installComicProtocol(isAllowed: (filePath: string) => boolean): void {
  protocol.handle(SCHEME, async req => {
    const parsed = parseComicRequest(req.url)
    if ('status' in parsed) return new Response('bad request', { status: parsed.status })
    if (!isAllowed(parsed.filePath)) return new Response('forbidden', { status: 403 })
    try {
      if (!statSync(parsed.filePath).isFile()) {
        return new Response('not found', { status: 404 })
      }
    } catch {
      return new Response('not found', { status: 404 })
    }

    if (parsed.tile !== undefined) {
      const slice = await sliceImage(parsed.filePath, parsed.tile)
      if (!slice) return new Response('not found', { status: 404 })
      return new Response(new Uint8Array(slice.data), {
        headers: {
          'content-type': slice.contentType,
          'cache-control': 'public, max-age=3600'
        }
      })
    }

    return net.fetch(pathToFileURL(parsed.filePath).toString())
  })
}
