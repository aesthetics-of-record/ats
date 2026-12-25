import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodexAgent } from '../src/main/acp.ts'
import { AiContext, summarizeMinutes } from '../src/main/ai-context.ts'
import { BrokerBridge } from '../src/main/broker/bridge.ts'
import type { BrokerService } from '../src/main/broker/service.ts'
import { ChatService } from '../src/main/chat-service.ts'
import { ChatStore } from '../src/main/chat-store.ts'
import { GLOBAL_SOURCES, GlobalMarketService, parseGlobalRow } from '../src/main/global-market.ts'
import {
  computeDailyStats,
  mergeVenues,
  parseMinuteResponse,
  peakTradeValue,
  WatchMarketService,
} from '../src/main/watch-market.ts'
import { WatchlistService } from '../src/main/watchlist-service.ts'
import type { DailyBar } from '../src/shared/daily-bars.ts'
import {
  aggregateMinuteBars,
  DEFAULT_CONTEXT,
  type GlobalMarketState,
  type MinuteBar,
  mentionsWatchlist,
  parseContextSettings,
} from '../src/shared/market-context.ts'
import type { WatchState } from '../src/shared/watchlist.ts'

const { parseArgs, run } = createRequire(import.meta.url)('../resources/cli/ats.cjs')
const NOW = Date.parse('2026-11-26T10:00:30+09:00')
const DAY = '20261126'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}
function naverBar(time: string, price: number, volume: number) {
  return {
    localDateTime: `${DAY}${time}`,
    openPrice: price,
    highPrice: price + 1,
    lowPrice: price - 1,
    currentPrice: price,
    accumulatedTradingVolume: volume,
  }
}
function daily(date: string, close: number, volume: number, high = close): DailyBar {
  return {
    code: '005930',
    date,
    open: close,
    high,
    low: close,
    close,
    volume,
    tradeValue: null,
    series: 'KRX_NXT',
    closeMethod: 'provider',
    adjustment: 'unverified',
    provisional: false,
    quoteAt: null,
    collectedAt: '',
  }
}

test('world rows parse raw values, falling signs, delays and ignore unknown codes', () => {
  const at = '2026-11-26T01:00:00.000Z'
  const kospi = parseGlobalRow(
    {
      itemCode: 'KOSPI',
      closePrice: '4,711.21',
      closePriceRaw: '4711.21',
      compareToPreviousClosePriceRaw: '13.70',
      fluctuationsRatioRaw: '0.29',
      compareToPreviousPrice: { code: '2' },
      marketStatus: 'CLOSE',
      localTradedAt: '2026-11-26T15:46:00+09:00',
      stockExchangeType: { delayTime: 0 },
    },
    at,
  )
  assert.deepEqual(
    [kospi?.name, kospi?.price, kospi?.change, kospi?.ratio, kospi?.status],
    ['코스피', 4711.21, 13.7, 0.29, 'closed'],
  )
  assert.equal(kospi?.tradedAt, '2026-11-26T06:46:00.000Z')
  // Some feeds send unsigned values with a falling direction code.
  const futures = parseGlobalRow(
    {
      reutersCode: 'EScv1',
      closePrice: '7,221.50',
      compareToPreviousClosePrice: '25.75',
      fluctuationsRatio: '0.36',
      compareToPreviousPrice: { code: '5' },
      marketStatus: 'OPEN',
      stockExchangeType: { delayTime: 10 },
    },
    at,
  )
  assert.deepEqual(
    [futures?.price, futures?.change, futures?.ratio, futures?.delayMinutes, futures?.status],
    [7221.5, -25.75, -0.36, 10, 'open'],
  )
  assert.equal(parseGlobalRow({ reutersCode: '.UNKNOWN', closePrice: '1' }, at), undefined)
})

test('world market keeps previous values for a failed source and reports it', async () => {
  let fail = false
  const fetcher = (async (url: string) => {
    if (fail && url.includes('futures/nation/KOR')) return json({}, 500)
    if (url.includes('domestic/index'))
      return json({
        datas: [{ itemCode: 'KOSPI', closePriceRaw: '4700', fluctuationsRatioRaw: '1' }],
      })
    if (url.includes('futures/nation/KOR'))
      return json([{ reutersCode: 'FUT', closePrice: fail ? '1' : '725.00', delayTime: 20 }])
    if (url.includes('marketindex'))
      return json({ majors: [{ reutersCode: 'FX_USDKRW', closePrice: '1,343.00' }], exchange: [] })
    return json({ datas: [] })
  }) as typeof fetch
  const states: GlobalMarketState[] = []
  const service = new GlobalMarketService(
    (state) => states.push(state),
    fetcher,
    () => NOW,
  )
  await service.refresh()
  assert.equal(GLOBAL_SOURCES.length, 5)
  assert.deepEqual(
    service.snapshot().items.map((item) => [item.id, item.price]),
    [
      ['KOSPI', 4700],
      ['FUT', 725],
      ['FX_USDKRW', 1343],
    ],
  )
  fail = true
  await service.refresh()
  assert.equal(service.snapshot().items.find((item) => item.id === 'FUT')?.price, 725)
  assert.match(service.snapshot().error ?? '', /korea-futures/)
  service.dispose()
})

