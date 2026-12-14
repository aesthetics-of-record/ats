import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { BrokerBridge } from '../src/main/broker/bridge.ts'
import type { BrokerService } from '../src/main/broker/service.ts'
import { StockCache } from '../src/main/stock-cache.ts'
import { parseQuoteSymbols, type StockQuotesResult } from '../src/shared/stock-cache.ts'

const require = createRequire(import.meta.url)
const { parseArgs, run } = require('../resources/cli/ats.cjs') as {
  parseArgs: (args: string[]) => { market: { symbols: string[] }; json: boolean }
  run: (
    args: string[],
    env: Record<string, string>,
  ) => Promise<{ result: StockQuotesResult & { ok: boolean }; exitCode: number }>
}
const exec = promisify(execFile)
const NOW = Date.parse('2026-11-12T10:00:00+09:00')

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats batch quotes '))
  let now = NOW
  let calls = 0
  const row = (itemCode: string, stockName: string) => ({
    itemCode,
    stockName,
    closePriceRaw: '123400',
    compareToPreviousClosePriceRaw: '-100',
    fluctuationsRatio: '-0.08',
    accumulatedTradingVolumeRaw: '123',
    accumulatedTradingValueRaw: '45600000',
    marketValueRaw: '9000000000',
    localTradedAt: '2026-11-12T09:59:00+09:00',
  })
  const fetcher = (async (input: string | URL | Request) => {
    calls++
    const path = new URL(String(input)).pathname
    const stocks = path.endsWith('/KOSPI')
      ? [row('005930', '삼성전자'), row('000660', 'SK하이닉스'), row('000001', '동명종목')]
      : path.endsWith('/KOSDAQ')
        ? [row('000002', '동명종목')]
        : [row('0106J0', '테스트 ETF')]
    return Response.json({ stocks, totalCount: stocks.length })
  }) as typeof fetch
  const cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { spacing: 0, realtime: false, concurrency: 1, retries: 0 },
  )
  await cache.initialize(false)
  t.after(async () => {
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    cache,
    calls: () => calls,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('multi-symbol CLI validates arguments, preserves exact names and rejects unrelated flags', () => {
  assert.deepEqual(parseArgs(['market', 'quotes', '삼성전자', '000660', '테스트 ETF', '--json']), {
    market: { symbols: ['삼성전자', '000660', '테스트 ETF'] },
    json: true,
  })
  for (const args of [
    ['market', 'quotes'],
    ['market', 'quotes', '005930', '--venue', 'SOR'],
    ['market', 'quotes', '005930', '--limit', '2'],
    ['market', 'quotes', ''],
    ['market', 'quotes', 'a'.repeat(101)],
    ['market', 'quotes', ...Array(201).fill('005930')],
  ])
    assert.throws(() => parseArgs(args))
  for (const value of [null, [], '005930', [123], ['a\nb'], Array(201).fill('005930')])
    assert.throws(() => parseQuoteSymbols(value))
  assert.deepEqual(parseQuoteSymbols([' 삼성전자 ', '삼성전자']), ['삼성전자'])
})

test('batch reads resolve codes/names locally, preserve units/time and report missing or ambiguous matches', async (t) => {
  const { cache, calls, advance } = await fixture(t)
  const empty = cache.quotes(['삼성전자'])
  assert.deepEqual(empty.data, [])
  assert.deepEqual(empty.missing, ['삼성전자'])
  assert.equal(empty.stale, true)
  assert.equal(calls(), 0)
  await cache.refresh()
  assert.equal(calls(), 3)
  const result = cache.quotes(['삼성전자', '005930', '000660', '0106j0', '동명종목', '없는종목'])
  assert.deepEqual(
    result.data.map((row) => row.code),
    ['005930', '000660', '0106J0'],
  )
  assert.deepEqual(result.missing, ['없는종목'])
  assert.deepEqual(
    result.ambiguous[0].matches.map((row) => row.code),
    ['000001', '000002'],
  )
  assert.equal(result.data[0].tradeValue, 45600000)
  assert.equal(result.data[0].marketCap, 9000000000)
  assert.equal(result.data[0].ratio, -0.08)
  assert.equal(result.units.tradeValue, 'KRW')
  assert.equal(result.marketBasis, 'provider')
  assert.equal(result.data[0].quoteAt, '2026-11-12T09:59:00+09:00')
  assert.equal(result.cacheOnly, true)
  assert.equal(result.stale, false)
  for (let i = 0; i < 100; i++) cache.quotes(['005930', 'SK하이닉스'])
  assert.equal(calls(), 3)
  advance(5 * 60_000)
  const old = cache.quotes(['005930'])
  assert.equal(old.stale, true)
  assert.equal(old.cacheAgeSeconds, 300)
  assert.equal(old.updatedAt, result.updatedAt)
  assert.notEqual(old.servedAt, result.servedAt)
  await cache.setEnabled(false)
  const disabled = cache.quotes(['005930'])
  assert.equal(disabled.enabled, false)
  assert.deepEqual(disabled.data, [])
  assert.equal(disabled.stale, true)
  assert.equal(calls(), 3)
})

test('authenticated batch CLI works without broker keys and never reaches Kiwoom routes', async (t) => {
  const { cache, calls } = await fixture(t)
  await cache.refresh()
  let brokerCalls = 0
  const unavailable = {
    query: () => {
      brokerCalls++
      throw new Error('Broker must not run')
    },
  } as unknown as BrokerService
  const bridge = new BrokerBridge(unavailable, cache)
  await bridge.start()
  t.after(() => bridge.close())
  const result = await run(
    ['market', 'quotes', '삼성전자', '000660', '--json'],
    bridge.environment(),
  )
  assert.equal(result.exitCode, 0)
  assert.equal(result.result.ok, true)
  assert.equal(result.result.data.length, 2)
  const child = await exec(
    process.execPath,
    [
      fileURLToPath(new URL('../resources/cli/ats.cjs', import.meta.url)),
      'market',
      'quotes',
      '테스트 ETF',
      '--json',
    ],
    { env: { ...process.env, ...bridge.environment() } },
  )
  assert.equal(JSON.parse(child.stdout).data[0].code, '0106J0')
  const request = (body: unknown, auth = true) =>
    fetch(`${bridge.url}/market/quotes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(auth ? { Authorization: `Bearer ${bridge.token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  assert.equal((await request({ symbols: ['005930'] }, false)).status, 403)
  const maximum = await request({
    symbols: Array.from({ length: 200 }, (_, i) => `미등록 종목 ${i}`),
  })
  assert.equal(maximum.status, 200)
  assert.equal(((await maximum.json()) as StockQuotesResult).missing.length, 200)
  for (const invalid of [
    { symbols: [] },
    { symbols: ['005930'], refresh: true },
    { symbols: Array(201).fill('005930') },
    [],
  ]) {
    const response = await request(invalid)
    assert.equal(response.status, 400)
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'INVALID_INPUT',
    )
  }
  assert.equal(calls(), 3)
  assert.equal(brokerCalls, 0)
})
