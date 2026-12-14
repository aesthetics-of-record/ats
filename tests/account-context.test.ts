import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { AccountMonitor } from '../src/main/account-monitor.ts'
import { WatchlistService } from '../src/main/watchlist-service.ts'
import {
  type AccountSnapshot,
  parseBalance,
  parseOpenOrders,
  parseTrades,
} from '../src/shared/account.ts'
import { DEFAULT_CONTEXT, parseContextSettings } from '../src/shared/market-context.ts'

const NOW = Date.parse('2026-11-26T10:00:00+09:00')

test('Kiwoom account rows are normalized and empty rows dropped', () => {
  const balance = parseBalance({
    day_stk_asst: '000010000000',
    dbst_bal: '2000000',
    tot_buy_amt: '7800000',
    tot_evlt_amt: '8000000',
    tot_evltv_prft: '+200000',
    tot_prft_rt: '2.56',
    day_bal_rt: [
      {
        stk_cd: 'A005930',
        stk_nm: '삼성전자',
        rmnd_qty: '000000010',
        buy_uv: '70000',
        cur_prc: '-71500',
        evlt_amt: '715000',
        evltv_prft: '+15000',
        prft_rt: '+2.14',
        evlt_wght: '8.9',
      },
      { stk_cd: '000660', stk_nm: 'SK하이닉스', rmnd_qty: '0' },
    ],
  })
  assert.equal(balance.summary.assets, 10_000_000)
  assert.equal(balance.summary.profit, 200_000)
  assert.deepEqual(balance.holdings, [
    {
      symbol: '005930',
      name: '삼성전자',
      quantity: 10,
      average: 70000,
      // Kiwoom prefixes prices with a direction sign; the price itself is positive.
      price: 71500,
      value: 715000,
      profit: 15000,
      returnRate: 2.14,
      weight: 8.9,
    },
  ])
  const trades = parseTrades([
    {
      ord_no: '0000002',
      stk_cd: '000660_AL',
      stk_nm: 'SK하이닉스',
      io_tp_nm: '-매도',
      ord_pric: '1100000',
      ord_qty: '5',
      cntr_pric: '1100000',
      cntr_qty: '5',
      oso_qty: '0',
      ord_stt: '체결',
      ord_tm: '101500',
      stex_tp_txt: 'KRX',
    },
    {
      ord_no: '0000001',
      stk_cd: '005930',
      stk_nm: '삼성전자',
      io_tp_nm: '+매수',
      cntr_pric: '71200',
      cntr_qty: '10',
      ord_tm: '091203',
    },
    { ord_no: '0000003', stk_cd: '005930', io_tp_nm: '+매수', cntr_qty: '0', ord_tm: '093000' },
  ])
  assert.deepEqual(
    trades.map((trade) => [trade.time, trade.side, trade.symbol, trade.filledQuantity]),
    [
      ['091203', 'buy', '005930', 10],
      ['101500', 'sell', '000660', 5],
    ],
  )
  const open = parseOpenOrders([
    {
      ord_no: '3',
      stk_cd: 'A035420',
      stk_nm: 'NAVER',
      io_tp_nm: '+매수',
      ord_pric: '200000',
      ord_qty: '3',
      oso_qty: '2',
      tm: '100500',
    },
    { ord_no: '4', stk_cd: '035420', io_tp_nm: '+매수', oso_qty: '0' },
  ])
  assert.deepEqual(
    open.map((order) => [order.symbol, order.side, order.remaining]),
    [['035420', 'buy', 2]],
  )
})

async function monitor(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-account-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'account-snapshot.json')
  let now = NOW
  let calls = 0
  let configured = true
  let failTrades = false
  let quantity = 10
  const broker = {
    snapshot: () => ({ connection: { configured } }),
    accountParts: async () => {
      calls++
      return {
        summary: {
          assets: 10_000_000,
          deposit: 1,
          purchase: 1,
          evaluation: 1,
          profit: 0,
          returnRate: 0,
        },
        holdings: [
          {
            symbol: '005930',
            name: '삼성전자',
            quantity,
            average: 70000,
            price: 71000,
            value: null,
            profit: null,
            returnRate: null,
            weight: null,
          },
        ],
        trades: failTrades ? undefined : [],
        openOrders: [],
        errors: failTrades ? { trades: '조회 제한' } : {},
      }
    },
  }
  const start = async () => {
    const service = new AccountMonitor(file, broker, () => now)
    await service.initialize(false)
    return service
  }
  return {
    file,
    start,
    calls: () => calls,
    set: (value: {
      configured?: boolean
      failTrades?: boolean
      quantity?: number
      advance?: number
    }) => {
      configured = value.configured ?? configured
      failTrades = value.failTrades ?? failTrades
      quantity = value.quantity ?? quantity
      now += value.advance ?? 0
    },
  }
}

