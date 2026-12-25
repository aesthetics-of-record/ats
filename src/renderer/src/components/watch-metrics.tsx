import type { WatchDailyStats } from '../../../shared/market-context'
import { shortWon } from '../lib/watch-sort'

export const volumeLabel = '당일 누적 거래량 ÷ 오늘 제외 직전 3년 일봉 최고 거래량'
export const highLabel = '역사적 최고가 대비 등락률 · 최고가와 같으면 0%'

export function priceVsHigh(stats: WatchDailyStats | undefined, price: number | null | undefined) {
  const high = stats?.state === 'ready' ? stats.allTimeHigh?.price : undefined
  if (!high || high <= 0 || !price || price <= 0) return null
  // Today's provisional high can lag the quote until the next daily stats refresh.
  return price >= high ? 0 : ((price - high) * 100) / high
}

const percent = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1, roundingMode: 'trunc' })
export function recordPercent(value?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value < 0 && value > -0.1) return '>-0.1%'
  return value > 0 && value < 0.1 ? '<0.1%' : `${percent.format(value)}%`
}

export function WatchTurnover({
  value,
  volumePercent,
}: {
  value?: number | null
  volumePercent?: number
}) {
  return (
    <span className="whitespace-nowrap tabular-nums" title={volumeLabel}>
      {shortWon(value)}{' '}
      <span className="text-[10px] text-muted-foreground">({recordPercent(volumePercent)})</span>
    </span>
  )
}
