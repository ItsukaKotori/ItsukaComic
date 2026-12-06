import { describe, it, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import {
  createHiddenPagesTable,
  selectHiddenRefs,
  selectHiddenCounts,
  selectHiddenRows,
  insertHiddenPage,
  deleteHiddenPages,
  deleteAllHiddenPages,
  pruneOrphanHiddenPages,
  moveHiddenPages,
  mergeHiddenPagesByIndex,
  type HiddenPageRow
} from '../src/main/hiddenPagesStore'

let db: DatabaseSync

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(`
    CREATE TABLE comics (folder_path TEXT PRIMARY KEY);
    CREATE TABLE comic_pages (
      folder_path TEXT NOT NULL REFERENCES comics(folder_path) ON DELETE CASCADE,
      page_index INTEGER NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (folder_path, page_index)
    );
  `)
  createHiddenPagesTable(db)
})

function seedVolume(volumePath: string, pages: string[]): void {
  db.prepare('INSERT INTO comics(folder_path) VALUES (?)').run(volumePath)
  const insert = db.prepare(
    'INSERT INTO comic_pages(folder_path, page_index, path) VALUES (?, ?, ?)'
  )
  pages.forEach((path, index) => insert.run(volumePath, index, path))
}

function hiddenRows(volumePath: string): HiddenPageRow[] {
  return selectHiddenRows(db, volumePath)
}

