import { posix } from 'path'
import sharp from 'sharp'
import {
  extractImageHrefs,
  readEpubEntry,
  readEpubPackage,
  resolveEpubPath
} from './epubPackage'

export interface ExtractedEpubImage {
  data: Buffer
  width: number
  height: number
}

const MAX_IMAGE_DIMENSION = 16383

export async function extractEpubPage(
  filePath: string,
  spineIndex: number
): Promise<ExtractedEpubImage | null> {
  if (!Number.isInteger(spineIndex) || spineIndex < 0) return null
  try {
    const pkg = await readEpubPackage(filePath)
    const spineItem = pkg.spine[spineIndex]
    if (!spineItem) return null

    let imagePath = spineItem.item.mediaType.startsWith('image/')
      ? spineItem.item.path
      : null
    if (!imagePath) {
      const markupBuffer = await readEpubEntry(filePath, spineItem.item.path)
      if (!markupBuffer) return null
      const hrefs = extractImageHrefs(markupBuffer.toString('utf8'))
      if (hrefs.length === 0) return null
      imagePath = resolveEpubPath(
        posix.dirname(spineItem.item.path),
        hrefs[0]
      )
    }
    if (!imagePath) return null

    const image = await readEpubEntry(filePath, imagePath)
    if (!image) return null
    return convertImage(image, false)
  } catch {
    return null
  }
}

export async function extractEpubCover(
  filePath: string
): Promise<ExtractedEpubImage | null> {
  try {
    const pkg = await readEpubPackage(filePath)
    if (!pkg.coverPath) return null
    const image = await readEpubEntry(filePath, pkg.coverPath)
    if (!image) return null
    return convertImage(image, true)
  } catch {
    return null
  }
}

async function convertImage(
  input: Buffer,
  cover: boolean
): Promise<ExtractedEpubImage | null> {
  try {
    let pipeline = sharp(input).rotate()
    if (cover) {
      pipeline = pipeline.resize({
        width: 480,
        height: MAX_IMAGE_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true
      })
    } else {
      const meta = await pipeline.metadata()
      if (
        (meta.width ?? 0) > MAX_IMAGE_DIMENSION ||
        (meta.height ?? 0) > MAX_IMAGE_DIMENSION
      ) {
        pipeline = pipeline.resize({
          width: MAX_IMAGE_DIMENSION,
          height: MAX_IMAGE_DIMENSION,
          fit: 'inside',
          withoutEnlargement: true
        })
      }
    }
    const data = await pipeline.webp({ quality: 88 }).toBuffer()
    const meta = await sharp(data).metadata()
    if (!meta.width || !meta.height) return null
    return { data, width: meta.width, height: meta.height }
  } catch {
    return null
  }
}
