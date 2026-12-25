import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { AccountMonitor } from '../src/main/account-monitor.ts'
import { ForceSellGuard } from '../src/main/force-sell.ts'
import { RationaleStore } from '../src/main/rationale-store.ts'
import type { AccountHolding, AccountOrder, AccountTrade } from '../src/shared/account.ts'
import { kstDate } from '../src/shared/daily-bars.ts'
import { type ForceSellState, forceSellPlan } from '../src/shared/force-sell.ts'
import { lastTradedDay, placedLaterToday } from '../src/shared/market-day.ts'
import { DEFAULT_TRADING_SETTINGS } from '../src/shared/trading-settings.ts'

const at = (day: string, clock: string) => Date.parse(`${day}T${clock}+09:00`)
const THURSDAY = '2026-12-24'
const CHRISTMAS = '2026-12-25'
const SATURDAY = '2026-12-26'
const MONDAY = '2026-12-28'
const SYMBOL = '005930'

function trade(orderNumber: string, time: string, quantity: number, side = 'buy'): AccountTrade {
  return {
    orderNumber,
    symbol: SYMBOL,
    name: '삼성전자',
    side: side as AccountTrade['side'],
    sideText: side === 'buy' ? '매수' : '매도',
    orderPrice: 70000,
    orderQuantity: quantity,
    filledPrice: 70000,
    filledQuantity: quantity,
    remaining: 0,
    status: '체결',
    time,
    venue: 'KRX',
    fee: null,
    tax: null,
  }
}
const held = (quantity: number): AccountHolding[] =>
  quantity
    ? [
        {
          symbol: SYMBOL,
          name: '삼성전자',
          quantity,
          average: 70000,
          price: 69000,
          value: null,
          profit: null,
          returnRate: null,
          weight: null,
        },
      ]
    : []

