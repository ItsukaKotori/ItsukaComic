import { createWriteStream, mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { pipeline } from 'stream/promises'
import { ZipFile } from 'yazl'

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

/** 生成一个真实 zip/cbz;条目名可包含目录,内容为任意字符串 */
export async function makeArchive(
  root: string,
  name: string,
  entries: Record<string, string>
): Promise<string> {
  const path = join(root, name)
  const zip = new ZipFile()
  for (const [entryName, content] of Object.entries(entries)) {
    zip.addBuffer(Buffer.from(content), entryName)
  }
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(path))
  return path
}