test('minute responses are validated and venues merge into a synthetic integrated bar', () => {
  const text = JSON.stringify({
    stockExchangeType: 'KRX',
    marketStatus: 'OPEN',
    priceInfos: [naverBar('090000', 100, 10), { ...naverBar('090100', 101, 5) }],
  })
  const parsed = parseMinuteResponse(text, 'KRX', DAY)
  assert.equal(parsed.bars.length, 2)
  assert.equal(parsed.status, 'OPEN')
  assert.throws(() => parseMinuteResponse(text, 'NXT', DAY), /형식/)
  assert.throws(() =>
    parseMinuteResponse(
      JSON.stringify({
        stockExchangeType: 'KRX',
        priceInfos: [{ ...naverBar('090000', 100, 10), currentPrice: '100' }],
      }),
      'KRX',
      DAY,
    ),
  )
  const merged = mergeVenues(
    [{ time: `${DAY}090000`, open: 100, high: 105, low: 99, close: 104, volume: 10 }],
    [
      { time: `${DAY}080000`, open: 98, high: 99, low: 97, close: 99, volume: 3 },
      { time: `${DAY}090000`, open: 101, high: 107, low: 100, close: 102, volume: 30 },
    ],
  )
  assert.deepEqual(merged, [
    { time: `${DAY}080000`, open: 98, high: 99, low: 97, close: 99, volume: 3 },
    // NXT traded more in this minute, so its open/close lead; range and volume combine.
    { time: `${DAY}090000`, open: 101, high: 107, low: 99, close: 102, volume: 40 },
  ])
})

test('daily records use all history for the high and the last three years for volume and gain', () => {
  const history = [
    daily('20200102', 100, 5_000_000, 500),
    daily('20231127', 100, 900),
    daily('20231128', 130, 1000),
    daily('20250102', 120, 3000),
    { ...daily('20250103', 999, 9_999_999, 9999), quality: 'provider-inconsistent' as const },
    daily('20261125', 150, 2000),
  ]
  const stats = computeDailyStats(
    history,
    { date: DAY, open: 150, high: 160, low: 149, close: 165, volume: 4000 },
    DAY,
  )
  assert.deepEqual(stats.allTimeHigh, { price: 500, date: '20200102' })
  assert.deepEqual(stats.maxVolume3y, { volume: 3000, date: '20250102' })
  assert.deepEqual(stats.maxGain3y, {
    ratio: 30,
    date: '20231128',
    close: 130,
    previousClose: 100,
  })
  assert.equal(stats.includesToday, true)
  assert.deepEqual(stats.today, { close: 165, volume: 4000, ratio: 10 })
  // A stored row for today is ignored so the provisional bar is not counted twice.
  const again = computeDailyStats([...history, daily(DAY, 1, 1)], undefined, DAY)
  assert.equal(again.includesToday, false)
  assert.equal(again.lastDate, '20261125')
})

