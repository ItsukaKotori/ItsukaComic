import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { LibraryStore, isInside } from '../src/main/libraryStore'
import {
  scanComicFolder,
  scanSeriesFolder,
  scanWatchedRoot,
  type ScannedComic
} from '../src/main/scannerService'
import { epubCoverRef, epubPageRef, pdfPageRef } from '@shared/pageRef'
import { makeTempRoot, makeComicDir, makeDir } from './helpers/fixtures'

let root: string
let file: string
let dbFile: string

function scanned(
  folderPath: string,
  images: string[],
  seriesPath = dirname(folderPath),
  overrides: Partial<ScannedComic> = {}
): ScannedComic {
  return {
    folderPath,
    seriesPath,
    title: folderPath.split('/').pop()!,
    imagePaths: images,
    pageCount: images.length,
    kind: 'images',
    epubMode: null,
    coverPath: images[0] ?? null,
    issue: null,
    metadata: { year: null, author: '', tags: [] },
    ...overrides
  }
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

function readSeriesIdentity(
  dbPath: string,
  seriesPath: string
): { series_id: string | null; folder_id: string | null } | undefined {
  const db = new DatabaseSync(dbPath)
  const row = db
    .prepare('SELECT series_id, folder_id FROM series WHERE series_path = ?')
    .get(seriesPath) as
    | { series_id: string | null; folder_id: string | null }
    | undefined
  db.close()
  return row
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
    expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [], series: [] })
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
      expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [], series: [] })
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
      fake.relinkComic('/r/A', scanned('/r/B', [], '/r'))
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

  it('deletes the zero-volume series row and its tags when the last missing volume is removed', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [scanned('/r/Series/Vol 1', ['/r/Series/Vol 1/1.webp'], '/r/Series')],
      ['/r']
    )
    store.updateSeries('/r/Series', { tags: ['清理'], tagsMode: 'manual' })
    store.applyScan([], ['/r'])

    expect(store.removeComic('/r/Series/Vol 1')).toBe(true)

    expect(store.getSeriesMetadata('/r/Series')).toBeNull()
    expect(readSeriesIdentity(dbFile, '/r/Series')).toBeUndefined()
    expect(seriesTagRows(dbFile, '/r/Series')).toEqual([])
    expect(store.getSnapshot().series).toEqual([])
    store.close()
  })
})

