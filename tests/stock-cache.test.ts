import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { NaverQuotes } from '../src/main/naver-quotes.ts'
import { parseNaverQuote, StockCache } from '../src/main/stock-cache.ts'
import { STOCK_CACHE_INTERVAL } from '../src/shared/stock-cache.ts'

const NOW = Date.parse('2026-11-11T10:00:00+09:00')
function stock(code: string, name: string) {
  return {
    itemCode: code,
    stockName: name,
    closePriceRaw: '123400',
    compareToPreviousClosePriceRaw: '-100',
    fluctuationsRatio: '-0.08',
    accumulatedTradingVolumeRaw: '123',
    accumulatedTradingValueRaw: '45600000',
    marketValueRaw: '9000000000',
    localTradedAt: '2026-11-11T09:59:00+09:00',
  }
}
function fixture() {
  const calls: string[] = []
  let fail = false
  const fetcher = (async (input) => {
    const url = new URL(String(input))
    calls.push(url.href)
    if (fail && url.pathname.endsWith('/KOSDAQ'))
      return new Response('', { status: 429, headers: { 'retry-after': '3600' } })
    const stocks = url.pathname.endsWith('/KOSPI')
      ? [stock('005930', '삼성전자'), stock('0106J0', '테스트 ETF')]
      : url.pathname.endsWith('/KOSDAQ')
        ? [stock('009150', '삼성전기')]
        : [stock('0106J0', '테스트 ETF')]
    return Response.json({ stocks, totalCount: stocks.length })
  }) as typeof fetch
  return {
    calls,
    fetcher,
    fail: () => {
      fail = true
    },
  }
}

test('quote parser preserves raw won units, missing values, after-hours time and alphanumeric codes', () => {
  const quote = parseNaverQuote(
    {
      ...stock('0106j0', 'ETF'),
      closePriceRaw: 'N/A',
      accumulatedTradingVolumeRaw: '-',
      overMarketPriceInfo: {
        overPrice: '12,345',
        fluctuationsRatio: '1.25',
        localTradedAt: '2026-11-11T18:00:00+09:00',
      },
    },
    'ETF',
    new Date(NOW).toISOString(),
  )
  assert.equal(quote.code, '0106J0')
  assert.equal(quote.price, null)
  assert.equal(quote.volume, null)
  assert.equal(quote.tradeValue, 45600000)
  assert.equal(quote.marketCap, 9000000000)
  assert.equal(quote.afterHours?.price, 12345)
  assert.equal(quote.afterHours?.quoteAt, '2026-11-11T18:00:00+09:00')
  const old = parseNaverQuote(
    {
      itemCode: '005930',
      stockName: '삼성전자',
      accumulatedTradingValue: '1,234',
      marketValue: '5,678',
    },
    'KOSPI',
    new Date(NOW).toISOString(),
  )
  assert.equal(old.tradeValue, 1234000000)
  assert.equal(old.marketCap, 567800000000)
  assert.throws(() => parseNaverQuote({ itemCode: 'bad', stockName: '삼성전자' }, 'KOSPI', ''))
})

test('startup refresh is single-flight, deduplicates ETF, schedules the configured interval and serves only local data on hover', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const mock = fixture()
  const cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize()
  const first = cache.refresh()
  assert.equal(first, cache.refresh())
  await first
  assert.equal(mock.calls.length, 3)
  assert.equal(cache.snapshot().count, 3)
  assert.equal(cache.snapshot().symbols.length, 3)
  assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - NOW, STOCK_CACHE_INTERVAL)
  assert.equal(cache.quote('005930').quote?.name, '삼성전자')
  for (let i = 0; i < 100; i++) cache.quote('005930')
  assert.equal(mock.calls.length, 3)
  cache.setSymbols([{ code: '002785', name: '진흥기업우B', market: '코스피' }])
  assert(cache.snapshot().symbols.some((row) => row.code === '002785'))
  assert.equal(cache.quote('002785').quote, undefined)
  assert.throws(() => cache.quote('https://example.com'))
})