async function minuteSetup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-minutes-'))
  const requests: string[] = []
  let now = NOW
  let historyReady = true
  const fetcher = (async (url: string) => {
    requests.push(url)
    const nxt = url.includes('/NXT/')
    // Backfill windows end yesterday; Naver returns the earlier days it still keeps.
    if (url.includes('endDateTime=20261125235959')) {
      const earlier = (day: string, time: string, price: number, volume: number) => ({
        ...naverBar(time, price, volume),
        localDateTime: `${day}${time}`,
      })
      if (url.includes('/900110/'))
        return json(
          nxt
            ? { stockExchangeType: 'NXT', priceInfos: [] }
            : { stockExchangeType: 'KRX', priceInfos: [earlier('20261125', '090000', 3900, 5)] },
        )
      return json({
        stockExchangeType: nxt ? 'NXT' : 'KRX',
        priceInfos: nxt
          ? [earlier('20261125', '080000', 95, 3)]
          : [earlier('20261124', '090000', 90, 8), earlier('20261125', '090000', 96, 9)],
      })
    }
    if (url.includes('/900110/'))
      return json(
        nxt
          ? { stockExchangeType: 'NXT', priceInfos: [] }
          : {
              stockExchangeType: 'KRX',
              marketStatus: 'OPEN',
              priceInfos: [naverBar('090000', 4000, 7)],
            },
      )
    return json({
      stockExchangeType: nxt ? 'NXT' : 'KRX',
      marketStatus: 'OPEN',
      priceInfos: nxt
        ? [naverBar('080000', 99, 4), naverBar('090000', 101, 6)]
        : [naverBar('090000', 100, 10), naverBar('100000', 102, 2)],
    })
  }) as typeof fetch
  const queries: unknown[] = []
  const dailyReader = {
    query: async (input: unknown) => {
      queries.push(input)
      const query = input as { kind: string }
      return {
        data:
          query.kind === 'history'
            ? [daily('20261124', 90, 50, 95), daily('20261125', 100, 40)]
            : [],
        readiness: { state: historyReady ? 'ready' : 'queued' },
      } as never
    },
  }
  const services: WatchMarketService[] = []
  const start = () => {
    const service = new WatchMarketService(
      join(directory, 'minutes.sqlite'),
      dailyReader,
      () => {},
      fetcher,
      () => now,
    )
    services.push(service)
    return service
  }
  t.after(async () => {
    for (const service of services) await service.dispose().catch(() => {})
    await rm(directory, { recursive: true, force: true })
  })
  return {
    start,
    requests,
    queries,
    setHistoryReady: (value: boolean) => {
      historyReady = value
    },
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('watchlist minutes cycle both venues, skip NXT-ineligible stocks and fetch incrementally', async (t) => {
  const env = await minuteSetup(t)
  const service = env.start()
  service.setSymbols(['005930', '900110'])
  await service.drain()
  const backfills = (urls: string[]) =>
    urls.filter((url) => url.includes('endDateTime=20261125235959'))
  // Four live requests plus one earlier-days request per stock and venue.
  assert.equal(env.requests.length, 8)
  assert.equal(backfills(env.requests).length, 4)
  assert.ok(backfills(env.requests).every((url) => url.includes('startDateTime=20261112000000')))
  const minutes = service.snapshot().minutes
  assert.equal(minutes['005930'].nxt, 'yes')
  assert.equal(minutes['900110'].nxt, 'no')
  assert.equal(minutes['005930'].bars, 3)
  const integrated = service.bars('005930')
  assert.deepEqual(
    integrated.map((bar) => [bar.time.slice(8, 12), bar.volume, bar.complete]),
    [
      ['0800', 4, true],
      ['0900', 16, true],
      // 10:00 started 30 seconds ago and is still forming.
      ['1000', 2, false],
    ],
  )
  assert.equal(service.bars('005930', 'NXT').length, 2)
  // Earlier days are stored and merged too; the range spans every stored day.
  assert.deepEqual(
    service.range('005930').map((bar) => [bar.time.slice(0, 12), bar.volume]),
    [
      ['202611240900', 8],
      ['202611250800', 3],
      ['202611250900', 9],
      ['202611260800', 4],
      ['202611260900', 16],
      ['202611261000', 2],
    ],
  )
  assert.equal(service.snapshot().minutes['005930'].days, 3)
  assert.equal(service.snapshot().minutes['005930'].since, '20261124')
  assert.equal(service.range('900110').length, 2)
  env.requests.length = 0
  env.advance(service.revisitMs)
  await service.drain()
  // NXT-ineligible stock is not asked again for ten minutes; incremental windows start two minutes back.
  // Earlier days are filled once per day, not on every cycle.
  assert.equal(env.requests.length, 3)
  assert.equal(backfills(env.requests).length, 0)
  assert.ok(
    env.requests.some((url) => url.includes('/item/005930/minute?startDateTime=20261126095800')),
  )
  await service.refreshStats()
  const stats = service.snapshot().stats['005930']
  assert.equal(stats.state, 'ready')
  assert.equal(stats.includesToday, true)
  assert.deepEqual(stats.allTimeHigh, { price: 103, date: DAY })
  assert.ok(env.queries.some((query) => (query as { kind: string }).kind === 'prepare'))
  await service.dispose()
  // Collected bars and the day's backfill record survive a restart.
  const restarted = env.start()
  assert.equal(restarted.bars('005930').length, 3)
  env.requests.length = 0
  restarted.setSymbols(['005930'])
  await restarted.drain()
  assert.equal(backfills(env.requests).length, 0)
  assert.equal(restarted.range('005930').length, 6)
})

test('3-minute trade-value peaks: clock-aligned buckets across venues, volume × average price', () => {
  const bar = (time: string, price: number, volume: number) => ({
    time: `${DAY}${time}`,
    open: price,
    high: price + 2,
    low: price - 2,
    close: price,
    volume,
  })
  // 09:00-09:02 is one bucket (KRX + NXT summed), 09:03 starts the next.
  assert.deepEqual(
    peakTradeValue([
      bar('090000', 100, 10),
      bar('090200', 100, 10),
      bar('090000', 100, 5),
      bar('090300', 1000, 2),
      bar('091500', 50, 0),
    ]),
    { value: 2500, time: `${DAY}0900` },
  )
  assert.deepEqual(peakTradeValue([bar('090300', 1000, 3)]), { value: 3000, time: `${DAY}0903` })
  assert.equal(peakTradeValue([]), undefined)
})

test('today candidates are collected once a minute for the peak only, without history or status', async (t) => {
  const env = await minuteSetup(t)
  const service = env.start()
  service.setSymbols(['005930'])
  // A candidate already on the watchlist is collected once, at the watchlist pace.
  service.setCandidates(['005930', '900110'])
  await service.drain()
  const backfills = env.requests.filter((url) => url.includes('endDateTime=20261125235959'))
  assert.equal(env.requests.length, 6)
  assert.equal(backfills.length, 2)
  assert.ok(backfills.every((url) => url.includes('/005930/')))
  const state = service.snapshot()
  assert.deepEqual(Object.keys(state.minutes), ['005930'])
  // The same integrated minute as the chart (100 + 102 + 99 + 100) / 4 × 16 = 1,604.
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(state.peaks).map(([code, peak]) => [code, [peak.time, peak.value, peak.size]]),
    ),
    { '005930': [`${DAY}0900`, 1604, 3], '900110': [`${DAY}0900`, 28000, 3] },
  )
  assert.equal(service.watching('900110'), false)
  env.requests.length = 0
  env.advance(service.revisitMs)
  await service.drain()
  assert.ok(env.requests.length > 0)
  assert.ok(env.requests.every((url) => url.includes('/005930/')))
  env.requests.length = 0
  env.advance(60_000)
  await service.drain()
  assert.ok(env.requests.some((url) => url.includes('/item/900110/')))
  // Dropped candidates lose their peak; the day's list resets on a new day.
  service.setCandidates([])
  assert.deepEqual(Object.keys(service.snapshot().peaks), ['005930'])
})