describe('removeWatchedFolder 清理记录', () => {
  it('移除根目录时清理其下记录，保留其他根', () => {
    const store = new LibraryStore(dbFile)
    store.addWatchedFolder('/r')
    store.addWatchedFolder('/other')
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([scanned('/other/B', ['/other/B/1.webp'])], ['/other'])
    store.updateSeries('/r', { tags: ['清理'], tagsMode: 'manual' })

    expect(store.removeWatchedFolder('/r')).toBe(1)
    expect(store.getSnapshot().comics.map(c => c.title)).toEqual(['B'])
    expect(store.hasImage('/r/A/1.webp')).toBe(false)
    expect(store.hasImage('/other/B/1.webp')).toBe(true)
    expect(readSeriesIdentity(dbFile, '/r')).toBeUndefined()
    expect(seriesTagRows(dbFile, '/r')).toEqual([])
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


function makeV1Db(
  dbFile: string,
  watchedFolders: string[],
  comics: {
    folderPath: string
    title: string
    progress?: number
    lastPageIndex?: number
    isFinished?: boolean
    customTitle?: string | null
    author?: string
    addedAt?: string
  }[]
): void {
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE watched_folders (path TEXT PRIMARY KEY);
    CREATE TABLE comics (
      folder_path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT '',
      cover_path TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      last_page_index INTEGER NOT NULL DEFAULT 0,
      progress REAL NOT NULL DEFAULT 0,
      last_read_at TEXT,
      is_finished INTEGER NOT NULL DEFAULT 0,
      is_missing INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL
    );
    CREATE TABLE comic_pages (
      folder_path TEXT NOT NULL,
      page_index INTEGER NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (folder_path, page_index)
    );
    PRAGMA user_version = 1;
  `)
  const folder = db.prepare('INSERT INTO watched_folders(path) VALUES (?)')
  const comic = db.prepare(`
    INSERT INTO comics (
      folder_path, title, custom_title, author, cover_path, page_count,
      last_page_index, progress, last_read_at, is_finished, is_missing, added_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `)
  for (const path of watchedFolders) folder.run(path)
  for (const item of comics) {
    comic.run(
      item.folderPath,
      item.title,
      item.customTitle ?? null,
      item.author ?? '',
      null,
      10,
      item.lastPageIndex ?? 0,
      item.progress ?? 0,
      null,
      item.isFinished ? 1 : 0,
      item.addedAt ?? '2026-01-01T00:00:00.000Z'
    )
  }
  db.close()
}

describe('series grouping and migration', () => {
  it('applyScan groups volumes under their series', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/SeriesA/Vol 2', ['/r/SeriesA/Vol 2/1.webp'], '/r/SeriesA'),
        scanned('/r/SeriesA/Vol 1', ['/r/SeriesA/Vol 1/1.webp'], '/r/SeriesA')
      ],
      ['/r']
    )
    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe('/r/SeriesA')
    expect(snapshot.series[0].title).toBe('SeriesA')
    expect(snapshot.series[0].volumes.map(v => v.title)).toEqual(['Vol 1', 'Vol 2'])
    expect(snapshot.comics.every(c => c.seriesPath === '/r/SeriesA')).toBe(true)
  })

  it('rescan preserves a custom series title and author', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', { customTitle: ' 海境物语 ', author: ' 作者甲 ' })
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const series = store.getSnapshot().series[0]
    expect(series.customTitle).toBe('海境物语')
    expect(series.author).toBe('作者甲')
  })

  it('v1 migration groups sibling comics and replaces volume watch roots', () => {
    makeV1Db(
      dbFile,
      ['/r/A', '/r/B'],
      [
        { folderPath: '/r/A', title: 'A', progress: 0.5, lastPageIndex: 3 },
        { folderPath: '/r/B', title: 'B', isFinished: true, progress: 1 }
      ]
    )
    const store = new LibraryStore(dbFile)
    const snapshot = store.getSnapshot()
    expect(snapshot.watchedFolders).toEqual(['/r'])
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe('/r')
    expect(snapshot.series[0].volumes.map(v => v.title)).toEqual(['A', 'B'])
    expect(snapshot.comics.find(v => v.title === 'A')?.progress).toBe(0.5)
    expect(snapshot.comics.find(v => v.title === 'B')?.isFinished).toBe(true)
  })

  it('v1 migration without a watched volume root keeps the parent series', () => {
    makeV1Db(dbFile, ['/r'], [{ folderPath: '/r/A', title: 'A', customTitle: '单卷名' }])
    const store = new LibraryStore(dbFile)
    const snapshot = store.getSnapshot()
    expect(snapshot.watchedFolders).toEqual(['/r'])
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe('/r')
    expect(snapshot.series[0].customTitle).toBe('单卷名')
    expect(snapshot.series[0].volumes).toHaveLength(1)
  })

  it('a watched comic folder migrates as its own single-volume series', () => {
    makeV1Db(dbFile, ['/r/A'], [{ folderPath: '/r/A', title: 'A', customTitle: '单卷名' }])
    const store = new LibraryStore(dbFile)
    const snapshot = store.getSnapshot()
    expect(snapshot.series[0].seriesPath).toBe('/r/A')
    expect(snapshot.series[0].customTitle).toBe('单卷名')
  })

  it('updateSeries trims and clears metadata', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', { customTitle: ' 海境 ', author: ' 作者甲 ' })
    expect(store.getSnapshot().series[0].customTitle).toBe('海境')
    store.updateSeries('/r', { customTitle: '   ', author: '' })
    expect(store.getSnapshot().series[0].customTitle).toBeNull()
    expect(store.getSnapshot().series[0].author).toBe('')
  })

  it('removing the last volume removes the series row', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    expect(store.getSnapshot().comics[0].isMissing).toBe(true)
    expect(store.removeComic('/r/A')).toBe(true)
    expect(store.getSnapshot().series).toEqual([])
  })
})


describe('relink series ownership and cover preservation', () => {
  it('keeps the series path and metadata after relinking outside the series and rescanning', () => {
    const fsRoot = makeTempRoot()
    const seriesDir = makeDir(fsRoot, 'Series')
    const oldDir = makeComicDir(seriesDir, 'Vol1', ['1.webp'])
    const newDir = makeComicDir(fsRoot, 'Other', ['1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.addWatchedFolder(fsRoot)
    store.applyScan(
      [scanned(oldDir, [join(oldDir, '1.webp')], seriesDir)],
      [fsRoot]
    )
    store.updateSeries(seriesDir, { customTitle: '海境物语', author: '作者甲' })
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [seriesDir])

    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('ok')
    store.applyScan(
      [scanned(newDir, [join(newDir, '1.webp')], fsRoot)],
      [fsRoot]
    )

    const comic = store.getSnapshot().comics[0]
    expect(comic.folderPath).toBe(newDir)
    expect(comic.seriesPath).toBe(seriesDir)
    expect(comic.isMissing).toBe(false)
    expect(
      store.getSnapshot().series.find(item => item.seriesPath === seriesDir)?.customTitle
    ).toBe('海境物语')
  })

  it('preserves a custom cover when the new folder has the same page name', () => {
    const fsRoot = makeTempRoot()
    const oldDir = makeComicDir(fsRoot, 'Old', ['1.webp', '2.webp', '3.webp'])
    const newDir = makeComicDir(fsRoot, 'New', ['3.webp', '1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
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
    expect(store.setComicCover(oldDir, join(oldDir, '3.webp'))).toBe(true)
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('ok')
    expect(store.getSnapshot().comics[0].coverPath).toBe(join(newDir, '3.webp'))
  })
})

describe('v1 migration watched roots', () => {
  it('does not add the series parent when an existing root already covers it', () => {
    makeV1Db(
      dbFile,
      ['/comics'],
      [
        { folderPath: '/comics/SeriesA/Vol1', title: 'Vol1' },
        { folderPath: '/comics/SeriesA/Vol2', title: 'Vol2' }
      ]
    )
    const snapshot = new LibraryStore(dbFile).getSnapshot()
    expect(snapshot.watchedFolders).toEqual(['/comics'])
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe('/comics/SeriesA')
  })
})


function makeV2Db(
  dbFile: string,
  seriesPath: string,
  volumes: { folderPath: string; title: string; pageCount?: number }[]
): void {
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE watched_folders (path TEXT PRIMARY KEY);
    CREATE TABLE series (
      series_path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE comics (
      folder_path TEXT PRIMARY KEY,
      series_path TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT '',
      cover_path TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      last_page_index INTEGER NOT NULL DEFAULT 0,
      progress REAL NOT NULL DEFAULT 0,
      last_read_at TEXT,
      is_finished INTEGER NOT NULL DEFAULT 0,
      is_missing INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL
    );
    CREATE TABLE comic_pages (
      folder_path TEXT NOT NULL,
      page_index INTEGER NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (folder_path, page_index)
    );
    PRAGMA user_version = 2;
  `)
  db.prepare('INSERT INTO watched_folders(path) VALUES (?)').run('/comics')
  db.prepare(
    'INSERT INTO series(series_path, title, custom_title, author) VALUES (?, ?, ?, ?)'
  ).run(seriesPath, 'SeriesA', '自定义系列', '作者甲')
  const insert = db.prepare(`
    INSERT INTO comics (
      folder_path, series_path, title, custom_title, author, cover_path, page_count,
      last_page_index, progress, last_read_at, is_finished, is_missing, added_at
    ) VALUES (?, ?, ?, NULL, '', NULL, ?, 0, 0, NULL, 0, 0, '2026-01-01T00:00:00.000Z')
  `)
  for (const volume of volumes) {
    insert.run(volume.folderPath, seriesPath, volume.title, volume.pageCount ?? 10)
  }
  db.close()
}

function makeV4Db(
  dbFile: string,
  volumePath = '/comics/SeriesA/Vol1',
  pageCount = 3,
  bookmarkPage = 2
): void {
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE watched_folders (path TEXT PRIMARY KEY);
    CREATE TABLE series (
      series_path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE comics (
      folder_path TEXT PRIMARY KEY,
      series_path TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT '',
      cover_path TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      last_page_index INTEGER NOT NULL DEFAULT 0,
      progress REAL NOT NULL DEFAULT 0,
      last_read_at TEXT,
      is_finished INTEGER NOT NULL DEFAULT 0,
      is_missing INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE comic_pages (
      folder_path TEXT NOT NULL,
      page_index INTEGER NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (folder_path, page_index)
    );
    CREATE TABLE bookmarks (
      volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
      page_index INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (volume_path, page_index)
    );
    PRAGMA user_version = 4;
  `)
  db.prepare('INSERT INTO watched_folders(path) VALUES (?)').run('/comics')
  db.prepare(
    'INSERT INTO series(series_path, title, custom_title, author) VALUES (?, ?, ?, ?)'
  ).run('/comics/SeriesA', 'SeriesA', null, '')
  db.prepare(`
    INSERT INTO comics (
      folder_path, series_path, title, custom_title, author, cover_path, page_count,
      last_page_index, progress, last_read_at, is_finished, is_missing, added_at, sort_order
    ) VALUES (?, ?, ?, NULL, '', ?, ?, 0, 0, NULL, 0, 0, ?, 0)
  `).run(
    volumePath,
    '/comics/SeriesA',
    'Vol1',
    `${volumePath}/1.webp`,
    pageCount,
    '2026-01-01T00:00:00.000Z'
  )
  for (let index = 0; index < pageCount; index++) {
    db.prepare('INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)').run(
      volumePath,
      index,
      `${volumePath}/${index + 1}.webp`
    )
  }
  db.prepare(
    'INSERT INTO bookmarks(volume_path, page_index, created_at) VALUES (?, ?, ?)'
  ).run(volumePath, bookmarkPage, '2026-01-02T00:00:00.000Z')
  db.close()
}

describe('custom volume order', () => {
  it('assigns natural order when a series is first scanned', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol 10', ['/r/Series/Vol 10/1.webp']),
        scanned('/r/Series/Vol 2', ['/r/Series/Vol 2/1.webp'])
      ],
      ['/r']
    )
    expect(store.getSnapshot().series[0].volumes.map(v => v.title)).toEqual([
      'Vol 2',
      'Vol 10'
    ])
  })

  it('appends new volumes instead of re-sorting a custom order', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/A', ['/r/Series/A/1.webp']),
        scanned('/r/Series/C', ['/r/Series/C/1.webp'])
      ],
      ['/r']
    )
    store.applyScan([scanned('/r/Series/B', ['/r/Series/B/1.webp'])], ['/r'])
    expect(store.getSnapshot().series[0].volumes.map(v => v.title)).toEqual([
      'A',
      'C',
      'B'
    ])
  })

  it('reorders volumes, persists, and rejects invalid permutations', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/A', ['/r/Series/A/1.webp']),
        scanned('/r/Series/B', ['/r/Series/B/1.webp']),
        scanned('/r/Series/C', ['/r/Series/C/1.webp'])
      ],
      ['/r']
    )
    expect(
      store.reorderVolumes('/r/Series', [
        '/r/Series/C',
        '/r/Series/A',
        '/r/Series/B'
      ])
    ).toBe(true)
    expect(store.getSnapshot().series[0].volumes.map(v => v.title)).toEqual([
      'C',
      'A',
      'B'
    ])
    expect(
      new LibraryStore(dbFile).getSnapshot().series[0].volumes.map(v => v.title)
    ).toEqual(['C', 'A', 'B'])

    expect(
      store.reorderVolumes('/r/Series', ['/r/Series/A', '/r/Series/A', '/r/Series/B'])
    ).toBe(false)
    expect(store.reorderVolumes('/r/Series', ['/r/Series/A'])).toBe(false)
    expect(store.reorderVolumes('/r/Series', ['/r/Series/A', '/r/Series/B', '/r/nope'])).toBe(
      false
    )
    expect(store.reorderVolumes('/r/Other', ['/r/Series/A', '/r/Series/B', '/r/Series/C'])).toBe(
      false
    )
    expect(store.getSnapshot().series[0].volumes.map(v => v.title)).toEqual([
      'C',
      'A',
      'B'
    ])
  })

  it('v1 migration assigns natural order', () => {
    makeV1Db(
      dbFile,
      ['/comics'],
      [
        { folderPath: '/comics/SeriesA/Vol 2', title: 'Vol 2' },
        { folderPath: '/comics/SeriesA/Vol 1', title: 'Vol 1' }
      ]
    )
    const snapshot = new LibraryStore(dbFile).getSnapshot()
    expect(snapshot.series[0].volumes.map(v => v.title)).toEqual(['Vol 1', 'Vol 2'])
  })

  it('v2 migration adds natural order and preserves series metadata', () => {
    makeV2Db(dbFile, '/comics/SeriesA', [
      { folderPath: '/comics/SeriesA/Vol 2', title: 'Vol 2' },
      { folderPath: '/comics/SeriesA/Vol 1', title: 'Vol 1' }
    ])
    const snapshot = new LibraryStore(dbFile).getSnapshot()
    expect(snapshot.series[0].customTitle).toBe('自定义系列')
    expect(snapshot.series[0].author).toBe('作者甲')
    expect(snapshot.series[0].volumes.map(v => v.title)).toEqual(['Vol 1', 'Vol 2'])
  })
})


describe('bookmarks', () => {
  it('adds and removes bookmarks and persists them', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', [
          '/r/Series/Vol1/1.webp',
          '/r/Series/Vol1/2.webp',
          '/r/Series/Vol1/3.webp'
        ])
      ],
      ['/r']
    )
    expect(store.getBookmarks('/r/Series/Vol1')).toEqual([])
    const added = store.toggleBookmark('/r/Series/Vol1', 2)
    expect(added.map(item => item.pageIndex)).toEqual([2])
    expect(added[0].createdAt).toBeTruthy()
    expect(store.getBookmarks('/r/Series/Vol1').map(item => item.pageIndex)).toEqual([2])
    expect(store.toggleBookmark('/r/Series/Vol1', 0).map(item => item.pageIndex)).toEqual([
      0,
      2
    ])

    const reloaded = new LibraryStore(dbFile)
    expect(reloaded.getBookmarks('/r/Series/Vol1').map(item => item.pageIndex)).toEqual([
      0,
      2
    ])
    expect(reloaded.toggleBookmark('/r/Series/Vol1', 2)).toEqual([
      expect.objectContaining({ pageIndex: 0 })
    ])
  })

  it('ignores unknown volumes and out-of-range pages', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.toggleBookmark('/r/nope', 0)).toEqual([])
    expect(store.toggleBookmark('/r/A', 1)).toEqual([])
    expect(store.toggleBookmark('/r/A', -1)).toEqual([])
    expect(store.toggleBookmark('/r/A', 0)).toHaveLength(1)
  })

  it('keeps bookmarks when a volume is relinked', () => {
    const fsRoot = makeTempRoot()
    const oldDir = makeComicDir(fsRoot, 'Old', ['1.webp', '2.webp', '3.webp'])
    const newDir = makeComicDir(fsRoot, 'New', ['1.webp', '2.webp', '3.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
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
    store.toggleBookmark(oldDir, 2)
    rmSync(oldDir, { recursive: true, force: true })
    store.applyScan([], [fsRoot])
    expect(store.relinkComic(oldDir, scanComicFolder(newDir)!)).toBe('ok')
    expect(store.getBookmarks(newDir).map(item => item.pageIndex)).toEqual([2])
  })

  it('v3 migration creates the bookmarks table', () => {
    makeV2Db(dbFile, '/comics/SeriesA', [
      { folderPath: '/comics/SeriesA/Vol1', title: 'Vol1', pageCount: 3 }
    ])
    const db = new DatabaseSync(dbFile)
    db.exec('ALTER TABLE comics ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;')
    db.exec('PRAGMA user_version = 3;')
    db.close()

    const store = new LibraryStore(dbFile)
    expect(store.getBookmarks('/comics/SeriesA/Vol1')).toEqual([])
    expect(store.toggleBookmark('/comics/SeriesA/Vol1', 1)).toHaveLength(1)
  })
})

describe('v5 volume sources, locator progress and bookmarks', () => {
  it('v4 migration rebuilds bookmarks and keeps page indexes', () => {
    makeV4Db(dbFile)
    const store = new LibraryStore(dbFile)
    const [bookmark] = store.getBookmarks('/comics/SeriesA/Vol1')
    expect(typeof bookmark.id).toBe('number')
    expect(bookmark.pageIndex).toBe(2)
    expect(bookmark.locator).toBeNull()
    expect(bookmark.label).toBeNull()
    expect(bookmark.createdAt).toBe('2026-01-02T00:00:00.000Z')
    const [comic] = store.getSnapshot().comics
    expect(comic.kind).toBe('images')
    expect(comic.epubMode).toBeNull()
    expect(comic.issue).toBeNull()
    expect(store.getComic('/comics/SeriesA/Vol1')?.locator).toBeNull()
  })

  it('new volumes default to images source and persist a locator', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.kind).toBe('images')
    expect(comic.epubMode).toBeNull()
    expect(comic.issue).toBeNull()
    expect(store.getComic('/r/A')?.locator).toBeNull()

    store.saveProgress('/r/A', 1, 0.3, false, 'epubcfi(/6/4)')
    expect(store.getComic('/r/A')?.locator).toBe('epubcfi(/6/4)')

    store.saveProgress('/r/A', 1, 0.3, false, null)
    expect(store.getComic('/r/A')?.locator).toBeNull()
  })

  it('distinguishes page bookmarks from locator bookmarks', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp', '/r/A/3.webp'])],
      ['/r']
    )
    store.toggleBookmark('/r/A', 2)
    store.toggleBookmark('/r/A', 1, 'epubcfi(/6/2)', '第一章')
    store.toggleBookmark('/r/A', 1, 'epubcfi(/6/4)', '第二章')

    const all = store.getBookmarks('/r/A')
    expect(all).toHaveLength(3)
    expect(all.filter(item => item.locator === null).map(item => item.pageIndex)).toEqual([2])
    expect(all.filter(item => item.locator !== null).map(item => item.label)).toEqual([
      '第一章',
      '第二章'
    ])

    const afterRemove = store.toggleBookmark('/r/A', 1, 'epubcfi(/6/2)', '第一章')
    expect(afterRemove).toHaveLength(2)
    expect(afterRemove.some(item => item.locator === 'epubcfi(/6/2)')).toBe(false)
    expect(afterRemove.some(item => item.locator === null && item.pageIndex === 2)).toBe(true)
  })

  it('rejects out-of-range bookmarks and finds pages/covers', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    expect(store.toggleBookmark('/r/A', -1)).toEqual([])
    expect(store.toggleBookmark('/r/A', 2)).toEqual([])
    expect(store.toggleBookmark('/r/A', 0)).toHaveLength(1)
    expect(store.hasPage('/r/A/1.webp')).toBe(true)
    expect(store.hasPage('/r/A/nope.webp')).toBe(false)
    expect(store.hasCover('/r/A/1.webp')).toBe(true)
    expect(store.setComicCover('/r/A', '/r/A/2.webp')).toBe(true)
    expect(store.hasCover('/r/A/2.webp')).toBe(true)
    expect(store.hasCover('/r/A/1.webp')).toBe(false)
  })
})

describe('document volume sources', () => {
  it('stores pdf page refs and source fields', () => {
    const store = new LibraryStore(dbFile)
    const pdf = '/r/Series/Book.pdf'
    const pages = [0, 1, 2].map(page => pdfPageRef(pdf, page))
    store.applyScan(
      [scanned(pdf, pages, '/r/Series', { kind: 'pdf', pageCount: 3 })],
      ['/r']
    )
    const [comic] = store.getSnapshot().comics
    expect(comic.kind).toBe('pdf')
    expect(comic.epubMode).toBeNull()
    expect(comic.pageCount).toBe(3)
    expect(comic.issue).toBeNull()
    expect(comic.coverPath).toBe(pages[0])
    expect(store.getComic(pdf)?.imagePaths).toEqual(pages)
  })

  it('keeps a non-zero page count for epub reader volumes without pages', () => {
    const store = new LibraryStore(dbFile)
    const epub = '/r/Series/Book.epub'
    store.applyScan(
      [
        scanned(epub, [], '/r/Series', {
          kind: 'epub',
          epubMode: 'reflowable',
          pageCount: 10,
          coverPath: null
        })
      ],
      ['/r']
    )
    const [comic] = store.getSnapshot().comics
    expect(comic.kind).toBe('epub')
    expect(comic.epubMode).toBe('reflowable')
    expect(comic.pageCount).toBe(10)
    expect(store.getComic(epub)?.imagePaths).toEqual([])
    expect(store.hasPage(epubPageRef(epub, 0))).toBe(false)
  })

  it('keeps issue volumes visible and not missing', () => {
    const store = new LibraryStore(dbFile)
    const pdf = '/r/Series/Broken.pdf'
    store.applyScan(
      [
        scanned(pdf, [], '/r/Series', {
          kind: 'pdf',
          pageCount: 0,
          issue: 'pdf-invalid',
          coverPath: null
        })
      ],
      ['/r']
    )
    const [comic] = store.getSnapshot().comics
    expect(comic.issue).toBe('pdf-invalid')
    expect(comic.pageCount).toBe(0)
    expect(comic.isMissing).toBe(false)
  })

  it('marks a vanished document missing', () => {
    const store = new LibraryStore(dbFile)
    const pdf = '/r/Series/Book.pdf'
    store.applyScan([scanned(pdf, [pdfPageRef(pdf, 0)], '/r/Series', { kind: 'pdf' })], ['/r'])
    store.applyScan([], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.isMissing).toBe(true)
    expect(comic.kind).toBe('pdf')
  })

  it('relinks a pdf and keeps its series and bookmarks', () => {
    const store = new LibraryStore(dbFile)
    const oldPdf = '/r/Series/Old.pdf'
    const newPdf = '/r/Other/New.pdf'
    store.applyScan(
      [scanned(oldPdf, [pdfPageRef(oldPdf, 0)], '/r/Series', { kind: 'pdf' })],
      ['/r']
    )
    store.toggleBookmark(oldPdf, 0)
    store.applyScan([], ['/r'])
    const outcome = store.relinkComic(
      oldPdf,
      scanned(newPdf, [pdfPageRef(newPdf, 0)], '/r/Other', { kind: 'pdf' })
    )
    expect(outcome).toBe('ok')
    const comic = store.getSnapshot().comics[0]
    expect(comic.folderPath).toBe(newPdf)
    expect(comic.seriesPath).toBe('/r/Series')
    expect(comic.kind).toBe('pdf')
    expect(comic.issue).toBeNull()
    expect(store.getBookmarks(newPdf).map(item => item.pageIndex)).toEqual([0])
  })

  it('relinks an epub reader volume and preserves progress and locator', () => {
    const store = new LibraryStore(dbFile)
    const oldEpub = '/r/Series/Old.epub'
    const newEpub = '/r/Other/New.epub'
    store.applyScan(
      [
        scanned(oldEpub, [], '/r/Series', {
          kind: 'epub',
          epubMode: 'reflowable',
          pageCount: 10,
          coverPath: null
        })
      ],
      ['/r']
    )
    store.saveProgress(oldEpub, 3, 0.42, false, 'epubcfi(/6/8)')
    store.applyScan([], ['/r'])
    const outcome = store.relinkComic(
      oldEpub,
      scanned(newEpub, [], '/r/Other', {
        kind: 'epub',
        epubMode: 'reflowable',
        pageCount: 12,
        coverPath: null
      })
    )
    expect(outcome).toBe('ok')
    const comic = store.getComic(newEpub)!
    expect(comic.pageCount).toBe(12)
    expect(comic.progress).toBe(0.42)
    expect(comic.locator).toBe('epubcfi(/6/8)')
    expect(comic.lastPageIndex).toBe(3)
    expect(comic.imagePaths).toEqual([])
  })
})

function makeV5Db(dbFile: string, options: { empty?: boolean } = {}): void {
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE watched_folders (path TEXT PRIMARY KEY);
    CREATE TABLE series (
      series_path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE comics (
      folder_path TEXT PRIMARY KEY,
      series_path TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      custom_title TEXT,
      author TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'images',
      epub_mode TEXT,
      locator TEXT,
      issue TEXT,
      cover_path TEXT,
      page_count INTEGER NOT NULL DEFAULT 0,
      last_page_index INTEGER NOT NULL DEFAULT 0,
      progress REAL NOT NULL DEFAULT 0,
      last_read_at TEXT,
      is_finished INTEGER NOT NULL DEFAULT 0,
      is_missing INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE comic_pages (
      folder_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE,
      page_index INTEGER NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (folder_path, page_index)
    );
    CREATE TABLE bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      volume_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE ON UPDATE CASCADE,
      page_index INTEGER NOT NULL,
      locator TEXT,
      label TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX idx_bookmarks_page
      ON bookmarks(volume_path, page_index) WHERE locator IS NULL;
    CREATE UNIQUE INDEX idx_bookmarks_locator
      ON bookmarks(volume_path, locator) WHERE locator IS NOT NULL;
    CREATE INDEX idx_bookmarks_volume ON bookmarks(volume_path);
    CREATE INDEX idx_comic_pages_path ON comic_pages(path);
    CREATE INDEX idx_comics_series ON comics(series_path);
    PRAGMA user_version = 5;
  `)
  if (!options.empty) {
    db.prepare('INSERT INTO watched_folders(path) VALUES (?)').run('/comics')
    const insertSeries = db.prepare(
      'INSERT INTO series(series_path, title, custom_title, author) VALUES (?, ?, ?, ?)'
    )
    insertSeries.run('/comics/SeriesA', 'SeriesA', '自定义系列', '作者甲')
    insertSeries.run('/comics/SeriesB', 'SeriesB', null, '舊作者')

    const insertComic = db.prepare(`
      INSERT INTO comics (
        folder_path, series_path, title, custom_title, author, kind, epub_mode,
        locator, issue, cover_path, page_count, last_page_index, progress,
        last_read_at, is_finished, is_missing, added_at, sort_order
      ) VALUES (?, ?, ?, ?, ?, 'images', NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `)
    insertComic.run(
      '/comics/SeriesA/Vol1',
      '/comics/SeriesA',
      'Vol1',
      '第一卷',
      '卷作者',
      '/comics/SeriesA/Vol1/1.webp',
      3,
      1,
      0.5,
      '2026-02-01T00:00:00.000Z',
      0,
      '2026-01-01T00:00:00.000Z',
      0
    )
    insertComic.run(
      '/comics/SeriesB/Vol1',
      '/comics/SeriesB',
      'Vol1',
      null,
      '',
      '/comics/SeriesB/Vol1/1.webp',
      5,
      4,
      1,
      '2026-02-02T00:00:00.000Z',
      1,
      '2026-01-01T00:00:00.000Z',
      0
    )
    const insertPage = db.prepare(
      'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
    )
    for (let index = 0; index < 3; index++) {
      insertPage.run('/comics/SeriesA/Vol1', index, `/comics/SeriesA/Vol1/${index + 1}.webp`)
    }
    db.prepare(
      'INSERT INTO bookmarks(volume_path, page_index, created_at) VALUES (?, ?, ?)'
    ).run('/comics/SeriesA/Vol1', 2, '2026-01-02T00:00:00.000Z')
  }
  db.close()
}

function tableColumns(db: DatabaseSync, table: string): string[] {
  return (
    db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]
  ).map(row => row.name)
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('series identity and path remap', () => {
  it('keeps one series with metadata, progress, bookmark, cover and page refs after a rename', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol = makeComicDir(oldSeries, 'Vol 1', ['1.webp', '2.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan(
      [
        scanned(oldVol, [join(oldVol, '1.webp'), join(oldVol, '2.webp')], oldSeries),
        scanned(oldVol2, [join(oldVol2, '1.webp')], oldSeries)
      ],
      [fsRoot]
    )
    store.updateSeries(oldSeries, { customTitle: '海境物语', author: '作者甲' })
    store.updateComic(oldVol, { customTitle: '第一卷', author: '卷作者' })
    store.saveProgress(oldVol, 1, 0.6, false)
    store.toggleBookmark(oldVol, 1)
    expect(store.setComicCover(oldVol, join(oldVol, '2.webp'))).toBe(true)
    expect(store.reorderVolumes(oldSeries, [oldVol2, oldVol])).toBe(true)

    const before = readSeriesIdentity(dbPath, oldSeries)!
    expect(before.series_id).toMatch(UUID_PATTERN)
    expect(before.folder_id).toMatch(/^\d+:\d+$/)

    const newParent = makeDir(fsRoot, 'new')
    const newSeries = join(newParent, 'Series')
    renameSync(oldSeries, newSeries)
    const newVol = join(newSeries, 'Vol 1')
    const newVol2 = join(newSeries, 'Vol 2')

    store.applyScan(
      [
        scanned(newVol, [join(newVol, '1.webp'), join(newVol, '2.webp')], newSeries),
        scanned(newVol2, [join(newVol2, '1.webp')], newSeries)
      ],
      [fsRoot]
    )

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe(newSeries)
    expect(snapshot.series[0].customTitle).toBe('海境物语')
    expect(snapshot.series[0].author).toBe('作者甲')
    expect(snapshot.series[0].volumes.map(volume => volume.title)).toEqual([
      'Vol 2',
      'Vol 1'
    ])
    expect(snapshot.comics).toHaveLength(2)

    const comic = snapshot.comics.find(item => item.folderPath === newVol)!
    expect(comic.seriesPath).toBe(newSeries)
    expect(comic.customTitle).toBe('第一卷')
    expect(comic.author).toBe('卷作者')
    expect(comic.lastPageIndex).toBe(1)
    expect(comic.progress).toBe(0.6)
    expect(comic.coverPath).toBe(join(newVol, '2.webp'))
    expect(store.getComic(newVol)?.imagePaths).toEqual([
      join(newVol, '1.webp'),
      join(newVol, '2.webp')
    ])
    expect(store.getBookmarks(newVol).map(item => item.pageIndex)).toEqual([1])
    expect(store.hasImage(join(newVol, '1.webp'))).toBe(true)
    expect(store.hasImage(join(oldVol, '1.webp'))).toBe(false)

    const after = readSeriesIdentity(dbPath, newSeries)!
    expect(after.series_id).toBe(before.series_id)
    expect(after.folder_id).toMatch(/^\d+:\d+$/)
    expect(readSeriesIdentity(dbPath, oldSeries)).toBeUndefined()
  })

  it('moves volumes omitted from a partial remap so their progress survives the next scan', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp', '2.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan(
      [
        scanned(oldVol1, [join(oldVol1, '1.webp')], oldSeries),
        scanned(
          oldVol2,
          [join(oldVol2, '1.webp'), join(oldVol2, '2.webp')],
          oldSeries
        )
      ],
      [fsRoot]
    )
    store.saveProgress(oldVol2, 1, 0.7, false)
    store.toggleBookmark(oldVol2, 1)

    const newSeries = join(makeDir(fsRoot, 'new'), 'Series')
    renameSync(oldSeries, newSeries)
    const newVol1 = join(newSeries, 'Vol 1')
    const newVol2 = join(newSeries, 'Vol 2')

    // The scan only saw Vol 1. Vol 2 has no new match but must not stay at the
    // old folder path.
    store.remapSeriesPaths(oldSeries, newSeries, [
      scanned(newVol1, [join(newVol1, '1.webp')], newSeries)
    ])

    const moved = store
      .getSnapshot()
      .comics.find(comic => comic.folderPath === newVol2)!
    expect(moved).toMatchObject({
      seriesPath: newSeries,
      isMissing: true,
      lastPageIndex: 1,
      progress: 0.7
    })
    expect(store.getBookmarks(newVol2).map(item => item.pageIndex)).toEqual([1])
    expect(
      store.getSnapshot().comics.some(comic => comic.folderPath === oldVol2)
    ).toBe(false)

    store.applyScan(
      [
        scanned(
          newVol2,
          [join(newVol2, '1.webp'), join(newVol2, '2.webp')],
          newSeries
        )
      ],
      [fsRoot]
    )

    const adopted = store
      .getSnapshot()
      .comics.find(comic => comic.folderPath === newVol2)!
    expect(store.getSnapshot().comics).toHaveLength(2)
    expect(adopted).toMatchObject({
      seriesPath: newSeries,
      isMissing: false,
      lastPageIndex: 1,
      progress: 0.7
    })
    expect(store.getBookmarks(newVol2).map(item => item.pageIndex)).toEqual([1])
    store.close()
  })

  it('moves hidden rows of volumes omitted from a partial remap to the expected path', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp', '2.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(oldVol1, [join(oldVol1, '1.webp')], oldSeries),
        scanned(
          oldVol2,
          [join(oldVol2, '1.webp'), join(oldVol2, '2.webp')],
          oldSeries
        )
      ],
      [fsRoot]
    )
    expect(store.hidePages(oldVol2, [join(oldVol2, '2.webp')], 0).ok).toBe(true)
    const hiddenAt = store.getHiddenPages(oldVol2)[0].hiddenAt

    const newSeries = join(makeDir(fsRoot, 'new'), 'Series')
    renameSync(oldSeries, newSeries)
    const newVol1 = join(newSeries, 'Vol 1')
    const newVol2 = join(newSeries, 'Vol 2')

    // 扫描只看到 Vol 1:Vol 2 没有新匹配,但隐藏行必须跟着走到预期路径
    store.remapSeriesPaths(oldSeries, newSeries, [
      scanned(newVol1, [join(newVol1, '1.webp')], newSeries)
    ])

    expect(
      store.getHiddenPages(newVol2).map(page => ({
        pageRef: page.pageRef,
        originalIndex: page.originalIndex,
        hiddenAt: page.hiddenAt
      }))
    ).toEqual([
      {
        pageRef: join(newVol2, '2.webp'),
        originalIndex: 1,
        hiddenAt
      }
    ])
    expect(store.getHiddenPages(oldVol2)).toEqual([])

    // 下一次扫描采用这个卷之后,隐藏状态仍在
    store.applyScan(
      [
        scanned(
          newVol2,
          [join(newVol2, '1.webp'), join(newVol2, '2.webp')],
          newSeries
        )
      ],
      [fsRoot]
    )
    expect(store.getHiddenPages(newVol2).map(page => page.pageRef)).toEqual([
      join(newVol2, '2.webp')
    ])
    store.close()
  })

  it('rewrites PDF page refs when the series folder moves', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldPdf = join(oldSeries, 'Book.pdf')
    writeFileSync(oldPdf, 'pdf')
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan(
      [
        scanned(oldPdf, [pdfPageRef(oldPdf, 0), pdfPageRef(oldPdf, 1)], oldSeries, {
          kind: 'pdf',
          pageCount: 2
        })
      ],
      [fsRoot]
    )
    store.saveProgress(oldPdf, 1, 0.5, false)
    store.toggleBookmark(oldPdf, 1)
    const before = readSeriesIdentity(dbPath, oldSeries)!

    const newParent = makeDir(fsRoot, 'new')
    const newSeries = join(newParent, 'Series')
    renameSync(oldSeries, newSeries)
    const newPdf = join(newSeries, 'Book.pdf')

    store.applyScan(
      [
        scanned(newPdf, [pdfPageRef(newPdf, 0), pdfPageRef(newPdf, 1)], newSeries, {
          kind: 'pdf',
          pageCount: 2
        })
      ],
      [fsRoot]
    )

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe(newSeries)
    const comic = snapshot.comics[0]
    expect(comic.folderPath).toBe(newPdf)
    expect(comic.kind).toBe('pdf')
    expect(comic.lastPageIndex).toBe(1)
    expect(comic.progress).toBe(0.5)
    expect(comic.coverPath).toBe(pdfPageRef(newPdf, 0))
    expect(store.getComic(newPdf)?.imagePaths).toEqual([
      pdfPageRef(newPdf, 0),
      pdfPageRef(newPdf, 1)
    ])
    expect(store.getBookmarks(newPdf).map(item => item.pageIndex)).toEqual([1])
    expect(readSeriesIdentity(dbPath, newSeries)?.series_id).toBe(before.series_id)
  })

  it('rewrites EPUB page and cover refs when the series folder moves', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldEpub = join(oldSeries, 'Book.epub')
    writeFileSync(oldEpub, 'epub')
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan(
      [
        scanned(
          oldEpub,
          [epubPageRef(oldEpub, 0), epubPageRef(oldEpub, 1)],
          oldSeries,
          {
            kind: 'epub',
            epubMode: 'fixed',
            pageCount: 2,
            coverPath: epubCoverRef(oldEpub)
          }
        )
      ],
      [fsRoot]
    )
    const before = readSeriesIdentity(dbPath, oldSeries)!

    const newParent = makeDir(fsRoot, 'new')
    const newSeries = join(newParent, 'Series')
    renameSync(oldSeries, newSeries)
    const newEpub = join(newSeries, 'Book.epub')

    store.applyScan(
      [
        scanned(
          newEpub,
          [epubPageRef(newEpub, 0), epubPageRef(newEpub, 1)],
          newSeries,
          {
            kind: 'epub',
            epubMode: 'fixed',
            pageCount: 2,
            coverPath: epubCoverRef(newEpub)
          }
        )
      ],
      [fsRoot]
    )

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe(newSeries)
    const comic = snapshot.comics[0]
    expect(comic.folderPath).toBe(newEpub)
    expect(comic.coverPath).toBe(epubCoverRef(newEpub))
    expect(store.getComic(newEpub)?.imagePaths).toEqual([
      epubPageRef(newEpub, 0),
      epubPageRef(newEpub, 1)
    ])
    expect(readSeriesIdentity(dbPath, newSeries)?.series_id).toBe(before.series_id)
  })

  it('rewrites series and comic tag references when the series folder moves', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan([scanned(oldVol, [join(oldVol, '1.webp')], oldSeries)], [fsRoot])

    const tagDb = new DatabaseSync(dbPath)
    tagDb.prepare('INSERT INTO tags(name) VALUES (?)').run('奇幻')
    const tagId = Number(
      (
        tagDb.prepare('SELECT id FROM tags WHERE name = ?').get('奇幻') as unknown as {
          id: number
        }
      ).id
    )
    tagDb
      .prepare('INSERT INTO series_tags(series_path, tag_id, source) VALUES (?, ?, ?)')
      .run(oldSeries, tagId, 'manual')
    tagDb
      .prepare('INSERT INTO comic_tags(volume_path, tag_id) VALUES (?, ?)')
      .run(oldVol, tagId)
    tagDb.close()

    const newParent = makeDir(fsRoot, 'new')
    const newSeries = join(newParent, 'Series')
    renameSync(oldSeries, newSeries)
    const newVol = join(newSeries, 'Vol 1')
    // applyScan now rewrites the volume tags from scanned metadata, so exercise
    // the lower-level remap directly to verify tag references move with the folder.
    store.remapSeriesPaths(oldSeries, newSeries, [
      scanned(newVol, [join(newVol, '1.webp')], newSeries)
    ])

    const verify = new DatabaseSync(dbPath)
    const seriesTag = verify
      .prepare('SELECT series_path FROM series_tags WHERE tag_id = ?')
      .get(tagId) as unknown as { series_path: string }
    const comicTag = verify
      .prepare('SELECT volume_path FROM comic_tags WHERE tag_id = ?')
      .get(tagId) as unknown as { volume_path: string }
    verify.close()
    expect(seriesTag.series_path).toBe(newSeries)
    expect(comicTag.volume_path).toBe(newVol)
  })

  it('retains a zero-volume series row after a scan but deletes it on explicit cleanup', () => {
    const fsRoot = makeTempRoot()
    const seriesDir = makeDir(fsRoot, 'Series')
    const vol = makeComicDir(seriesDir, 'Vol 1', ['1.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan([scanned(vol, [join(vol, '1.webp')], seriesDir)], [fsRoot])
    store.updateSeries(seriesDir, { tags: ['保留'], tagsMode: 'manual' })
    const identity = readSeriesIdentity(dbPath, seriesDir)!
    expect(identity.series_id).toMatch(UUID_PATTERN)

    rmSync(join(vol, '1.webp'))
    expect(existsSync(seriesDir)).toBe(true)
    store.applyScan([], [fsRoot])

    expect(store.getSnapshot().comics).toHaveLength(1)
    expect(store.getSnapshot().comics[0].isMissing).toBe(true)
    expect(readSeriesIdentity(dbPath, seriesDir)?.series_id).toBe(identity.series_id)
    expect(store.getSeriesMetadata(seriesDir)).not.toBeNull()

    expect(store.removeMissingComics()).toBe(1)

    const snapshot = store.getSnapshot()
    expect(snapshot.comics).toEqual([])
    expect(snapshot.series).toEqual([])
    expect(existsSync(seriesDir)).toBe(true)
    expect(readSeriesIdentity(dbPath, seriesDir)).toBeUndefined()
    expect(store.getSeriesMetadata(seriesDir)).toBeNull()
    expect(seriesTagRows(dbPath, seriesDir)).toEqual([])

    store.close()
    const reloaded = new LibraryStore(dbPath)
    expect(reloaded.getSnapshot().series).toEqual([])
    expect(readSeriesIdentity(dbPath, seriesDir)).toBeUndefined()
    reloaded.close()
  })

  it('creates a new series and leaves the old one missing when no identity matches', () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan([scanned(oldVol, [join(oldVol, '1.webp')], oldSeries)], [fsRoot])
    const before = readSeriesIdentity(dbPath, oldSeries)!
    expect(before.series_id).toMatch(UUID_PATTERN)
    expect(before.folder_id).toMatch(/^\d+:\d+$/)

    rmSync(join(fsRoot, 'old'), { recursive: true, force: true })
    const newSeries = makeDir(fsRoot, 'new/Series')
    const newVol = makeComicDir(newSeries, 'Vol 1', ['1.webp'])

    store.applyScan([scanned(newVol, [join(newVol, '1.webp')], newSeries)], [fsRoot])

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(2)
    const oldEntry = snapshot.series.find(item => item.seriesPath === oldSeries)!
    expect(oldEntry.volumes).toHaveLength(1)
    expect(oldEntry.volumes[0].isMissing).toBe(true)
    const newEntry = snapshot.series.find(item => item.seriesPath === newSeries)!
    expect(newEntry.volumes).toHaveLength(1)
    expect(newEntry.volumes[0].isMissing).toBe(false)

    const oldAfter = readSeriesIdentity(dbPath, oldSeries)!
    const newAfter = readSeriesIdentity(dbPath, newSeries)!
    expect(oldAfter.series_id).toBe(before.series_id)
    expect(newAfter.series_id).toMatch(UUID_PATTERN)
    expect(newAfter.series_id).not.toBe(before.series_id)
    expect(newAfter.folder_id).not.toBe(before.folder_id)
  })

  it('assigns a series_id to v0 legacy imports', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        watchedFolders: ['/r'],
        comics: [legacyRecord()]
      })
    )
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot().series).toHaveLength(1)
    const identity = readSeriesIdentity(dbFile, '/r')!
    expect(identity.series_id).toMatch(UUID_PATTERN)
    expect(identity.folder_id).toBeNull()
  })
})

