import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { NaverQuotes, parseNaverQuote } from '../src/main/naver-quotes.ts'
import { StockCache } from '../src/main/stock-cache.ts'

const NOW = Date.parse('2026-11-12T13:00:00+09:00')
function row(code: string, price = '10000') {
  return {
    itemCode: code,
    stockName: `종목${code}`,
    closePriceRaw: price,
    compareToPreviousClosePriceRaw: '-10',
    fluctuationsRatioRaw: '-0.1',
    accumulatedTradingVolumeRaw: '1234',
    accumulatedTradingValueRaw: '12340000',
    marketValueFullRaw: '999000000',
    localTradedAt: '2026-11-12T13:00:00+09:00',
  }
}
const stocks = Array.from({ length: 203 }, (_, i) => row(String(700000 + i)))
const symbols = stocks.map((item) => ({
  code: item.itemCode,
  name: item.stockName,
  market: 'KOSPI',
}))

test('compact polling parser preserves exact won units and percentage raw values', () => {
  const quote = parseNaverQuote(
    { ...row('005930'), marketValueFull: '9억', accumulatedTradingValue: '1,234만' },
    'KOSPI',
    new Date(NOW).toISOString(),
  )
  assert.equal(quote.marketCap, 999000000)
  assert.equal(quote.tradeValue, 12340000)
  assert.equal(quote.ratio, -0.1)
  assert.equal(quote.change, -10)
  assert.equal(quote.volumeBasis, 'KRX')
  assert.equal(quote.tradeValueBasis, 'KRX')
  assert.equal(
    parseNaverQuote({ ...row('005930'), marketValueFullRaw: null }, 'KOSPI', '').marketCap,
    null,
  )
})

test('integrated turnover wins over KRX and NXT components without double counting or treating missing data as zero', () => {
  const input = {
    ...row('005930'),
    integratedPriceInfo: {
      accumulatedTradingVolumeRaw: '3234',
      accumulatedTradingValueRaw: '32340000',
    },
    overMarketPriceInfo: {
      accumulatedTradingVolumeRaw: '2000',
      accumulatedTradingValueRaw: '20000000',
    },
  }
  const quote = parseNaverQuote(input, 'KOSPI', '')
  assert.equal(quote.volume, 3234)
  assert.equal(quote.tradeValue, 32340000)
  assert.equal(quote.volumeBasis, 'KRX_NXT')
  assert.equal(quote.tradeValueBasis, 'KRX_NXT')
  assert.equal(quote.price, 10000)
  const zero = parseNaverQuote(
    {
      ...input,
      integratedPriceInfo: { accumulatedTradingVolumeRaw: '0', accumulatedTradingValueRaw: '0' },
    },
    'KOSPI',
    '',
  )
  assert.equal(zero.tradeValue, 0)
  assert.equal(zero.volume, 0)
  assert.equal(zero.tradeValueBasis, 'KRX_NXT')
  const missing = parseNaverQuote(
    {
      ...input,
      integratedPriceInfo: {
        accumulatedTradingVolumeRaw: '-',
        accumulatedTradingValue: '3조 8,701억',
      },
    },
    'KOSPI',
    '',
  )
  assert.equal(missing.volume, null)
  assert.equal(missing.tradeValue, null)
  assert.equal(missing.tradeValueBasis, 'unknown')
  assert.equal(missing.volumeBasis, 'unknown')
  const base = parseNaverQuote({ ...input, integratedPriceInfo: null }, 'KOSPI', '')
  assert.equal(base.tradeValue, 12340000)
  assert.equal(base.tradeValueBasis, 'KRX')
})