test('account monitor refreshes every part, keeps the last good value of a failed part, and persists', async (t) => {
  const env = await monitor(t)
  const service = await env.start()
  await service.refresh()
  let state: AccountSnapshot = service.snapshot()
  assert.equal(state.holdings?.[0].quantity, 10)
  assert.deepEqual(state.trades, [])
  assert.ok(state.updated.trades)
  env.set({ failTrades: true, quantity: 12, advance: 10_000 })
  await service.refresh()
  state = service.snapshot()
  assert.equal(state.holdings?.[0].quantity, 12)
  assert.deepEqual(state.trades, [], 'previous trades kept')
  assert.equal(state.errors.trades, '조회 제한')
  // No broker connection: no request, last values stay, reason recorded.
  env.set({ configured: false })
  const before = env.calls()
  await service.refresh()
  assert.equal(env.calls(), before)
  assert.match(service.snapshot().idle ?? '', /연결/)
  await service.dispose()
  const saved = JSON.parse(await readFile(env.file, 'utf8')) as AccountSnapshot
  assert.equal(saved.holdings?.[0].quantity, 12)
  const restored = await env.start()
  assert.equal(restored.snapshot().holdings?.[0].quantity, 12)
  // A new trading day drops executions and open orders but keeps holdings.
  env.set({ advance: 86_400_000 })
  const next = restored.snapshot()
  assert.equal(next.day, '20261127')
  assert.equal(next.trades, undefined)
  assert.equal(next.openOrders, undefined)
  assert.equal(next.holdings?.[0].quantity, 12)
  await restored.dispose()
})

test('the latest full inquiry ranking is kept with change and rank movement', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-ranking-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rows = [
    {
      stk_cd: '000660',
      stk_nm: 'SK하이닉스',
      bigd_rank: '2',
      base_comp_chgr: '1.50',
      base_comp_sign: '5',
      rank_chg: '1',
      rank_chg_sign: '5',
      dt: '20261126',
      tm: '100000',
    },
    {
      stk_cd: 'A005930',
      stk_nm: '삼성전자',
      bigd_rank: '1',
      base_comp_chgr: '+2.30',
      base_comp_sign: '2',
      rank_chg: '3',
      rank_chg_sign: '2',
    },
    {
      stk_cd: '035420',
      stk_nm: 'NAVER',
      bigd_rank: '12',
      base_comp_chgr: '0.00',
      base_comp_sign: '3',
    },
  ]
  const market = {
    snapshot: () => ({ connection: { configured: true } }),
    watchRanking: async () => rows,
  }
  const service = new WatchlistService(
    join(directory, 'watchlist.json'),
    market,
    () => {},
    () => NOW,
  )
  await service.initialize(false)
  await service.tick()
  const ranking = service.snapshot().ranking
  assert.equal(ranking?.sourceAt, '20261126100000')
  assert.deepEqual(ranking?.items, [
    { rank: 1, symbol: '005930', name: '삼성전자', ratio: 2.3, rankChange: 3 },
    { rank: 2, symbol: '000660', name: 'SK하이닉스', ratio: -1.5, rankChange: -1 },
    { rank: 12, symbol: '035420', name: 'NAVER', ratio: 0, rankChange: null },
  ])
  // Candidates still use only the top five.
  assert.deepEqual(
    service
      .snapshot()
      .candidates.map((item) => item.symbol)
      .sort(),
    ['000660', '005930'],
  )
  await service.dispose()
})

test('context settings saved before account and ranking options load with defaults', () => {
  const old = {
    include: {
      principles: true,
      marketNote: false,
      comments: true,
      quotes: true,
      dailyStats: true,
      minutes: 'summary',
      candidates: true,
      globalMarket: false,
    },
    attach: { watchlistOnMention: true, principles: false, globalMarket: true },
  }
  const parsed = parseContextSettings(old)
  assert.equal(parsed.include.marketNote, false)
  assert.equal(parsed.include.holdings, true)
  assert.equal(parsed.include.trades, true)
  assert.equal(parsed.include.ranking, true)
  assert.equal(parsed.include.minuteSize, 1)
  assert.throws(() => parseContextSettings({ ...old, include: { ...old.include, unknown: true } }))
  assert.throws(() => parseContextSettings({ ...DEFAULT_CONTEXT, include: 'all' }))
})