describe('schema v6', () => {
  it('creates a new database at version 7 with metadata tables and columns', () => {
    const store = new LibraryStore(dbFile)
    store.close()

    const db = new DatabaseSync(dbFile)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(7)

    expect(tableColumns(db, 'series')).toEqual(
      expect.arrayContaining([
        'series_id',
        'folder_id',
        'last_seen_at',
        'year',
        'year_auto',
        'status',
        'author_auto',
        'tags_manual'
      ])
    )
    expect(tableColumns(db, 'comics')).toEqual(
      expect.arrayContaining(['year_auto', 'author_auto'])
    )
    expect(tableColumns(db, 'tags')).toEqual(
      expect.arrayContaining(['id', 'name'])
    )
    expect(tableColumns(db, 'series_tags')).toEqual(
      expect.arrayContaining(['series_path', 'tag_id', 'source'])
    )
    expect(tableColumns(db, 'comic_tags')).toEqual(
      expect.arrayContaining(['volume_path', 'tag_id'])
    )
    const objects = (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all() as unknown as {
        name: string
      }[]
    ).map(row => row.name)
    expect(objects).toEqual(
      expect.arrayContaining([
        'tags',
        'series_tags',
        'comic_tags',
        'idx_series_identity',
        'idx_series_folder',
        'idx_series_tags_tag',
        'idx_comic_tags_tag'
      ])
    )
    db.close()
  })

  it('migrates a v5 database and preserves existing data', () => {
    makeV5Db(dbFile)
    expect(existsSync(`${dbFile}.v5.bak`)).toBe(false)

    const store = new LibraryStore(dbFile)
    const snapshot = store.getSnapshot()
    expect(snapshot.series.map(item => item.seriesPath)).toEqual([
      '/comics/SeriesA',
      '/comics/SeriesB'
    ])
    const seriesA = snapshot.series.find(item => item.seriesPath === '/comics/SeriesA')!
    expect(seriesA.customTitle).toBe('自定义系列')
    expect(seriesA.author).toBe('作者甲')
    const comicA = snapshot.comics.find(
      item => item.folderPath === '/comics/SeriesA/Vol1'
    )!
    expect(comicA.customTitle).toBe('第一卷')
    expect(comicA.author).toBe('卷作者')
    expect(comicA.progress).toBe(0.5)
    expect(comicA.lastPageIndex).toBe(1)
    expect(comicA.isFinished).toBe(false)
    expect(store.getBookmarks('/comics/SeriesA/Vol1').map(item => item.pageIndex)).toEqual([2])
    store.close()

    expect(existsSync(`${dbFile}.v5.bak`)).toBe(true)
    const backup = new DatabaseSync(`${dbFile}.v5.bak`)
    const backupVersion = backup.prepare('PRAGMA user_version').get() as {
      user_version: number
    }
    expect(backupVersion.user_version).toBe(5)
    expect(tableColumns(backup, 'series')).not.toContain('series_id')
    backup.close()

    const db = new DatabaseSync(dbFile)
    const dbVersion = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(dbVersion.user_version).toBe(7)

    const seriesRows = db
      .prepare(
        `SELECT series_path, series_id, folder_id, last_seen_at, year, year_auto,
                status, author_auto, tags_manual
         FROM series ORDER BY series_path`
      )
      .all() as unknown as {
      series_path: string
      series_id: string | null
      folder_id: string | null
      last_seen_at: string | null
      year: number | null
      year_auto: number | null
      status: string | null
      author_auto: string
      tags_manual: number
    }[]
    expect(seriesRows).toHaveLength(2)
    for (const row of seriesRows) {
      expect(row.series_id).toMatch(UUID_PATTERN)
      expect(row.folder_id).toBeNull()
      expect(row.last_seen_at).toBeTruthy()
      expect(row.year).toBeNull()
      expect(row.year_auto).toBeNull()
      expect(row.status).toBeNull()
      expect(row.author_auto).toBe('')
      expect(row.tags_manual).toBe(0)
    }
    expect(new Set(seriesRows.map(row => row.series_id)).size).toBe(2)

    const comicRows = db
      .prepare('SELECT folder_path, year_auto, author_auto FROM comics ORDER BY folder_path')
      .all() as unknown as {
      folder_path: string
      year_auto: number | null
      author_auto: string
    }[]
    expect(comicRows).toHaveLength(2)
    for (const row of comicRows) {
      expect(row.year_auto).toBeNull()
      expect(row.author_auto).toBe('')
    }

    const tagTables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tags', 'series_tags', 'comic_tags')"
        )
        .all() as unknown as { name: string }[]
    ).map(row => row.name)
    expect(tagTables).toHaveLength(3)
    db.close()
  })

  it('migrates an existing empty v5 database without throwing', () => {
    makeV5Db(dbFile, { empty: true })
    const store = new LibraryStore(dbFile)
    expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [], series: [] })
    store.close()

    expect(existsSync(`${dbFile}.v5.bak`)).toBe(true)
    const db = new DatabaseSync(dbFile)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(7)
    expect(tableColumns(db, 'series')).toContain('series_id')
    db.close()
  })

  it('chains older migrations to v7', () => {
    makeV4Db(dbFile)
    const store = new LibraryStore(dbFile)
    store.close()

    expect(existsSync(`${dbFile}.v5.bak`)).toBe(true)
    const db = new DatabaseSync(dbFile)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(7)
    const row = db
      .prepare('SELECT series_id FROM series WHERE series_path = ?')
      .get('/comics/SeriesA') as unknown as { series_id: string | null }
    expect(row.series_id).toMatch(UUID_PATTERN)
    db.close()
  })
})