test('legacy SQLite cache is labelled KRX and integrated polling values persist across restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-integrated-turnover-'))
  const database = new DatabaseSync(join(directory, 'quotes.sqlite'))
  database.exec(
    'CREATE TABLE quotes (code TEXT PRIMARY KEY,name TEXT,market TEXT,payload TEXT); CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT);',
  )
  const legacy = { ...parseNaverQuote(row('005930'), 'KOSPI', new Date(NOW).toISOString()) }
  const { volumeBasis: _volume, tradeValueBasis: _value, ...old } = legacy
  database
    .prepare('INSERT INTO quotes VALUES (?,?,?,?)')
    .run(old.code, old.name, old.market, JSON.stringify(old))
  const metadata = database.prepare('INSERT INTO metadata VALUES (?,?)')
  metadata.run('updatedAt', new Date(NOW).toISOString())
  metadata.run('catalogUpdatedAt', new Date(NOW).toISOString())
  metadata.run(
    'catalogSymbols',
    JSON.stringify([{ code: old.code, name: old.name, market: old.market }]),
  )
  database.close()
  let calls = 0
  const fetcher = (async (input) => {
    if (!String(input).startsWith('https://polling.finance.naver.com/'))
      return Response.json({ stocks: [row('005930')], totalCount: 1 })
    calls++
    assert(String(input).startsWith('https://polling.finance.naver.com/'))
    return Response.json({
      datas: [
        {
          ...row('005930'),
          integratedPriceInfo: {
            accumulatedTradingVolumeRaw: '5678',
            accumulatedTradingValueRaw: '987654321',
          },
        },
      ],
    })
  }) as typeof fetch
  let cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => NOW,
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  assert.equal(cache.quote('005930').quote?.tradeValueBasis, 'KRX')
  assert.equal(cache.quotes(['005930']).stale, true)
  await cache.refresh()
  assert.equal(calls, 1)
  assert.equal(cache.quote('005930').quote?.tradeValue, 987654321)
  assert.equal(cache.quote('005930').quote?.volume, 5678)
  assert.equal(cache.quote('005930').quote?.tradeValueBasis, 'KRX_NXT')
  await cache.dispose()
  const persisted = new DatabaseSync(join(directory, 'quotes.sqlite'))
  const payload = JSON.parse(
    String(persisted.prepare('SELECT payload FROM quotes WHERE code = ?').get('005930')?.payload),
  )
  assert.equal(payload.tradeValue, 987654321)
  assert.equal(payload.volume, 5678)
  assert.equal(payload.volumeBasis, 'KRX_NXT')
  persisted.close()
  cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => NOW,
  )
  await cache.initialize(false)
  assert.equal(cache.quote('005930').quote?.tradeValueBasis, 'KRX_NXT')
  assert.equal(cache.quotes(['005930']).stale, false)
  assert.equal(calls, 1)
})

test('pool runs batches concurrently, bounds active work, and makes one bounded transient retry', async () => {
  let active = 0,
    peak = 0,
    calls = 0,
    failed = false
  const fetcher = (async (input, options) => {
    active++
    calls++
    peak = Math.max(peak, active)
    try {
      await delay(3, undefined, { signal: options?.signal ?? undefined })
      const codes = String(input).split('/').at(-1)?.split(',') ?? []
      if (!failed && codes[0] === symbols[0].code) {
        failed = true
        return new Response('', { status: 503 })
      }
      return Response.json({ datas: codes.map((code) => row(code)) })
    } finally {
      active--
    }
  }) as typeof fetch
  const source = new NaverQuotes(fetcher, () => NOW, { concurrency: 2 })
  const result = await source.poll(symbols, AbortSignal.timeout(2000))
  assert.equal(result.quotes.size, 203)
  assert.equal(result.failures.length, 0)
  assert.equal(peak, 2)
  assert.equal(calls, 4)
})

