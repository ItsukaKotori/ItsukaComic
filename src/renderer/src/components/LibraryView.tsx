export function LibraryView(_props: {
  comics: import('@shared/types').ComicRecord[]
  onSettings(): void
  onOpen(folderPath: string): void
}) {
  return <div className="library">书架(待实现)</div>
}
