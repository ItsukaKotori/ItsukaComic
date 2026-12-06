# ItsukaComic In-App Release Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the release notes inside the app instead of only offering a link to the GitHub Release page, and show the bundled changelog for the installed version.

**Architecture:** The update service captures the Release body (the same Markdown the release workflow uploads from `docs/releases/<tag>.md`) and carries it through the cached update state to the renderer. A shared, dependency-free Markdown-subset parser turns that text into a small block list (headings, paragraphs, quotes, bullet/numbered lists, code fences, inline code/bold) that a new dialog renders in the app's visual language. The settings panel gets a「更新内容」action (notes of the available release) and a「更新日志」action (the bundled `CHANGELOG.md`), both shown in the same dialog.

**Tech Stack:** Electron 45, React 18, Radix UI dialog, Tailwind, Vite `?raw` import for `CHANGELOG.md`, Vitest (node environment).

**Spec:** User request in this session:「版本发布说明希望也能在软件内部显示」. Builds on `docs/superpowers/plans/2026-12-06-update-checker-polish.md` (already integrated).

## Global Constraints

- No new dependencies. The Markdown subset is parsed by hand in shared code; the renderer never uses `dangerouslySetInnerHTML`.
- Release notes come from the GitHub Release body. They are plain text rendered as text: raw HTML in a release body is displayed literally, never interpreted.
- The Release body is capped at `MAX_RELEASE_NOTES_LENGTH = 20000` characters when it is captured and when it is cached, so the state file stays small.
- The cached state file stays backward compatible: a cached release without notes loads with empty notes.
- Links are not parsed (the release documents contain none): a `[text](url)` in a release body renders literally.
- Chinese UI copy; the existing `paper`/`tea`/`ink` visual language; dialogs follow `ConfirmDialog` (centered, `paper-2`, `shadow-sheet`).
- `CHANGELOG.md` and `README.md` are only written at release time — do not touch them (the changelog is read, not edited).
- Code comments are Chinese; identifiers are English.
- `npm test` (669 tests at baseline) and `npm run typecheck` must stay green.

## Review Focus

- A release body containing HTML or a script tag must render as text, not as markup. Pinned in Task 1 and Task 3 (the renderer only ever maps text nodes).
- A cached release written by an older build (no notes field) must still load. Pinned in Task 2.
- The notes must survive the state file round trip, including the 20000 character cap. Pinned in Task 2.
- The download flow must keep working: the notes ride along with the release, they do not replace it. Pinned by the existing download tests plus Task 2's new tests.
- The update card must stay readable when a release has no notes at all (an empty or whitespace body). Manual check 2 in Task 3.
- The changelog dialog must show the whole bundled changelog (newest first, scrollable) and name the installed version in its description. Manual check 3 in Task 3.

---

### Task 1: A Markdown-subset parser

**Files:**
- Create: `src/shared/releaseNotes.ts`
- Test: `tests/releaseNotes.test.ts`

**Interfaces:**
- Produces:
```ts
export type NoteInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }

export type NoteBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; inline: NoteInline[] }
  | { type: 'quote'; inline: NoteInline[] }
  | { type: 'list'; ordered: boolean; items: NoteInline[][] }
  | { type: 'code'; code: string }

export function parseNoteInline(text: string): NoteInline[]
export function parseReleaseNotes(markdown: string): NoteBlock[]
```
- Task 3 consumes both functions.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'
import { parseNoteInline, parseReleaseNotes } from '@shared/releaseNotes'

describe('parseNoteInline', () => {
  it('splits text, strong and inline code', () => {
    expect(parseNoteInline('a **b** `c`')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'strong', text: 'b' },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'c' }
    ])
  })

  it('keeps unmatched markers as plain text', () => {
    expect(parseNoteInline('**未闭合')).toEqual([{ type: 'text', text: '**未闭合' }])
  })
})

