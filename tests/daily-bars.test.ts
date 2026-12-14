import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DailyStore } from '../src/main/daily-store.ts'
import { DailySync } from '../src/main/daily-sync.ts'
import { NaverDaily, parseNaverDaily, parseVenueDaily } from '../src/main/naver-daily.ts'
import { parseNaverQuote } from '../src/main/naver-quotes.ts'
import {
  addTick,
  aggregateCandles,
  chartBars,
  chartDate,
  clampViewport,
  dailyWindow,
  EMPTY_TAPE,
  mergeLiveCandles,
  mergeLiveMinutes,
  minuteRows,
  movingAverages,
  parseChartPreference,
  zoomViewport,
} from '../src/renderer/src/lib/daily-chart.ts'
import { kstDate, parseDailyQuery, shiftDate } from '../src/shared/daily-bars.ts'

const NOW = Date.parse('2026-11-12T14:00:00+09:00')
const header = "[['날짜', '시가', '고가', '저가', '종가', '거래량', '외국인소진율'],"
const body = (dates: string[], price = 100) =>
  `${header}${dates.map((date) => JSON.stringify([date, price, price + 10, price - 10, price, 1000, 12.5])).join(',')}]`
const bars = (dates: string[], price = 100) =>
  parseNaverDaily(body(dates, price), '005930', '19900101', '20261130', new Date(NOW).toISOString())
const venueBody = (dates: string[], price = 100, venue = 'KRX') =>
  JSON.stringify({
    stockExchangeType: venue,
    priceInfos: dates.map((localDate) => ({
      localDate,
      openPrice: price,
      highPrice: price + 10,
      lowPrice: price - 10,
      closePrice: price,
      accumulatedTradingVolume: 1000,
    })),
  })
const status = { enabled: true, syncing: false, total: 1, ready: 1, failed: 0, rows: 2 }
const require = createRequire(import.meta.url)
const { parseArgs } = require('../resources/cli/ats.cjs')