test('partial collection and rate limits preserve last complete snapshot and back off without immediate replay', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const mock = fixture()
  let now = NOW
  const cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => now,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await cache.refresh()
  const initial = cache.snapshot()
  mock.fail()
  now += 600000
  await cache.refresh()
  assert.equal(mock.calls.length, 5)
  assert.equal(cache.snapshot().count, initial.count)
  assert.equal(cache.snapshot().updatedAt, initial.updatedAt)
  assert.equal(cache.quote('005930').quote?.collectedAt, new Date(NOW).toISOString())
  assert.match(cache.snapshot().error ?? '', /429/)
  assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - now, 3600000)
})

test('turning off aborts an active request, removes matching index, persists across restart and re-enables immediately', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  let calls = 0,
    aborted = false
  const blocked = (async (_input, options) => {
    calls++
    return await new Promise<Response>((_resolve, reject) =>
      options?.signal?.addEventListener(
        'abort',
        () => {
          aborted = true
          reject(new Error('aborted'))
        },
        { once: true },
      ),
    )
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    blocked,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  await cache.initialize()
  await cache.setEnabled(false)
  await cache.refresh()
  assert(aborted)
  assert.equal(calls, 1)
  assert.equal(cache.snapshot().enabled, false)
  assert.equal(cache.snapshot().symbols.length, 0)
  assert.equal(cache.snapshot().nextRefreshAt, undefined)
  await cache.dispose()
  const mock = fixture()
  const restored = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await restored.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await restored.initialize()
  assert.equal(mock.calls.length, 0)
  assert.equal(restored.snapshot().enabled, false)
  await restored.setEnabled(true)
  await restored.refresh()
  assert.equal(mock.calls.length, 3)
  assert.equal(restored.quote('005930').quote?.price, 123400)
})

test('request timeout stops collection and shutdown aborts in-flight requests', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  let calls = 0
  const fetcher = (async (_input, options) => {
    calls++
    return await new Promise<Response>((_resolve, reject) =>
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      }),
    )
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => NOW,
    { timeout: 15, spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await Promise.all([cache.refresh(), delay(30)])
  assert.equal(calls, 1)
  assert(cache.snapshot().error)
  assert.equal(cache.snapshot().count, 0)
  const pending = cache.refresh()
  await cache.dispose()
  await pending
  assert.equal(cache.snapshot().nextRefreshAt, undefined)
})

test('automatic collection runs at startup and at the default interval until disabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const mock = fixture()
  const cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize()
  await cache.refresh()
  assert.equal(mock.calls.length, 3)
  t.mock.timers.tick(STOCK_CACHE_INTERVAL - 1)
  assert.equal(mock.calls.length, 3)
  t.mock.timers.tick(1)
  await cache.refresh()
  assert.equal(mock.calls.length, 6)
  await cache.setEnabled(false)
  t.mock.timers.tick(24 * 3600000)
  assert.equal(mock.calls.length, 6)
})

test('moving page boundaries retain missed stocks with their original timestamp', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const rows = Array.from({ length: 201 }, (_, i) => stock(String(700000 + i), `종목${i}`))
  let shifted = false,
    now = NOW
  const fetcher = (async (input) => {
    const url = new URL(String(input))
    const page = Number(url.searchParams.get('page'))
    const items = url.pathname.endsWith('/KOSPI')
      ? rows.slice((page - 1) * 100, page * 100)
      : [stock('0106J0', '테스트 ETF')]
    if (shifted && url.pathname.endsWith('/KOSPI') && page === 2) items[0] = rows[99]
    return Response.json({ stocks: items, totalCount: url.pathname.endsWith('/KOSPI') ? 201 : 1 })
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await cache.refresh()
  shifted = true
  now += 600000
  await cache.refresh()
  assert.equal(cache.snapshot().error, undefined)
  assert.equal(cache.snapshot().count, 202)
  assert.equal(cache.quote('700100').quote?.collectedAt, new Date(NOW).toISOString())
  assert.equal(cache.quote('700101').quote?.collectedAt, new Date(now).toISOString())
})

test('shortening an interval cannot bypass a rate-limit cooldown', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const mock = fixture()
  const cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await cache.refresh()
  mock.fail()
  await cache.refresh()
  const deadline = cache.snapshot().nextRefreshAt
  cache.setIntervalMinutes(1)
  assert.equal(cache.snapshot().nextRefreshAt, deadline)
  assert.equal(Date.parse(deadline ?? '') - NOW, 3600000)
  assert.equal(mock.calls.length, 5)
})