describe('schema v7', () => {
  it('creates a new database with the hidden pages table and index', () => {
    const store = new LibraryStore(dbFile)
    store.close()

    const db = new DatabaseSync(dbFile)
    const columns = tableColumns(db, 'hidden_pages')
    expect(columns).toEqual(['volume_path', 'page_ref', 'hidden_at'])
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as unknown as {
        name: string
      }[]
    ).map(row => row.name)
    expect(indexes).toContain('idx_hidden_pages_page')
    db.close()
  })

  it('migrates a v6 database to v7, keeps rows and recreates hidden_pages', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    store.saveProgress('/r/A', 1, 0.5, false)
    store.close()
    expect(existsSync(`${dbFile}.v6.bak`)).toBe(false)
    expect(existsSync(`${dbFile}.v5.bak`)).toBe(false)

    // 把文件降级回 v6 并删除 hidden_pages,模拟上一个版本打开过的库
    const raw = new DatabaseSync(dbFile)
    raw.exec('PRAGMA user_version = 6')
    raw.exec('DROP TABLE hidden_pages')
    raw.close()

    const reopened = new LibraryStore(dbFile)
    const snapshot = reopened.getSnapshot()
    expect(snapshot.comics).toHaveLength(1)
    expect(snapshot.comics[0]).toMatchObject({
      folderPath: '/r/A',
      pageCount: 2,
      lastPageIndex: 1,
      progress: 0.5
    })
    reopened.close()

    const db = new DatabaseSync(dbFile)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(7)
    expect(tableColumns(db, 'hidden_pages')).toEqual([
      'volume_path',
      'page_ref',
      'hidden_at'
    ])
    db.close()

    expect(existsSync(`${dbFile}.v6.bak`)).toBe(true)
    expect(existsSync(`${dbFile}.v5.bak`)).toBe(false)
    const backup = new DatabaseSync(`${dbFile}.v6.bak`)
    const backupVersion = backup.prepare('PRAGMA user_version').get() as {
      user_version: number
    }
    expect(backupVersion.user_version).toBe(6)
    const hiddenTable = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hidden_pages'")
      .get()
    expect(hiddenTable).toBeUndefined()
    backup.close()
  })
})

