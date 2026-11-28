import { cn } from '../lib/cn'

/** 与桌面图标一致的猫脸印章；className 只负责尺寸和布局 */
export function CatStamp({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-14 flex-none items-center justify-center overflow-hidden rounded-[23%] bg-[linear-gradient(145deg,#AD5C53,#8A403A)] shadow-[inset_0_0_0_1px_rgba(250,245,236,.16),0_8px_16px_-12px_rgba(33,28,23,.6)]',
        className
      )}
    >
      <svg viewBox="0 0 24 24" className="h-full w-full" fill="none">
        <path
          d="M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 16.97 21 12 21s-9-3-9-7.56c0-1.25.5-2.4 1-3.44 0 0-1.89-6.42-.5-7 1.39-.58 4.72.23 6.5 2.23A9.04 9.04 0 0 1 12 5Z"
          fill="#FBF5E9"
        />
        <rect x="7.45" y="12.95" width="1.1" height="2.2" rx="0.55" fill="#9F4F48" />
        <rect x="15.45" y="12.95" width="1.1" height="2.2" rx="0.55" fill="#9F4F48" />
        <circle cx="7.78" cy="13.42" r="0.22" fill="#FBF5E9" />
        <circle cx="15.78" cy="13.42" r="0.22" fill="#FBF5E9" />
        <path
          d="M11.55 15.95L12.45 15.95L12 16.62Z"
          fill="#9F4F48"
          stroke="#9F4F48"
          strokeWidth="0.18"
          strokeLinejoin="round"
        />
        <path
          d="M12 16.62C12 17.14 11.53 17.36 11.14 17.24M12 16.62C12 17.14 12.47 17.36 12.86 17.24"
          stroke="#9F4F48"
          strokeWidth="0.28"
          strokeLinecap="round"
        />
        <path
          d="M9.25 15.55L6.05 15.15M9.25 16.45L6 16.55M14.75 15.55L17.95 15.15M14.75 16.45L18 16.55"
          stroke="#9F4F48"
          strokeOpacity="0.78"
          strokeWidth="0.24"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}