describe('parseReleaseNotes', () => {
  it('parses headings, paragraphs, quotes and lists', () => {
    const blocks = parseReleaseNotes(
      ['# 标题', '', '一段说明。', '', '> 提示内容', '', '- 第一项', '- 第二项'].join('\n')
    )
    expect(blocks).toEqual([
      { type: 'heading', level: 1, text: '标题' },
      { type: 'paragraph', inline: [{ type: 'text', text: '一段说明。' }] },
      { type: 'quote', inline: [{ type: 'text', text: '提示内容' }] },
      {
        type: 'list',
        ordered: false,
        items: [
          [{ type: 'text', text: '第一项' }],
          [{ type: 'text', text: '第二项' }]
        ]
      }
    ])
  })

  it('joins consecutive lines of the same block', () => {
    expect(parseReleaseNotes('第一行\n第二行')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '第一行 第二行' }] }
    ])
  })

  it('parses numbered lists separately from bullet lists', () => {
    const blocks = parseReleaseNotes('1. 第一步\n2. 第二步')
    expect(blocks).toEqual([
      {
        type: 'list',
        ordered: true,
        items: [
          [{ type: 'text', text: '第一步' }],
          [{ type: 'text', text: '第二步' }]
        ]
      }
    ])
  })

  it('parses fenced code blocks and drops the info string', () => {
    expect(parseReleaseNotes('```bash\nxattr -dr com.apple.quarantine /Applications/ItsukaComic.app\n```')).toEqual([
      {
        type: 'code',
        code: 'xattr -dr com.apple.quarantine /Applications/ItsukaComic.app'
      }
    ])
  })

  it('treats four hashes and raw html as text', () => {
    expect(parseReleaseNotes('#### 不是标题')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '#### 不是标题' }] }
    ])
    expect(parseReleaseNotes('<b>粗体</b>')).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '<b>粗体</b>' }] }
    ])
  })

  it('handles CRLF and empty input', () => {
    expect(parseReleaseNotes('# 标题\r\n')).toEqual([
      { type: 'heading', level: 1, text: '标题' }
    ])
    expect(parseReleaseNotes('')).toEqual([])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/releaseNotes.test.ts`
Expected: FAIL — cannot resolve `@shared/releaseNotes`.

- [ ] **Step 3: Implement `src/shared/releaseNotes.ts`**

Rules, in order:

1. Normalize `\r\n` to `\n`, split into lines.
2. A line that starts with ``` opens a code block; the block ends at the next line that starts with ```; the block's `code` is the joined inner lines. An unclosed fence takes the rest of the document.
3. `^(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$` → a heading of that level. Four or more `#` is not a heading.
4. `^>[ \t]?(.*)$` → a quote; consecutive quote lines form one quote whose text is the lines joined with a space.
5. `^[-*][ \t]+(.+)$` → an unordered list item; `^\d+[.)][ \t]+(.+)$` → an ordered list item; consecutive items of the same kind form one list; a blank line ends the list.
6. Any other non-blank line is paragraph text; consecutive paragraph lines are joined with a space into one paragraph.
7. Inline parsing (left to right, no nesting): `**…**` → `strong`, `` `…` `` → `code`, everything else → `text` (adjacent text runs are merged). Unmatched markers stay text.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/releaseNotes.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/shared/releaseNotes.ts tests/releaseNotes.test.ts
git commit -m "feat: parse release notes into a markdown subset"
```

---

### Task 2: Carry the release notes from GitHub to the renderer

**Files:**
- Modify: `src/shared/update.ts`
- Modify: `src/main/updateService.ts`
- Modify: `src/main/updateState.ts`
- Test: `tests/update.test.ts`, `tests/updateService.test.ts`, `tests/updateState.test.ts`

**Interfaces:**
- Produces in `src/shared/update.ts`:
```ts
export const MAX_RELEASE_NOTES_LENGTH = 20000
export interface UpdateRelease {
  // …existing fields…
  notes: string
}
```
- `CachedUpdate` in `src/main/updateState.ts` gains `notes: string`.

- [ ] **Step 1: Update the fixtures and write the tests**

In `tests/updateService.test.ts`, add `notes: ''` to `PUBLIC_RELEASE` and `CACHED_RELEASE` (they are compared with `toEqual`, so the new field must be present), and add:

```ts
it('captures the release body as notes', async () => {
  const body = ['# ItsukaComic 0.3.2', '', '- 第一项', '- 第二项'].join('\n')
  const { impl } = fakeFetch(jsonResponse(releasePayload({ body })))
  const service = makeService(impl)

  const status = await service.check()

  expect(status.latest?.notes).toBe(body)
})

it('caps very long release bodies', async () => {
  const body = 'x'.repeat(25000)
  const { impl } = fakeFetch(jsonResponse(releasePayload({ body })))
  const service = makeService(impl)

  const status = await service.check()

  expect(status.latest?.notes).toHaveLength(20000)
})
```

In `tests/updateState.test.ts`, add `notes: ''` to the `release` fixture and add:

```ts
it('keeps the notes of a cached release', () => {
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      autoCheck: true,
      lastCheckAt: null,
      latest: { ...release, notes: '## 更新内容\n\n- 一项' }
    })
  )
  expect(store().get().latest?.notes).toBe('## 更新内容\n\n- 一项')
})