function seedSeriesAutoMetadata(
  dbPath: string,
  seriesPath: string,
  auto: { year?: number | null; author?: string; tags?: string[] }
): void {
  const db = new DatabaseSync(dbPath)
  db.prepare(
    'UPDATE series SET year_auto = ?, author_auto = ? WHERE series_path = ?'
  ).run(auto.year ?? null, auto.author ?? '', seriesPath)
  const insertTag = db.prepare('INSERT OR IGNORE INTO tags(name) VALUES (?)')
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ?')
  const link = db.prepare(
    "INSERT OR IGNORE INTO series_tags(series_path, tag_id, source) VALUES (?, ?, 'auto')"
  )
  for (const name of auto.tags ?? []) {
    insertTag.run(name)
    const tag = findTag.get(name) as unknown as { id: number }
    link.run(seriesPath, tag.id)
  }
  db.close()
}

describe('series metadata', () => {
  it('stores manual year, status and tags and exposes them in the snapshot', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])

    expect(store.getSeriesMetadata('/missing')).toBeNull()

    store.updateSeries('/r', {
      customTitle: ' 海境物语 ',
      author: ' 作者甲 ',
      year: 2018,
      status: 'ongoing',
      tags: [' 奇幻 ', '奇幻', '科幻'],
      tagsMode: 'manual'
    })

    expect(store.getSeriesMetadata('/r')).toEqual({
      seriesPath: '/r',
      customTitle: '海境物语',
      author: '作者甲',
      year: 2018,
      status: 'ongoing',
      tags: ['奇幻', '科幻'],
      tagsManual: true,
      autoYear: null,
      autoAuthor: '',
      autoTags: []
    })

    const series = store.getSnapshot().series[0]
    expect(series.customTitle).toBe('海境物语')
    expect(series.author).toBe('作者甲')
    expect(series.year).toBe(2018)
    expect(series.status).toBe('ongoing')
    expect(series.tags).toEqual(['奇幻', '科幻'])
  })

  it('falls back to auto values after clearing year and author', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', {
      year: 2018,
      author: '手动作者',
      status: 'completed',
      tags: ['奇幻'],
      tagsMode: 'manual'
    })
    store.close()

    seedSeriesAutoMetadata(dbFile, '/r', {
      year: 2001,
      author: '自动作者',
      tags: ['冒险', '奇幻']
    })
    const reopened = new LibraryStore(dbFile)
    expect(reopened.getSeriesMetadata('/r')).toMatchObject({
      year: 2018,
      author: '手动作者',
      status: 'completed',
      tags: ['奇幻'],
      tagsManual: true,
      autoYear: 2001,
      autoAuthor: '自动作者',
      autoTags: ['冒险', '奇幻']
    })
    expect(reopened.getSnapshot().series[0]).toMatchObject({
      year: 2018,
      author: '手动作者',
      tags: ['奇幻']
    })

    reopened.updateSeries('/r', { year: null, author: '' })

    expect(reopened.getSeriesMetadata('/r')).toMatchObject({
      year: null,
      author: '',
      autoYear: 2001,
      autoAuthor: '自动作者'
    })
    expect(reopened.getSnapshot().series[0]).toMatchObject({
      year: 2001,
      author: '自动作者',
      status: 'completed',
      tags: ['奇幻']
    })
  })

  it('restores auto tags and replaces manual tags when switching modes', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', { tags: ['奇幻'], tagsMode: 'manual' })
    store.close()

    seedSeriesAutoMetadata(dbFile, '/r', { tags: ['冒险', '奇幻'] })
    const reopened = new LibraryStore(dbFile)
    expect(reopened.getSnapshot().series[0].tags).toEqual(['奇幻'])

    reopened.updateSeries('/r', { tagsMode: 'auto' })

    expect(reopened.getSeriesMetadata('/r')).toMatchObject({
      tags: [],
      tagsManual: false,
      autoTags: ['冒险', '奇幻']
    })
    expect(reopened.getSnapshot().series[0].tags).toEqual(['冒险', '奇幻'])
    const db = new DatabaseSync(dbFile)
    const manual = db
      .prepare(
        "SELECT COUNT(*) AS count FROM series_tags WHERE series_path = ? AND source = 'manual'"
      )
      .get('/r') as unknown as { count: number }
    expect(manual.count).toBe(0)
    db.close()

    reopened.updateSeries('/r', {
      tags: ['奇幻', '科幻'],
      tagsMode: 'manual'
    })

    expect(reopened.getSeriesMetadata('/r')).toMatchObject({
      tags: ['奇幻', '科幻'],
      tagsManual: true,
      autoTags: ['冒险', '奇幻']
    })
    expect(reopened.getSnapshot().series[0].tags).toEqual(['奇幻', '科幻'])
    reopened.close()
  })

  it('ignores out-of-range years and unknown status values', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', { year: 2018, status: 'ongoing' })

    store.updateSeries('/r', { year: 1800, status: 'bogus' as never })

    const detail = store.getSeriesMetadata('/r')!
    expect(detail.year).toBe(2018)
    expect(detail.status).toBe('ongoing')
  })

  it('keeps v5 series authors manual after migration', () => {
    makeV5Db(dbFile)
    const store = new LibraryStore(dbFile)
    const detail = store.getSeriesMetadata('/comics/SeriesA')!

    expect(detail).toMatchObject({
      customTitle: '自定义系列',
      author: '作者甲',
      year: null,
      status: null,
      tags: [],
      tagsManual: false,
      autoYear: null,
      autoAuthor: '',
      autoTags: []
    })
    expect(
      store.getSnapshot().series.find(item => item.seriesPath === '/comics/SeriesA')
    ).toMatchObject({ author: '作者甲', year: null, status: null, tags: [] })
  })

  it('keeps manual metadata on a scan-retained zero-volume series but hides it from the snapshot', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateSeries('/r', {
      year: 1999,
      status: 'completed',
      tags: ['奇幻'],
      tagsMode: 'manual'
    })
    // Retained row from an earlier cleanup: zero volumes, manual metadata only.
    const raw = new DatabaseSync(dbFile)
    raw.prepare('DELETE FROM comics WHERE folder_path = ?').run('/r/A')
    raw.close()

    store.applyScan([], ['/r'])

    expect(store.getSnapshot().series).toEqual([])
    expect(store.getSeriesMetadata('/r')).toMatchObject({
      year: 1999,
      status: 'completed',
      tags: ['奇幻'],
      tagsManual: true
    })
  })
})

function comicTags(dbPath: string, volumePath: string): string[] {
  const db = new DatabaseSync(dbPath)
  const rows = db
    .prepare(
      `SELECT t.name AS name
       FROM comic_tags ct
       JOIN tags t ON t.id = ct.tag_id
       WHERE ct.volume_path = ?
       ORDER BY t.name COLLATE NOCASE`
    )
    .all(volumePath) as unknown as { name: string }[]
  db.close()
  return rows.map(row => row.name)
}

function seriesTagRows(
  dbPath: string,
  seriesPath: string
): { source: string; name: string }[] {
  const db = new DatabaseSync(dbPath)
  const rows = db
    .prepare(
      `SELECT st.source AS source, t.name AS name
       FROM series_tags st
       JOIN tags t ON t.id = st.tag_id
       WHERE st.series_path = ?
       ORDER BY st.source, t.name COLLATE NOCASE`
    )
    .all(seriesPath) as unknown as { source: string; name: string }[]
  db.close()
  return rows.map(row => ({ ...row }))
}

function volumeAutoRows(
  dbPath: string
): { folder_path: string; year_auto: number | null; author_auto: string }[] {
  const db = new DatabaseSync(dbPath)
  const rows = db
    .prepare(
      'SELECT folder_path, year_auto, author_auto FROM comics ORDER BY folder_path'
    )
    .all() as unknown as {
    folder_path: string
    year_auto: number | null
    author_auto: string
  }[]
  db.close()
  return rows.map(row => ({ ...row }))
}

