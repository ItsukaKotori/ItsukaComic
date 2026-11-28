import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { LibraryStore, isInside } from '../src/main/libraryStore'
import { parseArchivePagePath } from '@shared/archive'
import { scanArchive, scanComicFolder, type ScannedComic } from '../src/main/scannerService'
import { makeTempRoot, makeComicDir, makeArchive } from './helpers/fixtures'

let root: string
let file: string
let dbFile: string

function scanned(folderPath: string, images: string[]): ScannedComic {
  return { folderPath, title: folderPath.split('/').pop()!, imagePaths: images }
}

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'library.json')
  dbFile = join(root, 'library.sqlite')
})

function resetDb(): void {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${dbFile}${suffix}`, { force: true })
  }
}

function legacyRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    folderPath: '/r/A',
    title: 'A',
    coverPath: null,
    imagePaths: [],
    pageCount: 0,
    lastPageIndex: 0,
    progress: 0,
    lastReadAt: null,
    isFinished: false,
    isMissing: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('加载', () => {
  it('文件不存在时为空库', () => {
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [] })
  })
  it('损坏文件被移为 .corrupt-* 并空库启动', () => {
    writeFileSync(file, '{not json')
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot().comics).toEqual([])
    expect(existsSync(file)).toBe(false)
    const files = readdirSync(root)
    expect(files.some(f => f.startsWith('library.json.corrupt-'))).toBe(true)
  })
  it('合法数据正常读回', () => {
    const ok = { version: 1, watchedFolders: ['/a'], comics: [] }
    writeFileSync(file, JSON.stringify(ok))
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot().watchedFolders).toEqual(['/a'])
  })
  it('结构无效的记录视为损坏并空库启动', () => {
    const validRecord = {
      folderPath: '/r/A',
      title: 'A',
      coverPath: null,
      imagePaths: [],
      pageCount: 0,
      lastPageIndex: 0,
      progress: 0,
      lastReadAt: null,
      isFinished: false,
      isMissing: false,
      addedAt: 'x'
    }
    const badCases = [
      { version: 1, watchedFolders: [], comics: [{}] },
      { version: 1, watchedFolders: [], comics: [null] },
      {
        version: 1,
        watchedFolders: [],
        comics: [
          {
            ...validRecord,
            imagePaths: 'nope'
          }
        ]
      },
      { version: 1, watchedFolders: [123], comics: [] },
      { version: 1, watchedFolders: [], comics: [{ ...validRecord, customTitle: 123 }] },
      { version: 1, watchedFolders: [], comics: [{ ...validRecord, author: {} }] }
    ]
    for (const bad of badCases) {
      resetDb()
      writeFileSync(file, JSON.stringify(bad))
      const store = new LibraryStore(dbFile)
      expect(() => store.getSnapshot()).not.toThrow()
      expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [] })
      expect(readdirSync(root).some(f => f.startsWith('library.json.corrupt-'))).toBe(true)
      store.close()
      for (const f of readdirSync(root)) {
        if (f.startsWith('library.json.corrupt-')) rmSync(join(root, f))
      }
    }
  })
  it('旧库记录缺少自定义书名/作者时补默认值', () => {
    const legacy = {
      version: 1,
      watchedFolders: ['/r'],
      comics: [
        {
          folderPath: '/r/A',
          title: 'A',
          coverPath: null,
          imagePaths: [],
          pageCount: 0,
          lastPageIndex: 0,
          progress: 0,
          lastReadAt: null,
          isFinished: false,
          isMissing: false,
          addedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    }
    writeFileSync(file, JSON.stringify(legacy))
    const [comic] = new LibraryStore(dbFile).getSnapshot().comics
    expect(comic.customTitle).toBeNull()
    expect(comic.author).toBe('')
  })

  it('迁移成功后旧 JSON 改名备份，已有数据库不重复导入', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        watchedFolders: ['/r'],
        comics: [legacyRecord()]
      })
    )
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['A'])
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(root).some(f => f.startsWith('library.json.migrated-'))).toBe(
      true
    )

    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        watchedFolders: ['/r'],
        comics: [legacyRecord({ title: 'B' })]
      })
    )
    const reloaded = new LibraryStore(dbFile)
    expect(reloaded.getSnapshot().comics.map(c => c.title)).toEqual(['A'])
  })
})

describe('快照与打开', () => {
  it('快照不包含 imagePaths，getComic 返回页路径', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/2.webp', '/r/A/1.webp'])], ['/r'])

    const [summary] = store.getSnapshot().comics
    expect('imagePaths' in summary).toBe(false)
    expect(summary.pageCount).toBe(2)

    const full = store.getComic('/r/A')
    expect(full?.imagePaths).toEqual(['/r/A/2.webp', '/r/A/1.webp'])
    expect(store.getComic('/r/none')).toBeNull()
  })
})

describe('封面', () => {
  it('只允许设置本漫画内的页并持久化', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    store.applyScan([scanned('/r/B', ['/r/B/1.webp'])], ['/r'])

    expect(store.setComicCover('/r/A', '/r/B/1.webp')).toBe(false)
    expect(store.setComicCover('/r/none', '/r/A/1.webp')).toBe(false)
    expect(store.setComicCover('/r/A', '/r/A/2.webp')).toBe(true)
    expect(
      store.getSnapshot().comics.find(comic => comic.folderPath === '/r/A')?.coverPath
    ).toBe('/r/A/2.webp')
    expect(
      new LibraryStore(dbFile)
        .getSnapshot()
        .comics.find(comic => comic.folderPath === '/r/A')?.coverPath
    ).toBe('/r/A/2.webp')
  })

  it('重扫保留仍存在的自定义封面，页消失时回退第一页', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    expect(store.setComicCover('/r/A', '/r/A/2.webp')).toBe(true)

    store.applyScan(
      [scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp', '/r/A/3.webp'])],
      ['/r']
    )
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/2.webp')

    store.applyScan([scanned('/r/A', ['/r/A/3.webp'])], ['/r'])
    expect(store.getSnapshot().comics[0].coverPath).toBe('/r/A/3.webp')
  })
})

describe('监控文件夹', () => {
  it('添加去重、移除生效、持久化到磁盘', () => {
    const store = new LibraryStore(dbFile)
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/more')
    expect(store.getSnapshot().watchedFolders).toEqual(['/comics', '/more'])
    store.removeWatchedFolder('/comics')
    const reloaded = new LibraryStore(dbFile)
    expect(reloaded.getSnapshot().watchedFolders).toEqual(['/more'])
  })
})

describe('applyScan', () => {
  it('新漫画入库且封面为第一张图', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/2.webp', '/r/A/1.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.title).toBe('A')
    expect(comic.customTitle).toBeNull()
    expect(comic.author).toBe('')
    expect(comic.coverPath).toBe('/r/A/2.webp')
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
    expect(comic.addedAt).toBeTruthy()
  })
  it('重复扫描按路径 upsert,不清空进度', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 5, 0.5, false)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(5)
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
  })
  it('受影响范围内缺席的记录置 isMissing,记录保留', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.isMissing).toBe(true)
    expect(store.getSnapshot().comics).toHaveLength(1)
  })
  it('其他根目录下的记录不受影响', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([scanned('/other/B', ['/other/B/1.webp'])], ['/other'])
    const a = store.getSnapshot().comics.find(c => c.title === 'A')!
    expect(a.isMissing).toBe(false)
  })
  it('文件夹恢复后清 isMissing', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.getSnapshot().comics[0].isMissing).toBe(false)
  })

  it('重复扫描保留自定义书名和作者', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateComic('/r/A', { customTitle: '银河英雄传说', author: '田中芳树' })
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.customTitle).toBe('银河英雄传说')
    expect(comic.author).toBe('田中芳树')
  })
  it('受影响目录下仍存在且有图片的子漫画不置 isMissing', () => {
    const fsRoot = makeTempRoot()
    const parent = makeComicDir(fsRoot, 'Parent', ['1.webp'])
    const child = makeComicDir(parent, 'Child', ['2.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(parent, [join(parent, '1.webp')]),
        scanned(child, [join(child, '2.webp')])
      ],
      [fsRoot]
    )
    store.applyScan([scanned(parent, [join(parent, '1.webp')])], [parent])
    const childRecord = store.getSnapshot().comics.find(c => c.folderPath === child)!
    expect(childRecord.isMissing).toBe(false)
  })
})

describe('saveProgress', () => {
  it('写入进度并 clamp、更新 lastReadAt、落盘', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 3, 1.5, true)
    const reloaded = new LibraryStore(dbFile)
    const [comic] = reloaded.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(3)
    expect(comic.progress).toBe(1)
    expect(comic.isFinished).toBe(true)
    expect(comic.lastReadAt).not.toBeNull()
  })
  it('未知文件夹无操作不抛错', () => {
    const store = new LibraryStore(dbFile)
    expect(() => store.saveProgress('/none', 1, 0.5, false)).not.toThrow()
  })
})

describe('updateComic', () => {
  it('写入自定义书名/作者、去空格并持久化', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateComic('/r/A', { customTitle: ' 银河英雄传说 ', author: ' 田中芳树 ' })
    const reloaded = new LibraryStore(dbFile)
    const [comic] = reloaded.getSnapshot().comics
    expect(comic.customTitle).toBe('银河英雄传说')
    expect(comic.author).toBe('田中芳树')
  })

  it('空书名回到 null，作者可清空', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateComic('/r/A', { customTitle: '临时', author: '某人' })
    store.updateComic('/r/A', { customTitle: '   ', author: '' })
    const [comic] = store.getSnapshot().comics
    expect(comic.customTitle).toBeNull()
    expect(comic.author).toBe('')
  })

  it('未知文件夹不抛错', () => {
    const store = new LibraryStore(dbFile)
    expect(() =>
      store.updateComic('/none', { customTitle: 'x', author: 'y' })
    ).not.toThrow()
  })
})

describe('relinkComic', () => {
  it('保留进度、元数据与读完状态，更新路径', () => {
    const fsRoot = makeTempRoot()
    const oldDir = makeComicDir(fsRoot, 'Old', ['1.webp', '2.webp', '3.webp'])
    const newDir = makeComicDir(fsRoot, 'New', ['10.webp', '2.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.addWatchedFolder(fsRoot)
    store.applyScan(
      [
        scanned(oldDir, [
          join(oldDir, '1.webp'),
          join(oldDir, '2.webp'),
          join(oldDir, '3.webp')
        ])
      ],
      [fsRoot]
    )
    store.updateComic(oldDir, { customTitle: '银河英雄传说', author: '田中芳树' })
    store.saveProgress(oldDir, 2, 1, true)
    const before = store.getSnapshot().comics[0]
    const { addedAt, lastReadAt } = before
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('ok')

    const [comic] = store.getSnapshot().comics
    expect(comic.folderPath).toBe(newDir)
    expect(comic.title).toBe('New')
    expect(comic.coverPath).toBe(join(newDir, '2.webp'))
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
    expect(comic.customTitle).toBe('银河英雄传说')
    expect(comic.author).toBe('田中芳树')
    expect(comic.addedAt).toBe(addedAt)
    expect(comic.lastReadAt).toBe(lastReadAt)
    expect(comic.lastPageIndex).toBe(1)
    expect(comic.progress).toBe(1)
    expect(comic.isFinished).toBe(true)
    expect(store.hasImage(join(newDir, '2.webp'))).toBe(true)
    expect(store.hasImage(join(oldDir, '1.webp'))).toBe(false)
    expect(
      new LibraryStore(join(fsRoot, 'library.sqlite')).getSnapshot().comics[0].folderPath
    ).toBe(newDir)
  })

  it('未读完时按新页数重算进度', () => {
    const fsRoot = makeTempRoot()
    const oldDir = makeComicDir(fsRoot, 'Old', [
      '1.webp',
      '2.webp',
      '3.webp',
      '4.webp',
      '5.webp'
    ])
    const newDir = makeComicDir(fsRoot, 'New', ['1.webp', '2.webp', '3.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(
          oldDir,
          ['1.webp', '2.webp', '3.webp', '4.webp', '5.webp'].map(name =>
            join(oldDir, name)
          )
        )
      ],
      [fsRoot]
    )
    store.saveProgress(oldDir, 1, 0.25, false)
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('ok')
    const [comic] = store.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(1)
    expect(comic.progress).toBe(0.5)
    expect(comic.isFinished).toBe(false)
  })

  it('压缩包重定位保留进度并替换合成页路径', async () => {
    const fsRoot = makeTempRoot()
    const oldCbz = await makeArchive(fsRoot, 'Old.cbz', {
      '1.webp': 'x',
      '2.webp': 'x',
      '3.webp': 'x'
    })
    const newCbz = await makeArchive(fsRoot, 'New.cbz', {
      '10.webp': 'x',
      '9.webp': 'x'
    })
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    const oldScanned = (await scanArchive(oldCbz))!
    store.applyScan([oldScanned], [fsRoot])
    store.updateComic(oldCbz, { customTitle: '压缩包', author: '作者' })
    store.saveProgress(oldCbz, 2, 1, true)
    rmSync(oldCbz)
    store.applyScan([], [fsRoot])
    expect(store.getSnapshot().comics[0].isMissing).toBe(true)

    const newScanned = (await scanArchive(newCbz))!
    expect(store.relinkComic(oldCbz, newScanned)).toBe('ok')

    const summary = store.getSnapshot().comics[0]
    expect(summary.folderPath).toBe(newCbz)
    expect(summary.title).toBe('New')
    expect(summary.customTitle).toBe('压缩包')
    expect(summary.author).toBe('作者')
    expect(summary.isMissing).toBe(false)
    expect(summary.isFinished).toBe(true)
    expect(summary.pageCount).toBe(2)

    const full = store.getComic(newCbz)!
    expect(
      full.imagePaths.map(path => parseArchivePagePath(path)?.entryName)
    ).toEqual(['9.webp', '10.webp'])
    expect(store.hasImage(full.imagePaths[0])).toBe(true)
    expect(store.hasImage(oldScanned.imagePaths[0])).toBe(false)
  })

  it('目标已是另一本漫画时拒绝', () => {
    const fsRoot = makeTempRoot()
    const oldDir = makeComicDir(fsRoot, 'Old', ['1.webp'])
    const newDir = makeComicDir(fsRoot, 'New', ['2.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan([scanned(oldDir, [join(oldDir, '1.webp')])], [fsRoot])
    store.applyScan([scanned(newDir, [join(newDir, '2.webp')])], [fsRoot])
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('duplicate')
    expect(store.getSnapshot().comics).toHaveLength(2)
    expect(store.getSnapshot().comics.find(c => c.folderPath === oldDir)?.isMissing).toBe(
      true
    )
  })

  it('正常漫画、未知记录和无图片目标不处理', () => {
    const fsRoot = makeTempRoot()
    const dir = makeComicDir(fsRoot, 'A', ['1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan([scanned(dir, [join(dir, '1.webp')])], [fsRoot])
    const target = scanComicFolder(dir)!

    expect(store.relinkComic(dir, target)).toBe('not-missing')
    expect(store.relinkComic('/nope', target)).toBe('not-found')

    const fake = new LibraryStore(dbFile)
    fake.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    fake.applyScan([], ['/r'])
    expect(
      fake.relinkComic('/r/A', { folderPath: '/r/B', title: 'B', imagePaths: [] })
    ).toBe('no-images')
    expect(fake.getSnapshot().comics[0].isMissing).toBe(true)
  })
})

describe('removeComic / removeMissingComics', () => {
  it('只移除丢失记录并持久化', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/A', ['/r/A/1.webp']),
        scanned('/r/B', ['/r/B/1.webp'])
      ],
      ['/r']
    )
    store.applyScan([scanned('/r/B', ['/r/B/1.webp'])], ['/r'])

    expect(store.removeComic('/r/B')).toBe(false)
    expect(store.removeComic('/r/A')).toBe(true)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['B'])
    expect(store.hasImage('/r/A/1.webp')).toBe(false)
    expect(new LibraryStore(dbFile).getSnapshot().comics.map(c => c.title)).toEqual(['B'])
  })

  it('清理全部丢失记录，正常漫画保留', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/A', ['/r/A/1.webp']),
        scanned('/r/B', ['/r/B/1.webp'])
      ],
      ['/r']
    )
    store.applyScan([scanned('/r/B', ['/r/B/1.webp'])], ['/r'])

    expect(store.removeMissingComics()).toBe(1)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['B'])
    expect(store.hasImage('/r/A/1.webp')).toBe(false)
    expect(store.hasImage('/r/B/1.webp')).toBe(true)
    expect(store.removeMissingComics()).toBe(0)
  })
})

describe('removeWatchedFolder 清理记录', () => {
  it('移除根目录时清理其下记录，保留其他根', () => {
    const store = new LibraryStore(dbFile)
    store.addWatchedFolder('/r')
    store.addWatchedFolder('/other')
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([scanned('/other/B', ['/other/B/1.webp'])], ['/other'])

    expect(store.removeWatchedFolder('/r')).toBe(1)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['B'])
    expect(store.hasImage('/r/A/1.webp')).toBe(false)
    expect(store.hasImage('/other/B/1.webp')).toBe(true)
    expect(new LibraryStore(dbFile).getSnapshot().watchedFolders).toEqual(['/other'])
  })

  it('仍被其他监控根覆盖的记录保留', () => {
    const store = new LibraryStore(dbFile)
    store.addWatchedFolder('/r')
    store.addWatchedFolder('/r/nested')
    store.applyScan(
      [
        scanned('/r/A', ['/r/A/1.webp']),
        scanned('/r/nested/B', ['/r/nested/B/1.webp'])
      ],
      ['/r']
    )

    expect(store.removeWatchedFolder('/r')).toBe(1)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['B'])
    expect(store.getSnapshot().watchedFolders).toEqual(['/r/nested'])
  })
})

describe('isInside', () => {
  it('相等、子路径、兄弟路径', () => {
    expect(isInside('/r/A', '/r')).toBe(true)
    expect(isInside('/r', '/r')).toBe(true)
    expect(isInside('/rA', '/r')).toBe(false)
    expect(isInside('/other/A', '/r')).toBe(false)
  })
})

describe('hasImage', () => {
  it('仅库内当前图片路径允许访问', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    expect(store.hasImage('/r/A/1.webp')).toBe(true)
    expect(store.hasImage('/r/A/2.webp')).toBe(true)
    expect(store.hasImage('/etc/passwd')).toBe(false)

    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.hasImage('/r/A/1.webp')).toBe(true)
    expect(store.hasImage('/r/A/2.webp')).toBe(false)
  })
})