test('cached minute peaks await live verification after restart, and partial history is retried', async (t) => {
  const env = await minuteSetup(t)
  env.setHistoryReady(false)
  const service = env.start()
  const code = '005930'
  service.setSymbols([code])
  await service.drain()
  await service.refreshStats()
  assert.equal(service.snapshot().stats[code].maxVolume3y, undefined)
  assert.equal(service.snapshot().peaks[code].checkedAt, new Date(NOW).toISOString())
  env.setHistoryReady(true)
  await service.refreshStats()
  assert.deepEqual(service.snapshot().stats[code].maxVolume3y, { date: '20261124', volume: 50 })
  await service.dispose()
  env.advance(60000)
  const restarted = env.start()
  restarted.setSymbols([code])
  assert.equal(restarted.snapshot().peaks[code].checkedAt, '')
  assert.equal(restarted.snapshot().peaks[code].value, 1604)
  await restarted.drain()
  assert.equal(restarted.snapshot().peaks[code].checkedAt, new Date(NOW + 60000).toISOString())
})

function watchState(overrides: Partial<WatchState> = {}): WatchState {
  return {
    revision: 1,
    collecting: true,
    stocks: [
      {
        symbol: '005930',
        name: '삼성전자',
        addedAt: '2026-11-26T00:00:00Z',
        comment: '60일선 지지',
        tier: 'watch',
      },
    ],
    candidateDay: DAY,
    candidates: [
      {
        symbol: '000660',
        name: 'SK하이닉스',
        firstSeenAt: '2026-11-26T00:01:00Z',
        lastSeenAt: '2026-11-26T00:30:00Z',
        rank: 1,
        bestRank: 1,
        hits: 4,
      },
    ],
    marketNote: { text: '반도체 수급 확인', updatedAt: '2026-11-26T00:00:00Z' },
    ranking: {
      checkedAt: '2026-11-26T01:00:00Z',
      sourceAt: '20261126100000',
      items: [{ rank: 1, symbol: '005930', name: '삼성전자', ratio: 2.3, rankChange: 3 }],
    },
    principles: { text: '손절 -3%', updatedAt: '2026-11-25T00:00:00Z' },
    context: structuredClone(DEFAULT_CONTEXT),
    ...overrides,
  }
}
const bars: MinuteBar[] = [
  { time: `${DAY}090000`, open: 100, high: 110, low: 95, close: 105, volume: 100, complete: true },
  { time: `${DAY}093000`, open: 105, high: 106, low: 101, close: 102, volume: 300, complete: true },
  { time: `${DAY}100000`, open: 102, high: 104, low: 100, close: 103, volume: 50, complete: false },
]
function context(state: WatchState) {
  return new AiContext({
    watchlist: () => state,
    quotes: () =>
      ({
        enabled: true,
        stale: false,
        data: [
          {
            code: '005930',
            price: 103,
            ratio: 1.5,
            volume: 450,
            tradeValue: 46_000,
            marketCap: 1e14,
            volumeBasis: 'KRX_NXT',
            quoteAt: '2026-11-26T01:00:00Z',
          },
        ],
      }) as never,
    stats: () => ({
      '005930': {
        code: '005930',
        computedAt: '2026-11-26T01:00:00Z',
        state: 'ready',
        includesToday: true,
        firstDate: '19900103',
        lastDate: DAY,
        allTimeHigh: { price: 206, date: '20210111' },
        maxVolume3y: { volume: 900, date: '20250102' },
        maxGain3y: { ratio: 29.9, date: '20240105', close: 130, previousClose: 100.08 },
        today: { close: 103, volume: 450, ratio: 3 },
      },
    }),
    minutes: () => bars,
    global: () => ({
      revision: 1,
      intervalMs: 5000,
      updatedAt: '2026-11-26T01:00:00Z',
      items: [
        {
          id: '.INX',
          name: 'S&P 500',
          region: 'us',
          kind: 'index',
          price: 7182.78,
          change: -18.31,
          ratio: -0.25,
          status: 'closed',
          tradedAt: '2026-11-25T21:32:06Z',
          delayMinutes: 0,
          collectedAt: '2026-11-26T01:00:00Z',
        },
      ],
    }),
    account: () => ({
      day: DAY,
      summary: {
        assets: 10_000_000,
        deposit: 2_000_000,
        purchase: 7_800_000,
        evaluation: 8_000_000,
        profit: 200_000,
        returnRate: 2.56,
      },
      holdings: [
        {
          symbol: '005930',
          name: '삼성전자',
          quantity: 10,
          average: 70000,
          price: 71500,
          value: 715000,
          profit: 15000,
          returnRate: 2.14,
          weight: 8.9,
        },
      ],
      trades: [
        {
          orderNumber: '1',
          symbol: '005930',
          name: '삼성전자',
          side: 'buy',
          sideText: '현금매수',
          orderPrice: 71500,
          orderQuantity: 10,
          filledPrice: 71200,
          filledQuantity: 10,
          remaining: 0,
          status: '체결',
          time: '091203',
          venue: 'KRX',
          fee: 100,
          tax: 0,
        },
      ],
      openOrders: [
        {
          orderNumber: '2',
          symbol: '000660',
          name: 'SK하이닉스',
          side: 'sell',
          sideText: '현금매도',
          price: 1100000,
          quantity: 5,
          remaining: 5,
          status: '접수',
          time: '100122',
          venue: 'SOR',
        },
      ],
      updated: {
        holdings: '2026-11-26T01:00:00.000Z',
        trades: '2026-11-26T01:00:00.000Z',
        openOrders: '2026-11-26T01:00:00.000Z',
      },
      errors: {},
    }),
    now: () => NOW,
  })
}

