import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { BrokerError, parseBrokerQuery } from '../../shared/broker.ts'
import { kstDate, parseDailyQuery, shiftDate } from '../../shared/daily-bars.ts'
import { aggregateMinuteBars, MINUTE_SIZES, type MinuteSize } from '../../shared/market-context.ts'
import { parseNativeOrder } from '../../shared/orders.ts'
import { parseQuoteSymbols } from '../../shared/stock-cache.ts'
import type { AiContext } from '../ai-context.ts'
import type { DailyService } from '../daily-service.ts'
import type { GlobalMarketService } from '../global-market.ts'
import type { StockCache } from '../stock-cache.ts'
import type { WatchMarketService } from '../watch-market.ts'
import type { BrokerService } from './service.ts'

/** Authenticated loopback routes keep reads and explicitly confirmed orders separate. */
export class BrokerBridge {
  private server?: Server
  private active = 0
  readonly token = randomBytes(32).toString('hex')
  url = ''
  private service: BrokerService
  private stockCache?: Pick<StockCache, 'quotes'> & Partial<Pick<StockCache, 'collectionStatus'>>
  private daily?: Pick<DailyService, 'query'>
  private extras: BridgeExtras
  constructor(
    service: BrokerService,
    stockCache?: Pick<StockCache, 'quotes'> & Partial<Pick<StockCache, 'collectionStatus'>>,
    daily?: Pick<DailyService, 'query'>,
    extras: BridgeExtras = {},
  ) {
    this.extras = extras
    this.daily = daily
    this.service = service
    this.stockCache = stockCache
  }
  async start() {
    const server = createServer(async (request, response) => {
      const send = (status: number, value: unknown) => {
        if (response.destroyed) return
        response.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        response.end(JSON.stringify(value))
      }
      const expected = Buffer.from(`Bearer ${this.token}`)
      const actual = Buffer.from(request.headers.authorization ?? '')
      if (
        request.headers.origin ||
        request.headers.host !== new URL(this.url).host ||
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        send(403, {
          ok: false,
          error: { code: 'FORBIDDEN', message: 'ATS CLI 인증에 실패했습니다.' },
        })
        return
      }
      const isOrder = request.url === '/orders'
      const isQuotes = request.url === '/market/quotes'
      const isStatus = request.url === '/market/status'
      const isDaily = request.url === '/market/daily'
      const isLocal = ['/watchlist/context', '/watchlist/minutes', '/market/global'].includes(
        request.url ?? '',
      )
      if (
        request.method !== 'POST' ||
        (!isOrder && !isQuotes && !isDaily && !isStatus && !isLocal && request.url !== '/query')
      ) {
        send(404, { ok: false, error: { code: 'NOT_FOUND', message: '지원하지 않는 경로입니다.' } })
        return
      }
      if (this.active >= (isOrder ? 18 : 16)) {
        send(429, {
          ok: false,
          error: {
            code: 'BUSY',
            message: '진행 중인 조회가 많습니다. 잠시 후 다시 시도해 주세요.',
          },
        })
        return
      }
      this.active++
      try {
        request.setEncoding('utf8')
        let body = ''
        for await (const chunk of request) {
          body += chunk.toString('utf8')
          if (body.length > (isQuotes ? 32_768 : 4096))
            throw new BrokerError('INVALID_INPUT', '조회 요청이 너무 큽니다.')
        }
        let query: unknown
        try {
          query = JSON.parse(body)
        } catch {
          throw new BrokerError('INVALID_INPUT', 'JSON 요청 형식이 올바르지 않습니다.')
        }
        if (isLocal) {
          send(200, { ok: true, ...this.local(request.url ?? '', query) })
        } else if (isStatus) {
          if (
            !query ||
            typeof query !== 'object' ||
            Array.isArray(query) ||
            Object.keys(query).length
          )
            throw new BrokerError('INVALID_INPUT', '수집 상태 조회에는 옵션이 없습니다.')
          if (!this.stockCache?.collectionStatus || !this.daily)
            throw new BrokerError('CACHE_UNAVAILABLE', '저장소가 준비되지 않았습니다.')
          const daily = await this.daily.query({ kind: 'status' })
          send(200, {
            ok: true,
            ...this.stockCache.collectionStatus(),
            daily: daily.status,
            servedAt: daily.servedAt,
          })
        } else if (isDaily) {
          if (!this.daily)
            throw new BrokerError('CACHE_UNAVAILABLE', '일봉 저장소가 준비되지 않았습니다.')
          let parsed: ReturnType<typeof parseDailyQuery>
          try {
            parsed = parseDailyQuery(query)
          } catch (error) {
            throw new BrokerError(
              'INVALID_INPUT',
              error instanceof Error ? error.message : '일봉 조건을 확인하세요.',
            )
          }
          send(200, { ok: true, ...(await this.daily.query(parsed)) })
        } else if (isQuotes) {
          let symbols: string[]
          try {
            if (
              !query ||
              typeof query !== 'object' ||
              Array.isArray(query) ||
              Object.keys(query).some((key) => key !== 'symbols')
            )
              throw new Error('종목 목록을 확인하세요.')
            symbols = parseQuoteSymbols((query as { symbols?: unknown }).symbols)
          } catch (error) {
            throw new BrokerError(
              'INVALID_INPUT',
              error instanceof Error ? error.message : '잘못된 종목 목록입니다.',
            )
          }
          if (!this.stockCache)
            throw new BrokerError('CACHE_UNAVAILABLE', '시세 캐시가 준비되지 않았습니다.')
          send(200, { ok: true, ...this.stockCache.quotes(symbols) })
        } else if (isOrder) {
          const order = parseNativeOrder(query)
          const receipt = await this.service.submitApiOrder(order)
          const ok = receipt.status === 'accepted'
          send(200, {
            ok,
            source: 'kiwoom',
            mode: 'real',
            apiId: order.apiId,
            requestId: order.requestId,
            fetchedAt: new Date().toISOString(),
            receipt,
            ...(receipt.data ? { data: receipt.data } : {}),
            ...(!ok
              ? {
                  error: {
                    code:
                      receipt.status === 'unknown'
                        ? 'ORDER_UNKNOWN'
                        : (receipt.errorCode ?? 'ORDER_REJECTED'),
                    message: receipt.message,
                  },
                }
              : {}),
          })
        } else {
          const result = await this.service.query(parseBrokerQuery(query))
          send(200, { ok: true, ...result })
        }
      } catch (error) {
        send(400, {
          ok: false,
          error: {
            code: error instanceof BrokerError ? error.code : 'QUERY_FAILED',
            message:
              error instanceof BrokerError
                ? error.message
                : '조회하지 못했습니다. ATS 앱에서 연결 상태를 확인해 주세요.',
          },
        })
      } finally {
        this.active--
      }
    })
    server.requestTimeout = 10_000
    server.headersTimeout = 10_000
    server.maxRequestsPerSocket = 100
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('CLI bridge failed to start')
    this.url = `http://127.0.0.1:${address.port}`
    this.server = server
  }
  /** Read-only app data: watchlist context, stored minute bars and world markets. */
  private local(url: string, query: unknown) {
    const input = (
      query && typeof query === 'object' && !Array.isArray(query) ? query : null
    ) as Record<string, unknown> | null
    if (!input) throw new BrokerError('INVALID_INPUT', '조회 조건을 확인하세요.')
    if (url === '/market/global') {
      if (Object.keys(input).length) throw new BrokerError('INVALID_INPUT', '옵션이 없습니다.')
      const state = this.extras.global?.snapshot()
      if (!state)
        throw new BrokerError('CACHE_UNAVAILABLE', '세계 시장 수집이 준비되지 않았습니다.')
      return { source: 'naver', servedAt: new Date().toISOString(), ...state }
    }
    if (url === '/watchlist/context') {
      if (
        Object.keys(input).some((key) => key !== 'mode') ||
        ![undefined, 'watchlist', 'general'].includes(input.mode as string)
      )
        throw new BrokerError('INVALID_INPUT', 'mode는 watchlist 또는 general입니다.')
      if (!this.extras.context)
        throw new BrokerError('CACHE_UNAVAILABLE', '관심종목 정보가 준비되지 않았습니다.')
      return this.extras.context.build((input.mode as 'watchlist' | 'general') ?? 'watchlist')
    }
    const code = typeof input.code === 'string' ? input.code.toUpperCase() : ''
    const series = input.series ?? 'KRX_NXT'
    const limit = input.limit ?? 1000
    const days = input.days ?? 1
    const interval = input.interval ?? 1
    if (
      Object.keys(input).some(
        (key) => !['code', 'series', 'limit', 'days', 'interval'].includes(key),
      ) ||
      !MINUTE_SIZES.includes(interval as MinuteSize) ||
      !Number.isInteger(days) ||
      (days as number) < 1 ||
      (days as number) > 31 ||
      !/^[A-Z0-9]{6}$/.test(code) ||
      !['KRX', 'NXT', 'KRX_NXT'].includes(series as string) ||
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > 2000
    )
      throw new BrokerError(
        'INVALID_INPUT',
        '종목코드, --series KRX|NXT|KRX_NXT, --limit 1~2000, --days 1~31, --interval 1|3|5|15를 확인하세요.',
      )
    if (!this.extras.minutes)
      throw new BrokerError('CACHE_UNAVAILABLE', '분봉 저장소가 준비되지 않았습니다.')
    const kind = series as 'KRX' | 'NXT' | 'KRX_NXT'
    // Multi-day reads include the stored earlier days (Naver keeps about a week).
    const minutes =
      days === 1
        ? this.extras.minutes.bars(code, kind)
        : this.extras.minutes.range(
            code,
            kind,
            shiftDate(kstDate(Date.now()), 1 - (days as number)),
          )
    // N-minute bars are clock-aligned within each day; `time` is the bar start.
    const bars = aggregateMinuteBars(minutes, interval as MinuteSize, Date.now())
    return {
      source: 'naver',
      cacheOnly: true,
      servedAt: new Date().toISOString(),
      code,
      series,
      synthetic: series === 'KRX_NXT',
      interval,
      status: this.extras.minutes.snapshot().minutes[code] ?? null,
      truncated: bars.length > (limit as number),
      data: bars.slice(-(limit as number)),
    }
  }
  environment() {
    return { ATS_BROKER_URL: this.url, ATS_BROKER_TOKEN: this.token }
  }
  async close() {
    const server = this.server
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

export interface BridgeExtras {
  context?: Pick<AiContext, 'build'>
  global?: Pick<GlobalMarketService, 'snapshot'>
  minutes?: Pick<WatchMarketService, 'bars' | 'range' | 'snapshot'>
}
