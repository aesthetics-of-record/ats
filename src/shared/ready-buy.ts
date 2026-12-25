import { isDailyDate, kstDate } from './daily-bars.ts'
import { kstStamp, type MinutePeak, type WatchDailyStats } from './market-context.ts'
import type { StockQuote } from './stock-cache.ts'

/** The persisted yearPercent field now measures volume relative to the preceding three years. */
export type ReadyBuyLimits =
  | { enabled?: boolean; yearPercent: number; peakEok: number }
  | { enabled: false; yearPercent?: never; peakEok?: never }

export function validReadyBuyLimit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= 0.01 &&
    value <= 1_000_000 &&
    Math.round(value * 100) / 100 === value
  )
}

export function parseReadyBuyLimits(input: unknown): ReadyBuyLimits {
  const { enabled, yearPercent, peakEok } = (input ?? {}) as Partial<ReadyBuyLimits>
  if (enabled !== undefined && typeof enabled !== 'boolean')
    throw new Error('당일 매수 조건 사용 여부를 확인해 주세요.')
  if (enabled === false && yearPercent === undefined && peakEok === undefined)
    return { enabled: false }
  if (!validReadyBuyLimit(yearPercent) || !validReadyBuyLimit(peakEok))
    throw new Error(
      '당일 매수 조건 두 개를 모두 입력해 주세요. 0.01~1,000,000 사이로 소수 둘째 자리까지 입력할 수 있습니다.',
    )
  return enabled === false ? { enabled: false, yearPercent, peakEok } : { yearPercent, peakEok }
}

export type ReadyBuyStatus = 'disabled' | 'unset' | 'pending' | 'below' | 'passed'
export const BUY_STATUS_LABELS: Record<ReadyBuyStatus, string> = {
  disabled: '꺼짐',
  unset: '설정 필요',
  pending: '자료 대기',
  below: '미충족',
  passed: '충족',
}

export interface ReadyBuyCheck {
  status: ReadyBuyStatus
  /** Display values are never rounded before checking the thresholds. */
  yearPercent?: number
  peakEok?: number
  currentVolume?: number
  maxVolume3y?: WatchDailyStats['maxVolume3y']
  peakTime?: string
  /** KST YYYYMMDDHHmmss of the last collection confirming a shortfall. */
  belowAsOf?: string
  reason: string
}

/** Only an explicit opt-out bypasses the volume and turnover checks. */
export function allowsReadyBuy(check?: ReadyBuyCheck) {
  return check?.status === 'passed' || check?.status === 'disabled'
}

const positive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

/** The integrated total can already be today's in the NXT premarket. */
export function turnoverTime(quote: StockQuote, basis = quote.tradeValueBasis) {
  const regular = Date.parse(quote.quoteAt ?? '')
  const after = Date.parse(quote.afterHours?.quoteAt ?? '')
  return basis === 'KRX_NXT' &&
    positive(quote.afterHours?.price) &&
    Number.isFinite(after) &&
    (!Number.isFinite(regular) || after > regular)
    ? after
    : regular
}

/** Inclusive anniversary in YYYYMMDD. For leap day, the first eligible date is March 1. */
export function volumeWindowStart(day: string) {
  return `${Number(day.slice(0, 4)) - 3}${day.slice(4)}`
}

/** Use the same unrounded ratio in both lists, the order guard and alert checks. */
export function dailyVolumeComparison(
  symbol: string,
  quote: StockQuote | undefined,
  stats: WatchDailyStats | undefined,
  now: number,
) {
  const day = kstDate(now)
  const today = (time: number) => Number.isFinite(time) && time <= now && kstDate(time) === day
  const currentVolume =
    quote?.code === symbol &&
    today(turnoverTime(quote, quote.volumeBasis)) &&
    today(Date.parse(quote.collectedAt)) &&
    quote.volume != null &&
    Number.isSafeInteger(quote.volume) &&
    quote.volume >= 0
      ? quote.volume
      : undefined
  const maxVolume3y =
    stats?.code === symbol &&
    stats.state === 'ready' &&
    today(Date.parse(stats.computedAt)) &&
    positive(stats.maxVolume3y?.volume) &&
    Number.isSafeInteger(stats.maxVolume3y.volume) &&
    isDailyDate(stats.maxVolume3y.date) &&
    stats.maxVolume3y.date >= volumeWindowStart(day) &&
    stats.maxVolume3y.date < day
      ? stats.maxVolume3y
      : undefined
  const yearPercent =
    maxVolume3y && currentVolume !== undefined
      ? (currentVolume * 100) / maxVolume3y.volume
      : undefined
  return { currentVolume, maxVolume3y, yearPercent }
}