test('minute summaries compute range, VWAP, changes and the busiest bar', () => {
  const summary = summarizeMinutes(bars)
  assert.deepEqual(
    [summary?.high, summary?.low, summary?.volume, summary?.forming, summary?.busiest.volume],
    [{ price: 110, time: `${DAY}090000` }, { price: 95, time: `${DAY}090000` }, 450, true, 300],
  )
  assert.equal(summary?.vwap, (105 * 100 + 102 * 300 + 103 * 50) / 450)
  // 30 minutes before 10:00 is the 09:30 bar.
  assert.equal(
    Math.round((summary?.change30 ?? 0) * 100) / 100,
    Math.round((103 / 102 - 1) * 10000) / 100,
  )
  assert.equal(summarizeMinutes([]), undefined)
})

test('chat attachments follow the configured sections and mention detection', () => {
  const state = watchState()
  const ai = context(state)
  const general = ai.attachment('오늘 시장 어때?')
  assert.deepEqual(general?.labels, ['매매원칙', '세계 시장'])
  assert.ok(general?.text.startsWith('<ats-context'))
  assert.doesNotMatch(general?.text ?? '', /삼성전자/)
  const watch = ai.attachment('삼성전자 지금 들어가도 돼?')
  assert.deepEqual(watch?.labels, [
    '매매원칙',
    '시장 메모',
    '세계 시장',
    '관심종목 1종목',
    '보유종목',
    '오늘 매매',
    '조회순위',
    '후보군',
  ])
  for (const expected of [
    '손절 -3%',
    '60일선 지지',
    '역사적 최고가 206원',
    '3년 최고 거래량 900주',
    '3년 최고 상승률 +29.90%',
    '오늘 50.0% 수준',
    '근사 VWAP',
    'SK하이닉스(000660): 현재 1위',
    'S&P 500 7,182.78 (-0.25%, 마감',
    '추정자산 10,000,000원',
    '삼성전자(005930) 10주 · 평균 70,000 · 현재 71,500',
    '손익 15,000원(+2.14%) · 비중 8.9%',
    '합계 삼성전자(005930): 매수 10주 712,000원 · 매도 0주',
    '체결 09:12:03 현금매수 삼성전자(005930) 10주 @71,200',
    '미체결 10:01:22 현금매도 SK하이닉스(000660) 잔량 5주 @1,100,000',
    '1. 삼성전자(005930) +2.30% · 순위 변동 +3',
  ])
    assert.ok(watch?.text.includes(expected), expected)
  // Turning everything off leaves nothing to attach.
  state.context = {
    include: { ...DEFAULT_CONTEXT.include, minutes: 'recent30' },
    attach: { watchlistOnMention: false, principles: false, globalMarket: false },
  }
  assert.equal(ai.attachment('관심종목 정리해줘'), undefined)
  // The CLI context still honors include settings, including recent minute rows.
  const full = ai.build('watchlist')
  assert.ok(full.text.includes('09:30 105 106 101 102 300'))
  assert.ok(full.text.includes('10:00 102 104 100 103 50 (형성 중)'))
  state.context.include = { ...state.context.include, comments: false, principles: false }
  const reduced = ai.build('watchlist')
  assert.doesNotMatch(reduced.text, /60일선|손절/)
  assert.equal(ai.preview('watchlist').labels.length, 0)
})

