import { setTimeout as delay } from 'node:timers/promises'
import { type DailyBar, type DailyVenue, isDailyDate } from '../shared/daily-bars.ts'
import { CollectionError } from './naver-quotes.ts'

export function parseNaverDaily(
  text: string,
  code: string,
  from: string,
  to: string,
  collectedAt: string,
): DailyBar[] {
  const header = text.match(/^\s*\[\s*\[([^\]]+)\]/)
  if (
    !header ||
    !['날짜', '시가', '고가', '저가', '종가', '거래량'].every((key) => header[1].includes(key))
  )
    throw new CollectionError('네이버 일봉 응답 형식이 바뀌었습니다.')
  // This endpoint uses single quotes only in the header. Never execute a provider response.
  const tail = text.slice(header[0].length)
  if (/^\s*,?\s*\]\s*$/.test(tail)) return []
  const normalized = tail.replace(/,\s*\]/g, ',null]')
  const rows: unknown = JSON.parse(`[["date"]${normalized}`)
  if (!Array.isArray(rows) || rows.length > 30001)
    throw new CollectionError('일봉 응답 크기를 확인할 수 없습니다.')
  const seen = new Set<string>()
  return rows
    .slice(1)
    .map((row: unknown): DailyBar => {
      if (
        !Array.isArray(row) ||
        row.length !== 7 ||
        !isDailyDate(row[0]) ||
        row[0] < from ||
        row[0] > to ||
        seen.has(row[0]) ||
        row
          .slice(1, 6)
          .some((value) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      )
        throw new CollectionError('일봉 날짜 또는 가격 데이터가 올바르지 않습니다.')
      seen.add(row[0])
      const [date, open, high, low, close, volume] = row as [
        string,
        number,
        number,
        number,
        number,
        number,
        number,
      ]
      const inconsistent =
        high < low ||
        (open > 0 && (open > high || open < low)) ||
        (close > 0 && high > 0 && (close > high || close < low))

      return {
        code,
        date,
        open,
        high,
        low,
        close,
        volume,
        tradeValue: null,
        quality: inconsistent ? 'provider-inconsistent' : 'normal',
        series: 'naver-chart',
        closeMethod: 'provider',
        adjustment: 'unverified',
        provisional: false,
        quoteAt: null,
        collectedAt,
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function parseVenueDaily(
  text: string,
  code: string,
  venue: DailyVenue,
  from: string,
  to: string,
  collectedAt: string,
): DailyBar[] {
  const response = JSON.parse(text)
  if (
    response?.stockExchangeType !== venue ||
    !Array.isArray(response.priceInfos) ||
    response.priceInfos.length > 30000
  )
    throw new CollectionError('일봉 거래소 또는 응답 형식이 올바르지 않습니다.')
  const seen = new Set<string>()
  const rows: DailyBar[] = response.priceInfos.map((row: Record<string, unknown>) => {
    const date = row?.localDate
    const prices = [row?.openPrice, row?.highPrice, row?.lowPrice, row?.closePrice]
    const volume = row?.accumulatedTradingVolume
    if (
      !isDailyDate(date) ||
      seen.has(date) ||
      prices.some(
        (value) =>
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > Number.MAX_SAFE_INTEGER,
      ) ||
      typeof volume !== 'number' ||
      !Number.isSafeInteger(volume) ||
      volume < 0
    )
      throw new CollectionError('일봉 날짜 또는 가격 데이터가 올바르지 않습니다.')
    seen.add(date)
    const [open, high, low, close] = prices as number[]
    return {
      code,
      date,
      open,
      high,
      low,
      close,
      volume,
      tradeValue: null,
      series: venue,
      closeMethod: 'provider',
      adjustment: 'unverified',
      quality:
        high < low ||
        (open > 0 && (open > high || open < low)) ||
        (close > 0 && high > 0 && (close > high || close < low))
          ? 'provider-inconsistent'
          : 'normal',
      provisional: false,
      quoteAt: null,
      collectedAt,
    }
  })
  return rows
    .filter((row) => row.date >= from && row.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date))
}

export const DAILY_REQUEST_SPACING = 25
export const DAILY_CONCURRENCY = 32

export class NaverDaily {
  blockedUntil = 0
  spacing = DAILY_REQUEST_SPACING
  blockedReason?: string
  private failures = 0
  private successes = 0
  private nextStart = 0
  private fetcher: typeof fetch
  private now: () => number
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now) {
    this.fetcher = fetcher
    this.now = now
  }
  async load(
    code: string,
    from: string,
    to: string,
    signal: AbortSignal,
    venue: DailyVenue = 'KRX',
  ): Promise<DailyBar[]> {
    if (!/^[A-Z0-9]{6}$/.test(code) || !isDailyDate(from) || !isDailyDate(to) || from > to)
      throw new Error('잘못된 일봉 요청입니다.')
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const start = Math.max(performance.now(), this.nextStart)
      this.nextStart = start + this.spacing
      await delay(Math.max(0, start - performance.now()), undefined, { signal })
      if (this.blockedUntil > this.now())
        throw new CollectionError(
          this.blockedReason ?? '일봉 수집 요청 제한으로 대기 중입니다.',
          this.blockedUntil - this.now(),
        )
      try {
        const response = await this.fetcher(
          `https://api.stock.naver.com/chart/domestic/${venue === 'NXT' ? 'NXT/' : ''}item/${code}/day?startDateTime=${from}000000&endDateTime=${to}235959&wrapper=true`,
          {
            headers: { 'User-Agent': 'ATS-Desktop/0.1 DailyCache' },
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
          },
        )
        if (!response.ok) {
          const retry = response.headers.get('retry-after')
          const retryMs = retry
            ? /^\d+$/.test(retry)
              ? Number(retry) * 1000
              : Date.parse(retry) - this.now()
            : 0
          const cooldown = Math.max(
            response.status === 403 ? 3600_000 : response.status === 429 ? 60_000 : 0,
            Number.isFinite(retryMs) ? Math.min(86400_000, retryMs) : 0,
          )
          if (cooldown) {
            this.blockedUntil = Math.max(this.blockedUntil, this.now() + cooldown)
            this.blockedReason = `네이버 일봉 응답 오류 (${response.status}).`
          }
          await response.body?.cancel()
          throw new CollectionError(
            `네이버 일봉 응답 오류 (${response.status}).`,
            cooldown,
            !cooldown && [408, 500, 502, 503, 504].includes(response.status),
          )
        }
        const text = await response.text()
        if (text.length > 4_000_000)
          throw new CollectionError('일봉 응답이 예상 크기를 초과했습니다.')
        const rows = parseVenueDaily(
          text,
          code,
          venue,
          from,
          to,
          new Date(this.now()).toISOString(),
        )
        this.failures = 0
        // An in-flight success must not cancel another request's active cooldown.
        if (this.blockedUntil <= this.now()) {
          this.blockedUntil = 0
          this.blockedReason = undefined
          if (++this.successes >= 8) {
            this.spacing = Math.max(DAILY_REQUEST_SPACING, Math.floor(this.spacing / 2))
            this.successes = 0
          }
        }
        return rows
      } catch (reason) {
        signal.throwIfAborted()
        const error =
          reason instanceof CollectionError
            ? reason
            : new CollectionError(
                '일봉 연결 또는 응답 오류입니다.',
                0,
                !(reason instanceof SyntaxError),
              )
        if (!error.transient || attempt >= 1) {
          this.successes = 0
          this.failures++
          if (this.failures >= 5 && !error.cooldown) error.cooldown = 300000
          if (error.cooldown) {
            this.blockedUntil = Math.max(this.blockedUntil, this.now() + error.cooldown)
            this.blockedReason = this.blockedReason ?? error.message
            this.spacing = Math.min(2000, this.spacing * 2)
          }
          throw error
        }
        await delay(300, undefined, { signal })
      }
    }
  }
}
