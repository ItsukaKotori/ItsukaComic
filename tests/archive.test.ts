import { describe, it, expect } from 'vitest'
import {
  archiveEntryContentType,
  isArchivePath,
  makeArchivePagePath,
  MAX_ARCHIVE_ENTRY_BYTES,
  parseArchivePagePath
} from '@shared/archive'

describe('isArchivePath', () => {
  it('识别 cbz/zip，大小写不敏感', () => {
    expect(isArchivePath('/x/a.cbz')).toBe(true)
    expect(isArchivePath('/x/a.ZIP')).toBe(true)
    expect(isArchivePath('/x/a.cbr')).toBe(false)
    expect(isArchivePath('/x/a.pdf')).toBe(false)
    expect(isArchivePath('/x/folder.cbz/')).toBe(false)
  })
})

describe('archive page path', () => {
  it('生成并解析含特殊字符的路径', () => {
    const archive = '/tmp/漫画 #1.cbz'
    const entry = 'chapter/001 #.jpg'
    const page = makeArchivePagePath(archive, entry)
    expect(page.startsWith('zip:')).toBe(true)
    expect(parseArchivePagePath(page)).toEqual({
      archivePath: archive,
      entryName: entry
    })
  })

  it('非法输入返回 null', () => {
    expect(parseArchivePagePath('file:/a')).toBeNull()
    expect(parseArchivePagePath('zip:')).toBeNull()
    expect(parseArchivePagePath('zip:%2Ftmp%2Fa.cbz')).toBeNull()
    expect(parseArchivePagePath('zip:%2Ftmp%2Fa.cbz#')).toBeNull()
    expect(parseArchivePagePath('zip:%E0%A4%A#1.jpg')).toBeNull()
    expect(parseArchivePagePath('zip:relative#1.jpg')).toBeNull()
    expect(parseArchivePagePath('zip:%2Ftmp%2Fa.cbz#1%00.jpg')).toBeNull()
  })

  it('单条解压上限为正数', () => {
    expect(MAX_ARCHIVE_ENTRY_BYTES).toBeGreaterThan(0)
  })
})

describe('archiveEntryContentType', () => {
  it('按扩展名返回图片类型', () => {
    expect(archiveEntryContentType('a.webp')).toBe('image/webp')
    expect(archiveEntryContentType('A.JPG')).toBe('image/jpeg')
    expect(archiveEntryContentType('a.jpeg')).toBe('image/jpeg')
    expect(archiveEntryContentType('a.png')).toBe('image/png')
    expect(archiveEntryContentType('a.gif')).toBe('image/gif')
    expect(archiveEntryContentType('a.txt')).toBe('application/octet-stream')
  })
})