test('1-minute bars group into clock-aligned 3·5·15-minute bars within each day', () => {
  const minute = (time: string, close: number, volume: number, complete = true): MinuteBar => ({
    time: `${DAY}${time}00`,
    open: close - 1,
    high: close + 2,
    low: close - 3,
    close,
    volume,
    complete,
  })
  const day = [
    { ...minute('1529', 90, 1), time: '20261125152900' },
    minute('0900', 100, 10),
    minute('0907', 104, 20),
    minute('0914', 101, 30),
    minute('0915', 103, 40),
    minute('0921', 105, 50, false),
  ]
  const quarter = aggregateMinuteBars(day, 15, Date.parse('2026-11-26T09:21:30+09:00'))
  assert.deepEqual(
    quarter.map((bar) => [
      bar.time,
      bar.open,
      bar.high,
      bar.low,
      bar.close,
      bar.volume,
      bar.complete,
    ]),
    [
      ['20261125151500', 89, 92, 87, 90, 1, true],
      [`${DAY}090000`, 99, 106, 97, 101, 60, true],
      [`${DAY}091500`, 102, 107, 100, 105, 90, false],
    ],
  )
  // Input rows are never mutated.
  assert.equal(day[1].time, `${DAY}090000`)
  assert.equal(day[1].volume, 10)
  assert.deepEqual(
    aggregateMinuteBars(day, 5).map((bar) => bar.time.slice(8, 12)),
    ['1525', '0900', '0905', '0910', '0915', '0920'],
  )
  assert.equal(aggregateMinuteBars(day, 1), day)
  // The last bucket closes when its final minute is stored, or once the clock passes its end.
  const closed = [minute('0900', 100, 1), minute('0902', 101, 1)]
  assert.equal(aggregateMinuteBars(closed, 3).at(-1)?.complete, true)
  const open = [minute('0900', 100, 1), minute('0901', 101, 1)]
  assert.equal(
    aggregateMinuteBars(open, 3, Date.parse('2026-11-26T09:02:10+09:00')).at(-1)?.complete,
    false,
  )
  assert.equal(
    aggregateMinuteBars(open, 3, Date.parse('2026-11-26T09:03:00+09:00')).at(-1)?.complete,
    true,
  )
})

test('the context lists today bars at the configured size while the summary stays 1-minute', () => {
  const state = watchState()
  state.context = {
    ...structuredClone(DEFAULT_CONTEXT),
    include: { ...DEFAULT_CONTEXT.include, minutes: 'all', minuteSize: 15 },
  }
  const minuteBars: MinuteBar[] = Array.from({ length: 30 }, (_, i) => ({
    time: `${DAY}09${String(i).padStart(2, '0')}00`,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100 + i,
    volume: 10,
    complete: true,
  }))
  const ai = new AiContext({
    watchlist: () => state,
    quotes: () => undefined,
    stats: () => ({}),
    minutes: () => minuteBars,
    global: () => undefined,
    now: () => Date.parse(`2026-11-26T09:40:00+09:00`),
  })
  const result = ai.build('watchlist')
  assert.ok(result.text.includes('1분봉 KRX+NXT 합성 30개 기준'))
  assert.ok(result.text.includes('15분봉 당일 전체 2개(시각=봉 시작)'))
  assert.ok(result.text.includes('09:00 100 115 99 114 150\n'))
  assert.ok(result.text.includes('09:15 115 130 114 129 150'))
  assert.doesNotMatch(result.text, /09:01 /)
  const row = (result.data.stocks as { minutes: { size: number; bars: MinuteBar[] } }[])[0]
  assert.equal(row.minutes.size, 15)
  assert.equal(row.minutes.bars.length, 2)
  // 30 one-minute rows shrink to 2 rows at 15 minutes.
  state.context.include.minuteSize = 1
  assert.ok(ai.build('watchlist').chars > result.chars + 28 * 20)
})