it('treats a cached release without notes as empty notes', () => {
  const { notes: _notes, ...withoutNotes } = release
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      autoCheck: true,
      lastCheckAt: null,
      latest: withoutNotes
    })
  )
  expect(store().get().latest?.notes).toBe('')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/updateService.test.ts tests/updateState.test.ts`
Expected: FAIL — the release notes are not captured yet.

- [ ] **Step 3: Implement**

In `src/shared/update.ts`: export `MAX_RELEASE_NOTES_LENGTH = 20000` and add `notes: string` to `UpdateRelease`.

In `src/main/updateService.ts`:
- `parseRelease` reads the body: `const notes = typeof payload.body === 'string' ? payload.body.slice(0, MAX_RELEASE_NOTES_LENGTH) : ''` and returns `notes` in the `CachedUpdate`.
- `toPublicRelease` copies `notes: release.notes`.

In `src/main/updateState.ts`:
- `CachedUpdate` gains `notes: string`.
- `sanitizeCachedUpdate` sets `notes: typeof value.notes === 'string' ? value.notes.slice(0, MAX_RELEASE_NOTES_LENGTH) : ''` (import `MAX_RELEASE_NOTES_LENGTH` from `@shared/update`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/update.test.ts tests/updateService.test.ts tests/updateState.test.ts tests/ipcChannels.test.ts`
Expected: PASS — the preload/main channel contract is unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/shared/update.ts src/main/updateService.ts src/main/updateState.ts tests/update.test.ts tests/updateService.test.ts tests/updateState.test.ts
git commit -m "feat: carry release notes through the update checker"
```

---

### Task 3: Show the notes in the app

**Files:**
- Create: `src/renderer/src/components/ReleaseNotesDialog.tsx`
- Modify: `src/renderer/src/components/SettingsView.tsx`
- Verify by typecheck/build plus manual acceptance (no renderer test harness)

**Interfaces:**
- Consumes: `parseReleaseNotes`, `NoteBlock` (Task 1), `UpdateRelease.notes` (Task 2).
- Produces in `src/renderer/src/components/ReleaseNotesDialog.tsx`:
```tsx
export function ReleaseNotesContent(props: { blocks: NoteBlock[] }): JSX.Element
export function ReleaseNotesDialog(props: {
  open: boolean
  title: string
  description?: string
  blocks: NoteBlock[]
  onOpenChange(open: boolean): void
  footer?: ReactNode
}): JSX.Element
```

- [ ] **Step 1: Create the dialog component**

`src/renderer/src/components/ReleaseNotesDialog.tsx`:

- `ReleaseNotesContent` renders the blocks in the app's visual language:
  - a leading level-1 heading is skipped (the dialog title already names the release);
  - level 2 → `font-display text-[16px] font-semibold tracking-[.04em] text-ink mt-5 first:mt-0`;
  - level 3 → `text-[12.5px] font-semibold text-ink-2 mt-4 first:mt-0`;
  - paragraph → `text-[12px] leading-[1.85] text-ink-2 mt-2`;
  - quote → `mt-3 border-l-2 border-tea-soft bg-paper-3/70 px-3 py-2 text-[11.5px] leading-[1.8] text-muted`;
  - list → `mt-2 space-y-1 pl-5 text-[12px] leading-[1.8] text-ink-2` with `list-disc` / `list-decimal` depending on `ordered`;
  - code block → `mt-3 overflow-x-auto rounded-[3px] bg-paper-3/70 px-3 py-2 font-mono text-[11px] leading-[1.7] text-ink-2`;
  - inline `code` → `rounded-[3px] bg-paper-3 px-1 py-0.5 font-mono text-[10.5px] text-ink-2`;
  - inline `strong` → `font-semibold text-ink`;
  - text → `text-ink-2`.
- `ReleaseNotesDialog` is a Radix centered dialog like `ConfirmDialog`: overlay `fixed inset-0 z-50 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in`, content `fixed left-1/2 top-1/2 z-50 flex max-h-[min(76vh,680px)] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-2 bg-paper-2 p-6 shadow-sheet data-[state=open]:animate-fade-in`, a title in `font-display text-[22px] font-semibold tracking-[.05em] text-ink`, a description in `text-[11.5px] leading-[1.8] text-muted`, the body in `min-h-0 flex-1 overflow-y-auto` (pr-2), and a footer row with the `footer` nodes.

- [ ] **Step 2: Wire the settings panel**

In `src/renderer/src/components/SettingsView.tsx`:

- add the imports:
```tsx
import { parseReleaseNotes } from '@shared/releaseNotes'
import changelogText from '../../../../CHANGELOG.md?raw'
```
- add the state `const [notesView, setNotesView] = useState<'release' | 'changelog' | null>(null)`.
- in the 更新 section header, next to 「当前版本 …」, add a small text action:
```tsx
<button
  type="button"
  onClick={() => setNotesView('changelog')}
  className="font-mono text-[9px] text-muted transition-colors hover:text-tea hover:underline underline-offset-2"
