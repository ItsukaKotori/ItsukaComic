import { writeFile } from 'fs/promises'
import { PDFDocument, rgb } from 'pdf-lib'

export async function writePdf(
  filePath: string,
  pages: { width: number; height: number }[]
): Promise<void> {
  const doc = await PDFDocument.create()
  for (const size of pages) {
    const page = doc.addPage([size.width, size.height])
    page.drawRectangle({
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      color: rgb(0.62, 0.31, 0.29)
    })
  }
  await writeFile(filePath, await doc.save())
}