test('legacy interval calls cannot change the fixed cadence or abort collection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-stock-cache-'))
  const mock = fixture()
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const fetcher = (async (input, options) => {
    calls++
    if (calls === 1) await gate
    assert.equal(options?.signal?.aborted, false)
    return mock.fetcher(input, options)
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => NOW,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  const collecting = cache.refresh()
  cache.setIntervalMinutes(15)
  assert.equal(cache.snapshot().refreshing, true)
  assert.equal(cache.snapshot().nextRefreshAt, undefined)
  release()
  await collecting
  assert.equal(mock.calls.length, 3)
  assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - NOW, 1000)
})

test('one-second collection schedules and persists seconds while keeping legacy minutes compatible', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const directory = await mkdtemp(join(tmpdir(), 'ats-second-interval-'))
  const mock = fixture()
  let now = NOW
  let cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => now,
    { realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  await cache.refresh()
  cache.setIntervalSeconds(1)
  assert.equal(cache.snapshot().intervalSeconds, 1)
  assert.equal(cache.quotes(['005930']).intervalSeconds, 1)
  for (let i = 0; i < 3; i++) {
    now += 999
    t.mock.timers.tick(999)
    assert.equal(mock.calls.length, 3 * (i + 1))
    now++
    t.mock.timers.tick(1)
    await cache.refresh()
    assert.equal(mock.calls.length, 3 * (i + 2))
  }
  for (const invalid of [0, 4, 61, -1, NaN, Infinity, '1', null])
    assert.throws(() => cache.setIntervalSeconds(invalid))
  await cache.setEnabled(false)
  await cache.dispose()
  cache = new StockCache(
    directory,
    () => {},
    mock.fetcher,
    () => now,
    { realtime: false, concurrency: 1, retries: 0 },
  )
  await cache.initialize(false)
  assert.equal(cache.snapshot().intervalSeconds, 1)
  assert.equal(cache.snapshot().intervalMinutes, 1 / 60)
  assert.equal(cache.snapshot().nextRefreshAt, undefined)
  t.mock.timers.tick(10000)
  assert.equal(mock.calls.length, 12)
})

test('fixed cadence ignores legacy preferences across restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-interval-migration-'))
  const db = new DatabaseSync(join(directory, 'quotes.sqlite'))
  db.exec(
    "CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES ('intervalMinutes','15');",
  )
  db.close()
  let cache = new StockCache(directory)
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  assert.equal(cache.snapshot().intervalSeconds, 1)
  assert.equal(cache.snapshot().intervalMinutes, 1 / 60)
  cache.setIntervalSeconds(2)
  await cache.dispose()
  cache = new StockCache(directory)
  await cache.initialize(false)
  assert.equal(cache.snapshot().intervalSeconds, 1)
})

