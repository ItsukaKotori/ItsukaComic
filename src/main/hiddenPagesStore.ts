import type { DatabaseSync } from 'node:sqlite'

/** hidden_pages 表的一行 */
export interface HiddenPageRow {
  volume_path: string
  page_ref: string
  hidden_at: string
}

interface HiddenRefRow {
  page_ref: string
}

interface HiddenCountRow {
  volume_path: string
  count: number
}

interface PageIndexRow {
  page_index: number
  path: string
}

/**
 * hidden_pages 表与索引的 DDL;建库与 v6→v7 迁移共用这一份。
 * 幂等,可安全重复执行。
 * 调用方负责 comics 已存在,并在需要时开启 foreign_keys。
 */
export const HIDDEN_PAGES_DDL = `
    CREATE TABLE IF NOT EXISTS hidden_pages (
      volume_path TEXT NOT NULL REFERENCES comics(folder_path)
        ON DELETE CASCADE ON UPDATE CASCADE,
      page_ref TEXT NOT NULL,
      hidden_at TEXT NOT NULL,
      PRIMARY KEY (volume_path, page_ref)
    );
    CREATE INDEX IF NOT EXISTS idx_hidden_pages_page ON hidden_pages(page_ref);
  `

/** 建隐藏页表与索引 */
export function createHiddenPagesTable(db: DatabaseSync): void {
  db.exec(HIDDEN_PAGES_DDL)
}

/** 某一卷全部隐藏页引用 */
export function selectHiddenRefs(db: DatabaseSync, volumePath: string): Set<string> {
  const rows = db
    .prepare('SELECT page_ref FROM hidden_pages WHERE volume_path = ?')
    .all(volumePath) as unknown as HiddenRefRow[]
  return new Set(rows.map(row => row.page_ref))
}

/** 全库各卷隐藏页数量 */
export function selectHiddenCounts(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      'SELECT volume_path, COUNT(*) AS count FROM hidden_pages GROUP BY volume_path'
    )
    .all() as unknown as HiddenCountRow[]
  return new Map(rows.map(row => [row.volume_path, Number(row.count)]))
}

/** 某一卷全部隐藏页行,按 page_ref 排序:同卷重写冲突时幸存的行因此可预期 */
export function selectHiddenRows(db: DatabaseSync, volumePath: string): HiddenPageRow[] {
  return db
    .prepare(
      `SELECT volume_path, page_ref, hidden_at
       FROM hidden_pages
       WHERE volume_path = ?
       ORDER BY page_ref`
    )
    .all(volumePath) as unknown as HiddenPageRow[]
}

export function insertHiddenPage(
  db: DatabaseSync,
  volumePath: string,
  pageRef: string,
  hiddenAt: string
): void {
  db.prepare(
    'INSERT INTO hidden_pages(volume_path, page_ref, hidden_at) VALUES (?, ?, ?)'
  ).run(volumePath, pageRef, hiddenAt)
}

/** 删除指定引用;空列表不执行 */
export function deleteHiddenPages(
  db: DatabaseSync,
  volumePath: string,
  pageRefs: readonly string[]
): void {
  if (pageRefs.length === 0) return
  const del = db.prepare(
    'DELETE FROM hidden_pages WHERE volume_path = ? AND page_ref = ?'
  )
  for (const ref of pageRefs) del.run(volumePath, ref)
}

export function deleteAllHiddenPages(db: DatabaseSync, volumePath: string): void {
  db.prepare('DELETE FROM hidden_pages WHERE volume_path = ?').run(volumePath)
}

/** 删除本卷中已不在 comic_pages 里的隐藏页,返回删除数量 */
export function pruneOrphanHiddenPages(db: DatabaseSync, volumePath: string): number {
  const result = db
    .prepare(
      `DELETE FROM hidden_pages
       WHERE volume_path = ?
         AND NOT EXISTS (
           SELECT 1 FROM comic_pages
           WHERE comic_pages.folder_path = hidden_pages.volume_path
             AND comic_pages.path = hidden_pages.page_ref
         )`
    )
    .run(volumePath)
  return Number(result.changes)
}

/**
 * 把隐藏页从 fromPath 移到 toPath,并把每个 page_ref 经过 rewrite 重写。
 * 重写后与目标已有行或本次已移动的行冲突的行直接丢弃,不覆盖。
 */
export function moveHiddenPages(
  db: DatabaseSync,
  fromPath: string,
  toPath: string,
  rewrite: (ref: string) => string
): void {
  const rows = selectHiddenRows(db, fromPath)
  if (rows.length === 0) return
  const targetRefs = new Set(selectHiddenRefs(db, toPath))
  if (fromPath === toPath) {
    // 同卷移动:这些行本身会被重写,先从冲突基线里移除
    for (const row of rows) targetRefs.delete(row.page_ref)
  }
  const used = new Set<string>()
  const move = db.prepare(
    'UPDATE hidden_pages SET volume_path = ?, page_ref = ? WHERE volume_path = ? AND page_ref = ?'
  )
  const drop = db.prepare(
    'DELETE FROM hidden_pages WHERE volume_path = ? AND page_ref = ?'
  )
  for (const row of rows) {
    const nextRef = rewrite(row.page_ref)
    if (targetRefs.has(nextRef) || used.has(nextRef)) {
      drop.run(row.volume_path, row.page_ref)
      continue
    }
    used.add(nextRef)
    targetRefs.add(nextRef)
    move.run(toPath, nextRef, row.volume_path, row.page_ref)
  }
}

/**
 * 卷合并:把 fromPath 的隐藏页按页序号映射到 toPath 同序号的页,
 * 目标页存在才插入,已存在的隐藏行保持不变。
 */
export function mergeHiddenPagesByIndex(
  db: DatabaseSync,
  fromPath: string,
  toPath: string
): void {
  const rows = selectHiddenRows(db, fromPath)
  if (rows.length === 0) return
  const readPages = db.prepare(
    'SELECT page_index, path FROM comic_pages WHERE folder_path = ?'
  )
  const sourceIndexByRef = new Map<string, number>()
  for (const row of readPages.all(fromPath) as unknown as PageIndexRow[]) {
    sourceIndexByRef.set(row.path, Number(row.page_index))
  }
  const targetRefByIndex = new Map<number, string>()
  for (const row of readPages.all(toPath) as unknown as PageIndexRow[]) {
    targetRefByIndex.set(Number(row.page_index), row.path)
  }
  const insert = db.prepare(
    'INSERT OR IGNORE INTO hidden_pages(volume_path, page_ref, hidden_at) VALUES (?, ?, ?)'
  )
  for (const row of rows) {
    const index = sourceIndexByRef.get(row.page_ref)
    if (index === undefined) continue
    const targetRef = targetRefByIndex.get(index)
    if (targetRef === undefined) continue
    insert.run(toPath, targetRef, row.hidden_at)
  }
}
