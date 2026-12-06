import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

// 发布产物名的漂移保护:打包配置、发布流程和更新检查器必须指向同一个 dmg
const ROOT = resolve(__dirname, '..')

function read(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), 'utf8')
}

describe('release artifact contract', () => {
  it('names the dmg without a version in electron-builder.yml', () => {
    const config = read('electron-builder.yml')
    expect(config).toContain('artifactName: ItsukaComic-mac-arm64.${ext}')
    expect(config).toContain('target: dmg')
  })

  it('uploads and publishes the dmg and its sidecar, never a zip', () => {
    const workflow = read('.github/workflows/build.yml')
    expect(workflow).toContain('dist/ItsukaComic-mac-arm64.dmg')
    expect(workflow).toContain('dist/ItsukaComic-mac-arm64.dmg.sha256')
    expect(workflow).not.toContain('ItsukaComic-mac-arm64.zip')
  })

  it('has the updater resolve the same asset name', () => {
    const service = read('src/main/updateService.ts')
    expect(service).toContain("DMG_ASSET_NAME = 'ItsukaComic-mac-arm64.dmg'")
  })
})
