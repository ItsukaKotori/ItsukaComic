import { resolve } from 'path'

export const DEV_DATA_DIR_SUFFIX = '-dev'

/**
 * 解析数据目录:
 * 1. ITSUKA_DATA_DIR 非空白时优先,按绝对路径解析;
 * 2. 否则开发模式(未打包)用默认目录加 -dev 后缀,与正式版隔离;
 * 3. 正式版直接用默认目录。
 */
export function resolveUserDataDir(options: {
  packaged: boolean
  defaultPath: string
  envDir: string | undefined
}): string {
  const envDir = options.envDir?.trim()
  if (envDir) return resolve(envDir)
  if (!options.packaged) return `${options.defaultPath}${DEV_DATA_DIR_SUFFIX}`
  return options.defaultPath
}