test('rate-limit stops queued requests, reduces concurrency and honors Retry-After without replay', async () => {
  let now = NOW,
    calls = 0
  const source = new NaverQuotes(
    (async () => {
      calls++
      return new Response('', { status: 429, headers: { 'retry-after': '120' } })
    }) as typeof fetch,
    () => now,
    { concurrency: 2 },
  )
  const result = await source.poll(symbols, AbortSignal.timeout(2000))
  assert.equal(result.quotes.size, 0)
  assert(result.failures.every((error) => error.cooldown === 120000))
  assert(calls <= 2)
  assert.equal(source.concurrency, 1)
  const before = calls
  await source.poll(symbols, AbortSignal.timeout(2000))
  assert.equal(calls, before)
  now += 120000
  await source.poll(symbols, AbortSignal.timeout(2000))
  assert.equal(calls, before + 1)
})

test('abort cancels active requests and never starts queued batches', async () => {
  let calls = 0,
    aborted = 0
  const controller = new AbortController()
  const source = new NaverQuotes(
    (async (_url, options) => {
      calls++
      return new Promise<Response>((_resolve, reject) =>
        options?.signal?.addEventListener(
          'abort',
          () => {
            aborted++
            reject(new Error('aborted'))
          },
          { once: true },
        ),
      )
    }) as typeof fetch,
    () => NOW,
    { concurrency: 2 },
  )
  const pending = source.poll(symbols, controller.signal)
  controller.abort()
  await assert.rejects(pending)
  assert.equal(calls, 2)
  assert.equal(aborted, 2)
})

test('polling cache persists catalog, discovers again on restart, and preserves failed batches', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-parallel-quotes-'))
  let now = NOW,
    price = '10000',
    fail = false
  const calls: string[] = []
  const fetcher = (async (input) => {
    const url = new URL(String(input))
    calls.push(url.href)
    if (url.hostname === 'polling.finance.naver.com') {
      const codes = url.pathname.split('/').at(-1)?.split(',') ?? []
      if (fail && codes[0] === symbols[0].code) return new Response('', { status: 503 })
      return Response.json({ datas: codes.map((code) => row(code, price)) })
    }
    const market = url.pathname.split('/').at(-1)
    const list =
      market === 'KOSPI'
        ? stocks.slice(0, 201)
        : market === 'KOSDAQ'
          ? stocks.slice(201, 202)
          : stocks.slice(202)
    const page = Number(url.searchParams.get('page'))
    return Response.json({
      stocks: list.slice((page - 1) * 100, page * 100),
      totalCount: list.length,
    })
  }) as typeof fetch
  let cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { concurrency: 4, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await cache.refresh()
  assert.equal(cache.snapshot().count, 203)
  assert.equal(cache.snapshot().error, undefined)
  assert.equal(calls.filter((url) => !url.includes('polling.finance')).length, 5)
  assert.equal(calls.filter((url) => url.includes('polling.finance')).length, 3)
  now += 60000
  price = '20000'
  calls.length = 0
  await cache.refresh()
  assert.equal(calls.length, 3)
  assert(calls.every((url) => url.includes('polling.finance')))
  const complete = cache.snapshot().updatedAt
  assert.equal(cache.quote('700000').quote?.price, 20000)
  await cache.dispose()
  cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { concurrency: 4, retries: 0 },
  )
  await cache.initialize(false)
  calls.length = 0
  await cache.refresh()
  assert.equal(calls.filter((url) => url.includes('polling.finance')).length, 3)
  assert.equal(calls.filter((url) => !url.includes('polling.finance')).length, 5)
  fail = true
  price = '30000'
  now += 60000
  await cache.refresh()
  assert.match(cache.snapshot().error ?? '', /묶음/)
  assert.equal(cache.snapshot().updatedAt, complete)
  assert.equal(cache.quote('700000').quote?.price, 20000)
  assert.equal(cache.quote('700100').quote?.price, 30000)
  assert.equal(cache.quotes(['700000']).stale, true)
  fail = false
  now += 24 * 3600000
  calls.length = 0
  await cache.refresh()
  assert.equal(calls.filter((url) => !url.includes('polling.finance')).length, 5)
  assert.equal(cache.quote('700000').quote?.price, 30000)
  assert.equal(cache.snapshot().error, undefined)
})