describe('volume metadata aggregation', () => {
  it('writes volume auto metadata and aggregates series values', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: {
            year: 2020,
            author: 'Author A',
            tags: ['Adventure', 'Fantasy']
          }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: {
            year: 2018,
            author: 'Author B',
            tags: ['Fantasy', 'SciFi']
          }
        })
      ],
      ['/r']
    )

    expect(volumeAutoRows(dbFile)).toEqual([
      { folder_path: '/r/Series/Vol1', year_auto: 2020, author_auto: 'Author A' },
      { folder_path: '/r/Series/Vol2', year_auto: 2018, author_auto: 'Author B' }
    ])
    expect(comicTags(dbFile, '/r/Series/Vol1')).toEqual([
      'Adventure',
      'Fantasy'
    ])
    expect(comicTags(dbFile, '/r/Series/Vol2')).toEqual(['Fantasy', 'SciFi'])

    const detail = store.getSeriesMetadata('/r/Series')!
    expect(detail.autoYear).toBe(2018)
    expect(detail.autoAuthor).toBe('Author A')
    expect(detail.autoTags).toEqual(['Adventure', 'Fantasy', 'SciFi'])
    expect(detail.tags).toEqual([])
    expect(detail.tagsManual).toBe(false)

    const series = store.getSnapshot().series[0]
    expect(series).toMatchObject({
      year: 2018,
      author: 'Author A',
      tags: ['Adventure', 'Fantasy', 'SciFi']
    })
    store.close()
  })

  it('keeps missing volumes contributing their stored auto metadata', () => {
    const store = new LibraryStore(dbFile)
    const vol1 = scanned(
      '/r/Series/Vol1',
      ['/r/Series/Vol1/1.webp'],
      '/r/Series',
      {
        metadata: { year: 2020, author: 'Author A', tags: ['Adventure'] }
      }
    )
    const vol2 = scanned(
      '/r/Series/Vol2',
      ['/r/Series/Vol2/1.webp'],
      '/r/Series',
      {
        metadata: { year: 2018, author: 'Author B', tags: ['SciFi'] }
      }
    )
    store.applyScan([vol1, vol2], ['/r'])

    store.applyScan([vol1], ['/r'])

    expect(
      store.getSnapshot().comics.find(comic => comic.folderPath === '/r/Series/Vol2')
    ).toMatchObject({ isMissing: true })
    const detail = store.getSeriesMetadata('/r/Series')!
    expect(detail.autoYear).toBe(2018)
    expect(detail.autoAuthor).toBe('Author A')
    expect(detail.autoTags).toEqual(['Adventure', 'SciFi'])
    expect(volumeAutoRows(dbFile)).toEqual([
      { folder_path: '/r/Series/Vol1', year_auto: 2020, author_auto: 'Author A' },
      { folder_path: '/r/Series/Vol2', year_auto: 2018, author_auto: 'Author B' }
    ])
    store.close()
  })

  it('replaces auto values on rescan while preserving manual series values', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: {
            year: 2020,
            author: 'Author A',
            tags: ['Adventure', 'Fantasy']
          }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: { year: 2018, author: 'Author B', tags: ['SciFi'] }
        })
      ],
      ['/r']
    )
    store.updateSeries('/r/Series', {
      year: 1999,
      author: 'Manual Series',
      status: 'completed',
      tags: ['ManualTag'],
      tagsMode: 'manual'
    })

    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: 2022, author: 'New Author', tags: ['NewTag'] }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: { year: 2021, author: 'Second Author', tags: ['OtherTag'] }
        })
      ],
      ['/r']
    )

    expect(comicTags(dbFile, '/r/Series/Vol1')).toEqual(['NewTag'])
    expect(comicTags(dbFile, '/r/Series/Vol2')).toEqual(['OtherTag'])
    const detail = store.getSeriesMetadata('/r/Series')!
    expect(detail.autoYear).toBe(2021)
    expect(detail.autoAuthor).toBe('New Author')
    expect(detail.autoTags).toEqual(['NewTag', 'OtherTag'])
    expect(detail.year).toBe(1999)
    expect(detail.author).toBe('Manual Series')
    expect(detail.status).toBe('completed')
    expect(detail.tags).toEqual(['ManualTag'])
    expect(detail.tagsManual).toBe(true)
    expect(store.getSnapshot().series[0].tags).toEqual(['ManualTag'])
    store.close()
  })

  it('lets manual tags override auto tags and restores auto tags on demand', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: 2018, author: 'Author', tags: ['AutoTag'] }
        })
      ],
      ['/r']
    )
    expect(store.getSnapshot().series[0].tags).toEqual(['AutoTag'])

    store.updateSeries('/r/Series', { tags: [], tagsMode: 'manual' })

    expect(store.getSeriesMetadata('/r/Series')).toMatchObject({
      tags: [],
      tagsManual: true,
      autoTags: ['AutoTag']
    })
    expect(store.getSnapshot().series[0].tags).toEqual([])

    store.updateSeries('/r/Series', { tagsMode: 'auto' })

    expect(store.getSeriesMetadata('/r/Series')).toMatchObject({
      tags: [],
      tagsManual: false,
      autoTags: ['AutoTag']
    })
    expect(store.getSnapshot().series[0].tags).toEqual(['AutoTag'])
    store.close()
  })

  it('uses the series folder year when no volume has a structured year', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned(
          '/r/Series 2016/Vol1',
          ['/r/Series 2016/Vol1/1.webp'],
          '/r/Series 2016',
          { metadata: { year: null, author: '', tags: [] } }
        )
      ],
      ['/r']
    )

    const detail = store.getSeriesMetadata('/r/Series 2016')!
    expect(detail.autoYear).toBe(2016)
    expect(store.getSnapshot().series[0].year).toBe(2016)
    store.close()
  })

  it('uses the first non-empty effective volume author, including manual authors', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: 2018, author: 'Auto Author', tags: [] }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: { year: 2020, author: 'Author B', tags: [] }
        })
      ],
      ['/r']
    )
    expect(store.getSeriesMetadata('/r/Series')!.autoAuthor).toBe('Auto Author')

    store.updateComic('/r/Series/Vol1', {
      customTitle: null,
      author: 'Manual Volume Author'
    })
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: 2018, author: 'Auto Author', tags: [] }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: { year: 2020, author: 'Author B', tags: [] }
        })
      ],
      ['/r']
    )

    expect(store.getSeriesMetadata('/r/Series')!.autoAuthor).toBe(
      'Manual Volume Author'
    )
    store.close()
  })

  it('aggregates a union of more than 30 volume tags without a series cap', () => {
    const store = new LibraryStore(dbFile)
    const tagsA = Array.from({ length: 16 }, (_, index) => `Tag A${index}`)
    const tagsB = Array.from({ length: 16 }, (_, index) => `Tag B${index}`)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: null, author: '', tags: tagsA }
        }),
        scanned('/r/Series/Vol2', ['/r/Series/Vol2/1.webp'], '/r/Series', {
          metadata: { year: null, author: '', tags: tagsB }
        })
      ],
      ['/r']
    )

    const detail = store.getSeriesMetadata('/r/Series')!
    expect(detail.autoTags).toHaveLength(32)
    expect(store.getSnapshot().series[0].tags).toHaveLength(32)
    expect(seriesTagRows(dbFile, '/r/Series')).toHaveLength(32)
    store.close()
  })

  it('keeps the per-volume 30-tag cap', () => {
    const store = new LibraryStore(dbFile)
    const tags = Array.from({ length: 35 }, (_, index) => `Volume ${index}`)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: null, author: '', tags }
        })
      ],
      ['/r']
    )

    expect(comicTags(dbFile, '/r/Series/Vol1')).toHaveLength(30)
    expect(store.getSeriesMetadata('/r/Series')!.autoTags).toHaveLength(30)
    store.close()
  })

  it('accepts more than 30 manual series tags', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series')],
      ['/r']
    )
    const manual = Array.from(
      { length: 35 },
      (_, index) => `Manual ${String(index).padStart(2, '0')}`
    )
    store.updateSeries('/r/Series', { tags: manual, tagsMode: 'manual' })

    const detail = store.getSeriesMetadata('/r/Series')!
    expect(detail.tagsManual).toBe(true)
    expect(detail.tags).toHaveLength(35)
    expect(store.getSnapshot().series[0].tags).toHaveLength(35)
    expect(
      seriesTagRows(dbFile, '/r/Series').filter(row => row.source === 'manual')
    ).toHaveLength(35)
    store.close()
  })

  it('clears auto values but keeps manual metadata on a scan-retained zero-volume series', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan(
      [
        scanned('/r/Series/Vol1', ['/r/Series/Vol1/1.webp'], '/r/Series', {
          metadata: { year: 2018, author: 'Author A', tags: ['AutoTag'] }
        })
      ],
      ['/r']
    )
    store.updateSeries('/r/Series', {
      year: 1999,
      status: 'completed',
      tags: ['ManualTag'],
      tagsMode: 'manual'
    })
    const raw = new DatabaseSync(dbFile)
    raw.prepare('DELETE FROM comics WHERE folder_path = ?').run('/r/Series/Vol1')
    raw.close()
    store.recomputeSeriesAuto('/r/Series')

    expect(store.getSnapshot().series).toEqual([])
    expect(store.getSeriesMetadata('/r/Series')).toMatchObject({
      year: 1999,
      status: 'completed',
      tags: ['ManualTag'],
      tagsManual: true,
      autoYear: null,
      autoAuthor: '',
      autoTags: []
    })
    expect(
      comicTags(dbFile, '/r/Series/Vol1')
    ).toEqual([])
    store.close()
  })
})

