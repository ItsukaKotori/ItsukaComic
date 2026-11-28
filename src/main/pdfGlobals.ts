import { DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas'

/** pdf.js 在 Node 里需要少量 DOM 类型；只补缺失的全局 */
const globals = globalThis as unknown as Record<string, unknown>
if (!globals.DOMMatrix) globals.DOMMatrix = DOMMatrix
if (!globals.ImageData) globals.ImageData = ImageData
if (!globals.Path2D) globals.Path2D = Path2D
