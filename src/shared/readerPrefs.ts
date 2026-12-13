export interface ReaderPrefStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function readerPrefKey(volumePath: string, key: string): string {
  return `itsuka.reader.${encodeURIComponent(volumePath)}.${key}`
}

/**
 * 切换卷时沿用当前卷的阅读设置：逐项复制；当前卷没有该键时删除目标卷的旧值，
 * 避免目标卷残留一套不同的模式/缩放。
 */
export function carryReaderPrefs(
  storage: ReaderPrefStorage,
  fromPath: string,
  toPath: string,
  keys: readonly string[]
): void {
  for (const key of keys) {
    const value = storage.getItem(readerPrefKey(fromPath, key))
    if (value === null) storage.removeItem(readerPrefKey(toPath, key))
    else storage.setItem(readerPrefKey(toPath, key), value)
  }
}
