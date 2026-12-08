import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { LibraryStore } from '../src/main/libraryStore'
import { makeTempRoot } from './helpers/fixtures'

const ROOT = process.cwd()
const FIXTURE = join(ROOT, 'tests/fixtures/library-v7.sql')
const GOLDEN = join(ROOT, 'tests/golden/library-snapshot.json')

/**
 * 用同一份 v7 夹具建库,经 Electron 的 `LibraryStore` 取快照。Rust 侧的
 * `src-tauri/tests/snapshot_golden.rs` 打开同一个夹具并比对同一个黄金文件。
 */
function snapshotFromFixture(): unknown {
  const root = makeTempRoot()
  const dbFile = join(root, 'library.sqlite')
  const db = new DatabaseSync(dbFile)
  db.exec(readFileSync(FIXTURE, 'utf8'))
  db.close()

  const store = new LibraryStore(dbFile, join(root, 'library.json'))
  try {
    return JSON.parse(JSON.stringify(store.getSnapshot()))
  } finally {
    store.close()
  }
}

describe('library snapshot golden parity', () => {
  it('matches the checked-in Electron snapshot', () => {
    const snapshot = snapshotFromFixture()

    if (process.env.UPDATE_GOLDEN === '1') {
      mkdirSync(join(ROOT, 'tests/golden'), { recursive: true })
      writeFileSync(GOLDEN, `${JSON.stringify(snapshot, null, 2)}\n`)
    }

    expect(snapshot).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')))
  })
})
