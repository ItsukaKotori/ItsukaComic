import { existsSync } from 'fs'
import { protocol, net } from 'electron'
import { pathToFileURL } from 'url'

const SCHEME = 'comic'

/** 必须在 app ready 之前调用 */
export function registerComicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { stream: true, supportFetchAPI: true } }
  ])
}

/** app ready 之后调用 */
export function installComicProtocol(): void {
  protocol.handle(SCHEME, async req => {
    const u = new URL(req.url)
    if (u.host !== 'f') return new Response('bad request', { status: 400 })
    const filePath = decodeURIComponent(u.pathname.slice(1))
    if (!filePath.startsWith('/') || filePath.includes('\0')) {
      return new Response('bad path', { status: 400 })
    }
    if (!existsSync(filePath)) return new Response('not found', { status: 404 })
    return net.fetch(pathToFileURL(filePath).toString())
  })
}