test('selection moves ahead of unstarted background symbols, deduplicates and leaves settled minute ticks SQL-free', async () => {
  const store = new DailyStore(':memory:')
  const calls: string[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  class Controlled extends NaverDaily {
    override async load(
      code: string,
      _from: string,
      _to: string,
      _signal: AbortSignal,
      venue: 'KRX' | 'NXT' = 'KRX',
    ) {
      calls.push(`${code}:${venue}`)
      if (venue === 'KRX' && calls.length <= 32) await gate
      return bars(['20261111']).map((row) => ({ ...row, code, series: venue }))
    }
  }
  const sync = new DailySync(store, new Controlled(), () => NOW)
  const codes = Array.from({ length: 40 }, (_, i) => String(700000 + i))
  sync.configure(codes, true)
  assert.equal(calls.length, 32)
  sync.prioritize(codes[39])
  sync.prioritize(codes[39])
  sync.prioritize('999999')
  release()
  await sync.run()
  assert.equal(calls.filter((value) => value.endsWith(':KRX'))[32], `${codes[39]}:KRX`)
  assert.equal(calls.length, 80)
  assert.equal(sync.snapshot().ready, 40)
  const prepare = store.db.prepare.bind(store.db)
  let queries = 0
  store.db.prepare = (...args) => {
    queries++
    return prepare(...args)
  }
  for (let i = 0; i < 100; i++) await sync.run()
  assert.equal(queries, 0)
  assert.equal(calls.length, 80)
  await sync.close()
  store.close()
})

test('universe gate rejects implicit partial analysis, reports missing/empty scope, and exposes explicit ready-only snapshots', () => {
  const store = new DailyStore(':memory:')
  for (const venue of ['KRX', 'NXT'] as const) {
    store.saveHistory('005930', bars(['20261110', '20261111']), '20261111', true, NOW, venue)
    store.saveHistory('000660', [], '20261111', true, NOW, venue)
  }
  store.rebuildIntegrated('005930', '20261111', NOW)
  store.rebuildIntegrated('000660', '20261111', NOW)
  const codes = ['005930', '000660', '035420']
  const blocked = store.readUniverse({ kind: 'universe' }, codes, status, NOW)
  assert.equal(blocked.universe?.analysisReady, false)
  assert.deepEqual(blocked.universe?.pendingCodes, ['035420'])
  assert.deepEqual(blocked.universe?.emptyCodes, ['000660'])
  assert.equal(blocked.data.length, 0)
  const partial = store.readUniverse({ kind: 'universe', allowPartial: true }, codes, status, NOW)
  assert.equal(partial.universe?.complete, false)
  assert.equal(partial.universe?.analysisReady, true)
  assert.equal(partial.data.length, 1)
  assert.equal(partial.data[0].volume, 2000)
  assert.equal(partial.data[0].date, '20261111')
  const complete = store.readUniverse({ kind: 'universe' }, codes.slice(0, 2), status, NOW)
  assert.equal(complete.universe?.complete, true)
  assert.equal(complete.universe?.ready, 1)
  assert.equal(store.readUniverse({ kind: 'universe' }, [], status, NOW).universe?.complete, false)
  assert.equal(
    store.readUniverse({ kind: 'universe' }, codes, status, NOW + 86400000).universe?.ready,
    0,
  )
  assert.equal(store.readiness('005930', 'KRX_NXT', status, NOW)?.state, 'ready')
  assert.equal(store.readiness('000660', 'KRX_NXT', status, NOW)?.state, 'empty')
  for (const query of [
    { kind: 'universe', code: '005930' },
    { kind: 'prepare' },
    { kind: 'history', code: '005930', allowPartial: true },
    { kind: 'universe', allowPartial: 'yes' },
  ])
    assert.throws(() => parseDailyQuery(query))
  store.close()
})

test('CLI full-universe wait stops on readiness, times out with scope, and never hides a partial result', async (t) => {
  let calls = 0,
    finish = true,
    enabled = true
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const query = JSON.parse(Buffer.concat(chunks).toString())
    calls++
    const complete = finish && calls > 1
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(
      JSON.stringify({
        ok: true,
        status: { enabled },
        universe: {
          complete,
          analysisReady: complete || query.allowPartial,
          total: 2,
          ready: 1,
          pending: 1,
        },
        data: complete || query.allowPartial ? [{ code: '005930' }] : [],
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address() as { port: number }
  const environment = {
    ATS_BROKER_URL: `http://127.0.0.1:${address.port}`,
    ATS_BROKER_TOKEN: 'a'.repeat(64),
  }
  const { run } = require('../resources/cli/ats.cjs')
  const ready = await run(
    ['market', 'daily-universe', '--wait-seconds', '3', '--json'],
    environment,
  )
  assert.equal(ready.exitCode, 0)
  assert.equal(calls, 2)
  finish = false
  calls = 0
  const blocked = await run(['market', 'daily-universe', '--wait-seconds', '1'], environment)
  assert.equal(blocked.exitCode, 2)
  assert.equal(blocked.result.error.code, 'DATA_NOT_READY')
  assert.equal(blocked.result.universe.ready, 1)
  const partial = await run(['market', 'daily-universe', '--allow-partial'], environment)
  assert.equal(partial.exitCode, 0)
  assert.equal(partial.result.universe.complete, false)
  enabled = false
  calls = 0
  assert.equal(
    (await run(['market', 'daily-universe', '--wait-seconds', '30'], environment)).exitCode,
    2,
  )
  assert.equal(calls, 1)
  for (const args of [
    ['market', 'daily-universe', '--wait-seconds', '9999'],
    ['market', 'daily-universe', '--wait-seconds', '1', '--allow-partial'],
    ['market', 'daily-prepare'],
  ])
    assert.throws(() => parseArgs(args))
})

test('chart windows use calendar months and preserve OHLCV while excluding invalid candles', () => {
  const valid = bars(['20261109', '20261110', '20261111'])
  assert.equal(chartBars([...valid, { ...valid[0], date: '20261108', high: 1 }]).length, 3)
  assert.equal(chartBars([{ ...valid[0], volume: 0 }]).length, 1)
  const history = bars(['20261009', '20261010', '20261011', '20261109', '20261110', '20261111'])
  assert.deepEqual(
    dailyWindow(history, 1, 0).map((row) => row.date),
    ['20261011', '20261109', '20261110', '20261111'],
  )
  assert.equal(dailyWindow(history, 1, 1).at(-1)?.date, '20261110')
  assert.deepEqual(dailyWindow([], 3, 0), [])
})

test('weekly, monthly and yearly candles retain OHLC and summed volume across calendar boundaries', () => {
  const history = bars([
    '20241227',
    '20241230',
    '20241231',
    '20250102',
    '20250103',
    '20250106',
  ]).map((row, i) => ({
    ...row,
    open: 100 + i,
    high: 120 + i,
    low: 90 - i,
    close: 110 + i,
    volume: (i + 1) * 10,
  }))
  const before = structuredClone(history)
  const weekly = aggregateCandles(history, 'week')
  assert.deepEqual(
    weekly.map((row) => [row.date, row.endDate]),
    [
      ['20241227', '20241227'],
      ['20241230', '20250103'],
      ['20250106', '20250106'],
    ],
  )
  assert.deepEqual(
    [weekly[1].open, weekly[1].high, weekly[1].low, weekly[1].close, weekly[1].volume],
    [101, 124, 86, 114, 140],
  )
  for (const interval of ['month', 'year'] as const) {
    const result = aggregateCandles(history, interval)
    assert.equal(result.length, 2)
    assert.deepEqual(
      result.map((row) => row.volume),
      [60, 150],
    )
    assert.equal(result[0].close, 112)
    assert.equal(result[1].open, 103)
  }
  assert.equal(aggregateCandles(history, 'day').length, 6)
  assert.equal(
    aggregateCandles([{ ...history[1], volume: null }, history[2]], 'week')[0].volume,
    null,
  )
  assert.deepEqual(history, before)
  assert.deepEqual(aggregateCandles([], 'year'), [])
})

test('chart zoom keeps the cursor anchor and clamps pan and zoom to available history', () => {
  const current = { count: 100, offset: 200 }
  for (const anchor of [0, 0.25, 0.5, 1]) {
    const zoom = zoomViewport(1000, current, 0.8, anchor)
    assert.equal(zoom.count, 80)
    const before = 1000 - current.offset - current.count + anchor * (current.count - 1)
    const after = 1000 - zoom.offset - zoom.count + anchor * (zoom.count - 1)
    assert.ok(Math.abs(before - after) <= 0.5)
    assert.deepEqual(zoomViewport(1000, zoom, 1.25, anchor), current)
  }
  assert.deepEqual(clampViewport(100, { count: 20, offset: 999 }), { count: 20, offset: 80 })
  assert.deepEqual(clampViewport(100, { count: 20, offset: -99 }), { count: 20, offset: 0 })
  assert.deepEqual(clampViewport(3, { count: 60, offset: 900 }), { count: 3, offset: 0 })
  assert.deepEqual(clampViewport(0, { count: 60, offset: 900 }), { count: 0, offset: 0 })
  assert.equal(zoomViewport(2000, current, 100, 0.5).count, 1200)
  assert.equal(zoomViewport(2000, current, 0.001, 0.5).count, 5)
})

test('daily date/query/CLI validation and strict non-executing history parsing', () => {
  assert.equal(kstDate(Date.parse('2026-11-11T16:00:00Z')), '20261112')
  assert.equal(shiftDate('20260301', -1), '20260228')
  assert.deepEqual(parseDailyQuery({ kind: 'history', code: '0106j0', from: '20261101' }), {
    kind: 'history',
    code: '0106J0',
    from: '20261101',
  })
  for (const value of [
    { kind: 'history' },
    { kind: 'history', code: '005930', from: '20260230' },
    { kind: 'today', from: '20261101' },
    { kind: 'today', series: 'SOR' },
    { kind: 'status', code: '005930' },
    { kind: 'history', code: '005930', limit: 20001 },
  ])
    assert.throws(() => parseDailyQuery(value))
  assert.equal(
    parseArgs(['market', 'daily', '005930', '--from', '20261101', '--json']).daily.kind,
    'history',
  )
  for (const args of [
    ['market', 'daily'],
    ['market', 'today', '--from', '20261101'],
    ['market', 'daily-status', '005930'],
    ['market', 'daily', '005930', '--from', '20260230'],
  ])
    assert.throws(() => parseArgs(args))
  const parsed = bars(['20261109', '20261110'])
  assert.equal(parsed.length, 2)
  assert.deepEqual(parseNaverDaily(`${header}]`, '005930', '19900101', '20261130', ''), [])
  assert.equal(
    parseNaverDaily(
      body(['20261109']).replace('12.5]', ']'),
      '005930',
      '19900101',
      '20261130',
      '',
    )[0].volume,
    1000,
  )
  assert.equal(
    parseNaverDaily(
      body(['20261109']).replace('100,1000', '111,1000'),
      '005930',
      '19900101',
      '20261130',
      '',
    )[0].quality,
    'provider-inconsistent',
  )
  assert.deepEqual(parseDailyQuery(parseDailyQuery({ kind: 'status' })), { kind: 'status' })
  assert.equal(parsed[0].tradeValue, null)
  assert.equal(parsed[0].series, 'naver-chart')
  assert.equal(parsed[0].adjustment, 'unverified')
  for (const input of [
    '<html>blocked</html>',
    'process.exit()',
    body(['20261109', '20261109']),
    body(['20260230']),
    body(['20261110']).replace('1000', 'null'),
  ])
    assert.throws(() => parseNaverDaily(input, '005930', '19900101', '20261130', ''))
})

test('polling OHLC stores KRX and integrated independently, with latest venue close including premarket', () => {
  const input = {
    itemCode: '005930',
    stockName: '삼성전자',
    openPriceRaw: '100',
    highPriceRaw: '110',
    lowPriceRaw: '90',
    closePriceRaw: '105',
    accumulatedTradingVolumeRaw: '1000',
    accumulatedTradingValueRaw: '100000',
    localTradedAt: '2026-11-12T14:00:00+09:00',
    integratedPriceInfo: {
      openPrice: '98',
      highPrice: '115',
      lowPrice: '88',
      accumulatedTradingVolumeRaw: '1200',
      accumulatedTradingValueRaw: '122000',
    },
    overMarketPriceInfo: { overPrice: '107', localTradedAt: '2026-11-12T14:00:01+09:00' },
  }
  const result = parseNaverQuote(input, 'KOSPI', new Date(NOW).toISOString()).dailyBars ?? []
  assert.equal(result[0].series, 'KRX')
  assert.equal(result[0].tradeValue, 100000)
  assert.equal(result[1].series, 'KRX_NXT')
  assert.equal(result[1].close, 107)
  assert.equal(result[1].open, 98)
  assert.equal(result[1].tradeValue, 122000)
  const premarket =
    parseNaverQuote(
      {
        ...input,
        localTradedAt: '2026-11-11T15:30:00+09:00',
        overMarketPriceInfo: { overPrice: '107', localTradedAt: '2026-11-12T08:00:01+09:00' },
      },
      'KOSPI',
      new Date(NOW).toISOString(),
    ).dailyBars ?? []
  assert.equal(premarket[1].date, '20261112')
  assert.equal(premarket[1].close, 107)
})

test('venue history verifies its exchange, accepts fractional prices, and rejects malformed/duplicate data', () => {
  const parsed = parseVenueDaily(
    venueBody(['20261111'], 100.25, 'NXT'),
    '005930',
    'NXT',
    '20250101',
    '20261111',
    '',
  )
  assert.equal(parsed[0].open, 100.25)
  assert.equal(parsed[0].series, 'NXT')
  assert.equal(parsed[0].tradeValue, null)
  assert.deepEqual(
    parseVenueDaily(venueBody([], 100, 'NXT'), '005930', 'NXT', '20250101', '20261111', ''),
    [],
  )
  for (const text of [
    venueBody(['20261111']),
    venueBody(['20261111', '20261111'], 100, 'NXT'),
    '{"priceInfos":[]}',
    venueBody(['20261111'], 100, 'NXT').replace('"openPrice":100', '"openPrice":null'),
  ])
    assert.throws(() => parseVenueDaily(text, '005930', 'NXT', '20250101', '20261111', ''))
  assert.equal(parseArgs(['market', 'daily', '005930', '--series', 'NXT']).daily.series, 'NXT')
  assert.equal(parseDailyQuery({ kind: 'history', code: '005930', series: 'NXT' }).series, 'NXT')
})

test('integrated history preserves originals, distinguishes synthetic prices, and never combines incomplete checkpoints', () => {
  const store = new DailyStore(':memory:')
  const krx = bars(['20261109', '20261110', '20261111'])
  const nxt = bars(['20261110', '20261111'], 105).map((row) => ({
    ...row,
    series: 'NXT' as const,
    volume: 300,
  }))
  nxt[1] = { ...nxt[1], volume: 0, open: 0, high: 0, low: 0, close: 0 }
  // Unknown-exchange legacy data cannot count as verified venue history.
  store.db
    .prepare('INSERT INTO daily_history VALUES (?,?,?,?,?,?,?,?)')
    .run('005930', '20261108', 1, 1, 1, 1, 1, 0)
  assert.equal(store.count('005930'), 0)
  store.saveHistory('005930', krx, '20261111', true, NOW)
  store.rebuildIntegrated('005930', '20261111', NOW)
  assert.equal(store.read({ kind: 'history', code: '005930' }, status, NOW).data.length, 0)
  store.saveHistory('005930', nxt, '20261111', true, NOW, 'NXT')
  store.rebuildIntegrated('005930', '20261111', NOW)
  const combined = store.read({ kind: 'history', code: '005930' }, status, NOW).data
  assert.equal(combined.length, 3)
  assert.deepEqual(combined[0].components, ['KRX'])
  assert.deepEqual(combined[1].components, ['KRX', 'NXT'])
  assert.equal(combined[1].open, 105)
  assert.equal(combined[1].high, 115)
  assert.equal(combined[1].low, 90)
  assert.equal(combined[1].volume, 1300)
  assert.equal(combined[1].synthetic, true)
  assert.equal(combined[1].closeMethod, 'nxt-preferred')
  assert.equal(combined[1].tradeValue, null)
  assert.equal(combined[2].open, 100)
  assert.equal(combined[2].low, 90)
  const original = store.read({ kind: 'history', code: '005930', series: 'NXT' }, status, NOW).data
  assert.equal(original[1].low, 0)
  assert.equal(original[0].synthetic, false)
  store.saveHistory('005930', bars(['20261110'], 110), '20261111', false, NOW)
  assert.equal(store.read({ kind: 'history', code: '005930' }, status, NOW).data.length, 0)
  store.rebuildIntegrated('005930', '20261111', NOW)
  assert.equal(store.read({ kind: 'history', code: '005930' }, status, NOW).data[1].high, 120)
  store.close()
})

test('venue checkpoints resume independently after failure; empty NXT history stays empty and is checked incrementally', async () => {
  const store = new DailyStore(':memory:')
  let now = NOW
  let failNxt = true
  const requests: URL[] = []
  const client = new NaverDaily(
    async (input) => {
      const url = new URL(String(input))
      requests.push(url)
      const venue = url.pathname.includes('/NXT/') ? 'NXT' : 'KRX'
      if (venue === 'NXT' && failNxt) return new Response('{}')
      return new Response(venueBody(venue === 'NXT' ? [] : ['20261111'], 100, venue))
    },
    () => now,
  )
  let sync = new DailySync(store, client, () => now)
  sync.configure(['005930'], true)
  await sync.run()
  assert.equal(sync.snapshot().ready, 0)
  assert.equal(sync.snapshot().failed, 1)
  assert.equal(store.count('005930'), 1)
  await sync.close()
  failNxt = false
  now += 70000
  sync = new DailySync(store, client, () => now)
  sync.configure(['005930'], true)
  await sync.run()
  assert.equal(requests.length, 3)
  assert.equal(sync.snapshot().ready, 1)
  assert.equal(sync.snapshot().series?.NXT.rows, 0)
  assert.equal(
    store.read({ kind: 'history', code: '005930', series: 'NXT' }, status, now).data.length,
    0,
  )
  assert.equal(store.read({ kind: 'history', code: '005930' }, status, now).data[0].volume, 1000)
  now += 86400000
  await sync.run()
  assert.equal(requests.at(-1)?.searchParams.get('startDateTime'), '20261105000000')
  assert.equal(requests.length, 5)
  await sync.close()
  store.close()
})

test('current day rollover preserves incomplete observed data without polluting history; restart and latest-wins', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats daily store '))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'daily.sqlite')
  let store = new DailyStore(path)
  const row = {
    ...bars(['20261112'])[0],
    series: 'KRX_NXT' as const,
    tradeValue: 1234567,
    quoteAt: '2026-11-12T14:00:00+09:00',
    provisional: true,
  }
  store.saveCurrent([row], NOW)
  store.saveCurrent([{ ...row, close: 9, quoteAt: '2026-11-12T13:00:00+09:00' }], NOW)
  assert.equal(store.read({ kind: 'today' }, status, NOW).data[0].close, 100)
  store.close()
  store = new DailyStore(path)
  assert.equal(
    store.read({ kind: 'observed', code: '005930' }, status, NOW + 86400_000).data[0].tradeValue,
    1234567,
  )
  store.saveCurrent([row], NOW + 86400_000)
  assert.equal(store.read({ kind: 'today' }, status, NOW + 86400_000).data.length, 0)
  assert.equal(
    store.read({ kind: 'observed', code: '005930' }, status, NOW + 86400_000).data[0].provisional,
    true,
  )
  assert.equal(
    store.read({ kind: 'history', code: '005930' }, status, NOW + 86400_000).data.length,
    0,
  )
  store.close()
})

test('bootstrap checkpoints resume, missing rows repair, three-day catch-up is bounded, and split restatements rebase', async () => {
  const store = new DailyStore(':memory:')
  let now = NOW
  const requests: URL[] = []
  let multiplier = 1
  const dates = ['20261105', '20261106', '20261109', '20261110', '20261111', '20261112', '20261113']
  const client = new NaverDaily(
    async (input) => {
      const url = new URL(String(input))
      requests.push(url)
      return new Response(
        venueBody(
          dates.filter(
            (date) =>
              date >= String(url.searchParams.get('startDateTime')).slice(0, 8) &&
              date <= String(url.searchParams.get('endDateTime')).slice(0, 8),
          ),
          100 * multiplier,
          url.pathname.includes('/NXT/') ? 'NXT' : 'KRX',
        ),
      )
    },
    () => now,
  )
  let sync = new DailySync(store, client, () => now)
  sync.configure(['005930'], true)
  await sync.run()
  assert.equal(requests[0].searchParams.get('startDateTime'), '19900101000000')
  assert.equal(store.count('005930'), 5)
  await sync.run()
  assert.equal(requests.length, 2)
  await sync.close()
  sync = new DailySync(store, client, () => now)
  sync.configure(['005930'], true)
  await sync.run()
  assert.equal(requests.length, 2)
  await sync.close()
  // A physically missing internal row is detected via the persisted provider row count on startup.
  store.db.prepare("DELETE FROM daily_history_v2 WHERE series='KRX' AND date=?").run('20261106')
  sync = new DailySync(store, client, () => now)
  sync.configure(['005930'], true)
  await sync.run()
  assert.equal(requests.length, 3)
  assert.equal(store.count('005930'), 5)
  now += 3 * 86400_000
  await sync.run()
  assert.equal(requests.at(-1)?.searchParams.get('startDateTime'), '20261105000000')
  assert.equal(requests.at(-1)?.searchParams.get('endDateTime'), '20261114235959')
  assert.equal(store.count('005930'), 7)
  now += 86400_000
  multiplier = 2
  await sync.run()
  assert.equal(requests.at(-1)?.searchParams.get('startDateTime'), '20250304000000')
  assert.equal(store.read({ kind: 'history', code: '005930' }, status, now).data[0].open, 200)
  assert.equal(
    store.read({ kind: 'history', code: '005930', limit: 2 }, status, now).truncated,
    true,
  )
  await sync.close()
  store.close()
})

test('legacy parser cooldown migrates once while real provider and current collector cooldowns survive', async () => {
  for (const reason of [
    '네이버 일봉 응답 형식이 바뀌었습니다.',
    '네이버 일봉 응답 오류 (429).',
    '네이버 일봉 응답 오류 (403).',
    '일봉 연결 또는 응답 오류입니다.',
  ]) {
    const store = new DailyStore(':memory:')
    store.setMeta('blockedUntil', String(NOW + 3600000))
    store.setMeta('blockedReason', reason)
    store.setMeta('requestSpacing', '2000')
    const naver = new NaverDaily()
    const sync = new DailySync(store, naver, () => NOW)
    const retired = reason === '네이버 일봉 응답 형식이 바뀌었습니다.'
    assert.equal(naver.spacing, retired ? 25 : 2000)
    assert.equal(naver.blockedUntil, retired ? 0 : NOW + 3600000)
    assert.equal(store.meta('throttleSource'), 'naver-venue-day-v1')
    await sync.close()
    // Once migrated, the same text cannot repeatedly reset a live collector.
    store.setMeta('blockedReason', '네이버 일봉 응답 형식이 바뀌었습니다.')
    store.setMeta('blockedUntil', String(NOW + 60000))
    const next = new NaverDaily()
    const restarted = new DailySync(store, next, () => NOW)
    assert.equal(next.blockedUntil, NOW + 60000)
    await restarted.close()
    store.close()
  }
})

test('healthy collection recovers and persists request speed after cooldown expiry', async () => {
  const store = new DailyStore(':memory:')
  store.setMeta('throttleSource', 'naver-venue-day-v1')
  store.setMeta('blockedUntil', String(NOW - 1))
  store.setMeta('blockedReason', '네이버 일봉 응답 오류 (429).')
  store.setMeta('requestSpacing', '400')
  let calls = 0
  const fetcher: typeof fetch = async (input) => {
    calls++
    return new Response(
      venueBody(['20261111'], 100, String(input).includes('/NXT/') ? 'NXT' : 'KRX'),
    )
  }
  const naver = new NaverDaily(fetcher, () => NOW)
  const sync = new DailySync(store, naver, () => NOW)
  sync.configure(['700000', '700001', '700002', '700003'], true)
  await sync.run()
  assert.equal(calls, 8)
  assert.equal(naver.spacing, 200)
  assert.equal(store.meta('requestSpacing'), '200')
  assert.equal(store.meta('blockedUntil'), '0')
  assert.equal(store.meta('blockedReason'), '')
  await sync.close()
  const recovered = new NaverDaily()
  const restarted = new DailySync(store, recovered, () => NOW)
  assert.equal(recovered.spacing, 200)
  await restarted.close()
  store.close()
})

test('single-venue integrated history uses a bulk copy with exact data and coherent checkpoints', () => {
  const store = new DailyStore(':memory:')
  for (const source of ['KRX', 'NXT'] as const) {
    const rows = bars(['20261109', '20261110', '20261111'])
    rows[1].quality = 'provider-inconsistent'
    store.saveHistory('005930', source === 'KRX' ? rows : [], '20261111', true, NOW, 'KRX')
    store.saveHistory('005930', source === 'NXT' ? rows : [], '20261111', true, NOW, 'NXT')
    store.rebuildIntegrated('005930', '20261111', NOW)
    const result = store.read({ kind: 'history', code: '005930' }, status, NOW).data
    assert.deepEqual(
      result.map((row) => [
        row.date,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.quality,
      ]),
      rows.map((row) => [
        row.date,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.quality,
      ]),
    )
    assert(
      result.every(
        (row) => row.synthetic && row.components?.length === 1 && row.components[0] === source,
      ),
    )
    assert.equal(store.sync('005930', 'KRX_NXT')?.rowCount, 3)
  }
  store.saveHistory('005930', [], '20261111', true, NOW, 'NXT')
  store.rebuildIntegrated('005930', '20261111', NOW)
  assert.equal(store.count('005930', 'KRX_NXT'), 0)
  assert.equal(store.sync('005930', 'KRX_NXT')?.rowCount, 0)
  store.close()
})

test('rate limits stop the pool, persist cooldown, and never advance failed checkpoints', async () => {
  const store = new DailyStore(':memory:')
  let calls = 0
  const fetcher: typeof fetch = async () => {
    calls++
    return new Response('', { status: 429, headers: { 'Retry-After': '120' } })
  }
  let sync = new DailySync(store, new NaverDaily(fetcher, () => NOW), () => NOW)
  sync.configure(
    Array.from({ length: 100 }, (_, i) => String(700000 + i)),
    true,
  )
  await sync.run()
  assert.ok(calls <= 32)
  assert.equal(store.sync('700000')?.checkedThrough, '')
  assert.ok(Number(store.meta('blockedUntil')) >= NOW + 120000)
  assert.match(store.meta('blockedReason') ?? '', /429/)
  assert.ok(Number(store.meta('requestSpacing')) > 25)
  await sync.close()
  sync = new DailySync(store, new NaverDaily(fetcher, () => NOW), () => NOW)
  sync.configure(['700000'], true)
  const previous = calls
  await sync.run()
  assert.equal(calls, previous)
  await sync.close()
  store.close()
})

test('worker stores coalesced snapshots and serves status/history through authenticated CLI with no broker calls', async (t) => {
  const { DailyService } = await import('../src/main/daily-service.ts')
  const { BrokerBridge } = await import('../src/main/broker/bridge.ts')
  const directory = await mkdtemp(join(tmpdir(), 'ats daily worker '))
  const service = new DailyService(
    directory,
    new URL('../src/main/daily-worker.ts', import.meta.url),
  )
  const bridge = new BrokerBridge(
    {
      query: () => {
        throw new Error('Unexpected broker call')
      },
    } as never,
    undefined,
    service,
  )
  await bridge.start()
  t.after(async () => {
    await bridge.close()
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  service.configure([], true) // No codes => no external historical requests.
  const now = Date.now()
  const code = '005930'
  for (let i = 0; i < 100; i++) {
    service.accept([
      {
        ...parseNaverQuote({ itemCode: code, stockName: '삼성전자' }, 'KOSPI', ''),
        dailyBars: [
          {
            ...bars(['20261112'])[0],
            code,
            date: kstDate(now),
            series: 'KRX',
            close: 100 + i,
            provisional: true,
            quoteAt: new Date(now + i).toISOString(),
          },
        ],
      },
    ])
  }
  const { run } = require('../resources/cli/ats.cjs')
  let result = await run(['market', 'today', code, '--json'], bridge.environment())
  for (let i = 0; i < 30; i++) {
    result = await run(['market', 'today', code, '--json'], bridge.environment())
    if (result.result.data[0]?.close === 199) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(result.exitCode, 0)
  assert.equal(result.result.data[0].close, 199)
  assert.equal((await run(['market', 'daily-status', '--json'], bridge.environment())).exitCode, 0)
  assert.equal(
    (await run(['market', 'daily', code, '--json'], bridge.environment())).result.data.length,
    0,
  )
  assert.equal(
    (
      await fetch(`${bridge.url}/market/daily`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'today' }),
      })
    ).status,
    403,
  )
})

test('integrated updates preserve older rows and recover persisted dirty ranges', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ats-incremental-'))
  const path = join(dir, 'daily.sqlite')
  let store = new DailyStore(path)
  try {
    for (const series of ['KRX', 'NXT'] as const)
      store.saveHistory('005930', bars(['20261109', '20261110']), '20261110', true, NOW, series)
    store.rebuildIntegrated('005930', '20261110', NOW)
    store.db.exec(`CREATE TABLE touched(date TEXT);
      CREATE TRIGGER track_delete AFTER DELETE ON daily_history_v2 WHEN OLD.series='KRX_NXT'
      BEGIN INSERT INTO touched VALUES(OLD.date); END;`)
    store.saveHistory('005930', bars(['20261111']), '20261111', false, NOW, 'KRX')
    assert.equal(store.sync('005930', 'KRX_NXT'), undefined)
    store.db.close()
    store = new DailyStore(path)
    assert.equal(store.integratedBaseRows('005930'), 2)
    store.saveHistory('005930', bars(['20261111']), '20261111', false, NOW, 'NXT')
    store.rebuildIntegrated('005930', '20261111', NOW)
    assert.equal(store.count('005930', 'KRX_NXT'), 3)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM touched').get()?.n, 0)
    const corrected = bars(['20261111']).map((row) => ({ ...row, volume: 1234 }))
    store.saveHistory('005930', corrected, '20261111', false, NOW, 'KRX')
    store.rebuildIntegrated('005930', '20261111', NOW)
    assert.equal(
      store.db
        .prepare("SELECT volume FROM daily_history_v2 WHERE series='KRX_NXT' AND date='20261111'")
        .get()?.volume,
      2234,
    )
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM touched').get()?.n, 1)
    store.saveHistory('005930', [], '20261111', true, NOW, 'NXT')
    store.rebuildIntegrated('005930', '20261111', NOW)
    store.db.exec('DELETE FROM touched')
    store.saveHistory('005930', bars(['20261112']), '20261112', false, NOW, 'KRX')
    store.saveHistory('005930', [], '20261112', false, NOW, 'NXT')
    store.rebuildIntegrated('005930', '20261112', NOW)
    assert.equal(store.count('005930', 'KRX_NXT'), 4)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM touched').get()?.n, 0)
  } finally {
    store.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('live candle replaces cumulative volume and updates week without mixing venues or symbols', () => {
  const history = bars(['20261109', '20261110']).map((row) => ({ ...row, series: 'KRX' as const }))
  const live = { ...history[1], date: '20261111', close: 105, volume: 1500, provisional: true }
  const merged = mergeLiveCandles(history, [live], '005930', 'KRX')
  assert.equal(merged.length, 3)
  const updated = mergeLiveCandles(merged, [{ ...live, volume: 1800 }], '005930', 'KRX')
  assert.equal(updated.length, 3)
  assert.equal(aggregateCandles(updated, 'week')[0].volume, 3800)
  assert.equal(aggregateCandles(updated, 'week')[0].close, 105)
  assert.equal(aggregateCandles(updated, 'week')[0].provisional, true)
  assert.equal(mergeLiveCandles(history, [live], '009150', 'KRX').length, 0)
  assert.equal(mergeLiveCandles(history, [live], '005930', 'NXT').length, 0)
})

test('today integrated fallback uses KRX only after an NXT audit shows no NXT trade on the last KRX day', () => {
  const store = new DailyStore(':memory:')
  const today = (code: string) => ({
    ...bars(['20261112'])[0],
    code,
    series: 'KRX' as const,
    provisional: true,
    quoteAt: new Date(NOW).toISOString(),
  })
  const venue = (code: string, dates: string[], series: 'KRX' | 'NXT') =>
    bars(dates).map((row) => ({ ...row, code, series }))
  const integrated = () =>
    store
      .read({ kind: 'today', series: 'KRX_NXT' }, status, NOW)
      .data.map((row) => row.code)
      .sort()
  try {
    // No NXT audit yet: never invent integrated data.
    store.saveCurrent([today('005930')], NOW)
    assert.deepEqual(integrated(), [])
    // Never traded on NXT.
    store.saveHistory('005930', [], '20261111', true, NOW, 'NXT')
    // Removed from NXT: its last NXT bar predates the last KRX trading day.
    store.saveHistory(
      '270660',
      venue('270660', ['20261110', '20261111'], 'KRX'),
      '20261111',
      true,
      NOW,
      'KRX',
    )
    store.saveHistory('270660', venue('270660', ['20261110'], 'NXT'), '20261111', true, NOW, 'NXT')
    // Still NXT-active on the last KRX day: a missing integrated block is treated as a glitch.
    store.saveHistory('000660', venue('000660', ['20261111'], 'KRX'), '20261111', true, NOW, 'KRX')
    store.saveHistory('000660', venue('000660', ['20261111'], 'NXT'), '20261111', true, NOW, 'NXT')
    // An older audit (e.g. app closed over a weekend) still applies.
    const later = NOW + 4 * 86400_000
    store.saveCurrent(
      ['005930', '270660', '000660'].map((code) => ({
        ...today(code),
        date: '20261116',
        quoteAt: new Date(later).toISOString(),
      })),
      later,
    )
    const result = store.read({ kind: 'today', series: 'KRX_NXT' }, status, later).data
    assert.deepEqual(result.map((row) => row.code).sort(), ['005930', '270660'])
    assert.ok(result.every((row) => row.components?.join() === 'KRX' && row.provisional))
  } finally {
    store.close()
  }
})

test('failed symbols defer durably while the 32-worker pool finishes other symbols and retries later', async () => {
  const store = new DailyStore(':memory:')
  let now = NOW
  let broken = true
  const calls: string[] = []
  class Failing extends NaverDaily {
    override async load(
      code: string,
      _from: string,
      to: string,
      _signal: AbortSignal,
      venue: 'KRX' | 'NXT' = 'KRX',
    ) {
      assert.equal(to, '20261111')
      calls.push(`${code}:${venue}`)
      if (broken && code === '700000' && venue === 'KRX')
        throw new Error('temporary symbol failure')
      return bars(['20261111']).map((row) => ({ ...row, code, series: venue }))
    }
  }
  const codes = Array.from({ length: 45 }, (_, i) => String(700000 + i))
  let sync = new DailySync(store, new Failing(), () => now)
  sync.configure(codes, true)
  await sync.run()
  assert.equal(sync.snapshot().ready, 44)
  assert.equal(store.sync('700000', 'KRX')?.retryAt, NOW + 60000)
  await sync.close()
  broken = false
  sync = new DailySync(store, new Failing(), () => now)
  const before = calls.length
  sync.configure(codes, true)
  await sync.run()
  assert.equal(calls.length, before)
  now += 61000
  await sync.run()
  assert.equal(sync.snapshot().ready, 45)
  assert.equal(calls.length, before + 1)
  await sync.close()
  store.close()
})

test('healthy legacy spacing upgrades to 25ms while saved backoff is retained', async () => {
  for (const blocked of [false, true]) {
    const store = new DailyStore(':memory:')
    store.setMeta('requestSpacing', '200')
    if (blocked) store.setMeta('blockedUntil', String(NOW + 60000))
    const naver = new NaverDaily()
    const sync = new DailySync(store, naver, () => NOW)
    assert.equal(naver.spacing, blocked ? 200 : 25)
    await sync.close()
    store.close()
  }
})

test('integrated save failure does not stop remaining symbols and respects its retry deadline', async () => {
  class Store extends DailyStore {
    attempts = 0
    override rebuildIntegrated(code: string, through: string, now: number, forceFull = false) {
      if (code === '700000' && ++this.attempts === 1) throw new Error('integration interrupted')
      return super.rebuildIntegrated(code, through, now, forceFull)
    }
  }
  const store = new Store(':memory:')
  let now = NOW
  class Source extends NaverDaily {
    override async load(
      code: string,
      _from: string,
      _to: string,
      _signal: AbortSignal,
      venue: 'KRX' | 'NXT' = 'KRX',
    ) {
      return bars(['20261111']).map((row) => ({ ...row, code, series: venue }))
    }
  }
  const sync = new DailySync(store, new Source(), () => now)
  sync.configure(['700000', '700001'], true)
  await sync.run()
  assert.equal(sync.snapshot().ready, 1)
  await sync.run()
  assert.equal(store.attempts, 1)
  now += 61000
  await sync.run()
  assert.equal(sync.snapshot().ready, 2)
  await sync.close()
  store.close()
})

test('minute charts bucket by clock within each day and keep a forming bar provisional', () => {
  const minute = (time: string, close: number, volume: number, complete = true) => ({
    time,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume,
    complete,
  })
  const rows = minuteRows(
    [
      minute('20261125153000', 100, 5),
      minute('20261126090000', 101, 10),
      minute('20261126090400', 103, 20),
      minute('20261126090500', 102, 30, false),
    ],
    '005930',
    'KRX_NXT',
  )
  assert.equal(rows[1].date, '202611260900')
  const fives = aggregateCandles(chartBars(rows), 'm5')
  assert.deepEqual(
    fives.map((bar) => [bar.date, bar.endDate, bar.open, bar.high, bar.close, bar.volume]),
    [
      ['202611251530', '202611251530', 100, 101, 100, 5],
      ['202611260900', '202611260904', 101, 104, 103, 30],
      ['202611260905', '202611260905', 102, 103, 102, 30],
    ],
  )
  assert.equal(fives.at(-1)?.provisional, true)
  // Days never merge into one bucket, even at 60 minutes.
  assert.equal(aggregateCandles(chartBars(rows), 'm60').length, 2)
  assert.equal(chartDate('202611260905'), '11.26 09:05')
  assert.equal(chartDate('20261126'), '2026.11.26')
})

test('moving averages follow each candle interval and start once the window is full', () => {
  const closes = [10, 20, 30, 40, 50, 60]
  const [five, twenty] = movingAverages(
    closes.map((close) => ({ close })),
    [5, 20],
  )
  assert.equal(five.period, 5)
  assert.deepEqual(five.values, [null, null, null, null, 30, 40])
  assert.deepEqual(twenty.values, Array(6).fill(null))
  // Defaults are the 5·20·60·120 lines; a long series stays exact with integer prices.
  const long = Array.from({ length: 200 }, (_, i) => ({ close: 70_000 + (i % 7) * 100 }))
  const lines = movingAverages(long)
  assert.deepEqual(
    lines.map((line) => line.period),
    [5, 20, 60, 120],
  )
  const last = long.slice(-120).reduce((sum, bar) => sum + bar.close, 0) / 120
  assert.equal(lines[3].values.at(-1), last)
  assert.equal(lines[3].values[118], null)
  assert.notEqual(lines[3].values[119], null)
})

test('1-second prices build live minute bars from cumulative volume', () => {
  const ticks: [string, number, number][] = [
    ['20261127100459', 1000, 50_000], // baseline: last trade 10:04:59
    ['20261127100501', 1010, 50_300],
    ['20261127100501', 1010, 50_300], // unchanged snapshot
    ['20261127100530', 990, 50_400],
    ['20261127100520', 1500, 99_999], // out of order: ignored
    ['20261127100602', 1005, 50_450],
  ]
  let tape = EMPTY_TAPE
  const seen: (typeof tape)[] = []
  for (const [time, price, volume] of ticks) {
    tape = addTick(tape, { time, price, volume })
    seen.push(tape)
  }
  assert.equal(seen[2], seen[1], 'unchanged snapshot keeps the same tape')
  assert.deepEqual(
    tape.minutes.map((bar) => [
      bar.time.slice(8, 12),
      bar.open,
      bar.high,
      bar.low,
      bar.close,
      bar.volume,
    ]),
    [
      ['1004', 1000, 1000, 1000, 1000, 0],
      ['1005', 1010, 1010, 990, 990, 400],
      ['1006', 1005, 1005, 1005, 1005, 50],
    ],
  )
  // A new day starts a new tape; a shrinking cumulative volume restarts the baseline.
  assert.equal(addTick(tape, { time: '20261128090001', price: 1, volume: 10 }).minutes.length, 1)
  const reset = addTick(tape, { time: '20261127100700', price: 1006, volume: 10 })
  assert.equal(reset.minutes.at(-1)?.volume, 0)
  assert.equal(
    addTick(reset, { time: '20261127100701', price: 1006, volume: 25 }).minutes.at(-1)?.volume,
    15,
  )
  assert.equal(addTick(tape, { time: '20261127100700', price: null, volume: 1 }), tape)
})

test('live minutes extend the stored minute bars without overriding finished minutes', () => {
  const bar = (time: string, close: number, volume: number, complete: boolean) => ({
    time: `20261127${time}00`,
    open: close,
    high: close + 5,
    low: close - 5,
    close,
    volume,
    complete,
  })
  const stored = [
    bar('1003', 1000, 700, true),
    bar('1004', 1002, 300, true),
    bar('1005', 1004, 100, false),
  ]
  let tape = EMPTY_TAPE
  for (const [time, price, volume] of [
    ['20261127100345', 2000, 10_000], // a finished stored minute: never overridden
    ['20261127100510', 1020, 10_050],
    ['20261127100520', 980, 10_400],
    ['20261127100605', 1001, 10_420],
    ['20261127100710', 1003, 10_500],
  ] as [string, number, number][])
    tape = addTick(tape, { time, price, volume })
  const merged = mergeLiveMinutes(stored, tape, Date.parse('2026-11-27T10:07:30+09:00'))
  assert.deepEqual(
    merged.map((item) => [
      item.time.slice(8, 12),
      item.high,
      item.low,
      item.close,
      item.volume,
      item.complete,
    ]),
    [
      ['1003', 1005, 995, 1000, 700, true],
      ['1004', 1007, 997, 1002, 300, true],
      // Forming stored minute: live high/low/close, larger volume, closed once 10:06 began.
      ['1005', 1020, 980, 980, 400, true],
      ['1006', 1001, 1001, 1001, 20, true],
      ['1007', 1003, 1003, 1003, 80, false],
    ],
  )
  // Once stored bars catch up they replace the live ones; live minutes behind them are dropped.
  const caughtUp = [
    ...stored.slice(0, 2),
    bar('1005', 990, 450, true),
    bar('1006', 1000, 30, true),
    bar('1007', 1003, 60, false),
  ]
  const next = mergeLiveMinutes(caughtUp, tape, Date.parse('2026-11-27T10:07:30+09:00'))
  assert.equal(next.length, 5)
  assert.deepEqual(next[3], caughtUp[3])
  assert.equal(next[4].volume, 80)
  assert.equal(mergeLiveMinutes(stored, EMPTY_TAPE, 0), stored)
})

test('saved chart preferences keep known intervals and sane zooms only', () => {
  const fallback = { interval: 'day', zooms: {} }
  assert.deepEqual(parseChartPreference(null), fallback)
  assert.deepEqual(parseChartPreference('not json'), fallback)
  assert.deepEqual(parseChartPreference('[]'), fallback)
  assert.deepEqual(
    parseChartPreference(
      JSON.stringify({
        interval: 'm5',
        zooms: {
          m5: { count: 58 },
          day: { months: 12 },
          week: { count: 3 },
          month: { months: 0.5 },
          hour: { count: 50 },
          year: null,
        },
      }),
    ),
    { interval: 'm5', zooms: { m5: { count: 58 }, day: { months: 12 } } },
  )
  assert.deepEqual(parseChartPreference(JSON.stringify({ interval: 'm2', zooms: [] })), fallback)
})
