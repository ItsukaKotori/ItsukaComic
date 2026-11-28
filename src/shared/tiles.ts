/** 超高图切片高度；低于 Chromium 的单张纹理上限，留出余量 */
export const MAX_TILE_HEIGHT = 8192

export function tileCountForHeight(height: number): number {
  return Math.max(1, Math.ceil(height / MAX_TILE_HEIGHT))
}
