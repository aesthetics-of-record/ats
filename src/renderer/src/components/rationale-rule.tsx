import { cn } from '../lib/utils'

/** The user's own trading rule, kept in view wherever a ready stock is traded or judged. */
export function RationaleRule({ className }: { className?: string }) {
  return (
    <p
      role="note"
      aria-label="꼭 지켜야 할 매매 원칙"
      className={cn(
        'shrink-0 border-red-600 bg-red-500/10 px-3 py-2 text-[13px] leading-5 font-bold break-keep text-red-600 dark:border-red-500 dark:bg-red-500/15 dark:text-red-400',
        className,
      )}
    >
      명분이 없는 종목은, 연속적인 파동이 나오지 않는다.
      <br />
      그것은 매매할 대상이 아니다.
    </p>
  )
}
