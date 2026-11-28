import { describe, it, expect } from 'vitest'
import { mkdirSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  scanComicFolder,
  scanWatchedRoot,
  rescanDirs,
  isSupportedImageFile,
  SUPPORTED_EXTENSIONS
} from '../src/main/scannerService'
import { makeTempRoot, makeComicDir, makeDir, pathsOf } from './helpers/fixtures'

describe('isSupportedImageFile', () => {
  it('支持五种扩展名', () => {
    for (const ext of ['.webp', '.jpg', '.jpeg', '.png', '.gif']) {
      expect(isSupportedImageFile(`x${ext}`)).toBe(true)
      expect(SUPPORTED_EXTENSIONS.has(ext)).toBe(true)
    }
  })
  it('大小写不敏感', () => {
    expect(isSupportedImageFile('X.JPG')).toBe(true)
    expect(isSupportedImageFile('X.WebP')).toBe(true)
  })
  it('非图片扩展名与伪装名不支持', () => {
    expect(isSupportedImageFile('x.txt')).toBe(false)
    expect(isSupportedImageFile('x.webpx')).toBe(false)
    expect(isSupportedImageFile('webp')).toBe(false)
  })
})

describe('scanWatchedRoot', () => {
  it('发现直接含图片的目录,自然排序,标题为目录名', async () => {
    const root = makeTempRoot()
    makeComicDir(root, 'ComicB', ['1.webp'])
    makeComicDir(root, 'ComicA', ['10.webp', '2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(2)
    const a = comics.find(c => c.title === 'ComicA')!
    expect(a.imagePaths.map(p => p.split('/').pop())).toEqual(['2.webp', '10.webp'])
    expect(a.seriesPath).toBe(root)
  })

  it('监控根本身直接含图片时是单卷系列', async () => {
    const root = makeTempRoot()
    writeFileSync(join(root, '1.webp'), 'x')
    const comics = await scanWatchedRoot(root)
    expect(comics).toHaveLength(1)
    expect(comics[0].folderPath).toBe(root)
    expect(comics[0].seriesPath).toBe(root)
  })

  it('系列目录下的多个卷共享 seriesPath', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const vol1 = makeComicDir(series, 'Vol1', ['1.webp'])
    const vol2 = makeComicDir(series, 'Vol2', ['2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics).sort()).toEqual([vol1, vol2].sort())
    expect(comics.every(c => c.seriesPath === series)).toBe(true)
  })

  it('根下多个系列各自归属', async () => {
    const root = makeTempRoot()
    const a = makeDir(root, 'SeriesA')
    const b = makeDir(root, 'SeriesB')
    makeComicDir(a, 'Vol1', ['1.webp'])
    makeComicDir(b, 'Vol1', ['2.webp'])
    const comics = await scanWatchedRoot(root)
    expect(comics.find(c => c.folderPath.endsWith('Vol1') && c.seriesPath === a)).toBeTruthy()
    expect(comics.find(c => c.folderPath.endsWith('Vol1') && c.seriesPath === b)).toBeTruthy()
  })

  it('空目录与纯文本目录不入库', async () => {
    const root = makeTempRoot()
    makeDir(root, 'Empty')
    makeComicDir(root, 'OnlyTxt', ['a.txt', 'b.pdf'])
    expect(await scanWatchedRoot(root)).toHaveLength(0)
  })

  it('嵌套:祖先含图片时各自成书', async () => {
    const root = makeTempRoot()
    const author = makeComicDir(root, 'Author', ['cover.jpg'])
    const series = makeComicDir(author, 'Series', ['01.webp'])
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics).sort()).toEqual([author, series].sort())
    expect(comics.find(c => c.folderPath === series)?.seriesPath).toBe(author)
  })

  it('跳过隐藏文件与隐藏目录', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    writeFileSync(join(comic, '.DS_Store'), 'x')
    const hidden = makeDir(root, '.hidden')
    writeFileSync(join(hidden, '1.webp'), 'x')
    const comics = await scanWatchedRoot(root)
    expect(pathsOf(comics)).toEqual([comic])
  })

  it('跳过符号链接,避免环', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    symlinkSync(root, join(comic, 'loop'))
    expect(await scanWatchedRoot(root)).toHaveLength(1)
  })

  it('目录不存在或不可读返回空数组不抛错', async () => {
    expect(await scanWatchedRoot('/nonexistent-itsuka-xyz')).toEqual([])
  })
})

describe('scanComicFolder', () => {
  it('只扫描目录直接图片并自然排序', () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['10.webp', '2.webp'])
    const nested = makeComicDir(comic, 'Nested', ['1.webp'])
    const result = scanComicFolder(comic)
    expect(result?.folderPath).toBe(comic)
    expect(result?.seriesPath).toBe(comic)
    expect(result?.title).toBe('Comic')
    expect(result?.imagePaths.map(p => p.split('/').pop())).toEqual(['2.webp', '10.webp'])
    expect(result?.imagePaths).not.toContain(join(nested, '1.webp'))
  })

  it('没有直接图片或目录不存在返回 null', () => {
    const root = makeTempRoot()
    expect(scanComicFolder(makeDir(root, 'Empty'))).toBeNull()
    expect(scanComicFolder(join(root, 'missing'))).toBeNull()
  })
})

describe('rescanDirs', () => {
  it('对目录及祖先链做单层判定并去重', async () => {
    const root = makeTempRoot()
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    const sub = makeComicDir(comic, 'sub', ['2.webp'])
    const deep = join(sub, 'x.webp')
    const results = await rescanDirs([deep], [root])
    expect(pathsOf(results).sort()).toEqual([comic, sub].sort())
    expect(results.find(c => c.folderPath === sub)?.seriesPath).toBe(comic)
  })

  it('系列下的卷重扫时保留系列归属', async () => {
    const root = makeTempRoot()
    const series = makeDir(root, 'SeriesA')
    const vol = makeComicDir(series, 'Vol1', ['1.webp'])
    const results = await rescanDirs([join(vol, '1.webp')], [root])
    expect(results).toHaveLength(1)
    expect(results[0].folderPath).toBe(vol)
    expect(results[0].seriesPath).toBe(series)
  })

  it('祖先无直接图片则不产出', async () => {
    const root = makeTempRoot()
    const author = makeDir(root, 'Author')
    const series = makeComicDir(author, 'Series', ['1.webp'])
    const results = await rescanDirs([join(series, '1.webp')], [root])
    expect(pathsOf(results)).toEqual([series])
    expect(results[0].seriesPath).toBe(author)
  })

  it('目录已删除则无产出不抛错', async () => {
    const root = makeTempRoot()
    mkdirSync(root, { recursive: true })
    expect(await rescanDirs([join(root, 'gone', 'x.webp')], [root])).toEqual([])
  })

  it('给定监控根时不越界扫描根外的祖先', async () => {
    const parent = makeTempRoot()
    const root = makeDir(parent, 'Comics')
    const comic = makeComicDir(root, 'Comic', ['1.webp'])
    writeFileSync(join(parent, 'stray.webp'), 'x')
    const results = await rescanDirs([join(comic, '1.webp')], [root])
    expect(pathsOf(results)).toEqual([comic])
    expect(results[0].seriesPath).toBe(root)
  })

  it('监控根本身含图片时 seriesPath 为根本身', async () => {
    const root = makeTempRoot()
    writeFileSync(join(root, '1.webp'), 'x')
    const results = await rescanDirs([root], [root])
    expect(results).toHaveLength(1)
    expect(results[0].seriesPath).toBe(root)
  })
})
