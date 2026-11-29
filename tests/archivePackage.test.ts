import { describe, it, expect } from 'vitest'
import { join } from 'path'
import { writeFileSync } from 'fs'
import { makeTempRoot } from './helpers/fixtures'
import { writeZip } from './helpers/zip'
import {
  ArchiveListError,
  isArchiveImagePath,
  openArchiveListing
} from '../src/main/archivePackage'

const png = Buffer.from('png-placeholder')

async function listing(file: string) {
  return openArchiveListing(file)
}

describe('openArchiveListing', () => {
  it('filters hidden, mac metadata and non-image entries', async () => {
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    await writeZip(file, [
      { name: '001.png', data: png },
      { name: '__MACOSX/._001.png', data: png },
      { name: '.hidden/002.png', data: png },
      { name: 'notes.txt', data: 'x' },
      { name: 'Thumbs.db', data: 'x' },
      { name: 'folder/004.PNG', data: png }
    ])
    const result = await listing(file)
    expect(result.entries.map(entry => entry.name)).toEqual([
      '001.png',
      'folder/004.PNG'
    ])
    expect(isArchiveImagePath('../003.png')).toBe(false)
    expect(isArchiveImagePath('/absolute/003.png')).toBe(false)
    result.zip.close()
  })

  it('sorts by full relative path, not basename', async () => {
    const root = makeTempRoot()
    const file = join(root, 'a.cbz')
    await writeZip(file, [
      { name: 'Chapter 10/001.png', data: png },
      { name: 'Chapter 2/002.png', data: png },
      { name: 'Chapter 2/001.png', data: png }
    ])
    const result = await listing(file)
    expect(result.entries.map(entry => entry.name)).toEqual([
      'Chapter 2/001.png',
      'Chapter 2/002.png',
      'Chapter 10/001.png'
    ])
    result.zip.close()
  })

  it('rejects an epub renamed to .zip', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.zip')
    await writeZip(file, [
      { name: 'mimetype', data: 'application/epub+zip', compress: false },
      { name: 'META-INF/container.xml', data: '<container/>' },
      { name: 'OEBPS/1.png', data: png }
    ])
    await expect(listing(file)).rejects.toMatchObject({ reason: 'epub' })
  })

  it('rejects archives with no images', async () => {
    const root = makeTempRoot()
    const file = join(root, 'empty.cbz')
    await writeZip(file, [{ name: 'notes.txt', data: 'x' }])
    await expect(listing(file)).rejects.toMatchObject({ reason: 'no-images' })
  })

  it('enforces the image count limit', async () => {
    const root = makeTempRoot()
    const file = join(root, 'many.cbz')
    await writeZip(file, [
      { name: '1.png', data: png },
      { name: '2.png', data: png },
      { name: '3.png', data: png }
    ])
    await expect(
      openArchiveListing(file, { maxImages: 2 })
    ).rejects.toMatchObject({ reason: 'too-many-entries' })
  })

  it('enforces the entry count override', async () => {
    const root = makeTempRoot()
    const file = join(root, 'many.cbz')
    await writeZip(file, [
      { name: '1.png', data: png },
      { name: '2.png', data: png },
      { name: '3.png', data: png }
    ])
    await expect(
      openArchiveListing(file, { maxEntries: 2 })
    ).rejects.toMatchObject({ reason: 'too-many-entries' })
  })

  it('reports encrypted image entries', async () => {
    const fixture = join(process.cwd(), 'tests/fixtures/encrypted.zip')
    await expect(listing(fixture)).rejects.toMatchObject({ reason: 'encrypted' })
  })

  it('reports corrupt archives', async () => {
    const root = makeTempRoot()
    const file = join(root, 'broken.cbz')
    writeFileSync(file, 'not a zip')
    await expect(listing(file)).rejects.toBeInstanceOf(ArchiveListError)
  })
})
