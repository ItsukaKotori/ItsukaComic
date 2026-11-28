import { cn } from '../lib/cn'
import { CatStamp } from './CatStamp'

/** 左上角品牌印记，与桌面图标使用同一只猫 */
export function BrandMark({ className }: { className?: string }) {
  return <CatStamp className={cn('size-[30px]', className)} />
}
