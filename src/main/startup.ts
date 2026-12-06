export const STARTUP_ERROR_TITLE = 'ItsukaComic 无法启动'

/** 把任意异常转成可展示的文案:Error 取 message,字符串取自身;trim 后为空或未知类型用兜底文案 */
export function formatStartupError(error: unknown): string {
  if (error instanceof Error) {
    return error.message.trim().length > 0 ? error.message : '未知错误'
  }
  if (typeof error === 'string') return error.trim().length > 0 ? error : '未知错误'
  return '未知错误'
}

export interface StartupDeps {
  dataDir: string
  start(): void | Promise<void>
  release(): void
  showErrorBox(title: string, content: string): void
  exit(code: number): void
}

/**
 * 启动失败时的兜底流程:弹出错误框 → 释放资源 → 以退出码 1 结束。
 * 错误框或释放资源本身失败只记录日志,不阻断退出。
 */
export async function runStartup(deps: StartupDeps): Promise<void> {
  try {
    await deps.start()
  } catch (error) {
    console.error('startup failed', error)
    try {
      deps.showErrorBox(
        STARTUP_ERROR_TITLE,
        `${formatStartupError(error)}\n\n数据目录：${deps.dataDir}`
      )
    } catch (boxError) {
      console.error('failed to show startup error box', boxError)
    }
    try {
      deps.release()
    } catch (releaseError) {
      console.error('failed to release resources after startup failure', releaseError)
    }
    deps.exit(1)
  }
}
