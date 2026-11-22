import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

export function makeTempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'itsuka-test-'))
}

export function makeDir(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** files 为文件名数组;内容为 1 字节占位(扫描不解码内容) */
export function makeComicDir(root: string, name: string, files: string[]): string {
  const dir = makeDir(root, name)
  for (const f of files) writeFileSync(join(dir, f), 'x')
  return dir
}

export function pathsOf(comics: { folderPath: string }[]): string[] {
  return comics.map(c => c.folderPath)
}
