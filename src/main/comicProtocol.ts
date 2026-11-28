import { statSync } from 'fs'
import { protocol, net } from 'electron'
import { pathToFileURL } from 'url'
import { archiveEntryContentType, makeArchivePagePath } from '@shared/archive'
import { readArchiveEntry } from './archiveReader'
import { parseComicRequest } from './comicRequest'

const SCHEME = 'comic'

/** 必须在 app ready 之前调用 */
export function registerComicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { stream: true, supportFetchAPI: true } }
  ])
}

/** app ready 之后调用;isAllowed 限定为库内图片路径或压缩包内页路径 */
export function installComicProtocol(isAllowed: (filePath: string) => boolean): void {
  protocol.handle(SCHEME, async req => {
    const parsed = parseComicRequest(req.url)
    if ('status' in parsed) return new Response('bad request', { status: parsed.status })

    if ('filePath' in parsed) {
      if (!isAllowed(parsed.filePath)) return new Response('forbidden', { status: 403 })
      try {
        if (!statSync(parsed.filePath).isFile()) {
          return new Response('not found', { status: 404 })
        }
      } catch {
        return new Response('not found', { status: 404 })
      }
      return net.fetch(pathToFileURL(parsed.filePath).toString())
    }

    const pagePath = makeArchivePagePath(parsed.archivePath, parsed.entryName)
    if (!isAllowed(pagePath)) return new Response('forbidden', { status: 403 })
    try {
      if (!statSync(parsed.archivePath).isFile()) {
        return new Response('not found', { status: 404 })
      }
    } catch {
      return new Response('not found', { status: 404 })
    }
    const data = await readArchiveEntry(parsed.archivePath, parsed.entryName)
    if (!data) return new Response('not found', { status: 404 })
    return new Response(data, {
      headers: { 'content-type': archiveEntryContentType(parsed.entryName) }
    })
  })
}
