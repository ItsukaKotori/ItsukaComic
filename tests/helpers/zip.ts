import { createWriteStream } from 'fs'
import { ZipFile } from 'yazl'

export function writeZip(
  filePath: string,
  entries: Array<{ name: string; data: string | Buffer; compress?: boolean }>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile()
    const output = createWriteStream(filePath)
    output.on('close', () => resolve())
    output.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)
    for (const entry of entries) {
      const data = typeof entry.data === 'string' ? Buffer.from(entry.data) : entry.data
      zip.addBuffer(data, entry.name, { compress: entry.compress ?? true })
    }
    zip.end()
  })
}