/** One decision shared by alerts, the order guard and the renderer. No last-session fallback. */
export function checkReadyBuy(
  stock: { symbol: string; buyLimits?: ReadyBuyLimits },
  quote: StockQuote | undefined,
  stats: WatchDailyStats | undefined,
  peak: MinutePeak | undefined,
  now: number,
): ReadyBuyCheck {
  const day = kstDate(now)
  const today = (time: number) => Number.isFinite(time) && time <= now && kstDate(time) === day
  const { currentVolume, maxVolume3y, yearPercent } = dailyVolumeComparison(
    stock.symbol,
    quote,
    stats,
    now,
  )
  const validPeak =
    peak?.size === 3 &&
    today(Date.parse(peak.checkedAt)) &&
    /^\d{8}([01]\d|2[0-3])[0-5]\d$/.test(peak.time) &&
    peak.time.startsWith(day) &&
    Number(peak.time.slice(-2)) % 3 === 0 &&
    peak.time <= kstStamp(now).slice(0, 12) &&
    positive(peak.value)
  const peakEok = validPeak ? peak.value / 1e8 : undefined
  const values = {
    currentVolume,
    maxVolume3y,
    yearPercent,
    peakEok,
    peakTime: validPeak ? peak.time : undefined,
  }
  const limits = stock.buyLimits
  if (limits?.enabled === false)
    return {
      ...values,
      status: 'disabled',
      reason: '이 종목에는 당일 매수 조건을 적용하지 않습니다.',
    }
  if (!validReadyBuyLimit(limits?.yearPercent) || !validReadyBuyLimit(limits?.peakEok))
    return { ...values, status: 'unset', reason: '당일 매수 조건을 먼저 설정해 주세요.' }
  if (yearPercent === undefined || peakEok === undefined) {
    const missing = [
      currentVolume === undefined && '당일 거래량',
      !maxVolume3y && '직전 3년 최고 거래량',
      peakEok === undefined && '당일 3분봉',
    ]
      .filter(Boolean)
      .join(' · ')
    return { ...values, status: 'pending', reason: `${missing} 자료 대기 중입니다.` }
  }
  const lowDaily = yearPercent < limits.yearPercent
  const lowPeak = peakEok < limits.peakEok
  const unmet = [
    lowDaily && `3년 최고 거래량 대비 ${limits.yearPercent}% 미만`,
    lowPeak && `3분봉 최고 ${limits.peakEok}억 원 미만`,
  ].filter(Boolean)
  // Either confirmed shortfall is sufficient, even if the other value updates more slowly.
  const checked = Math.max(
    lowDaily && quote ? Date.parse(quote.collectedAt) : 0,
    lowPeak && peak ? Date.parse(peak.checkedAt) : 0,
  )
  return unmet.length
    ? { ...values, status: 'below', belowAsOf: kstStamp(checked), reason: unmet.join(' · ') }
    : { ...values, status: 'passed', reason: '당일 거래량과 3분봉 최고 거래대금 모두 충족' }
}

export function readyBuyDescription(limits?: ReadyBuyLimits) {
  if (limits?.enabled === false) return '당일 매수 조건 꺼짐 · 다른 매매원칙은 그대로 적용'
  return limits
    ? `당일 거래량이 직전 3년 최고 일 거래량 대비 ${limits.yearPercent}% 이상, 당일 3분봉 최고 거래대금이 ${limits.peakEok}억 원 이상일 때만 매수 가능`
    : '당일 매수 조건 미설정으로 매수 불가'
}
