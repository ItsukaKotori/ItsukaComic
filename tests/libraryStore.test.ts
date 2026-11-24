import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { LibraryStore, isInside } from '../src/main/libraryStore'
import type { ScannedComic } from '../src/main/scannerService'
import { makeTempRoot, makeComicDir } from './helpers/fixtures'

let root: string
let file: string

function scanned(folderPath: string, images: string[]): ScannedComic {
  return { folderPath, title: folderPath.split('/').pop()!, imagePaths: images }
}

beforeEach(() => {
  root = makeTempRoot()
  file = join(root, 'library.json')
})

describe('加载', () => {
  it('文件不存在时为空库', () => {
    const store = new LibraryStore(file)
    expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [] })
  })
  it('损坏文件被移为 .corrupt-* 并空库启动', () => {
    writeFileSync(file, '{not json')
    const store = new LibraryStore(file)
    expect(store.getSnapshot().comics).toEqual([])
    expect(existsSync(file)).toBe(false)
    const files = readdirSync(root)
    expect(files.some(f => f.startsWith('library.json.corrupt-'))).toBe(true)
  })
  it('合法数据正常读回', () => {
    const ok = { version: 1, watchedFolders: ['/a'], comics: [] }
    writeFileSync(file, JSON.stringify(ok))
    const store = new LibraryStore(file)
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
      writeFileSync(file, JSON.stringify(bad))
      const store = new LibraryStore(file)
      expect(() => store.getSnapshot()).not.toThrow()
      expect(store.getSnapshot()).toEqual({ watchedFolders: [], comics: [] })
      expect(readdirSync(root).some(f => f.startsWith('library.json.corrupt-'))).toBe(true)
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
    const [comic] = new LibraryStore(file).getSnapshot().comics
    expect(comic.customTitle).toBeNull()
    expect(comic.author).toBe('')
  })
})

describe('监控文件夹', () => {
  it('添加去重、移除生效、持久化到磁盘', () => {
    const store = new LibraryStore(file)
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/comics')
    store.addWatchedFolder('/more')
    expect(store.getSnapshot().watchedFolders).toEqual(['/comics', '/more'])
    store.removeWatchedFolder('/comics')
    const reloaded = new LibraryStore(file)
    expect(reloaded.getSnapshot().watchedFolders).toEqual(['/more'])
  })
})

describe('applyScan', () => {
  it('新漫画入库且封面为第一张图', () => {
    const store = new LibraryStore(file)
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
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 5, 0.5, false)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(5)
    expect(comic.pageCount).toBe(2)
    expect(comic.isMissing).toBe(false)
  })
  it('受影响范围内缺席的记录置 isMissing,记录保留', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    const [comic] = store.getSnapshot().comics
    expect(comic.isMissing).toBe(true)
    expect(store.getSnapshot().comics).toHaveLength(1)
  })
  it('其他根目录下的记录不受影响', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([scanned('/other/B', ['/other/B/1.webp'])], ['/other'])
    const a = store.getSnapshot().comics.find(c => c.title === 'A')!
    expect(a.isMissing).toBe(false)
  })
  it('文件夹恢复后清 isMissing', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.applyScan([], ['/r'])
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.getSnapshot().comics[0].isMissing).toBe(false)
  })

  it('重复扫描保留自定义书名和作者', () => {
    const store = new LibraryStore(file)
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
    const store = new LibraryStore(join(fsRoot, 'library.json'))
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
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.saveProgress('/r/A', 3, 1.5, true)
    const reloaded = new LibraryStore(file)
    const [comic] = reloaded.getSnapshot().comics
    expect(comic.lastPageIndex).toBe(3)
    expect(comic.progress).toBe(1)
    expect(comic.isFinished).toBe(true)
    expect(comic.lastReadAt).not.toBeNull()
  })
  it('未知文件夹无操作不抛错', () => {
    const store = new LibraryStore(file)
    expect(() => store.saveProgress('/none', 1, 0.5, false)).not.toThrow()
  })
})

describe('updateComic', () => {
  it('写入自定义书名/作者、去空格并持久化', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateComic('/r/A', { customTitle: ' 银河英雄传说 ', author: ' 田中芳树 ' })
    const reloaded = new LibraryStore(file)
    const [comic] = reloaded.getSnapshot().comics
    expect(comic.customTitle).toBe('银河英雄传说')
    expect(comic.author).toBe('田中芳树')
  })

  it('空书名回到 null，作者可清空', () => {
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    store.updateComic('/r/A', { customTitle: '临时', author: '某人' })
    store.updateComic('/r/A', { customTitle: '   ', author: '' })
    const [comic] = store.getSnapshot().comics
    expect(comic.customTitle).toBeNull()
    expect(comic.author).toBe('')
  })

  it('未知文件夹不抛错', () => {
    const store = new LibraryStore(file)
    expect(() =>
      store.updateComic('/none', { customTitle: 'x', author: 'y' })
    ).not.toThrow()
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
    const store = new LibraryStore(file)
    store.applyScan([scanned('/r/A', ['/r/A/1.webp', '/r/A/2.webp'])], ['/r'])
    expect(store.hasImage('/r/A/1.webp')).toBe(true)
    expect(store.hasImage('/r/A/2.webp')).toBe(true)
    expect(store.hasImage('/etc/passwd')).toBe(false)

    store.applyScan([scanned('/r/A', ['/r/A/1.webp'])], ['/r'])
    expect(store.hasImage('/r/A/1.webp')).toBe(true)
    expect(store.hasImage('/r/A/2.webp')).toBe(false)
  })
})
