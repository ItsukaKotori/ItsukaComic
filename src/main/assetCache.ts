import { createHash, randomBytes } from 'crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let cacheDirectory = join(tmpdir(), 'itsuka-asset-cache')
const inFlight = new Map<string, Promise<string>>()

export function configureAssetCache(dir: string): void {
  cacheDirectory = dir
}

export function assetCacheDir(): string {
  return cacheDirectory
}

export async function cachedWebp(
  keyParts: Array<string | number>,
  produce: () => Promise<Buffer>
): Promise<string> {
  const key = createHash('sha256').update(keyParts.join('\0')).digest('hex')
  const target = join(cacheDirectory, `${key}.webp`)
  if (existsSync(target)) return target

  const pending = inFlight.get(target)
  if (pending) return pending

  const task = (async (): Promise<string> => {
    mkdirSync(cacheDirectory, { recursive: true })
    const data = await produce()
    const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(temp, data)
    renameSync(temp, target)
    return target
  })()

  inFlight.set(target, task)
  try {
    return await task
  } finally {
    inFlight.delete(target)
  }
}

export function clearAssetCache(): void {
  rmSync(cacheDirectory, { recursive: true, force: true })
}