>
  更新日志
</button>
```
- in the release card, replace the 「打开 Release 说明」 button with:
```tsx
<Button
  variant="ghost"
  className="h-8 gap-1.5 border border-line px-2.5 text-[10.5px]"
  onClick={() => setNotesView('release')}
>
  更新内容
</Button>
```
- render the dialog once, after the update section:
```tsx
<ReleaseNotesDialog
  open={notesView !== null}
  title={notesView === 'changelog' ? '更新日志' : (latest?.tag ?? '更新内容')}
  description={
    notesView === 'changelog'
      ? `当前版本 ${updateStatus?.currentVersion ?? '…'}`
      : latest
        ? `${latest.name} · 发布于 ${formatPublishedAt(latest.publishedAt)}`
        : undefined
  }
  blocks={
    notesView === 'changelog'
      ? parseReleaseNotes(changelogText)
      : parseReleaseNotes(latest?.notes ?? '')
  }
  onOpenChange={open => {
    if (!open) setNotesView(null)
  }}
  footer={
    <Button variant="ghost" className="h-8 px-2.5 text-[10.5px]" onClick={() => void update.openRelease()}>
      在 GitHub 打开发布页
    </Button>
  }
/>
```
- when the release has no notes (`latest?.notes` empty), the dialog body shows a muted line 「这个版本没有提供更新内容。」 instead of an empty area: the `blocks` prop stays empty and the component renders that line when `blocks.length === 0`.

- [ ] **Step 3: Typecheck and build**

Run: `npm run typecheck && npm run build`
Expected: both succeed (the `?raw` import of `CHANGELOG.md` must resolve in both the dev server and the build).

- [ ] **Step 4: Commit**

```bash
git add src/renderer/src/components/ReleaseNotesDialog.tsx src/renderer/src/components/SettingsView.tsx
git commit -m "feat: show release notes and the changelog inside the app"
```

- [ ] **Step 5: Manual acceptance (needs a GUI; the controller runs it and records each result)

1. Settings → 更新 → 「检查更新」 → the card shows 「发现 v0.4.0」 → 「更新内容」 opens a dialog with the real Release body: the「ItsukaComic 0.4.0」 title, the sections (卷切换 / 隐藏页 / 数据兼容 / 安装 / 升级 / 已知限制 / 校验) and their bullet lists render as text, the blockquote renders as a quote, the two bash code blocks render as code blocks, and the「在 GitHub 打开发布页」 footer action opens the Release page.
2. A release without notes (a locally crafted state file) shows 「这个版本没有提供更新内容。」 instead of an empty box.
3. 「更新日志」 opens the bundled changelog: the 0.4.0 section with its bullet list is visible, and the app's installed version is named in the dialog description.