test('the context carries 3-minute peaks and the order rules the app enforces', () => {
  const state = watchState()
  state.context = {
    ...structuredClone(DEFAULT_CONTEXT),
    include: { ...DEFAULT_CONTEXT.include, minutes: 'summary', candidates: true, principles: true },
  }
  state.principles = { text: '손절 -3%', updatedAt: '2026-11-26T00:00:00Z' }
  const peak = (value: number, time: string) => ({ value, time, size: 3, checkedAt: '' })
  const rules = {
    pyramiding: { enabled: true, maxBuyPercent: 20 },
    confirmOrders: true,
    symbols: { buy: 'watchlist' as const, sell: 'any' as const },
    buyWindow: { enabled: true, start: '09:10', end: '11:30' },
    forceSell: { enabled: true },
  }
  const ai = new AiContext({
    watchlist: () => state,
    quotes: () => undefined,
    stats: () => ({}),
    minutes: () => [],
    peaks: () => ({
      '005930': peak(1_234_000_000, `${DAY}0903`),
      '000660': peak(56_000_000_000, `${DAY}1057`),
    }),
    global: () => undefined,
    tradingRules: () => rules,
    now: () => Date.parse('2026-11-26T11:00:00+09:00'),
  })
  const text = ai.build('watchlist').text
  assert.match(
    text,
    /당일 3분봉 최고 거래대금\(추정, 1분봉 거래량×평균가 합\): 12억원\(09:03~09:06\)/,
  )
  assert.match(text, /SK하이닉스\(000660\).*3분 최고 거래대금\(추정\) 560억원\(10:57~11:00\)/)
  assert.match(
    text,
    /### 앱이 강제하는 주문 조건[^\n]*\n- 매수 가능 종목: 관심종목만\n- 매수 가능 시간: 09:10~11:30 \(그 외 시간 매수 금지\)\n- 피라미딩: 1회 매수 금액 ≤ 추정자산의 20%\n- 강제 매도: [^\n]*앱 밖[^\n]*한도 초과분[^\n]*바로 매도/,
  )
  // Rules alone still produce the principles section.
  state.principles = { text: '' }
  assert.match(
    ai.build('watchlist').text,
    /## 매매원칙 \(최우선 판단 기준\)\n### 앱이 강제하는 주문 조건/,
  )
})

test('context settings and mentions are validated', () => {
  assert.deepEqual(parseContextSettings(structuredClone(DEFAULT_CONTEXT)), DEFAULT_CONTEXT)
  assert.throws(() => parseContextSettings({ ...DEFAULT_CONTEXT, extra: true }))
  assert.throws(() =>
    parseContextSettings({
      ...DEFAULT_CONTEXT,
      include: { ...DEFAULT_CONTEXT.include, minutes: 'x' },
    }),
  )
  assert.throws(() =>
    parseContextSettings({
      ...DEFAULT_CONTEXT,
      attach: { ...DEFAULT_CONTEXT.attach, principles: 1 },
    }),
  )
  assert.throws(() =>
    parseContextSettings({
      ...DEFAULT_CONTEXT,
      include: { ...DEFAULT_CONTEXT.include, minuteSize: 10 },
    }),
  )
  const stocks = [{ symbol: '005930', name: '삼성전자' }]
  assert.equal(mentionsWatchlist('내 관심 종목 정리', []), true)
  assert.equal(mentionsWatchlist('후보군 중 뭐가 좋아?', []), true)
  assert.equal(mentionsWatchlist('005930 어때', stocks), true)
  assert.equal(mentionsWatchlist('1005930 어때', stocks), false)
  assert.equal(mentionsWatchlist('나스닥 어때', stocks), false)
})

