import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import {
  rescanDirs,
  scanWatchedRoot,
  type ScannedComic
} from '../src/main/scannerService'

const ROOT = process.cwd()
const FIXTURE = resolve(join(ROOT, 'tests/fixtures/scan'))
const GOLDEN_DIR = join(ROOT, 'tests/golden')
const GOLDEN_FULL = join(GOLDEN_DIR, 'scanner-full.json')
const GOLDEN_RESCAN = join(GOLDEN_DIR, 'scanner-rescan.json')
const PLACEHOLDER = '<fixture>'

function normalizeRef(value: string, root: string, encodedRoot: string): string {
  return value.replaceAll(root, PLACEHOLDER).replaceAll(encodedRoot, PLACEHOLDER)
}

function normalizeComics(comics: ScannedComic[], fixtureRoot: string): ScannedComic[] {
  const root = resolve(fixtureRoot)
  const encodedRoot = encodeURIComponent(root)
  const norm = (value: string): string => normalizeRef(value, root, encodedRoot)

  return comics
    .map(comic => ({
      ...comic,
      folderPath: norm(comic.folderPath),
      seriesPath: norm(comic.seriesPath),
      imagePaths: comic.imagePaths.map(norm),
      coverPath: comic.coverPath === null ? null : norm(comic.coverPath),
      metadata: {
        year: comic.metadata.year,
        author: comic.metadata.author,
        tags: [...comic.metadata.tags]
      }
    }))
    .sort((a, b) =>
      a.folderPath < b.folderPath ? -1 : a.folderPath > b.folderPath ? 1 : 0
    )
}

function rescanTargets(): string[] {
  return [
    join(FIXTURE, '系列A', '第1卷', '001.webp'),
    join(FIXTURE, '系列A', '第2卷.pdf'),
    join(FIXTURE, '单卷系列', '001.webp'),
    join(FIXTURE, '系列B', '不存在', '001.webp')
  ]
}

function writeGoldenIfRequested(path: string, value: unknown): void {
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true })
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
  }
}

describe('scanner golden parity', () => {
  it('matches the checked-in Electron full-root scan', async () => {
    const actual = normalizeComics(await scanWatchedRoot(FIXTURE), FIXTURE)
    writeGoldenIfRequested(GOLDEN_FULL, actual)
    expect(actual).toEqual(JSON.parse(readFileSync(GOLDEN_FULL, 'utf8')))
  })

  it('matches the checked-in Electron incremental rescan', async () => {
    const actual = normalizeComics(
      await rescanDirs(rescanTargets(), [FIXTURE]),
      FIXTURE
    )
    writeGoldenIfRequested(GOLDEN_RESCAN, actual)
    expect(actual).toEqual(JSON.parse(readFileSync(GOLDEN_RESCAN, 'utf8')))
  })
})
