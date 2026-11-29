import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync } from 'fs'
import { basename, join } from 'path'
import sharp from 'sharp'
import { archivePageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot } from './helpers/fixtures'
import { writeZip } from './helpers/zip'
import {
  ArchiveSessionManager,
  archiveTempPageName
} from '../src/main/archiveSession'

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#9F4F48' }
  })
    .png()
    .toBuffer()
}

describe('ArchiveSessionManager', () => {
  it('opens and materializes pages in path-natural order', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: 'Chapter 10/001.png', data: await png(3, 3) },
      { name: 'Chapter 2/001.png', data: await png(2, 2) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    expect(info.pageCount).toBe(2)

    const first = await manager.materializePage(info.id, 0)
    expect(first).not.toBeNull()
    expect(basename(first!)).toBe('page-0.png')
    expect(await sharp(first!).metadata()).toMatchObject({
      width: 2,
      height: 2
    })
    manager.close(info.id)
  })

  it('scopes refs to the manager session', async () => {
    const root = makeTempRoot()
    const a = join(root, 'a.cbz')
    const b = join(root, 'b.cbz')
    await writeZip(a, [{ name: '1.png', data: await png(1, 1) }])
    await writeZip(b, [{ name: '1.png', data: await png(1, 1) }])
    const managerA = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions-a')
    })
    const managerB = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions-b')
    })
    const infoA = await managerA.open(a)
    const infoB = await managerB.open(b)

    expect(managerA.hasPage(archivePageRef(infoA.id, 0))).toBe(true)
    expect(managerA.hasPage(archivePageRef(infoB.id, 0))).toBe(false)
    expect(managerA.hasPage(archivePageRef(infoA.id, 1))).toBe(false)
    expect(await managerA.materializePage(infoA.id, 99)).toBeNull()
    managerA.closeAll()
    managerB.closeAll()
  })

  it('removes the temp dir on close and invalidates refs', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(2, 2) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    await manager.materializePage(info.id, 0)
    expect(existsSync(info.tempDir)).toBe(true)

    manager.close(info.id)
    expect(existsSync(info.tempDir)).toBe(false)
    expect(manager.hasPage(archivePageRef(info.id, 0))).toBe(false)
  })

  it('does not materialize pages above the per-page cap', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(20, 20) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions'),
      limits: { maxPageBytes: 8 }
    })
    const info = await manager.open(file)
    expect(await manager.materializePage(info.id, 0)).toBeNull()
    expect(manager.getPageFailure(archivePageRef(info.id, 0))).toBe(
      'page-too-large'
    )
    manager.close(info.id)
    expect(manager.getPageFailure(archivePageRef(info.id, 0))).toBeNull()
  })

  it('does not materialize pages beyond the session byte budget', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: '1.png', data: Buffer.alloc(60) },
      { name: '2.png', data: Buffer.alloc(60) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions'),
      limits: { maxSessionBytes: 100 }
    })
    const info = await manager.open(file)
    expect(await manager.materializePage(info.id, 0)).not.toBeNull()
    expect(manager.getPageFailure(archivePageRef(info.id, 0))).toBeNull()
    expect(await manager.materializePage(info.id, 1)).toBeNull()
    expect(manager.getPageFailure(archivePageRef(info.id, 1))).toBe(
      'session-full'
    )
    expect(manager.getPageFailure(archivePageRef(info.id, 2))).toBeNull()
    expect(manager.getPageFailure('not-a-ref')).toBeNull()
    manager.closeAll()
    expect(manager.getPageFailure(archivePageRef(info.id, 1))).toBeNull()
  })

  it('materializes only requested pages', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: '1.png', data: await png(2, 2) },
      { name: '2.png', data: await png(2, 2) },
      { name: '3.png', data: await png(2, 2) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    await manager.materializePage(info.id, 1)
    expect(readdirSync(info.tempDir)).toEqual(['page-1.png'])
    manager.close(info.id)
  })

  it('deduplicates concurrent materialization of the same page', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(2, 2) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    const [first, second] = await Promise.all([
      manager.materializePage(info.id, 0),
      manager.materializePage(info.id, 0)
    ])
    expect(first).toBe(second)
    expect(readdirSync(info.tempDir)).toEqual(['page-0.png'])
    manager.close(info.id)
  })

  it('serializes extractions when the read limit is one', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: '1.png', data: await png(2, 2) },
      { name: '2.png', data: await png(2, 2) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions'),
      limits: { maxConcurrentReads: 1 }
    })
    const info = await manager.open(file)
    const [first, second] = await Promise.all([
      manager.materializePage(info.id, 0),
      manager.materializePage(info.id, 1)
    ])
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(readdirSync(info.tempDir).sort()).toEqual(['page-0.png', 'page-1.png'])
    manager.close(info.id)
  })

  it('tracks the last page within range and exposes session info', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [
      { name: '1.png', data: await png(1, 1) },
      { name: '2.png', data: await png(1, 1) },
      { name: '3.png', data: await png(1, 1) }
    ])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)
    expect(manager.getInfo(info.id)).toEqual(info)
    expect(manager.getInfo(info.id)).not.toHaveProperty('zip')
    expect(manager.getInfo(info.id)).not.toHaveProperty('pages')

    manager.setLastPageIndex(info.id, 99)
    expect(manager.getLastPageIndex(info.id)).toBe(2)
    manager.setLastPageIndex(info.id, -5)
    expect(manager.getLastPageIndex(info.id)).toBe(0)
    expect(manager.getLastPageIndex('missing')).toBe(0)
    manager.setLastPageIndex('missing', 1)
    manager.close(info.id)
  })

  it('accepts only archive refs for existing pages', async () => {
    const root = makeTempRoot()
    const file = join(root, 'book.cbz')
    await writeZip(file, [{ name: '1.png', data: await png(1, 1) }])
    const manager = new ArchiveSessionManager({
      tempRoot: join(root, 'sessions')
    })
    const info = await manager.open(file)

    expect(manager.hasPage(pdfPageRef('/a.pdf', 0))).toBe(false)
    expect(manager.hasPage('not-a-ref')).toBe(false)
    expect(manager.hasPage(archivePageRef('', 0))).toBe(false)
    expect(manager.hasPage(archivePageRef(info.id, -1))).toBe(false)
    expect(manager.hasPage(archivePageRef(info.id, 0))).toBe(true)
    manager.closeAll()
  })

  it('builds temp names from page index only', () => {
    expect(archiveTempPageName(2, '.PNG')).toBe('page-2.png')
  })
})