test('context settings persist with the watchlist and old files receive defaults', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-context-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const market = {
    snapshot: () => ({ connection: { configured: false } }),
    watchRanking: async () => [],
  }
  const service = new WatchlistService(
    join(directory, 'watchlist.json'),
    market,
    () => {},
    () => NOW,
  )
  await service.initialize(false)
  assert.deepEqual(service.snapshot().context, DEFAULT_CONTEXT)
  const settings = structuredClone(DEFAULT_CONTEXT)
  settings.include.minutes = 'all'
  settings.attach.globalMarket = false
  await service.command({ type: 'context', settings })
  await service.dispose()
  const restarted = new WatchlistService(
    join(directory, 'watchlist.json'),
    market,
    () => {},
    () => NOW,
  )
  await restarted.initialize(false)
  assert.equal(restarted.snapshot().context.include.minutes, 'all')
  assert.equal(restarted.snapshot().context.attach.globalMarket, false)
  await restarted.dispose()
})

test('CLI reads watchlist context, stored minutes and world markets through the bridge', async () => {
  assert.throws(() => parseArgs(['watchlist', 'context', '--mode', 'all']))
  assert.throws(() => parseArgs(['watchlist', 'minutes', '5930']))
  assert.throws(() => parseArgs(['market', 'global', '--limit', '3']))
  const ai = context(watchState())
  let rangeFrom: string | undefined
  const bridge = new BrokerBridge({} as BrokerService, undefined, undefined, {
    context: ai,
    global: { snapshot: () => ({ revision: 1, intervalMs: 5000, items: [] }) },
    minutes: {
      bars: () => bars,
      range: (_code, _series, from) => {
        rangeFrom = from
        return [{ ...bars[0], time: '20261124090000' }, ...bars]
      },
      snapshot: () => ({ revision: 1, minutes: {}, stats: {}, peaks: {} }),
    },
  })
  await bridge.start()
  try {
    const watch = await run(['watchlist', 'context', '--json'], bridge.environment())
    assert.equal(watch.exitCode, 0)
    assert.equal(watch.result.mode, 'watchlist')
    assert.ok(watch.result.text.includes('삼성전자 (005930)'))
    assert.equal(watch.result.data.stocks[0].comment, '60일선 지지')
    const minutes = await run(
      ['watchlist', 'minutes', '005930', '--limit', '2', '--json'],
      bridge.environment(),
    )
    assert.equal(minutes.result.data.length, 2)
    assert.equal(minutes.result.truncated, true)
    assert.equal(minutes.result.synthetic, true)
    const week = await run(
      ['watchlist', 'minutes', '005930', '--days', '7', '--json'],
      bridge.environment(),
    )
    assert.equal(week.result.data.length, 4)
    assert.match(rangeFrom ?? '', /^\d{8}$/)
    // 15-minute bars: 09:00, 09:30 and 10:00 stay separate buckets (each starts its own).
    const quarter = await run(
      ['watchlist', 'minutes', '005930', '--interval', '15', '--json'],
      bridge.environment(),
    )
    assert.equal(quarter.result.interval, 15)
    assert.deepEqual(
      quarter.result.data.map((bar: MinuteBar) => bar.time),
      [`${DAY}090000`, `${DAY}093000`, `${DAY}100000`],
    )
    assert.throws(() => parseArgs(['watchlist', 'minutes', '005930', '--interval', '2']))
    const global = await run(['market', 'global', '--json'], bridge.environment())
    assert.equal(global.result.intervalMs, 5000)
    const invalid = await fetch(`${bridge.url}/watchlist/minutes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ code: '005930', limit: 5000 }),
    })
    assert.equal(((await invalid.json()) as { ok: boolean }).ok, false)
    const badInterval = await fetch(`${bridge.url}/watchlist/minutes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ code: '005930', interval: 10 }),
    })
    assert.equal(((await badInterval.json()) as { ok: boolean }).ok, false)
  } finally {
    await bridge.close()
  }
})

test('attached context is sent ahead of the question over ACP and labeled on the user message', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-chat-context-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const fixture = fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url))
  const ai = context(watchState())
  const service = new ChatService(
    new ChatStore(directory),
    (callbacks) =>
      new CodexAgent(directory, workspace, callbacks, {
        executable: process.execPath,
        args: [fixture],
      }),
    () => {},
    (text) => ai.attachment(text),
  )
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await service.initialize()
  await service.command({ type: 'login' })
  const roomId = service.snapshot().rooms[0].id
  await service.command({ type: 'send', roomId, text: '관심종목 점검해줘' })
  const [question, answer] = service.snapshot().rooms[0].messages
  assert.equal(question.text, '관심종목 점검해줘')
  assert.deepEqual(question.context, [
    '매매원칙',
    '시장 메모',
    '세계 시장',
    '관심종목 1종목',
    '보유종목',
    '오늘 매매',
    '조회순위',
    '후보군',
  ])
  assert.match(answer.text, /^blocks=2;context=\d+;user=관심종목 점검해줘$/)
})