describe('series relink', () => {
  it('moves a missing series onto a new folder, preserving metadata, progress, bookmarks and order', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series 2016')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp', '2.webp', '3.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp'])
    const dbPath = join(fsRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.applyScan(
      [
        scanned(
          oldVol1,
          ['1.webp', '2.webp', '3.webp'].map(name => join(oldVol1, name)),
          oldSeries
        ),
        scanned(oldVol2, [join(oldVol2, '1.webp')], oldSeries)
      ],
      [fsRoot]
    )
    store.updateSeries(oldSeries, {
      customTitle: '海境物语',
      author: '作者甲',
      year: 1999,
      status: 'completed',
      tags: ['奇幻'],
      tagsMode: 'manual'
    })
    store.updateComic(oldVol1, { customTitle: '第一卷', author: '卷作者' })
    store.saveProgress(oldVol1, 1, 0.6, false)
    store.toggleBookmark(oldVol1, 1)
    expect(store.setComicCover(oldVol1, join(oldVol1, '2.webp'))).toBe(true)
    expect(store.reorderVolumes(oldSeries, [oldVol2, oldVol1])).toBe(true)
    const identity = readSeriesIdentity(dbPath, oldSeries)!

    const newRoot = makeTempRoot()
    const newSeries = makeDir(newRoot, 'Series 2016')
    const newVol1 = makeComicDir(newSeries, 'Vol 1', ['1.webp', '2.webp', '3.webp'])
    const newVol2 = makeComicDir(newSeries, 'Vol 2', ['1.webp'])
    writeFileSync(
      join(newVol1, 'ComicInfo.xml'),
      '<ComicInfo><Year>2020</Year><Writer>New Author</Writer><Genre>NewTag</Genre></ComicInfo>'
    )
    writeFileSync(
      join(newVol2, 'ComicInfo.xml'),
      '<ComicInfo><Year>2018</Year><Writer>Other Author</Writer><Tags>OtherTag</Tags></ComicInfo>'
    )

    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])
    expect(
      store
        .getSnapshot()
        .series.find(item => item.seriesPath === oldSeries)!
        .volumes.every(volume => volume.isMissing)
    ).toBe(true)

    expect(store.relinkSeries(oldSeries, await scanSeriesFolder(newSeries))).toEqual({
      ok: true,
      movedVolumes: 2
    })

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    const series = snapshot.series[0]
    expect(series.seriesPath).toBe(newSeries)
    expect(series.title).toBe('Series 2016')
    expect(series.customTitle).toBe('海境物语')
    expect(series.author).toBe('作者甲')
    expect(series.year).toBe(1999)
    expect(series.status).toBe('completed')
    expect(series.tags).toEqual(['奇幻'])
    expect(series.volumes.map(volume => volume.folderPath)).toEqual([newVol2, newVol1])

    const moved = series.volumes.find(volume => volume.folderPath === newVol1)!
    expect(moved.seriesPath).toBe(newSeries)
    expect(moved.isMissing).toBe(false)
    expect(moved.customTitle).toBe('第一卷')
    expect(moved.author).toBe('卷作者')
    expect(moved.lastPageIndex).toBe(1)
    expect(moved.progress).toBe(0.6)
    expect(moved.isFinished).toBe(false)
    expect(moved.coverPath).toBe(join(newVol1, '2.webp'))
    expect(store.getBookmarks(newVol1).map(item => item.pageIndex)).toEqual([1])
    expect(store.getComic(newVol1)?.imagePaths).toEqual([
      join(newVol1, '1.webp'),
      join(newVol1, '2.webp'),
      join(newVol1, '3.webp')
    ])
    expect(store.hasImage(join(newVol1, '1.webp'))).toBe(true)
    expect(store.hasImage(join(oldVol1, '1.webp'))).toBe(false)
    expect(readSeriesIdentity(dbPath, newSeries)?.series_id).toBe(identity.series_id)

    expect(store.getSeriesMetadata(newSeries)).toMatchObject({
      customTitle: '海境物语',
      author: '作者甲',
      year: 1999,
      status: 'completed',
      tags: ['奇幻'],
      tagsManual: true,
      autoYear: 2018,
      autoAuthor: 'Other Author',
      autoTags: ['NewTag', 'OtherTag']
    })
    store.close()
  })

  it('returns no-matching-volumes and leaves the library unchanged', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'Series')
    const oldVol = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan([scanned(oldVol, [join(oldVol, '1.webp')], oldSeries)], [fsRoot])
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])
    const before = store.getSnapshot()

    const newRoot = makeTempRoot()
    const newSeries = makeDir(newRoot, 'Series')
    makeComicDir(newSeries, 'Other', ['1.webp'])
    const scannedVolumes = await scanSeriesFolder(newSeries)

    expect(store.relinkSeries(oldSeries, scannedVolumes)).toEqual({
      ok: false,
      reason: 'no-matching-volumes'
    })
    expect(store.getSnapshot()).toEqual(before)
    expect(store.relinkSeries(oldSeries, [])).toEqual({
      ok: false,
      reason: 'no-matching-volumes'
    })
    expect(store.getSnapshot()).toEqual(before)
    store.close()
  })

  it('merges a cross-disk move into an already-scanned target series', async () => {
    const oldRoot = makeTempRoot()
    const newRoot = makeTempRoot()
    const oldSeries = makeDir(oldRoot, 'Series 2016')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', [
      '1.webp',
      '2.webp',
      '3.webp'
    ])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp', '2.webp'])
    const dbPath = join(oldRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.addWatchedFolder(oldRoot)
    store.addWatchedFolder(newRoot)
    store.applyScan(
      [
        scanned(
          oldVol1,
          ['1.webp', '2.webp', '3.webp'].map(name => join(oldVol1, name)),
          oldSeries
        ),
        scanned(
          oldVol2,
          ['1.webp', '2.webp'].map(name => join(oldVol2, name)),
          oldSeries
        )
      ],
      [oldRoot]
    )
    store.updateSeries(oldSeries, {
      customTitle: '旧系列',
      author: '旧作者',
      year: 1999,
      status: 'completed',
      tags: ['旧标签', '共同标签'],
      tagsMode: 'manual'
    })
    store.updateComic(oldVol1, { customTitle: '旧一卷', author: '旧作者一' })
    store.updateComic(oldVol2, { customTitle: '旧二卷', author: '旧作者二' })
    store.saveProgress(oldVol1, 1, 0.4, false)
    store.saveProgress(oldVol2, 1, 0.5, false)
    store.toggleBookmark(oldVol1, 1)
    store.toggleBookmark(oldVol2, 0)
    expect(store.setComicCover(oldVol1, join(oldVol1, '3.webp'))).toBe(true)
    expect(store.setComicCover(oldVol2, join(oldVol2, '2.webp'))).toBe(true)
    const oldIdentity = readSeriesIdentity(dbPath, oldSeries)!

    // Copy the series onto a different root (new inodes = true cross-disk
    // move) and let the watcher scan the destination before the user relinks.
    const newSeries = makeDir(newRoot, 'Series 2016')
    const newVol1 = makeComicDir(newSeries, 'Vol 1', [
      '1.webp',
      '2.webp',
      '3.webp'
    ])
    const newVol2 = makeComicDir(newSeries, 'Vol 2', ['1.webp', '2.webp'])
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [oldRoot])
    store.applyScan(await scanWatchedRoot(newRoot), [newRoot])
    const targetIdentity = readSeriesIdentity(dbPath, newSeries)!
    expect(targetIdentity.series_id).not.toBe(oldIdentity.series_id)
    expect(
      store.getSnapshot().series.find(item => item.seriesPath === oldSeries)?.volumes
    ).toHaveLength(2)
    expect(
      store
        .getSnapshot()
        .series.find(item => item.seriesPath === oldSeries)!
        .volumes.every(volume => volume.isMissing)
    ).toBe(true)

    store.updateSeries(newSeries, {
      customTitle: '目标系列',
      author: '',
      year: 2022,
      tags: ['共同标签', '目标标签'],
      tagsMode: 'manual'
    })
    store.updateComic(newVol1, { customTitle: '目标一卷', author: '' })
    store.saveProgress(newVol1, 2, 0.9, true)
    store.saveProgress(newVol2, 0, 0.1, false)
    await new Promise(resolve => setTimeout(resolve, 20))
    store.saveProgress(oldVol2, 1, 0.5, false)
    store.toggleBookmark(newVol1, 2)
    store.toggleBookmark(newVol1, 1)
    expect(store.setComicCover(newVol1, join(newVol1, '2.webp'))).toBe(true)

    expect(store.relinkSeries(oldSeries, await scanSeriesFolder(newSeries))).toEqual({
      ok: true,
      movedVolumes: 2
    })

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    const series = snapshot.series[0]
    expect(series.seriesPath).toBe(newSeries)
    expect(series.customTitle).toBe('目标系列')
    expect(series.author).toBe('旧作者')
    expect(series.year).toBe(2022)
    expect(series.status).toBe('completed')
    expect([...series.tags].sort()).toEqual(
      ['共同标签', '目标标签', '旧标签'].sort()
    )
    expect(series.volumes.map(volume => volume.folderPath)).toEqual([
      newVol1,
      newVol2
    ])

    const vol1 = series.volumes.find(volume => volume.folderPath === newVol1)!
    expect(vol1).toMatchObject({
      customTitle: '目标一卷',
      author: '旧作者一',
      lastPageIndex: 2,
      progress: 0.9,
      isFinished: true,
      isMissing: false,
      coverPath: join(newVol1, '2.webp')
    })
    expect(store.getBookmarks(newVol1).map(item => item.pageIndex)).toEqual([1, 2])

    const vol2 = series.volumes.find(volume => volume.folderPath === newVol2)!
    expect(vol2).toMatchObject({
      customTitle: '旧二卷',
      author: '旧作者二',
      lastPageIndex: 1,
      progress: 0.5,
      isFinished: false,
      isMissing: false,
      coverPath: join(newVol2, '2.webp')
    })
    expect(store.getBookmarks(newVol2).map(item => item.pageIndex)).toEqual([0])

    expect(readSeriesIdentity(dbPath, newSeries)?.series_id).toBe(
      targetIdentity.series_id
    )
    expect(readSeriesIdentity(dbPath, oldSeries)).toBeUndefined()
    expect(store.hasImage(join(newVol1, '1.webp'))).toBe(true)
    expect(store.hasImage(join(oldVol1, '1.webp'))).toBe(false)
    store.close()
  })

  it('keeps unmatched old volumes missing when only some relative paths match', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(oldVol1, [join(oldVol1, '1.webp')], oldSeries),
        scanned(oldVol2, [join(oldVol2, '1.webp')], oldSeries)
      ],
      [fsRoot]
    )
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    const newRoot = makeTempRoot()
    const newSeries = makeDir(newRoot, 'Series')
    const newVol1 = makeComicDir(newSeries, 'Vol 1', ['1.webp'])

    expect(store.relinkSeries(oldSeries, await scanSeriesFolder(newSeries))).toEqual({
      ok: true,
      movedVolumes: 1
    })

    const series = store.getSnapshot().series[0]
    const expectedVol2 = join(newSeries, 'Vol 2')
    expect(series.volumes.map(volume => volume.folderPath)).toEqual([
      newVol1,
      expectedVol2
    ])
    expect(series.volumes[0]).toMatchObject({
      folderPath: newVol1,
      seriesPath: newSeries,
      isMissing: false
    })
    expect(series.volumes[1]).toMatchObject({
      folderPath: expectedVol2,
      seriesPath: newSeries,
      isMissing: true
    })
    store.close()
  })

  it('preserves a custom PDF page cover when relinking without a target series', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldPdf = join(oldSeries, 'Book.pdf')
    writeFileSync(oldPdf, 'pdf')
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(
          oldPdf,
          [0, 1, 2].map(page => pdfPageRef(oldPdf, page)),
          oldSeries,
          { kind: 'pdf', pageCount: 3 }
        )
      ],
      [fsRoot]
    )
    expect(store.setComicCover(oldPdf, pdfPageRef(oldPdf, 2))).toBe(true)
    store.saveProgress(oldPdf, 2, 1, true)
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    const newRoot = makeTempRoot()
    const newSeries = makeDir(newRoot, 'Series')
    const newPdf = join(newSeries, 'Book.pdf')
    const newPages = [0, 1, 2].map(page => pdfPageRef(newPdf, page))

    expect(
      store.relinkSeries(oldSeries, [
        scanned(newPdf, newPages, newSeries, { kind: 'pdf', pageCount: 3 })
      ])
    ).toEqual({ ok: true, movedVolumes: 1 })

    const comic = store.getSnapshot().comics[0]
    expect(comic.folderPath).toBe(newPdf)
    expect(comic.coverPath).toBe(pdfPageRef(newPdf, 2))
    expect(comic.progress).toBe(1)
    expect(comic.isFinished).toBe(true)
    store.close()
  })

  it('preserves a custom PDF page cover when merging into an already-scanned target', () => {
    const oldRoot = makeTempRoot()
    const newRoot = makeTempRoot()
    const oldSeries = makeDir(oldRoot, 'old/Series')
    const oldPdf = join(oldSeries, 'Book.pdf')
    writeFileSync(oldPdf, 'pdf')
    const newSeries = makeDir(newRoot, 'new/Series')
    const newPdf = join(newSeries, 'Book.pdf')
    writeFileSync(newPdf, 'pdf')
    const dbPath = join(oldRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.addWatchedFolder(oldRoot)
    store.addWatchedFolder(newRoot)
    store.applyScan(
      [
        scanned(
          oldPdf,
          [0, 1, 2].map(page => pdfPageRef(oldPdf, page)),
          oldSeries,
          { kind: 'pdf', pageCount: 3 }
        )
      ],
      [oldRoot]
    )
    expect(store.setComicCover(oldPdf, pdfPageRef(oldPdf, 2))).toBe(true)
    store.applyScan(
      [
        scanned(
          newPdf,
          [0, 1, 2].map(page => pdfPageRef(newPdf, page)),
          newSeries,
          { kind: 'pdf', pageCount: 3 }
        )
      ],
      [newRoot]
    )
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [oldRoot])

    expect(
      store.relinkSeries(oldSeries, [
        scanned(
          newPdf,
          [0, 1, 2].map(page => pdfPageRef(newPdf, page)),
          newSeries,
          { kind: 'pdf', pageCount: 3 }
        )
      ])
    ).toEqual({ ok: true, movedVolumes: 1 })

    const snapshot = store.getSnapshot()
    expect(snapshot.series).toHaveLength(1)
    expect(snapshot.series[0].seriesPath).toBe(newSeries)
    expect(
      snapshot.series[0].volumes.find(volume => volume.folderPath === newPdf)?.coverPath
    ).toBe(pdfPageRef(newPdf, 2))
    store.close()
  })

  it('relinks a single-volume series whose folder is the volume itself', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeComicDir(fsRoot, 'Old', ['1.webp', '2.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan(
      [
        scanned(
          oldSeries,
          [join(oldSeries, '1.webp'), join(oldSeries, '2.webp')],
          oldSeries
        )
      ],
      [fsRoot]
    )
    store.updateSeries(oldSeries, { customTitle: '单卷系列' })
    store.saveProgress(oldSeries, 1, 0.5, false)
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    const newRoot = makeTempRoot()
    const newSeries = makeComicDir(newRoot, 'New', ['1.webp', '2.webp'])

    expect(store.relinkSeries(oldSeries, [scanComicFolder(newSeries)!])).toEqual({
      ok: true,
      movedVolumes: 1
    })

    const series = store.getSnapshot().series[0]
    expect(series.seriesPath).toBe(newSeries)
    expect(series.customTitle).toBe('单卷系列')
    expect(series.volumes[0]).toMatchObject({
      folderPath: newSeries,
      seriesPath: newSeries,
      isMissing: false,
      progress: 0.5
    })
    store.close()
  })

  it('adds extra volumes found in the target folder after the matched ones', async () => {
    const fsRoot = makeTempRoot()
    const oldSeries = makeDir(fsRoot, 'old/Series')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp'])
    const store = new LibraryStore(join(fsRoot, 'library.sqlite'))
    store.applyScan([scanned(oldVol1, [join(oldVol1, '1.webp')], oldSeries)], [fsRoot])
    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [fsRoot])

    const newRoot = makeTempRoot()
    const newSeries = makeDir(newRoot, 'Series')
    const newVol1 = makeComicDir(newSeries, 'Vol 1', ['1.webp'])
    const newVol2 = makeComicDir(newSeries, 'Vol 2', ['1.webp', '2.webp'])

    expect(store.relinkSeries(oldSeries, await scanSeriesFolder(newSeries))).toEqual({
      ok: true,
      movedVolumes: 1
    })

    const volumes = store.getSnapshot().series[0].volumes
    expect(volumes.map(volume => volume.folderPath)).toEqual([newVol1, newVol2])
    expect(volumes[1]).toMatchObject({
      folderPath: newVol2,
      seriesPath: newSeries,
      title: 'Vol 2',
      pageCount: 2,
      progress: 0,
      isMissing: false
    })
    store.close()
  })

  it('rejects unknown series and series that are not missing', () => {
    const store = new LibraryStore(dbFile)
    expect(store.relinkSeries('/nope', [])).toEqual({
      ok: false,
      reason: 'not-found'
    })

    store.applyScan(
      [scanned('/r/Series/Vol 1', ['/r/Series/Vol 1/1.webp'], '/r/Series')],
      ['/r']
    )
    expect(
      store.relinkSeries('/r/Series', [
        scanned('/other/Series/Vol 1', ['/other/Series/Vol 1/1.webp'], '/other/Series')
      ])
    ).toEqual({ ok: false, reason: 'missing' })
    expect(store.getSnapshot().comics[0].isMissing).toBe(false)
    store.close()
  })
})

