import { useEffect, useRef, useState, type MouseEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { EyeOff, X } from 'lucide-react'
import type { HiddenPage } from '@shared/hiddenPages'
import { isDocRef } from '@shared/pageRef'
import { formatRelative } from '@shared/seriesView'
import { Button } from './ui/Button'

/** 行内文案:文档页引用的 label 已是「第 N 页」,图片页补上原始页序 */
function hiddenRowTitle(page: HiddenPage): string {
  if (isDocRef(page.pageRef)) return page.label
  return `第 ${page.originalIndex + 1} 页 · ${page.label}`
}

/**
 * 隐藏页列表:设置面板同款的右侧抽屉。
 * 恢复动作交给阅读器处理(onRestore/onRestoreAll 返回 Promise 以便禁用按钮),
 * 全部恢复后列表变空,由阅读器负责关闭。
 */
export function HiddenPagesDialog(props: {
  open: boolean
  hiddenPages: HiddenPage[]
  onRestore(pageRef: string): Promise<void>
  onRestoreAll(): Promise<void>
  onOpenChange(open: boolean): void
}) {
  const { open, hiddenPages, onRestore, onRestoreAll, onOpenChange } = props
  const [busy, setBusy] = useState(false)
  const restoreAllRef = useRef<HTMLButtonElement>(null)
  const pendingFocusRef = useRef<{ pageRef: string; target: HTMLElement | null } | null>(null)

  // 恢复完成后(busy 复位、列表已更新)再把焦点交给目标控件;
  // 恢复没有生效(那一行还在)时不抢焦点
  useEffect(() => {
    if (busy) return
    const pending = pendingFocusRef.current
    if (!pending) return
    pendingFocusRef.current = null
    if (hiddenPages.some(page => page.pageRef === pending.pageRef)) return
    if (pending.target?.isConnected) pending.target.focus()
  }, [busy, hiddenPages])

  async function restore(
    event: MouseEvent<HTMLButtonElement>,
    pageRef: string
  ): Promise<void> {
    if (busy) return
    // 行会在恢复后消失:先记下焦点应该去哪里
    const row = event.currentTarget.closest('li')
    const sibling =
      row?.nextElementSibling ?? row?.previousElementSibling ?? null
    pendingFocusRef.current = {
      pageRef,
      target:
        sibling?.querySelector<HTMLButtonElement>('button:not([disabled])') ??
        restoreAllRef.current
    }
    setBusy(true)
    try {
      await onRestore(pageRef)
    } finally {
      setBusy(false)
    }
  }

  async function restoreAll(): Promise<void> {
    if (busy || hiddenPages.length === 0) return
    setBusy(true)
    try {
      await onRestoreAll()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <Dialog.Content className="paper-grain fixed right-0 top-0 z-40 flex h-full w-[460px] max-w-[calc(100vw-24px)] flex-col border-l border-line-2 bg-paper-2 shadow-sheet data-[state=open]:animate-sheet-in">
          <div className="flex items-start justify-between gap-4 px-[38px] pt-[34px]">
            <div>
              <div className="mb-2 font-mono text-[8.5px] tracking-[.2em] text-muted">
                HIDDEN PAGES
              </div>
              <Dialog.Title className="font-display text-[26px] font-semibold leading-none tracking-[.05em] text-ink">
                隐藏页
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭隐藏页列表">
                <X aria-hidden="true" strokeWidth={1.7} className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="mt-2.5 px-[38px] text-[11.5px] leading-[1.75] text-muted">
            隐藏的页不再出现在阅读器里，也不计入页数与进度；随时可以恢复。
          </Dialog.Description>

          {hiddenPages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-10 text-center">
              <EyeOff
                aria-hidden="true"
                strokeWidth={1.3}
                className="size-7 text-muted/60"
              />
              <p className="mt-3 max-w-[300px] text-[11.5px] leading-[1.9] text-muted">
                还没有隐藏页。阅读时按 H 或点顶部的隐藏按钮，可以把不想看到的页收起来。
              </p>
            </div>
          ) : (
            <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-line">
              <ul className="px-[38px]">
                {hiddenPages.map(page => (
                  <li
                    key={page.pageRef}
                    className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0"
                  >
                    <span className="flex size-9 flex-none items-center justify-center rounded-[3px] border border-line bg-paper-3/60 text-muted/70">
                      <EyeOff aria-hidden="true" strokeWidth={1.4} className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] leading-snug text-ink">
                        {hiddenRowTitle(page)}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[9px] text-muted">
                        {page.hiddenAt ? `隐藏于 ${formatRelative(page.hiddenAt)}` : '已隐藏'}
                      </span>
                    </span>
                    <Button
                      variant="primary"
                      className="h-7 flex-none px-3 text-[10.5px]"
                      disabled={busy}
                      onClick={event => void restore(event, page.pageRef)}
                    >
                      恢复
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="border-t border-line px-[38px] pb-[18px] pt-3">
            <div className="flex items-center justify-between gap-4">
              <span className="text-[9.5px] text-muted">
                共 {hiddenPages.length} 页 · 恢复后回到原位置
              </span>
              <button
                type="button"
                ref={restoreAllRef}
                disabled={busy || hiddenPages.length === 0}
                onClick={() => void restoreAll()}
                className="flex-none text-[10.5px] text-tea transition-colors hover:text-tea-hi disabled:pointer-events-none disabled:opacity-50"
              >
                全部恢复
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
