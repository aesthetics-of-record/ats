import { setTimeout as delay } from 'node:timers/promises'
import { type DailyBar, kstDate } from '../shared/daily-bars.ts'
import type { StockQuote, StockSymbol } from '../shared/stock-cache.ts'

type Row = Record<string, unknown>
const object = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {}
const string = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)
function numeric(value: unknown, scale = 1): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).replaceAll(',', '').trim()
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) return null
  const result = Number(text) * scale
  return Number.isFinite(result) ? result : null
}

export function parseNaverQuote(input: unknown, market: string, collectedAt: string): StockQuote {
  const row = object(input)
  const code = string(row.itemCode)?.toUpperCase()
  const name = string(row.stockName)
  if (!code || !/^[A-Z0-9]{6}$/.test(code) || !name || name.length > 200)
    throw new Error('종목 정보 형식이 바뀌어 이전 데이터를 유지합니다.')
  const exchange = object(row.stockExchangeType)
  const after = object(row.overMarketPriceInfo)
  const integrated = object(row.integratedPriceInfo)
  const hasIntegrated = Object.keys(integrated).length > 0
  const volume = hasIntegrated
    ? numeric(integrated.accumulatedTradingVolumeRaw ?? integrated.accumulatedTradingVolume)
    : numeric(row.accumulatedTradingVolumeRaw ?? row.accumulatedTradingVolume)
  // The integrated display string can contain Korean units; only the raw field guarantees won.
  const tradeValue = hasIntegrated
    ? numeric(integrated.accumulatedTradingValueRaw)
    : row.accumulatedTradingValueRaw != null
      ? numeric(row.accumulatedTradingValueRaw)
      : numeric(row.accumulatedTradingValue, 1_000_000)
  return {
    code,
    name,
    dailyBars: parseDailySnapshot(row, code, collectedAt),
    market: [
      string(exchange.nameKor) ?? market,
      row.stockEndType === 'etf' ? 'ETF' : row.stockEndType === 'etn' ? 'ETN' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    price: numeric(row.closePriceRaw ?? row.closePrice),
    change: numeric(row.compareToPreviousClosePriceRaw ?? row.compareToPreviousClosePrice),
    ratio: numeric(row.fluctuationsRatioRaw ?? row.fluctuationsRatio),
    volume,
    tradeValue,
    volumeBasis: volume === null ? 'unknown' : hasIntegrated ? 'KRX_NXT' : 'KRX',
    tradeValueBasis: tradeValue === null ? 'unknown' : hasIntegrated ? 'KRX_NXT' : 'KRX',
    marketCap:
      (row.marketValueFullRaw ?? row.marketValueRaw) != null
        ? numeric(row.marketValueFullRaw ?? row.marketValueRaw)
        : numeric(row.marketValue, 100_000_000),
    quoteAt: string(row.localTradedAt),
    collectedAt,
    ...(Object.keys(after).length
      ? {
          afterHours: {
            price: numeric(after.overPriceRaw ?? after.overPrice),
            ratio: numeric(after.fluctuationsRatio),
            quoteAt: string(after.localTradedAt),
          },
        }
      : {}),
  }
}

function parseDailySnapshot(row: Row, code: string, collectedAt: string): DailyBar[] {
  const quoteAt = string(row.localTradedAt)
  const time = Date.parse(quoteAt ?? '')
  if (!Number.isFinite(time)) return []
  const date = kstDate(time)
  const price = (source: Row, key: string) => numeric(source[`${key}Raw`] ?? source[key])
  const bars: DailyBar[] = [
    {
      code,
      date,
      open: price(row, 'openPrice'),
      high: price(row, 'highPrice'),
      low: price(row, 'lowPrice'),
      close: price(row, 'closePrice'),
      volume: price(row, 'accumulatedTradingVolume'),
      tradeValue: numeric(row.accumulatedTradingValueRaw),
      series: 'KRX',
      closeMethod: 'provider',
      adjustment: 'unadjusted',
      provisional: true,
      quoteAt,
      collectedAt,
    },
  ]
  const integrated = object(row.integratedPriceInfo)
  if (Object.keys(integrated).length) {
    const after = object(row.overMarketPriceInfo)
    const afterAt = string(after.localTradedAt)
    const afterTime = Date.parse(afterAt ?? '')
    const afterPrice = price(after, 'overPrice')
    const useAfter =
      Number.isFinite(afterTime) &&
      Number.isFinite(Date.parse(collectedAt)) &&
      kstDate(afterTime) === kstDate(Date.parse(collectedAt)) &&
      afterTime >= time &&
      afterPrice !== null
    if (Number.isFinite(afterTime))
      bars.push({
        code,
        date: kstDate(afterTime),
        open: price(after, 'openPrice'),
        high: price(after, 'highPrice'),
        low: price(after, 'lowPrice'),
        close: afterPrice,
        volume: price(after, 'accumulatedTradingVolume'),
        tradeValue: numeric(after.accumulatedTradingValueRaw),
        series: 'NXT',
        closeMethod: 'provider',
        adjustment: 'unadjusted',
        provisional: true,
        quoteAt: afterAt,
        collectedAt,
      })
    bars.push({
      code,
      date: useAfter ? kstDate(afterTime) : date,
      open: price(integrated, 'openPrice'),
      high: price(integrated, 'highPrice'),
      low: price(integrated, 'lowPrice'),
      close: useAfter ? afterPrice : price(row, 'closePrice'),
      volume: price(integrated, 'accumulatedTradingVolume'),
      tradeValue: numeric(integrated.accumulatedTradingValueRaw),
      series: 'KRX_NXT',
      closeMethod: 'latest-venue',
      adjustment: 'unadjusted',
      provisional: true,
      quoteAt: useAfter ? afterAt : quoteAt,
      collectedAt,
    })
  }
  // Catalog pages omit OHLC. Only the full polling response can populate a daily snapshot.
  return bars.filter((bar) =>
    [bar.open, bar.high, bar.low, bar.close].every((value) => value !== null && value >= 0),
  )
}

export interface NaverOptions {
  concurrency?: number
  timeout?: number
  spacing?: number
  retries?: number
}
export const NAVER_CONCURRENCY = 16
export class CollectionError extends Error {
  cooldown: number
  transient: boolean
  constructor(message: string, cooldown = 0, transient = false) {
    super(message)
    this.cooldown = cooldown
    this.transient = transient
  }
}

// One shared pool per cache. Only these fixed origins are contacted; symbols never become arbitrary URLs.
export class NaverQuotes {
  concurrency: number
  private fetcher: typeof fetch
  private now: () => number
  private options: NaverOptions
  private blockedUntil = 0
  private nextStart = 0
  constructor(
    fetcher: typeof fetch = fetch,
    now: () => number = Date.now,
    options: NaverOptions = {},
  ) {
    const concurrency = options.concurrency ?? NAVER_CONCURRENCY
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 44)
      throw new Error('동시 요청 수는 1~44여야 합니다.')
    if (
      options.retries !== undefined &&
      (!Number.isInteger(options.retries) || options.retries < 0 || options.retries > 2)
    )
      throw new Error('재시도 수는 0~2여야 합니다.')
    this.concurrency = concurrency
    this.fetcher = fetcher
    this.now = now
    this.options = options
  }
  private async map<T, R>(
    items: T[],
    callback: (item: T) => Promise<R>,
    signal: AbortSignal,
    stopOnFailure = false,
  ): Promise<PromiseSettledResult<R>[]> {
    let cursor = 0
    let halted = false
    const results: PromiseSettledResult<R>[] = new Array(items.length)
    const workers = Array.from({ length: Math.min(items.length, this.concurrency) }, async () => {
      while (cursor < items.length && !signal.aborted && !halted) {
        const index = cursor++
        try {
          results[index] = { status: 'fulfilled', value: await callback(items[index]) }
        } catch (reason) {
          results[index] = { status: 'rejected', reason }
          if (stopOnFailure) halted = true
        }
      }
    })
    await Promise.all(workers)
    signal.throwIfAborted()
    return results.filter(Boolean)
  }
  private async json(url: string, signal: AbortSignal): Promise<Row> {
    const retries = this.options.retries ?? 1
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      if (this.blockedUntil > this.now())
        throw new CollectionError(
          '네이버 요청 제한으로 대기 중입니다.',
          this.blockedUntil - this.now(),
        )
      const start = Math.max(performance.now(), this.nextStart)
      this.nextStart = start + (this.options.spacing ?? 0)
      const wait = start - performance.now()
      if (wait > 0) await delay(wait, undefined, { signal })
      signal.throwIfAborted()
      if (this.blockedUntil > this.now())
        throw new CollectionError(
          '네이버 요청 제한으로 대기 중입니다.',
          this.blockedUntil - this.now(),
        )
      try {
        const response = await this.fetcher(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'ATS-Desktop/0.1 StockCache' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeout ?? 15_000)]),
          redirect: 'error',
        })
        if (!response.ok) {
          let cooldown = response.status === 403 ? 3600_000 : response.status === 429 ? 60_000 : 0
          const retry = response.headers.get('retry-after')
          if (retry) {
            const duration = /^\d+$/.test(retry)
              ? Number(retry) * 1000
              : Date.parse(retry) - this.now()
            if (Number.isFinite(duration))
              cooldown = Math.max(cooldown, Math.min(24 * 3600_000, duration))
          }
          // Stop issuing queued requests immediately; do not replay a rate-limited batch.
          if (cooldown) {
            this.blockedUntil = Math.max(this.blockedUntil, this.now() + cooldown)
            this.concurrency = Math.max(1, Math.floor(this.concurrency / 2))
          }
          await response.body?.cancel()
          throw new CollectionError(
            `네이버 응답 오류 (${response.status}).`,
            cooldown,
            [408, 500, 502, 503, 504].includes(response.status) && !cooldown,
          )
        }
        if (!response.headers.get('content-type')?.includes('application/json'))
          throw new CollectionError('종목 정보 응답 형식이 바뀌었습니다.', 3600_000)
        const text = await response.text()
        if (text.length > 2_000_000)
          throw new CollectionError('종목 정보 응답이 예상 크기를 초과했습니다.')
        return object(JSON.parse(text))
      } catch (reason) {
        signal.throwIfAborted()
        const error =
          reason instanceof CollectionError
            ? reason
            : new CollectionError(
                '네이버 연결 또는 응답 시간 오류입니다.',
                0,
                !(reason instanceof SyntaxError),
              )
        if (error.cooldown && this.blockedUntil <= this.now()) {
          this.blockedUntil = this.now() + error.cooldown
          this.concurrency = Math.max(1, Math.floor(this.concurrency / 2))
        }
        if (!error.transient || attempt >= retries) {
          if (error.transient) this.concurrency = Math.max(1, Math.floor(this.concurrency / 2))
          throw error
        }
        await delay(150 * (attempt + 1), undefined, { signal })
      }
    }
  }
  async detail(code: string, signal: AbortSignal) {
    if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('잘못된 종목코드입니다.')
    return this.json(`https://m.stock.naver.com/api/stock/${code}/integration`, signal)
  }
  async catalog(signal: AbortSignal): Promise<Map<string, StockQuote>> {
    const markets = [
      { name: 'KOSPI', path: 'stocks/marketValue/KOSPI' },
      { name: 'KOSDAQ', path: 'stocks/marketValue/KOSDAQ' },
      { name: 'ETF', path: 'stocks/etf' },
    ]
    const page = async (market: (typeof markets)[number], index: number) => {
      const data = await this.json(
        `https://m.stock.naver.com/api/${market.path}?page=${index}&pageSize=100`,
        signal,
      )
      if (
        !Array.isArray(data.stocks) ||
        !Number.isInteger(data.totalCount) ||
        Number(data.totalCount) < 1 ||
        Number(data.totalCount) > 10_000 ||
        data.stocks.length !== Math.min(100, Number(data.totalCount) - (index - 1) * 100)
      )
        throw new CollectionError('종목 목록 일부가 누락되거나 형식이 바뀌었습니다.')
      return {
        market,
        total: Number(data.totalCount),
        quotes: data.stocks.map((row) =>
          parseNaverQuote(row, market.name, new Date(this.now()).toISOString()),
        ),
      }
    }
    const unwrap = <T>(results: PromiseSettledResult<T>[]) =>
      results.map((result) => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
    const first = unwrap(await this.map(markets, (market) => page(market, 1), signal, true))
    const tasks = first.flatMap((result) =>
      Array.from({ length: Math.ceil(result.total / 100) - 1 }, (_, i) => ({
        market: result.market,
        page: i + 2,
      })),
    )
    const rest = unwrap(await this.map(tasks, (task) => page(task.market, task.page), signal, true))
    const quotes = new Map<string, StockQuote>()
    for (const market of first) {
      const parts = [market, ...rest.filter((part) => part.market.name === market.market.name)]
      if (parts.some((part) => part.total !== market.total))
        throw new CollectionError('수집 중 종목 수가 바뀌어 이전 목록을 유지합니다.')
      const seen = new Set<string>()
      for (const part of parts)
        for (const quote of part.quotes) {
          seen.add(quote.code)
          quotes.set(quote.code, quote)
        }
      if (market.total - seen.size > Math.max(3, Math.ceil(market.total * 0.02)))
        throw new CollectionError('종목 목록 일부가 누락되어 이전 목록을 유지합니다.')
    }
    return quotes
  }
  async poll(
    symbols: StockSymbol[],
    signal: AbortSignal,
  ): Promise<{ quotes: Map<string, StockQuote>; failures: CollectionError[]; missing: string[] }> {
    const batches = Array.from({ length: Math.ceil(symbols.length / 100) }, (_, i) =>
      symbols.slice(i * 100, (i + 1) * 100),
    )
    const results = await this.map(
      batches,
      async (batch) => {
        const data = await this.json(
          `https://polling.finance.naver.com/api/realtime/domestic/stock/${batch.map((row) => row.code).join(',')}`,
          signal,
        )
        if (!Array.isArray(data.datas) || data.datas.length > batch.length)
          throw new CollectionError('시세 응답의 종목 수가 일치하지 않습니다.')
        const expected = new Map(batch.map((row) => [row.code, row]))
        const seen = new Set<string>()
        const quotes = data.datas.map((input) => {
          const row = object(input)
          const meta = expected.get(String(row.itemCode).toUpperCase())
          if (!meta || seen.has(meta.code))
            throw new CollectionError('시세 응답의 종목이 요청과 일치하지 않습니다.')
          seen.add(meta.code)
          const quote = parseNaverQuote(row, meta.market, new Date(this.now()).toISOString())
          // Preserve ETF/ETN labels from catalog metadata when the compact polling response omits them.
          quote.market = meta.market
          return quote
        })
        return quotes
      },
      signal,
    )
    const quotes = new Map<string, StockQuote>()
    const failures: CollectionError[] = []
    for (const result of results) {
      if (result.status === 'fulfilled')
        for (const quote of result.value) quotes.set(quote.code, quote)
      else
        failures.push(
          result.reason instanceof CollectionError
            ? result.reason
            : new CollectionError('시세 응답 형식을 확인하지 못했습니다.'),
        )
    }
    return {
      quotes,
      failures,
      missing: symbols.filter((row) => !quotes.has(row.code)).map((row) => row.code),
    }
  }
}
