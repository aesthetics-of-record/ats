export type DailyVenue = 'KRX' | 'NXT'
export type HistorySeries = DailyVenue | 'KRX_NXT'
export type DailySeries = 'naver-chart' | HistorySeries
export interface DailyBar {
  code: string
  date: string
  open: number | null
  high: number | null
  low: number | null
  close: number | null
  volume: number | null
  tradeValue: number | null
  series: DailySeries
  closeMethod: 'provider' | 'latest-venue' | 'nxt-preferred'
  /** Historical combined bars are synthetic, not an official SOR candle. */
  synthetic?: boolean
  components?: DailyVenue[]
  adjustment: 'unverified' | 'unadjusted'
  quality?: 'normal' | 'provider-inconsistent'
  provisional: boolean
  quoteAt: string | null
  collectedAt: string
}
export interface DailyStatus {
  enabled: boolean
  syncing: boolean
  total: number
  ready: number
  failed: number
  rows: number
  through?: string
  error?: string
  retryAt?: string
  series?: Record<HistorySeries, { ready: number; rows: number }>
}
export interface DailyQuery {
  kind: 'history' | 'today' | 'observed' | 'status' | 'prepare' | 'universe'
  code?: string
  from?: string
  to?: string
  series?: HistorySeries
  limit?: number
  allowPartial?: boolean
}
export interface DailyResult {
  source: 'naver'
  cacheOnly: boolean
  servedAt: string
  units: { price: 'KRW'; volume: 'shares'; tradeValue: 'KRW' }
  status: DailyStatus
  data: DailyBar[]
  truncated: boolean
  coverage?: { checkedThrough: string; firstDate: string | null; lastDate: string | null }
  readiness?: {
    state: 'ready' | 'empty' | 'queued' | 'paused' | 'retrying' | 'unknown'
    error?: string
    retryAt?: string
  }
  universe?: {
    total: number
    ready: number
    checked: number
    empty: number
    pending: number
    complete: boolean
    analysisReady: boolean
    through: string
    readyCodes: string[]
    pendingCodes: string[]
    emptyCodes: string[]
  }
}
export function kstDate(time: number): string {
  return new Date(time + 9 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '')
}
export function shiftDate(date: string, days: number): string {
  const time = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00Z`)
  return new Date(time + days * 86400_000).toISOString().slice(0, 10).replaceAll('-', '')
}
export function isDailyDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{8}$/.test(value) &&
    value >= '19900101' &&
    Number.isFinite(
      Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}T00:00:00Z`),
    ) &&
    shiftDate(value, 0) === value
  )
}
export function parseDailyQuery(value: unknown): DailyQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('일봉 조회 조건을 확인하세요.')
  const row = value as Record<string, unknown>
  if (
    Object.keys(row).some(
      (key) => !['kind', 'code', 'from', 'to', 'series', 'limit', 'allowPartial'].includes(key),
    ) ||
    !['history', 'today', 'observed', 'status', 'prepare', 'universe'].includes(String(row.kind))
  )
    throw new Error('지원하지 않는 일봉 조회입니다.')
  const kind = row.kind as DailyQuery['kind']
  if (row.code !== undefined && (typeof row.code !== 'string' || !/^[a-z0-9]{6}$/i.test(row.code)))
    throw new Error('6자리 종목코드를 입력하세요.')
  if (['history', 'observed', 'prepare'].includes(kind) && !row.code)
    throw new Error('종목코드가 필요합니다.')
  if (
    (row.from !== undefined && !isDailyDate(row.from)) ||
    (row.to !== undefined && !isDailyDate(row.to)) ||
    (row.from && row.to && String(row.from) > String(row.to))
  )
    throw new Error('날짜는 YYYYMMDD 형식으로 입력하세요.')
  if (row.series !== undefined && !['KRX', 'NXT', 'KRX_NXT'].includes(String(row.series)))
    throw new Error('시장은 KRX, NXT 또는 KRX_NXT입니다.')
  if (
    row.limit !== undefined &&
    (!Number.isInteger(row.limit) || Number(row.limit) < 1 || Number(row.limit) > 20000)
  )
    throw new Error('조회 개수는 1~20000입니다.')
  if (
    (kind === 'status' && Object.keys(row).length > 1) ||
    (kind === 'today' && (row.from || row.to)) ||
    (kind === 'prepare' && (row.from || row.to || row.limit !== undefined)) ||
    (kind === 'universe' && (row.code || row.from || row.to || row.limit !== undefined)) ||
    (row.allowPartial !== undefined &&
      (kind !== 'universe' || typeof row.allowPartial !== 'boolean'))
  )
    throw new Error('이 조회에서 사용할 수 없는 옵션입니다.')
  return {
    ...row,
    ...(typeof row.code === 'string' ? { code: row.code.toUpperCase() } : {}),
  } as DailyQuery
}
