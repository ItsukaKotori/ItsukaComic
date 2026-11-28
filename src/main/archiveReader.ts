import { open as openZip, type Entry } from 'yauzl'
import { MAX_ARCHIVE_ENTRY_BYTES } from '@shared/archive'

/** 按条目名从压缩包读出一张图片;不存在/加密/超限/损坏时返回 null */
export function readArchiveEntry(
  archivePath: string,
  entryName: string
): Promise<Buffer | null> {
  return new Promise(resolveEntry => {
    openZip(archivePath, { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error || !zip) {
        resolveEntry(null)
        return
      }

      let settled = false
      const finish = (value: Buffer | null): void => {
        if (settled) return
        settled = true
        try {
          zip.close()
        } catch {
          // autoClose 可能已经关闭
        }
        resolveEntry(value)
      }

      zip.on('entry', (entry: Entry) => {
        if (entry.fileName !== entryName) {
          zip.readEntry()
          return
        }
        if (entry.isEncrypted() || entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES) {
          finish(null)
          return
        }

        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            finish(null)
            return
          }
          const chunks: Buffer[] = []
          let total = 0
          stream.on('data', (chunk: Buffer) => {
            total += chunk.length
            if (total > MAX_ARCHIVE_ENTRY_BYTES) {
              stream.destroy()
              finish(null)
              return
            }
            chunks.push(chunk)
          })
          stream.on('error', () => finish(null))
          stream.on('end', () => finish(Buffer.concat(chunks)))
        })
      })
      zip.on('end', () => finish(null))
      zip.on('error', () => finish(null))
      zip.readEntry()
    })
  })
}