test('second intervals cannot overlap an unfinished collection or bypass rate-limit cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const directory = await mkdtemp(join(tmpdir(), 'ats-second-flight-'))
  const mock = fixture()
  let release = () => {},
    calls = 0,
    now = NOW
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fetcher = (async (input, options) => {
    calls++
    if (calls === 1) await gate
    return mock.fetcher(input, options)
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    release()
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  cache.setIntervalSeconds(1)
  const pending = cache.refresh()
  now += 10000
  t.mock.timers.tick(10000)
  assert.equal(cache.refresh(), pending)
  assert.equal(calls, 1)
  release()
  await pending
  mock.fail()
  await cache.refresh()
  const deadline = cache.snapshot().nextRefreshAt
  cache.setIntervalSeconds(2)
  assert.equal(cache.snapshot().nextRefreshAt, deadline)
  assert.equal(Date.parse(deadline ?? '') - now, 3600000)
})

test('a refresh longer than one second starts only one following cycle and never replays missed ticks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const directory = await mkdtemp(join(tmpdir(), 'ats-slow-one-second-'))
  const mock = fixture()
  let now = NOW,
    calls = 0,
    release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fetcher = (async (input, options) => {
    calls++
    if (calls === 1) await gate
    return mock.fetcher(input, options)
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { realtime: false, concurrency: 1, retries: 0 },
  )
  t.after(async () => {
    release()
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  cache.setIntervalSeconds(1)
  const pending = cache.refresh()
  now += 2500
  t.mock.timers.tick(2500)
  assert.equal(calls, 1)
  assert.equal(cache.refresh(), pending)
  release()
  await pending
  assert.equal(calls, 3)
  assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - now, 1)
  now++
  t.mock.timers.tick(1)
  await cache.refresh()
  assert.equal(calls, 6)
  t.mock.timers.tick(0)
  assert.equal(calls, 6)
  assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - now, 1000)
})

test('poll retains valid symbols in a partial batch and identifies missing codes', async () => {
  const naver = new NaverQuotes(
    (async () => Response.json({ datas: [stock('005930', '삼성전자')] })) as typeof fetch,
    () => NOW,
    { retries: 0 },
  )
  const result = await naver.poll(
    [
      { code: '005930', name: '삼성전자', market: 'KRX' },
      { code: '009150', name: '삼성전기', market: 'KRX' },
    ],
    new AbortController().signal,
  )
  assert.equal(result.quotes.size, 1)
  assert.deepEqual(result.missing, ['009150'])
  assert.equal(result.failures.length, 0)
})

test('repeated ordinary errors keep the next cycle at one second without exponential backoff', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-fixed-error-'))
  let now = NOW
  const cache = new StockCache(
    directory,
    () => {},
    async () => new Response('', { status: 500 }),
    () => now,
    { realtime: false, retries: 0 },
  )
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await cache.initialize(false)
  for (let attempt = 0; attempt < 6; attempt++) {
    await cache.refresh()
    assert.equal(Date.parse(cache.snapshot().nextRefreshAt ?? '') - now, 1000)
    assert.equal(cache.snapshot().intervalSeconds, 1)
    now += 1000
  }
})

test('whether the market traded today comes from stored trade times and survives a restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-traded-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let now = Date.parse('2026-12-24T10:00:00+09:00')
  const open = async () => {
    const cache = new StockCache(
      directory,
      () => {},
      (async () => {
        throw new Error('no network')
      }) as unknown as typeof fetch,
      () => now,
    )
    await cache.initialize(false)
    return cache
  }
  const empty = await open()
  assert.equal(empty.tradedToday(), false)
  await empty.dispose()
  const db = new DatabaseSync(join(directory, 'quotes.sqlite'))
  for (let index = 0; index < 20; index++) {
    const code = String(index).padStart(6, '0')
    const payload = { code, quoteAt: '2026-12-24T09:59:00+09:00', collectedAt: '' }
    db.prepare('INSERT INTO quotes VALUES (?,?,?,?)').run(code, code, '', JSON.stringify(payload))
  }
  db.close()
  const cache = await open()
  assert.equal(cache.tradedToday(), true)
  now = Date.parse('2026-12-25T10:00:00+09:00')
  assert.equal(cache.tradedToday(), false, 'Christmas')
  await cache.dispose()
})