function objectNames(): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type IN ('table', 'index')
           AND name IN ('hidden_pages', 'idx_hidden_pages_page')`
      )
      .all() as unknown as { name: string }[]
  ).map(row => row.name)
}

describe('createHiddenPagesTable', () => {
  it('创建隐藏页表与索引且幂等', () => {
    expect(objectNames()).toEqual(
      expect.arrayContaining(['hidden_pages', 'idx_hidden_pages_page'])
    )
    const columns = (
      db.prepare('PRAGMA table_info(hidden_pages)').all() as unknown as {
        name: string
        pk: number
      }[]
    ).map(row => row.name)
    expect(columns).toEqual(['volume_path', 'page_ref', 'hidden_at'])
    expect(
      (
        db.prepare('PRAGMA table_info(hidden_pages)').all() as unknown as {
          name: string
          pk: number
        }[]
      )
        .filter(row => row.pk > 0)
        .map(row => row.name)
    ).toEqual(['volume_path', 'page_ref'])

    expect(() => createHiddenPagesTable(db)).not.toThrow()
    expect(objectNames()).toEqual(
      expect.arrayContaining(['hidden_pages', 'idx_hidden_pages_page'])
    )
  })
})

describe('insert / select', () => {
  it('插入隐藏页并按卷读回', () => {
    seedVolume('/r/A', ['a0.webp', 'a1.webp'])
    seedVolume('/r/B', ['b0.webp'])

    expect(selectHiddenRefs(db, '/r/A')).toEqual(new Set())
    insertHiddenPage(db, '/r/A', 'a1.webp', '2026-01-01T00:00:00.000Z')

    expect(selectHiddenRefs(db, '/r/A')).toEqual(new Set(['a1.webp']))
    expect(selectHiddenRefs(db, '/r/B')).toEqual(new Set())
    expect(hiddenRows('/r/A')).toEqual([
      {
        volume_path: '/r/A',
        page_ref: 'a1.webp',
        hidden_at: '2026-01-01T00:00:00.000Z'
      }
    ])
  })
})

describe('deleteHiddenPages / deleteAllHiddenPages', () => {
  it('删除指定引用、容忍空列表、清空整卷', () => {
    seedVolume('/r/A', ['a0.webp', 'a1.webp', 'a2.webp'])
    for (const ref of ['a0.webp', 'a1.webp', 'a2.webp']) {
      insertHiddenPage(db, '/r/A', ref, '2026-01-01T00:00:00.000Z')
    }

    expect(() => deleteHiddenPages(db, '/r/A', [])).not.toThrow()
    deleteHiddenPages(db, '/r/A', ['a0.webp', 'missing.webp'])
    expect(selectHiddenRefs(db, '/r/A')).toEqual(new Set(['a1.webp', 'a2.webp']))

    deleteAllHiddenPages(db, '/r/A')
    expect(selectHiddenRefs(db, '/r/A')).toEqual(new Set())
    expect(selectHiddenCounts(db)).toEqual(new Map())
  })
})

describe('pruneOrphanHiddenPages', () => {
  it('删除不在本卷 comic_pages 中的隐藏页并返回数量', () => {
    seedVolume('/r/A', ['a0.webp', 'a1.webp'])
    seedVolume('/r/B', ['b0.webp'])
    insertHiddenPage(db, '/r/A', 'a0.webp', 't0') // 本卷存在,保留
    insertHiddenPage(db, '/r/A', 'a9.webp', 't0') // 已不存在的页,删除
    insertHiddenPage(db, '/r/A', 'b0.webp', 't0') // 属于别的卷的引用,删除
    insertHiddenPage(db, '/r/B', 'b0.webp', 't0') // B 卷里存在,保留

    expect(pruneOrphanHiddenPages(db, '/r/A')).toBe(2)
    expect(selectHiddenRefs(db, '/r/A')).toEqual(new Set(['a0.webp']))
    expect(selectHiddenRefs(db, '/r/B')).toEqual(new Set(['b0.webp']))
    expect(pruneOrphanHiddenPages(db, '/r/A')).toBe(0)
  })
})

describe('selectHiddenCounts', () => {
  it('按卷汇总隐藏页数量', () => {
    seedVolume('/r/A', ['a0.webp', 'a1.webp'])
    seedVolume('/r/B', ['b0.webp'])
    insertHiddenPage(db, '/r/A', 'a0.webp', 't0')
    insertHiddenPage(db, '/r/A', 'a1.webp', 't0')
    insertHiddenPage(db, '/r/B', 'b0.webp', 't0')

    expect(selectHiddenCounts(db)).toEqual(
      new Map([
        ['/r/A', 2],
        ['/r/B', 1]
      ])
    )
  })
})

describe('moveHiddenPages', () => {
  it('移动到新卷并重写页引用,保留隐藏时间', () => {
    seedVolume('/r/Old', ['old0.webp', 'old1.webp'])
    seedVolume('/r/New', ['new0.webp', 'new1.webp'])
    insertHiddenPage(db, '/r/Old', 'old0.webp', 't0')
    insertHiddenPage(db, '/r/Old', 'old1.webp', 't1')

    moveHiddenPages(db, '/r/Old', '/r/New', ref => ref.replace('old', 'new'))

    expect(hiddenRows('/r/Old')).toEqual([])
    expect(new Set(hiddenRows('/r/New').map(row => row.page_ref))).toEqual(
      new Set(['new0.webp', 'new1.webp'])
    )
    expect(hiddenRows('/r/New').every(row => row.volume_path === '/r/New')).toBe(true)
    expect(
      new Set(hiddenRows('/r/New').map(row => row.hidden_at)).size
    ).toBe(2)
  })

  it('与目标卷已有隐藏页冲突的行被丢弃且不覆盖目标行', () => {
    seedVolume('/r/Old', ['old0.webp'])
    seedVolume('/r/New', ['new0.webp'])
    insertHiddenPage(db, '/r/New', 'new0.webp', 'earlier')
    insertHiddenPage(db, '/r/Old', 'old0.webp', 'later')

    moveHiddenPages(db, '/r/Old', '/r/New', ref => ref.replace('old', 'new'))

    expect(hiddenRows('/r/New')).toEqual([
      { volume_path: '/r/New', page_ref: 'new0.webp', hidden_at: 'earlier' }
    ])
    expect(hiddenRows('/r/Old')).toEqual([])
  })

  it('移动行之间重写后互相冲突时后到的行被丢弃', () => {
    seedVolume('/r/Old', ['a.webp', 'b.webp'])
    seedVolume('/r/New', ['x.webp'])
    insertHiddenPage(db, '/r/Old', 'a.webp', 't0')
    insertHiddenPage(db, '/r/Old', 'b.webp', 't1')

    moveHiddenPages(db, '/r/Old', '/r/New', () => 'x.webp')

    expect(selectHiddenRefs(db, '/r/New')).toEqual(new Set(['x.webp']))
    expect(hiddenRows('/r/Old')).toEqual([])
  })
})

describe('mergeHiddenPagesByIndex', () => {
  it('按页序号把旧卷隐藏页合并进目标卷并去重', () => {
    seedVolume('/r/Old', ['old-a.webp', 'old-b.webp', 'old-c.webp'])
    seedVolume('/r/New', ['new-a.webp', 'new-b.webp', 'new-c.webp'])
    insertHiddenPage(db, '/r/Old', 'old-a.webp', 't0') // 序号 0 → new-a.webp
    insertHiddenPage(db, '/r/Old', 'old-c.webp', 't1') // 序号 2 → new-c.webp
    insertHiddenPage(db, '/r/New', 'new-b.webp', 'keep') // 目标已有,保持不变

    mergeHiddenPagesByIndex(db, '/r/Old', '/r/New')

    expect(selectHiddenRefs(db, '/r/New')).toEqual(
      new Set(['new-a.webp', 'new-b.webp', 'new-c.webp'])
    )
    expect(hiddenRows('/r/New').find(row => row.page_ref === 'new-b.webp')?.hidden_at).toBe(
      'keep'
    )
    expect(hiddenRows('/r/New').find(row => row.page_ref === 'new-a.webp')?.hidden_at).toBe(
      't0'
    )
    expect(hiddenRows('/r/New').find(row => row.page_ref === 'new-c.webp')?.hidden_at).toBe(
      't1'
    )
  })

  it('目标卷没有对应页序号时跳过', () => {
    seedVolume('/r/Old', ['old-a.webp', 'old-b.webp'])
    seedVolume('/r/New', ['new-a.webp'])
    insertHiddenPage(db, '/r/Old', 'old-b.webp', 't0') // 序号 1 在目标卷不存在

    mergeHiddenPagesByIndex(db, '/r/Old', '/r/New')

    expect(selectHiddenRefs(db, '/r/New')).toEqual(new Set())
  })

  it('旧卷中已不存在的隐藏引用跳过', () => {
    seedVolume('/r/Old', ['old-a.webp'])
    seedVolume('/r/New', ['new-a.webp'])
    insertHiddenPage(db, '/r/Old', 'ghost.webp', 't0')

    mergeHiddenPagesByIndex(db, '/r/Old', '/r/New')

    expect(selectHiddenRefs(db, '/r/New')).toEqual(new Set())
  })
})

describe('selectHiddenRows order', () => {
  it('按 page_ref 排序返回,保证同卷移动的幸存者可预期', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/a', '2026-01-01T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    expect(hiddenRows('/v').map(row => row.page_ref)).toEqual([
      '/v/a',
      '/v/b',
      '/v/c'
    ])
  })
})

describe('moveHiddenPages 同卷移动', () => {
  it('同卷重写时自身行不作为冲突基线', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')

    // b → a, c → b:两行错开后互不冲突,隐藏时间跟着各自的行走
    moveHiddenPages(db, '/v', '/v', ref => (ref === '/v/b' ? '/v/a' : '/v/b'))

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-02T00:00:00.000Z' },
      { volume_path: '/v', page_ref: '/v/b', hidden_at: '2026-01-03T00:00:00.000Z' }
    ])
  })

  it('重写到同一个引用时按 page_ref 顺序留下确定的那一行', () => {
    seedVolume('/v', ['/v/a', '/v/b', '/v/c'])
    insertHiddenPage(db, '/v', '/v/b', '2026-01-02T00:00:00.000Z')
    insertHiddenPage(db, '/v', '/v/c', '2026-01-03T00:00:00.000Z')

    moveHiddenPages(db, '/v', '/v', () => '/v/a')

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-02T00:00:00.000Z' }
    ])
  })

  it('重写为自身引用时保持原样', () => {
    seedVolume('/v', ['/v/a', '/v/b'])
    insertHiddenPage(db, '/v', '/v/a', '2026-01-01T00:00:00.000Z')

    moveHiddenPages(db, '/v', '/v', ref => ref)

    expect(hiddenRows('/v')).toEqual([
      { volume_path: '/v', page_ref: '/v/a', hidden_at: '2026-01-01T00:00:00.000Z' }
    ])
  })
})
