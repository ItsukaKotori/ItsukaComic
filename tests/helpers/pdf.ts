import { writeFile } from 'fs/promises'
import { PDFDocument } from 'pdf-lib'

export async function writePdf(
  filePath: string,
  pages: { width: number; height: number }[]
): Promise<void> {
  const doc = await PDFDocument.create()
  for (const page of pages) {
    doc.addPage([page.width, page.height])
  }
  await writeFile(filePath, await doc.save())
}
