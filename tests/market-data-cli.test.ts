import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { BrokerBridge } from '../src/main/broker/bridge.ts'
import type { BrokerService } from '../src/main/broker/service.ts'
import type { DailyService } from '../src/main/daily-service.ts'
import type { StockCache } from '../src/main/stock-cache.ts'

const { parseArgs, run } = createRequire(import.meta.url)('../resources/cli/ats.cjs')
test('market CLI routes date ranges, fundamentals and collection status without broker calls', async () => {
  const servedAt = '2026-11-16T02:00:00.000Z'
  const queries: unknown[] = []
  const cache = {
    quotes: (symbols: string[]) => {
      assert.deepEqual(symbols, ['삼성전자', '000660'])
      return {
        enabled: true,
        servedAt,
        missing: [],
        ambiguous: [],
        data: [
          {
            code: '005930',
            name: '삼성전자',
            market: 'KOSPI',
            fundamentals: { collectedAt: servedAt, per: 12, fields: {} },
          },
          { code: '000660', name: 'SK하이닉스', market: 'KOSPI' },
        ],
      }
    },
    collectionStatus: () => ({
      quotes: { enabled: true, count: 2 },
      fundamentals: { total: 2, saved: 1, ready: 1, failed: 0 },
    }),
  } as unknown as StockCache
  const daily = {
    query: async (query: unknown) => {
      queries.push(query)
      return { status: { total: 2, ready: 1 }, data: [], servedAt, truncated: false }
    },
  } as unknown as DailyService
  const bridge = new BrokerBridge({} as BrokerService, cache, daily)
  await bridge.start()
  try {
    const result = await run(
      ['market', 'fundamentals', '삼성전자', '000660', '--json'],
      bridge.environment(),
    )
    assert.equal(result.exitCode, 0)
    assert.equal(result.result.data[0].fundamentals.per, 12)
    assert.equal(result.result.data[0].stale, false)
    assert.equal(result.result.data[1].ready, false)
    assert.equal(result.result.data[1].fundamentals, null)
    const status = await run(['market', 'status', '--json'], bridge.environment())
    assert.equal(status.result.fundamentals.ready, 1)
    assert.equal(status.result.daily.total, 2)
    const bars = await run(
      [
        'market',
        'daily',
        '005930',
        '--from',
        '20260101',
        '--to',
        '20261031',
        '--series',
        'KRX_NXT',
        '--limit',
        '20000',
        '--json',
      ],
      bridge.environment(),
    )
    assert.equal(bars.exitCode, 0)
    assert.deepEqual(queries.at(-1), {
      kind: 'history',
      code: '005930',
      from: '20260101',
      to: '20261031',
      series: 'KRX_NXT',
      limit: 20000,
    })
    const invalid = await fetch(`${bridge.url}/market/status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ secret: true }),
    })
    assert.equal(((await invalid.json()) as { ok: boolean }).ok, false)
    for (const args of [
      ['market', 'status', '005930'],
      ['market', 'fundamentals'],
      ['market', 'fundamentals', '005930', '--venue', 'KRX'],
      ['market', 'daily', '005930', '--from', '20260230'],
    ])
      assert.throws(() => parseArgs(args))
  } finally {
    await bridge.close()
  }
})