function hiddenRows(
  dbPath: string,
  volumePath: string
): { page_ref: string; hidden_at: string }[] {
  const db = new DatabaseSync(dbPath)
  const rows = db
    .prepare(
      'SELECT page_ref, hidden_at FROM hidden_pages WHERE volume_path = ? ORDER BY page_ref'
    )
    .all(volumePath) as unknown as { page_ref: string; hidden_at: string }[]
  db.close()
  return rows.map(row => ({ ...row }))
}

interface StoredComicRow {
  last_page_index: number
  progress: number
  is_finished: number
}

function storedComicRow(
  dbPath: string,
  volumePath: string
): StoredComicRow | undefined {
  const db = new DatabaseSync(dbPath)
  const row = db
    .prepare(
      'SELECT last_page_index, progress, is_finished FROM comics WHERE folder_path = ?'
    )
    .get(volumePath) as unknown as StoredComicRow | undefined
  db.close()
  return row
}

describe('hidden pages across scan and relink', () => {
  it('relinkComic maps hidden pages by page index and prunes what no longer exists', () => {
    const store = new LibraryStore(dbFile)
    const oldPages = ['/r/Old/1.webp', '/r/Old/2.webp', '/r/Old/3.webp', '/r/Old/4.webp', '/r/Old/5.webp']
    store.applyScan([scanned('/r/Old', oldPages)], ['/r'])
    expect(store.hidePages('/r/Old', ['/r/Old/2.webp', '/r/Old/4.webp'], 0).ok).toBe(true)
    store.saveProgress('/r/Old', 1, 0.4, false) // 可见 1 → 原始 2(3.webp)
    const hiddenBefore = hiddenRows(dbFile, '/r/Old')
    expect(hiddenBefore.map(row => row.page_ref)).toEqual(['/r/Old/2.webp', '/r/Old/4.webp'])

    store.applyScan([], ['/r'])
    const newPages = ['/r/New/a.webp', '/r/New/b.webp', '/r/New/c.webp', '/r/New/d.webp']
    expect(store.relinkComic('/r/Old', scanned('/r/New', newPages))).toBe('ok')

    // 同序号映射:原始 1 → 新 b,原始 3 → 新 d;原 hidden_at 保留
    expect(hiddenRows(dbFile, '/r/New')).toEqual([
      { page_ref: '/r/New/b.webp', hidden_at: hiddenBefore[0].hidden_at },
      { page_ref: '/r/New/d.webp', hidden_at: hiddenBefore[1].hidden_at }
    ])
    expect(hiddenRows(dbFile, '/r/Old')).toEqual([])
    // 重算:存储原始 2(c.webp)在可见序列 [a, c] 里是第 2 张 → 读完
    const row = storedComicRow(dbFile, '/r/New')
    expect(row).toMatchObject({ last_page_index: 2, progress: 1, is_finished: 1 })
    const summary = store.getSnapshot().comics[0]
    expect(summary.pageCount).toBe(2)
    expect(summary.lastPageIndex).toBe(1)
    store.close()
  })

  it('relinkSeries remaps hidden refs with the new series path', () => {
    const store = new LibraryStore(dbFile)
    const oldVol = '/r/Old/Vol 1'
    const oldPages = ['/r/Old/Vol 1/1.webp', '/r/Old/Vol 1/2.webp', '/r/Old/Vol 1/3.webp']
    store.applyScan([scanned(oldVol, oldPages, '/r/Old')], ['/r'])
    expect(store.hidePages(oldVol, ['/r/Old/Vol 1/2.webp'], 0).ok).toBe(true)
    const hiddenBefore = hiddenRows(dbFile, oldVol)
    expect(hiddenBefore).toHaveLength(1)

    store.applyScan([], ['/r'])
    const newVol = '/r/New/Vol 1'
    const newPages = ['/r/New/Vol 1/1.webp', '/r/New/Vol 1/2.webp', '/r/New/Vol 1/3.webp']
    expect(store.relinkSeries('/r/Old', [scanned(newVol, newPages, '/r/New')])).toEqual({
      ok: true,
      movedVolumes: 1
    })

    expect(hiddenRows(dbFile, newVol)).toEqual([
      { page_ref: '/r/New/Vol 1/2.webp', hidden_at: hiddenBefore[0].hidden_at }
    ])
    expect(hiddenRows(dbFile, oldVol)).toEqual([])
    const summary = store.getSnapshot().comics[0]
    expect(summary.folderPath).toBe(newVol)
    expect(summary.pageCount).toBe(2)
    store.close()
  })

  it('relinkSeries onto an existing target unions hidden pages and moves unmatched ones', () => {
    const oldRoot = makeTempRoot()
    const newRoot = makeTempRoot()
    const oldSeries = makeDir(oldRoot, 'old/Series')
    const oldVol1 = makeComicDir(oldSeries, 'Vol 1', ['1.webp', '2.webp', '3.webp'])
    const oldVol2 = makeComicDir(oldSeries, 'Vol 2', ['1.webp', '2.webp'])
    const dbPath = join(oldRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.addWatchedFolder(oldRoot)
    store.addWatchedFolder(newRoot)
    store.applyScan(
      [
        scanned(oldVol1, ['1.webp', '2.webp', '3.webp'].map(n => join(oldVol1, n)), oldSeries),
        scanned(oldVol2, ['1.webp', '2.webp'].map(n => join(oldVol2, n)), oldSeries)
      ],
      [oldRoot]
    )
    expect(store.hidePages(oldVol1, [join(oldVol1, '2.webp')], 0).ok).toBe(true)
    store.saveProgress(oldVol1, 1, 0.8, false) // 可见 1 → 原始 2(3.webp)
    expect(store.hidePages(oldVol2, [join(oldVol2, '1.webp')], 0).ok).toBe(true)
    const oldHidden1 = hiddenRows(dbPath, oldVol1)
    const oldHidden2 = hiddenRows(dbPath, oldVol2)

    // 目标系列已被扫描:Vol 1 有自己的隐藏页(3.webp)
    const newSeries = makeDir(newRoot, 'Series')
    const newVol1 = makeComicDir(newSeries, 'Vol 1', ['1.webp', '2.webp', '3.webp'])
    store.applyScan(
      [scanned(newVol1, ['1.webp', '2.webp', '3.webp'].map(n => join(newVol1, n)), newSeries)],
      [newRoot]
    )
    expect(store.hidePages(newVol1, [join(newVol1, '3.webp')], 0).ok).toBe(true)
    const targetHidden3 = hiddenRows(dbPath, newVol1)[0].hidden_at

    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [oldRoot])

    const newVol2 = join(newSeries, 'Vol 2')
    expect(
      store.relinkSeries(oldSeries, [
        scanned(newVol1, ['1.webp', '2.webp', '3.webp'].map(n => join(newVol1, n)), newSeries),
        scanned(newVol2, ['1.webp', '2.webp'].map(n => join(newVol2, n)), newSeries)
      ])
    ).toEqual({ ok: true, movedVolumes: 2 })

    // 匹配卷:旧隐藏页并入目标同序号页,目标已有隐藏行保持不变
    expect(hiddenRows(dbPath, newVol1)).toEqual([
      { page_ref: join(newVol1, '2.webp'), hidden_at: oldHidden1[0].hidden_at },
      { page_ref: join(newVol1, '3.webp'), hidden_at: targetHidden3 }
    ])
    // 合并后只剩 1 张可见页(1.webp),重算:存储原始 2 → 可见 0 → 原始 0
    expect(storedComicRow(dbPath, newVol1)).toMatchObject({
      last_page_index: 0,
      progress: 1,
      is_finished: 1
    })
    // 未匹配卷:隐藏页随卷移动到目标路径并重写引用
    expect(hiddenRows(dbPath, newVol2)).toEqual([
      { page_ref: join(newVol2, '1.webp'), hidden_at: oldHidden2[0].hidden_at }
    ])
    expect(storedComicRow(dbPath, newVol2)).toMatchObject({
      last_page_index: 1,
      progress: 1
    })
    expect(hiddenRows(dbPath, oldVol1)).toEqual([])
    expect(hiddenRows(dbPath, oldVol2)).toEqual([])
    store.close()
  })

  it('leaves stored values untouched when a merged volume has no visible pages', () => {
    const oldRoot = makeTempRoot()
    const newRoot = makeTempRoot()
    const oldSeries = makeDir(oldRoot, 'old/Series')
    const oldVol = makeComicDir(oldSeries, 'Vol 1', ['1.webp', '2.webp'])
    const dbPath = join(oldRoot, 'library.sqlite')
    const store = new LibraryStore(dbPath)
    store.addWatchedFolder(oldRoot)
    store.addWatchedFolder(newRoot)
    store.applyScan(
      [scanned(oldVol, ['1.webp', '2.webp'].map(n => join(oldVol, n)), oldSeries)],
      [oldRoot]
    )
    expect(store.hidePages(oldVol, [join(oldVol, '1.webp')], 0).ok).toBe(true)
    store.saveProgress(oldVol, 0, 0.6, false)

    const newSeries = makeDir(newRoot, 'Series')
    const newVol = makeComicDir(newSeries, 'Vol 1', ['1.webp', '2.webp'])
    store.applyScan(
      [scanned(newVol, ['1.webp', '2.webp'].map(n => join(newVol, n)), newSeries)],
      [newRoot]
    )
    expect(store.hidePages(newVol, [join(newVol, '2.webp')], 0).ok).toBe(true)

    rmSync(oldSeries, { recursive: true, force: true })
    store.applyScan([], [oldRoot])

    expect(
      store.relinkSeries(oldSeries, [
        scanned(newVol, ['1.webp', '2.webp'].map(n => join(newVol, n)), newSeries)
      ])
    ).toEqual({ ok: true, movedVolumes: 1 })

    // 合并后两页都被隐藏:重算必须保持存储值而不是清零
    // (saveProgress 时可见 0 映射到原始 1:第一张可见页是 2.webp)
    expect(hiddenRows(dbPath, newVol).map(row => row.page_ref)).toEqual([
      join(newVol, '1.webp'),
      join(newVol, '2.webp')
    ])
    expect(storedComicRow(dbPath, newVol)).toMatchObject({
      last_page_index: 1,
      progress: 0.6,
      is_finished: 0
    })
    expect(store.getSnapshot().comics[0].pageCount).toBe(0)
    store.close()
  })

  it('deleting a volume removes its hidden rows', () => {
    const store = new LibraryStore(dbFile)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    expect(store.hidePages('/r/A', ['/r/A/2.webp'], 0).ok).toBe(true)
    expect(hiddenRows(dbFile, '/r/A')).toHaveLength(1)

    store.applyScan([], ['/r'])
    expect(store.removeComic('/r/A')).toBe(true)
    expect(hiddenRows(dbFile, '/r/A')).toEqual([])
    store.close()
  })
})

describe('newer schema versions', () => {
  it('refuses a database from a newer app, asks for an upgrade, and leaves the file alone', () => {
    const raw = new DatabaseSync(dbFile)
    raw.exec('PRAGMA user_version = 99')
    raw.close()

    let thrown: unknown
    try {
      new LibraryStore(dbFile)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    const message = (thrown as Error).message
    expect(message).toMatch(/unsupported database version 99/)
    expect(message).toMatch(/升级/)

    const check = new DatabaseSync(dbFile)
    expect(
      (check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    ).toBe(99)
    check.close()
    // 最后一个连接关闭时会删掉 -wal / -shm;残留即说明连接没有关闭
    expect(
      readdirSync(root).filter(name => name.endsWith('-wal') || name.endsWith('-shm'))
    ).toEqual([])
    expect(readdirSync(root).some(name => name.includes('corrupt'))).toBe(false)
  })
})