/** The real account monitor, rationale store and guard, with Kiwoom and the clock faked. */
async function app(t: TestContext, options: { rationale?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-market-day-'))
  let now = at(THURSDAY, '09:35:08')
  const rationales = new RationaleStore(
    join(directory, 'rationales.sqlite'),
    at(THURSDAY, '08:00:00'),
  )
  t.after(async () => {
    await env.monitor.dispose()
    await env.guard.dispose()
    rationales.close()
    await rm(directory, { recursive: true, force: true })
  })
  if (options.rationale !== false)
    rationales.save(
      SYMBOL,
      {
        day: kstDate(now),
        text: '거래대금이 충분하고 전고점을 돌파해 매수 근거가 있다',
        verdict: 'O',
      },
      now,
    )
  const file = join(directory, 'force-sell.json')
  const env = {
    file,
    trades: [] as AccountTrade[],
    openOrders: [] as AccountOrder[],
    quantity: 0,
    /** Days on which quotes show trades. */
    traded: new Set([kstDate(at(THURSDAY, '12:00:00'))]),
    sells: [] as number[],
    enabled: true,
    monitor: undefined as unknown as AccountMonitor,
    guard: undefined as unknown as ForceSellGuard,
    start: async () => {
      await env.monitor?.dispose()
      await env.guard?.dispose()
      const tradedToday = () => env.traded.has(kstDate(now))
      env.monitor = new AccountMonitor(
        join(directory, 'account.json'),
        {
          snapshot: () => ({ connection: { configured: true } }),
          accountParts: async () => ({
            summary: {
              assets: 100_000_000,
              deposit: null,
              purchase: null,
              evaluation: null,
              profit: null,
              returnRate: null,
            },
            holdings: held(env.quantity),
            trades: env.trades,
            openOrders: env.openOrders,
            errors: {},
          }),
        },
        () => now,
        undefined,
        tradedToday,
      )
      await env.monitor.initialize(false)
      env.guard = new ForceSellGuard(file, {
        settings: () => ({
          ...structuredClone(DEFAULT_TRADING_SETTINGS),
          symbols: { buy: 'ready', sell: 'any' },
          forceSell: { enabled: env.enabled },
        }),
        watch: () => ({
          stocks: [SYMBOL],
          ready: [SYMBOL],
          candidates: [],
          rationaleAt: (symbol, placedAt) =>
            placedAt
              ? rationales.atOrder(symbol, placedAt)
              : rationales.today(symbol, now)?.verdict,
          readyBuy: () => ({ status: 'disabled', reason: '' }),
        }),
        sell: async (_symbol, quantity) => {
          env.sells.push(quantity)
          return { status: 'rejected', message: '[2000](571489:장이 열리지않는 날입니다.)' }
        },
        tradedToday,
        now: () => now,
      })
      await env.guard.initialize()
    },
    refresh: async (day: string, clock: string) => {
      now = at(day, clock)
      await env.monitor.refresh()
      await env.guard.check(env.monitor.snapshot())
    },
    set: (day: string, clock: string) => {
      now = at(day, clock)
    },
  }
  await env.start()
  return env
}

test('a buy that met the rules is never sold on the holiday, weekend or trading day after it', async (t) => {
  const env = await app(t)
  env.trades = [trade('0000011', '103506', 100)]
  env.quantity = 100
  await env.refresh(THURSDAY, '10:35:10')
  assert.equal(env.guard.snapshot().checks['11'].violation, undefined)
  // Kiwoom keeps listing Thursday's buys, with no date, through Christmas and the weekend.
  for (const [day, clock] of [
    [CHRISTMAS, '00:00:10'],
    [CHRISTMAS, '08:30:09'],
    [CHRISTMAS, '13:00:00'],
    [SATURDAY, '13:00:00'],
  ]) {
    await env.refresh(day, clock)
    assert.deepEqual(env.guard.snapshot().checks, {}, `${day} ${clock}`)
    assert.equal(env.monitor.snapshot().trades, undefined)
    assert.match(env.monitor.snapshot().priorSession ?? '', /이전 거래일/)
  }
  // Monday trades, but Kiwoom is slow to clear the list, even after 10:35.
  env.traded.add(kstDate(at(MONDAY, '12:00:00')))
  await env.start()
  await env.refresh(MONDAY, '08:30:05')
  await env.refresh(MONDAY, '11:00:00')
  env.trades = []
  await env.refresh(MONDAY, '11:00:10')
  assert.deepEqual(env.sells, [])
  assert.equal(env.guard.snapshot().carried, undefined)
  // A real Monday buy without a rationale is still caught, and only those shares.
  env.trades = [trade('0000077', '110100', 10)]
  env.quantity = 110
  await env.refresh(MONDAY, '11:01:05')
  assert.deepEqual(env.sells, [10])
})

test('an app first opened on a holiday afternoon does not take the last session for today', async (t) => {
  const env = await app(t)
  env.trades = [trade('0000011', '103506', 100)]
  env.quantity = 100
  // No memory of Thursday, and 10:35 is already past: only the missing market trades tell.
  await env.refresh(CHRISTMAS, '13:00:00')
  assert.deepEqual(env.guard.snapshot().checks, {})
  assert.match(env.monitor.snapshot().priorSession ?? '', /휴장일/)
  assert.equal(env.monitor.snapshot().holdings?.[0].quantity, 100)
  assert.deepEqual(env.sells, [])
  // Even if Kiwoom repeats that list into Monday afternoon, it was already listed on Christmas.
  env.traded.add(kstDate(at(MONDAY, '12:00:00')))
  await env.start()
  await env.refresh(MONDAY, '13:00:00')
  assert.deepEqual(env.guard.snapshot().checks, {})
  assert.deepEqual(env.sells, [])
})

test('shares wrongly carried by an older version are discarded', async (t) => {
  const env = await app(t)
  env.quantity = 100
  const left = [{ symbol: SYMBOL, name: '삼성전자', quantity: 100 }]
  const wrong = {
    orderNumber: '0000011',
    symbol: SYMBOL,
    name: '삼성전자',
    time: '103506',
    source: 'external',
    enforced: true,
    violation: { code: 'READY_BUY_REQUIRED', message: '' },
  }
  const write = (day: string, extra: Partial<ForceSellState>) =>
    writeFile(env.file, JSON.stringify({ day, checks: { 11: wrong }, sells: [], ...extra }))
  // The file as it stood on Christmas, opened on Monday; and as it would stand on Saturday.
  await write('20261225', { left })
  env.set(MONDAY, '08:00:00')
  env.traded.add('20261228')
  await env.start()
  await env.refresh(MONDAY, '08:30:05')
  assert.equal(env.guard.snapshot().carried, undefined)
  await write('20261226', { left, carried: left })
  env.set(SATURDAY, '12:00:00')
  await env.start()
  assert.equal(env.guard.snapshot().carried, undefined)
  assert.deepEqual(env.guard.snapshot().checks, {})
  assert.deepEqual(env.sells, [])
  await env.refresh(MONDAY, '08:30:05')
  assert.deepEqual(env.sells, [])
})

test('real violations left unsold wait through the holiday and sell on the next trading day', async (t) => {
  const env = await app(t, { rationale: false })
  env.trades = [trade('0400000', '163000', 5)]
  env.quantity = 105
  await env.refresh(THURSDAY, '16:30:05')
  assert.equal(env.guard.snapshot().left?.[0].quantity, 5)
  await env.refresh(CHRISTMAS, '09:00:00')
  await env.refresh(CHRISTMAS, '10:00:00')
  assert.deepEqual(env.sells, [], 'no order is sent on a closed day')
  assert.match(env.guard.snapshot().waiting ?? '', /거래가 확인되면/)
  await env.guard.dispose()
  assert.equal(JSON.parse(await readFile(env.file, 'utf8')).carried[0].quantity, 5)
  env.traded.add('20261228')
  env.trades = []
  await env.refresh(MONDAY, '09:00:05')
  assert.deepEqual(env.sells, [5])
  // Switching the rule off on a closed day drops what was carried.
  const off = await app(t, { rationale: false })
  off.trades = [trade('0400000', '163000', 5)]
  off.quantity = 5
  await off.refresh(THURSDAY, '16:30:05')
  off.enabled = false
  await off.refresh(CHRISTMAS, '09:00:00')
  off.enabled = true
  off.traded.add('20261228')
  off.trades = []
  await off.refresh(MONDAY, '09:00:05')
  assert.deepEqual(off.sells, [])
})

test('carried shares sold while the app was closed are not replaced by a new buy', () => {
  const carried = [{ symbol: SYMBOL, name: '삼성전자', quantity: 100 }]
  const plan = (trades: AccountTrade[], quantity: number) =>
    forceSellPlan({ trades, openOrders: [], holdings: held(quantity), checks: {}, carried })
  // Sold in full after the last check; the 100 held now were all bought today.
  assert.deepEqual(plan([trade('1', '093000', 100)], 100), [])
  // 40 of them are still there next to today's 100.
  assert.equal(plan([trade('1', '093000', 100)], 140)[0].quantity, 40)
  assert.equal(plan([], 100)[0].quantity, 100)
  assert.equal(plan([trade('2', '091000', 30, 'sell')], 70)[0].quantity, 70)
})

test('the last traded day comes from actual trade times, not the calendar', () => {
  const now = at(CHRISTMAS, '10:06:50')
  const quotes = (count: number, quoteAt: string | null, after?: string) =>
    Array.from({ length: count }, () => ({
      quoteAt,
      ...(after ? { afterHours: { quoteAt: after } } : {}),
    }))
  const thursday = quotes(50, '2026-12-24T20:00:00+09:00')
  assert.equal(lastTradedDay(thursday, now), '20261224')
  // A stray or future timestamp does not open the market.
  assert.equal(
    lastTradedDay([...thursday, ...quotes(3, '2026-12-25T09:00:00+09:00')], now),
    '20261224',
  )
  assert.equal(
    lastTradedDay([...thursday, ...quotes(50, '2026-12-25T15:30:00+09:00')], now),
    '20261224',
  )
  // NXT pre-market trades count before KRX opens.
  assert.equal(
    lastTradedDay(
      quotes(50, '2026-12-24T15:30:00+09:00', '2026-12-28T08:00:01.000000+09:00'),
      at(MONDAY, '08:00:05'),
    ),
    '20261228',
  )
  assert.equal(lastTradedDay(quotes(50, null), now), undefined)
  assert.equal(placedLaterToday('103506', at(CHRISTMAS, '08:30:09')), true)
  assert.equal(placedLaterToday('083010', at(CHRISTMAS, '08:30:09')), false)
  assert.equal(placedLaterToday('', now), false)
})
