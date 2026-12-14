import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { NaverQuotes } from '../src/main/naver-quotes.ts'
import {
  FundamentalCollector,
  fundamentalDay,
  parseFundamentals,
} from '../src/main/stock-fundamentals.ts'

const response = {
  totalInfos: [
    { code: 'per', key: 'PER', value: '12.34배', valueDesc: '2026.06.' },
    { code: 'eps', key: 'EPS', value: '-1,234원' },
    { code: 'pbr', key: 'PBR', value: 'N/A' },
    { code: 'marketValue', key: '시총', value: '1조 234억' },
  ],
}

test('fundamentals preserve source fields and basis; unavailable values are not zero', () => {
  const data = parseFundamentals('005930', response, 0)
  assert.equal(data.per, 12.34)
  assert.equal(data.eps, -1234)
  assert.equal(data.pbr, null)
  assert.equal(data.fields.per.basis, '2026.06.')
  assert.equal(data.fields.marketValue.value, '1조 234억')
  assert.equal(data.fields.marketValue.numeric, null)
  assert.throws(() => parseFundamentals('005930', { totalInfos: [] }, 0))
  assert.equal(fundamentalDay(Date.parse('2026-11-16T15:00:00Z')), '2026-11-17')
})

test('daily checkpoints survive restart; only failed/missing codes retry and old data survives', async () => {
  const db = new DatabaseSync(':memory:')
  let now = Date.parse('2026-11-16T01:00:00Z')
  const calls: string[] = []
  const failing = new Set(['000660'])
  const naver = new NaverQuotes(
    async (url) => {
      const code = String(url).split('/').at(-2) ?? ''
      calls.push(code)
      return new Response(JSON.stringify(failing.has(code) ? {} : response), {
        headers: { 'content-type': 'application/json' },
      })
    },
    () => now,
    { retries: 0 },
  )
  let collector = new FundamentalCollector(db, naver, () => now)
  collector.configure(['005930', '000660'], true)
  await collector.run()
  assert.equal(calls.length, 2)
  assert.equal(collector.read('005930')?.per, 12.34)
  assert.equal(collector.status().ready, 1)
  assert.equal(collector.status().failed, 1)
  assert.equal(collector.status().saved, 1)
  await collector.run()
  assert.equal(calls.length, 2)
  await collector.close()
  collector = new FundamentalCollector(db, naver, () => now)
  collector.configure(['005930', '000660', '035420'], true)
  await collector.run()
  assert.deepEqual(calls, ['005930', '000660', '035420'])
  now += 60_001
  failing.clear()
  await collector.run()
  assert.equal(calls.at(-1), '000660')
  assert.equal(collector.read('000660')?.per, 12.34)
  now += 86400_000
  assert.equal(collector.status().ready, 0)
  assert.equal(collector.status().saved, 3)
  failing.add('005930')
  await collector.run()
  assert.equal(calls.length, 7)
  assert.equal(collector.read('005930')?.collectedAt, '2026-11-16T01:00:00.000Z')
  assert.equal(collector.read('000660')?.collectedAt, new Date(now).toISOString())
  await collector.close()
  db.close()
})

test('provider cooldown persists across collector restart and prevents subsequent requests', async () => {
  const db = new DatabaseSync(':memory:')
  const now = Date.parse('2026-11-16T01:00:00Z')
  let calls = 0
  const naver = new NaverQuotes(
    async () => {
      calls++
      return new Response('', { status: 429, headers: { 'retry-after': '120' } })
    },
    () => now,
    { retries: 0 },
  )
  let collector = new FundamentalCollector(db, naver, () => now)
  collector.configure(['005930', '000660', '035420'], true)
  await collector.run()
  assert.equal(calls, 1)
  await collector.close()
  collector = new FundamentalCollector(db, naver, () => now)
  collector.configure(['005930', '000660', '035420'], true)
  await collector.run()
  assert.equal(calls, 1)
  await collector.close()
  db.close()
})
