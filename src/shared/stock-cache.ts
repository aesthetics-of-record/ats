import type { DailyBar } from './daily-bars'
import type { StockFundamentals } from './stock-fundamentals'

export const STOCK_CACHE_INTERVAL_MINUTES = [1, 2, 3, 5, 10, 15, 30, 60] as const
export const STOCK_CACHE_INTERVAL_SECONDS = [
  1,
  2,
  3,
  5,
  10,
  15,
  30,
  ...STOCK_CACHE_INTERVAL_MINUTES.map((minutes) => minutes * 60),
] as const
export const STOCK_CACHE_DEFAULT_SECONDS = 1
export const STOCK_CACHE_INTERVAL = STOCK_CACHE_DEFAULT_SECONDS * 1000
export function isStockCacheIntervalSeconds(value: unknown): value is number {
  return typeof value === 'number' && STOCK_CACHE_INTERVAL_SECONDS.includes(value)
}
export function formatStockCacheInterval(seconds: number): string {
  return seconds < 60 ? `${seconds}초` : `${seconds / 60}분`
}
export function isStockCacheInterval(value: unknown): value is number {
  return (
    typeof value === 'number' && STOCK_CACHE_INTERVAL_MINUTES.some((minutes) => minutes === value)
  )
}

export interface StockSymbol {
  code: string
  name: string
  market: string
}

export interface StockQuote extends StockSymbol {
  fundamentals?: StockFundamentals
  dailyBars?: DailyBar[]
  price: number | null
  change: number | null
  ratio: number | null
  volume: number | null
  tradeValue: number | null
  volumeBasis: 'KRX_NXT' | 'KRX' | 'unknown'
  tradeValueBasis: 'KRX_NXT' | 'KRX' | 'unknown'
  marketCap: number | null
  quoteAt: string | null
  collectedAt: string
  afterHours?: { price: number | null; ratio: number | null; quoteAt: string | null }
}

export interface StockCacheState {
  revision: number
  indexRevision: number
  enabled: boolean
  intervalMinutes: number
  intervalSeconds: number
  refreshing: boolean
  updatedAt?: string
  nextRefreshAt?: string
  error?: string
  count: number
  symbols: StockSymbol[]
}

export interface StockQuoteResult {
  quote?: StockQuote
  enabled: boolean
  refreshing: boolean
  updatedAt?: string
  error?: string
}

export function parseQuoteSymbols(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 200 ||
    value.some(
      (item) =>
        typeof item !== 'string' || !item.trim() || item.length > 100 || /\p{Cc}/u.test(item),
    )
  )
    throw new Error('종목명 또는 종목코드를 1~200개 입력하세요. 각 항목은 100자 이내입니다.')
  return [...new Set(value.map((item) => item.trim()))]
}

export interface StockQuotesResult {
  source: 'naver'
  cacheOnly: true
  marketBasis: 'provider'
  units: {
    price: 'KRW'
    change: 'KRW'
    ratio: 'percent'
    volume: 'shares'
    tradeValue: 'KRW'
    marketCap: 'KRW'
  }
  servedAt: string
  updatedAt?: string
  enabled: boolean
  refreshing: boolean
  intervalMinutes: number
  intervalSeconds: number
  cacheAgeSeconds: number | null
  stale: boolean
  error?: string
  data: StockQuote[]
  missing: string[]
  ambiguous: { input: string; matches: StockSymbol[] }[]
}
