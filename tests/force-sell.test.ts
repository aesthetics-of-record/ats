import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { ForceSellGuard } from '../src/main/force-sell.ts'
import type {
  AccountHolding,
  AccountOrder,
  AccountSnapshot,
  AccountTrade,
} from '../src/shared/account.ts'
import { BrokerError } from '../src/shared/broker.ts'
import {
  type BuyCheck,
  forceSellPlan,
  judgeBuy,
  ruleBreakingShares,
  type SellRoute,
  sellRoute,
} from '../src/shared/force-sell.ts'
import type { OrderReceipt } from '../src/shared/orders.ts'
import {
  DEFAULT_TRADING_SETTINGS,
  type TradingSettingsInput,
  type WatchScope,
} from '../src/shared/trading-settings.ts'

const at = (clock: string, day = '2026-11-27') => Date.parse(`${day}T${clock}+09:00`)

function trade(
  orderNumber: string,
  symbol: string,
  side: 'buy' | 'sell',
  time: string,
  filledQuantity: number,
  sideText = side === 'buy' ? '매수' : '매도',
): AccountTrade {
  return {
    orderNumber,
    symbol,
    name: symbol === '005930' ? '삼성전자' : symbol === '000660' ? 'SK하이닉스' : symbol,
    side,
    sideText,
    orderPrice: null,
    orderQuantity: filledQuantity,
    filledPrice: 1000,
    filledQuantity,
    remaining: 0,
    status: '체결',
    time,
    venue: 'KRX',
    fee: null,
    tax: null,
  }
}
function openSell(orderNumber: string, symbol: string, time: string, remaining: number) {
  return {
    orderNumber,
    symbol,
    name: symbol,
    side: 'sell',
    sideText: '매도',
    price: 1000,
    quantity: remaining,
    remaining,
    status: '접수',
    time,
    venue: 'KRX',
  } satisfies AccountOrder
}
function holding(symbol: string, quantity: number): AccountHolding {
  return {
    symbol,
    name: symbol,
    quantity,
    average: null,
    price: null,
    value: null,
    profit: null,
    returnRate: null,
    weight: null,
  }
}
const rules = (overrides: Partial<TradingSettingsInput> = {}): TradingSettingsInput => ({
  ...structuredClone(DEFAULT_TRADING_SETTINGS),
  symbols: { buy: 'watchlist', sell: 'any' },
  buyWindow: { enabled: true, start: '09:00', end: '10:00' },
  forceSell: { enabled: true },
  ...overrides,
})
const enforced = (symbol: string, orderNumber: string): BuyCheck => ({
  orderNumber,
  symbol,
  name: symbol,
  time: '100500',
  source: 'external',
  enforced: true,
  violation: { code: 'BUY_OUTSIDE_WINDOW', message: '' },
})

test('external buys inside a second buy period do not trigger a forced sale', () => {
  const settings = rules({
    buyWindow: {
      enabled: true,
      start: '09:00',
      end: '10:00',
      additional: [{ start: '15:00', end: '15:20' }],
    },
  })
  const watch = { stocks: ['005930'], ready: [], candidates: [] }
  const violation = (time: string) =>
    judgeBuy(trade('1', '005930', 'buy', time, 5), settings, watch, undefined)?.violation?.code
  assert.equal(violation('145959'), 'BUY_OUTSIDE_WINDOW')
  assert.equal(violation('150000'), undefined)
  assert.equal(violation('151959'), undefined)
  assert.equal(violation('152000'), 'BUY_OUTSIDE_WINDOW')
})

test('a buy is judged at its order time against the window and the buy scope', () => {
  const watch = { stocks: ['005930'], ready: [], candidates: [] }
  const judge = (item: AccountTrade, settings = rules()) =>
    judgeBuy(item, settings, watch, undefined)
  // Inside the window and on the watchlist: no violation, even when seen hours later.
  assert.equal(judge(trade('1', '005930', 'buy', '095959', 5))?.violation, undefined)
  // Order time decides: 10:00:00 is past the window (end exclusive), 08:59 is before it.
  assert.equal(
    judge(trade('2', '005930', 'buy', '100000', 5))?.violation?.code,
    'BUY_OUTSIDE_WINDOW',
  )
  assert.equal(judge(trade('3', '005930', 'buy', '085900', 5))?.enforced, true)
  // Off the watchlist inside the window.
  assert.equal(
    judge(trade('4', '000660', 'buy', '093000', 5))?.violation?.code,
    'SYMBOL_NOT_ALLOWED',
  )
  // Watchlist not loaded yet: judged later rather than guessed.
  assert.equal(
    judgeBuy(trade('5', '000660', 'buy', '093000', 5), rules(), undefined, undefined),
    undefined,
  )
  // With buy scope 'any' only the window applies, and no watchlist is needed.
  const any = rules({ symbols: { buy: 'any', sell: 'any' } })
  assert.equal(
    judgeBuy(trade('6', '000660', 'buy', '093000', 5), any, undefined, undefined)?.violation,
    undefined,
  )
  assert.equal(
    judgeBuy(trade('6', '000660', 'buy', '103000', 5), any, undefined, undefined)?.violation?.code,
    'BUY_OUTSIDE_WINDOW',
  )
  // Violations are recorded but not sold while forced selling is off, or for credit buys.
  const off = judge(
    trade('7', '005930', 'buy', '140000', 5),
    rules({ forceSell: { enabled: false } }),
  )
  assert.equal(off?.violation?.code, 'BUY_OUTSIDE_WINDOW')
  assert.equal(off?.enforced, false)
  const credit = judge(trade('8', '005930', 'buy', '140000', 5, '매수신용'))
  assert.equal(credit?.enforced, false)
  assert.match(credit?.note ?? '', /신용/)
})

test('the plan sells only rule-breaking shares that no later sell has closed', () => {
  const checks = { '11': enforced('005930', '11') }
  const plan = (
    trades: AccountTrade[],
    holdings: AccountHolding[],
    openOrders: AccountOrder[] = [],
  ) => forceSellPlan({ trades, holdings, openOrders, checks })
  // 50 shares held from earlier days plus 10 bought outside the window: sell 10, keep 50.
  assert.deepEqual(
    plan([trade('0000011', '005930', 'buy', '100500', 10)], [holding('005930', 60)]),
    [{ symbol: '005930', name: '삼성전자', quantity: 10 }],
  )
  // A legitimate buy in the same symbol is never sold.
  assert.deepEqual(
    plan(
      [trade('10', '005930', 'buy', '090500', 7), trade('11', '005930', 'buy', '100500', 10)],
      [holding('005930', 17)],
    ),
    [{ symbol: '005930', name: '삼성전자', quantity: 10 }],
  )
  // A sell placed before the violating buy sold older shares; one after it closes the violation.
  assert.deepEqual(
    plan(
      [trade('9', '005930', 'sell', '093000', 20), trade('11', '005930', 'buy', '100500', 10)],
      [holding('005930', 40)],
    )[0]?.quantity,
    10,
  )
  assert.deepEqual(
    plan(
      [trade('11', '005930', 'buy', '100500', 10), trade('12', '005930', 'sell', '101000', 4)],
      [holding('005930', 56)],
    )[0]?.quantity,
    6,
  )
  // A pending sell (ours or the user's) already covers the shares.
  assert.deepEqual(
    plan(
      [trade('11', '005930', 'buy', '100500', 10)],
      [holding('005930', 10)],
      [openSell('13', '005930', '100510', 10)],
    ),
    [],
  )
  // Never more than the shares held and free to sell.
  assert.deepEqual(
    plan([trade('11', '005930', 'buy', '100500', 10)], [holding('005930', 3)])[0]?.quantity,
    3,
  )
  assert.deepEqual(plan([trade('11', '005930', 'buy', '100500', 10)], []), [])
})

interface Harness {
  guard: ForceSellGuard
  sells: { symbol: string; quantity: number; route?: SellRoute }[]
  /** Stocks that trade on NXT. */
  nxt: Set<string>
  setNow: (value: number) => void
  settings: TradingSettingsInput
  watch: WatchScope | undefined
  receipt: (symbol: string) => OrderReceipt | Error
  /** Order numbers ATS sent itself, and whether one is being sent. */
  fromApp: Set<string>
  sending: boolean
  restart: () => Promise<ForceSellGuard>
}
async function harness(t: TestContext, start = at('09:30:00')): Promise<Harness> {
  const directory = await mkdtemp(join(tmpdir(), 'ats-force-sell-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let now = start
  const state: Harness = {
    guard: undefined as unknown as ForceSellGuard,
    sells: [],
    nxt: new Set(),
    setNow: (value) => {
      now = value
    },
    settings: rules(),
    watch: { stocks: ['005930'], ready: [], candidates: [] },
    receipt: () => ({
      status: 'accepted',
      orderNumber: '0000099',
      message: '주문이 접수되었습니다.',
    }),
    fromApp: new Set(),
    sending: false,
    restart: async () => {
      await state.guard?.dispose()
      const guard = new ForceSellGuard(join(directory, 'force-sell.json'), {
        settings: () => state.settings,
        watch: () => state.watch,
        sell: async (symbol, quantity, _requestId, route) => {
          const result = state.receipt(symbol)
          if (result instanceof Error) throw result
          state.sells.push({ symbol, quantity, ...(route === 'krx-market' ? {} : { route }) })
          return result
        },
        nxt: (symbol) => state.nxt.has(symbol),
        sentByApp: (orderNumber) => state.fromApp.has(orderNumber),
        sending: () => state.sending,
        now: () => now,
      })
      await guard.initialize()
      state.guard = guard
      return guard
    },
  }
  await state.restart()
  return state
}
/** A fresh account snapshot at the harness clock. */
function account(
  now: number,
  trades: AccountTrade[],
  holdings: AccountHolding[],
  openOrders: AccountOrder[] = [],
  assets = 10_000_000,
): AccountSnapshot {
  const stamp = new Date(now).toISOString()
  return {
    day: new Date(now + 9 * 3_600_000).toISOString().slice(0, 10).replaceAll('-', ''),
    summary: {
      assets,
      deposit: null,
      purchase: null,
      evaluation: null,
      profit: null,
      returnRate: null,
    },
    trades,
    holdings,
    openOrders,
    updated: { holdings: stamp, trades: stamp, openOrders: stamp },
    errors: {},
  }
}

test('shares bought inside the rules are kept past the window and into the next day', async (t) => {
  const h = await harness(t)
  const morning = [trade('1', '005930', 'buy', '093000', 10)]
  await h.guard.check(account(at('09:30:10'), morning, [holding('005930', 10)]))
  // Holding past the window is not a violation.
  h.setNow(at('14:00:00'))
  await h.guard.check(account(at('14:00:00'), morning, [holding('005930', 10)]))
  // Next day: yesterday's executions are gone and the holding stays.
  h.setNow(at('09:30:00', '2026-11-30'))
  await h.guard.check(account(at('09:30:00', '2026-11-30'), [], [holding('005930', 10)]))
  assert.deepEqual(h.sells, [])
  assert.deepEqual(h.guard.snapshot().checks, {})
})

test('a buy outside the window or off the watchlist is market-sold once', async (t) => {
  const h = await harness(t, at('10:20:05'))
  const trades = [
    trade('1', '005930', 'buy', '093000', 10),
    trade('2', '005930', 'buy', '102000', 3),
    trade('3', '000660', 'buy', '095000', 2),
  ]
  const holdings = [holding('005930', 13), holding('000660', 2)]
  await h.guard.check(account(at('10:20:05'), trades, holdings))
  assert.deepEqual(h.sells, [
    { symbol: '005930', quantity: 3 },
    { symbol: '000660', quantity: 2 },
  ])
  const state = h.guard.snapshot()
  assert.equal(state.sells.length, 2)
  assert.equal(state.sells[0].status, 'accepted')
  assert.equal(state.checks['1'].violation, undefined)
  assert.equal(state.checks['2'].violation?.code, 'BUY_OUTSIDE_WINDOW')
  assert.equal(state.checks['3'].violation?.code, 'SYMBOL_NOT_ALLOWED')
  // The next refresh still lists the orders as unseen: no duplicate within the retry delay.
  h.setNow(at('10:20:15'))
  await h.guard.check(account(at('10:20:15'), trades, holdings))
  assert.equal(h.sells.length, 2)
  // Once the sells are filled the plan is empty, and stays so after the delay.
  const sold = [
    ...trades,
    trade('99', '005930', 'sell', '102006', 3),
    trade('98', '000660', 'sell', '102006', 2),
  ]
  h.setNow(at('10:25:00'))
  await h.guard.check(account(at('10:25:00'), sold, [holding('005930', 10)]))
  assert.equal(h.sells.length, 2)
})

test('verdicts are fixed when a buy is first seen and survive edits and restarts', async (t) => {
  const h = await harness(t, at('09:30:10'))
  const trades = [trade('1', '005930', 'buy', '093000', 10)]
  await h.guard.check(account(at('09:30:10'), trades, [holding('005930', 10)]))
  // Removing the stock from the watchlist and narrowing the window later changes nothing.
  h.watch = { stocks: [], ready: [], candidates: [] }
  h.settings = rules({ buyWindow: { enabled: true, start: '09:00', end: '09:10' } })
  await h.restart()
  h.setNow(at('11:00:00'))
  await h.guard.check(account(at('11:00:00'), trades, [holding('005930', 10)]))
  assert.deepEqual(h.sells, [])
  // Buys first seen while forced selling was off are not sold after it is turned on.
  h.settings = rules({ forceSell: { enabled: false } })
  const late = [...trades, trade('2', '005930', 'buy', '110500', 4)]
  h.setNow(at('11:05:10'))
  await h.guard.check(account(at('11:05:10'), late, [holding('005930', 14)]))
  h.settings = rules()
  h.setNow(at('11:06:00'))
  await h.guard.check(account(at('11:06:00'), late, [holding('005930', 14)]))
  assert.deepEqual(h.sells, [])
  assert.match(h.guard.snapshot().checks['2'].note ?? '', /꺼져/)
  // An open buy is judged when placed, not when it fills.
  h.watch = { stocks: ['000660'], ready: [], candidates: [] }
  const resting: AccountOrder = {
    ...openSell('5', '000660', '111000', 2),
    side: 'buy',
    sideText: '매수',
  }
  h.settings = rules({ buyWindow: { enabled: false, start: '09:00', end: '10:00' } })
  h.setNow(at('11:10:05'))
  await h.guard.check(account(at('11:10:05'), late, [holding('005930', 14)], [resting]))
  h.watch = { stocks: [], ready: [], candidates: [] }
  h.setNow(at('11:40:00'))
  await h.guard.check(
    account(
      at('11:40:00'),
      [...late, trade('5', '000660', 'buy', '111000', 2)],
      [holding('005930', 14), holding('000660', 2)],
    ),
  )
  assert.deepEqual(h.sells, [])
})

test('forced sells wait for market-order hours, stale data and busy orders, and stop after repeated failures', async (t) => {
  const h = await harness(t, at('08:10:05'))
  // Bought in the NXT pre-market, before the window.
  const trades = [trade('1', '005930', 'buy', '081000', 5)]
  const holdings = [holding('005930', 5)]
  await h.guard.check(account(at('08:10:05'), trades, holdings))
  assert.deepEqual(h.sells, [])
  assert.match(h.guard.snapshot().waiting ?? '', /08:30에 매도합니다/)
  // Stale account parts are not trusted.
  h.setNow(at('08:30:00'))
  await h.guard.check(account(at('08:29:00'), trades, holdings))
  assert.deepEqual(h.sells, [])
  // Another order in flight: retried on the next refresh without counting an attempt.
  h.receipt = () => new BrokerError('BUSY', '다른 주문을 처리 중입니다.')
  await h.guard.check(account(at('08:30:00'), trades, holdings))
  assert.equal(h.guard.snapshot().sells.length, 0)
  // Rejections are retried every minute, five times at most.
  h.receipt = () => ({ status: 'rejected', message: '주문가능수량 부족', errorCode: 'X' })
  for (let minute = 0; minute < 7; minute++) {
    const time = at('08:31:00') + minute * 60_000
    h.setNow(time)
    await h.guard.check(account(time, trades, holdings))
  }
  const state = h.guard.snapshot()
  assert.equal(state.sells.length, 5)
  assert.ok(state.sells.every((sell) => sell.status === 'rejected'))
  assert.match(state.waiting ?? '', /5회 보냈지만/)
  // After the KRX close a stock that doesn't trade on NXT waits for the after-hours session.
  h.setNow(at('15:30:00'))
  await (await h.restart()).check(account(at('15:30:00'), trades, holdings))
  assert.match(h.guard.snapshot().waiting ?? '', /15:40에 매도합니다/)
})

test('a phone buy above the pyramiding cap sells only the shares above it', () => {
  const capped = rules({
    symbols: { buy: 'any', sell: 'any' },
    buyWindow: { enabled: false, start: '09:00', end: '10:00' },
    pyramiding: { enabled: true, maxBuyPercent: 25 },
  })
  const buy = { ...trade('21', '005930', 'buy', '093000', 30), filledPrice: 100_000 }
  // The cap needs today's 추정자산; without it the buy is judged on a later refresh.
  assert.equal(judgeBuy(buy, capped, undefined, null), undefined)
  const check = judgeBuy(buy, capped, undefined, 10_000_000)
  assert.equal(check?.cap, 2_500_000)
  assert.equal(check?.violation, undefined)
  assert.equal(check?.enforced, true)
  // 30 × 100,000 = 3,000,000 against 2,500,000: 25 shares fit, 5 are above the cap.
  assert.equal(ruleBreakingShares(check, buy), 5)
  assert.equal(ruleBreakingShares(check, { ...buy, filledQuantity: 25 }), 0)
  // Earlier holdings of the same stock are not touched.
  assert.deepEqual(
    forceSellPlan({
      trades: [buy],
      openOrders: [],
      holdings: [holding('005930', 80)],
      checks: { 21: check as BuyCheck },
    }),
    [{ symbol: '005930', name: '삼성전자', quantity: 5 }],
  )
})

test('ATS orders are checked before sending and never judged again; phone orders are', async (t) => {
  const h = await harness(t, at('11:00:05'))
  h.settings = rules({ pyramiding: { enabled: true, maxBuyPercent: 25 } })
  // While ATS is sending an order its number is unknown: nothing new is judged yet.
  h.sending = true
  const app = { ...trade('31', '005930', 'buy', '105959', 30), filledPrice: 100_000 }
  await h.guard.check(account(at('11:00:05'), [app], [holding('005930', 30)]))
  assert.deepEqual(h.guard.snapshot().checks, {})
  // ATS's receipt names the order: even a 10:59:59 order recorded at 11:00 is not re-judged.
  h.sending = false
  h.fromApp.add('31')
  const phone = { ...trade('32', '005930', 'buy', '103000', 40), filledPrice: 100_000 }
  h.setNow(at('11:00:15'))
  await h.guard.check(account(at('11:00:15'), [app, phone], [holding('005930', 70)]))
  const checks = h.guard.snapshot().checks
  assert.equal(checks['31'].source, 'app')
  assert.equal(checks['32'].source, 'external')
  // The phone buy at 10:30 is outside 09:00~10:00: all 40 shares go; the ATS buy stays.
  assert.deepEqual(h.sells, [{ symbol: '005930', quantity: 40 }])
  // A phone buy inside the window but over the cap: only the excess is sold.
  const h2 = await harness(t, at('09:30:05'))
  h2.settings = rules({ pyramiding: { enabled: true, maxBuyPercent: 25 } })
  const big = { ...trade('41', '005930', 'buy', '093000', 30), filledPrice: 100_000 }
  await h2.guard.check(account(at('09:30:05'), [big], [holding('005930', 30)]))
  assert.deepEqual(h2.sells, [{ symbol: '005930', quantity: 5 }])
  assert.equal(h2.guard.snapshot().checks['41'].excess, 5)
})

test('the sell route follows the session: KRX market, NXT pre/after-market, KRX after-hours', () => {
  const route = (clock: string, nxt: boolean, day = '2026-12-08') => {
    const where = sellRoute(at(clock, day), nxt)
    return 'route' in where ? where.route : 'wait'
  }
  // NXT-listed stock: pre-market, regular session, after-market until 20:00.
  assert.equal(route('07:59:00', true), 'wait')
  assert.equal(route('08:00:00', true), 'nxt-floor')
  assert.equal(route('08:49:59', true), 'nxt-floor')
  assert.equal(route('08:50:00', true), 'krx-market')
  assert.equal(route('15:29:59', true), 'krx-market')
  assert.equal(route('15:30:00', true), 'nxt-floor')
  assert.equal(route('19:59:59', true), 'nxt-floor')
  assert.equal(route('20:00:00', true), 'wait')
  // KRX-only stock: the auction from 08:30, then the after-hours closing-price trade.
  assert.equal(route('08:10:00', false), 'wait')
  assert.equal(route('08:30:00', false), 'krx-market')
  assert.equal(route('15:35:00', false), 'wait')
  assert.equal(route('15:40:00', false), 'krx-after-close')
  assert.equal(route('16:00:00', false), 'wait')
  // Weekends wait for the next trading day.
  assert.equal(route('10:00:00', true, '2026-12-12'), 'wait')
})

test('an after-market phone buy is sold on NXT at once', async (t) => {
  const h = await harness(t, at('18:30:05'))
  h.nxt.add('005930')
  const trades = [trade('1', '005930', 'buy', '183000', 1)]
  await h.guard.check(account(at('18:30:05'), trades, [holding('005930', 1)]))
  assert.deepEqual(h.sells, [{ symbol: '005930', quantity: 1, route: 'nxt-floor' }])
  assert.equal(h.guard.snapshot().sells[0].route, 'nxt-floor')
  assert.equal(h.guard.snapshot().waiting, undefined)
})

test('shares a day could not sell are sold first thing the next trading day', async (t) => {
  // A KRX-only stock bought in the 16:00 single-price session can't be sold the same day.
  const h = await harness(t, at('16:30:05'))
  const trades = [trade('1', '000660', 'buy', '163000', 3)]
  h.watch = { stocks: ['000660'], ready: [], candidates: [] }
  await h.guard.check(account(at('16:30:05'), trades, [holding('000660', 13)]))
  assert.deepEqual(h.sells, [])
  assert.match(h.guard.snapshot().waiting ?? '', /다음 거래일/)
  assert.deepEqual(h.guard.snapshot().left, [{ symbol: '000660', name: 'SK하이닉스', quantity: 3 }])
  // Next morning (restarted overnight): yesterday's executions are gone, the 3 shares remain.
  h.setNow(at('08:30:05', '2026-11-28'))
  await h.restart()
  assert.deepEqual(h.guard.snapshot().carried, [
    { symbol: '000660', name: 'SK하이닉스', quantity: 3 },
  ])
  await h.guard.check(account(at('08:30:05', '2026-11-28'), [], [holding('000660', 13)]))
  // 2026-11-28 is a Saturday: still waiting, and still carried to Monday.
  assert.deepEqual(h.sells, [])
  h.setNow(at('08:30:05', '2026-11-30'))
  await h.restart()
  await h.guard.check(account(at('08:30:05', '2026-11-30'), [], [holding('000660', 13)]))
  assert.deepEqual(h.sells, [{ symbol: '000660', quantity: 3 }])
  // Once sold nothing more is carried; the 10 older shares are never touched.
  const sold = [trade('9', '000660', 'sell', '083006', 3)]
  h.setNow(at('09:00:00', '2026-11-30'))
  await h.guard.check(account(at('09:00:00', '2026-11-30'), sold, [holding('000660', 10)]))
  assert.deepEqual(h.guard.snapshot().left, [])
  h.setNow(at('09:00:00', '2026-12-01'))
  assert.equal(h.guard.snapshot().carried, undefined)
})

test('a manual sell before the guard runs closes carried shares, and turning it off drops them', async (t) => {
  const h = await harness(t, at('16:30:05'))
  h.watch = { stocks: ['000660'], ready: [], candidates: [] }
  await h.guard.check(
    account(at('16:30:05'), [trade('1', '000660', 'buy', '163000', 3)], [holding('000660', 3)]),
  )
  h.setNow(at('08:40:00', '2026-11-30'))
  await h.restart()
  // Sold by hand on the phone at 08:31.
  await h.guard.check(
    account(at('08:40:00', '2026-11-30'), [trade('5', '000660', 'sell', '083100', 3)], []),
  )
  assert.deepEqual(h.sells, [])
  // Turned off with shares still owed: nothing is carried to the next day.
  const h2 = await harness(t, at('16:30:05'))
  h2.watch = { stocks: [], ready: [], candidates: [] }
  await h2.guard.check(
    account(at('16:30:05'), [trade('1', '000660', 'buy', '163000', 3)], [holding('000660', 3)]),
  )
  h2.settings = rules({ forceSell: { enabled: false } })
  h2.setNow(at('16:30:20'))
  await h2.guard.check(
    account(at('16:30:20'), [trade('1', '000660', 'buy', '163000', 3)], [holding('000660', 3)]),
  )
  h2.setNow(at('08:40:00', '2026-11-30'))
  assert.equal(h2.guard.snapshot().carried, undefined)
})

test('daily eligibility guards only new outside cash buys, waits for data, and keeps its verdict across restarts', async (t) => {
  const h = await harness(t, at('09:30:10'))
  h.settings = { ...structuredClone(DEFAULT_TRADING_SETTINGS), forceSell: { enabled: true } }
  let status: 'pending' | 'below' | 'passed' = 'pending'
  const code = '005930'
  h.watch = {
    stocks: [code],
    ready: [code],
    rationaleAt: () => 'O' as const,
    candidates: [],
    readySince: { [code]: new Date(at('09:25:00')).toISOString() },
    readyBuy: () => ({ status, reason: '거래대금' }),
  }
  h.fromApp.add('4')
  const trades = [
    trade('1', code, 'buy', '093000', 3),
    trade('2', code, 'buy', '092455', 5),
    trade('3', code, 'buy', '092930', 5, '매수신용'),
    trade('4', code, 'buy', '092955', 1),
    trade('5', '000660', 'buy', '092955', 2),
  ]
  const check = async (clock: string) => {
    h.setNow(at(clock))
    await h.guard.check(account(at(clock), trades, [holding(code, 64), holding('000660', 2)]))
  }
  await check('09:30:10')
  assert.equal(h.guard.snapshot().checks['1'].pendingReady, true)
  assert.match(h.guard.snapshot().waiting ?? '', /자료/)
  assert.equal(h.guard.snapshot().checks['2'].violation, undefined)
  assert.equal(h.guard.snapshot().checks['3'].enforced, false)
  assert.equal(h.guard.snapshot().checks['4'].source, 'app')
  assert.equal(h.guard.snapshot().checks['5'].violation, undefined)
  assert.deepEqual(h.sells, [])
  status = 'below'
  h.watch.readyBuy = () => ({ status, reason: '거래대금', belowAsOf: '20261127092959' })
  await check('09:30:15')
  assert.equal(h.guard.snapshot().checks['1'].pendingReady, true)
  assert.deepEqual(h.sells, [])
  h.watch.readyBuy = () => ({ status, reason: '거래대금', belowAsOf: '20261127093019' })
  await check('09:30:20')
  assert.equal(h.guard.snapshot().checks['1'].violation?.code, 'READY_BUY_REQUIRED')
  assert.deepEqual(h.sells, [{ symbol: code, quantity: 3 }])
  status = 'passed'
  trades.push(trade('99', code, 'sell', '093022', 3), trade('6', code, 'buy', '093025', 10))
  await check('09:30:30')
  assert.equal(h.guard.snapshot().checks['6'].violation, undefined)
  await h.restart()
  status = 'below'
  await check('09:30:40')
  assert.equal(h.guard.snapshot().checks['1'].violation?.code, 'READY_BUY_REQUIRED')
  assert.equal(h.guard.snapshot().checks['6'].violation, undefined)
  assert.deepEqual(h.sells, [{ symbol: code, quantity: 3 }])
})

test('an unset daily limit blocks an outside buy, without overriding the force-sell switch or existing violations', async (t) => {
  const h = await harness(t, at('09:30:10'))
  const code = '005930'
  h.watch = {
    stocks: [code],
    ready: [code],
    rationaleAt: () => 'O' as const,
    candidates: [],
    readyBuy: () => ({ status: 'unset', reason: '설정 필요' }),
  }
  h.settings = rules({ forceSell: { enabled: false } })
  const trades = [trade('11', code, 'buy', '093000', 2)]
  await h.guard.check(account(at('09:30:10'), trades, [holding(code, 2)]))
  assert.equal(h.guard.snapshot().checks['11'].violation?.code, 'READY_BUY_REQUIRED')
  assert.equal(h.guard.snapshot().checks['11'].enforced, false)
  h.settings = rules()
  h.setNow(at('09:30:20'))
  trades.push(trade('12', code, 'buy', '093015', 4))
  await h.guard.check(account(at('09:30:20'), trades, [holding(code, 6)]))
  assert.deepEqual(h.sells, [{ symbol: code, quantity: 4 }])
  h.watch.readyBuy = () => ({ status: 'pending', reason: '자료 대기' })
  assert.equal(
    judgeBuy(trade('13', code, 'buy', '104500', 1), h.settings, h.watch, 10000)?.violation?.code,
    'BUY_OUTSIDE_WINDOW',
  )
})

test('pending turnover still enforces the original buy cap and a later shortfall only sells the remaining shares', async (t) => {
  const h = await harness(t, at('09:30:05'))
  const code = '005930'
  h.settings = rules({ pyramiding: { enabled: true, maxBuyPercent: 25 } })
  h.watch = {
    stocks: [code],
    ready: [code],
    rationaleAt: () => 'O' as const,
    candidates: [],
    readyBuy: () => ({ status: 'pending', reason: '자료 대기' }),
  }
  const buy = { ...trade('1', code, 'buy', '093000', 30), filledPrice: 100_000 }
  await h.guard.check(account(at('09:30:05'), [buy], [holding(code, 80)]))
  assert.equal(h.guard.snapshot().checks['1'].pendingReady, true)
  assert.equal(h.guard.snapshot().checks['1'].violation, undefined)
  assert.deepEqual(h.sells, [{ symbol: code, quantity: 5 }])
  h.setNow(at('09:31:10'))
  await h.restart()
  h.watch.readyBuy = () => ({ status: 'below', reason: '당일 미달' })
  h.settings = rules({ pyramiding: { enabled: true, maxBuyPercent: 10 } })
  await h.guard.check(
    account(at('09:31:10'), [buy, trade('99', code, 'sell', '093008', 5)], [holding(code, 75)]),
  )
  const check = h.guard.snapshot().checks['1']
  assert.equal(check.pendingReady, undefined)
  assert.equal(check.cap, 2_500_000)
  assert.equal(check.violation?.code, 'READY_BUY_REQUIRED')
  assert.deepEqual(h.sells, [
    { symbol: code, quantity: 5 },
    { symbol: code, quantity: 25 },
  ])
})

test('disabling turnover does not force a sale and still enforces the time window and cap', () => {
  const code = '005930'
  const watch = {
    ready: [code],
    rationaleAt: () => 'O' as const,
    stocks: [code],
    candidates: [],
    readyBuy: () => ({ status: 'disabled' as const, reason: '꺼짐' }),
  }
  const allowed = judgeBuy(trade('1', code, 'buy', '093000', 3), rules(), watch, 10000)
  assert.equal(allowed?.enforced, false)
  assert.equal(allowed?.violation, undefined)
  assert.equal(allowed?.pendingReady, undefined)
  assert.equal(
    judgeBuy(trade('2', code, 'buy', '103000', 3), rules(), watch, 10000)?.violation?.code,
    'BUY_OUTSIDE_WINDOW',
  )
  assert.equal(
    judgeBuy(
      trade('3', code, 'buy', '093000', 3),
      rules({ pyramiding: { enabled: true, maxBuyPercent: 10 } }),
      watch,
      10000,
    )?.cap,
    1000,
  )
})

test('daily rationale applies independently of volume limits only to new external cash buys at order time', async (t) => {
  const h = await harness(t, at('09:30:10'))
  const symbol = '005930'
  h.settings = { ...structuredClone(DEFAULT_TRADING_SETTINGS), forceSell: { enabled: true } }
  h.watch = {
    stocks: [symbol],
    ready: [symbol],
    candidates: [],
    readyBuy: () => ({ status: 'disabled', reason: '꺼짐' }),
    rationaleAt: (_code, time) => {
      if (time === '20261127092000') return 'prior'
      if (time === '20261127092500') return 'O'
      if (time === '20261127092600') return 'X'
      return undefined
    },
  }
  h.fromApp.add('6')
  const trades = [
    trade('1', symbol, 'buy', '092000', 9),
    trade('2', symbol, 'buy', '092500', 7),
    trade('3', symbol, 'buy', '092600', 3),
    trade('4', symbol, 'buy', '092700', 2),
    trade('5', symbol, 'buy', '092800', 4, '매수신용'),
    trade('6', symbol, 'buy', '092900', 8),
  ]
  await h.guard.check(account(at('09:30:10'), trades, [holding(symbol, 50)]))
  assert.deepEqual(h.sells, [{ symbol, quantity: 5 }])
  assert.match(h.guard.snapshot().checks['3'].violation?.message ?? '', /명분 X/)
  assert.match(h.guard.snapshot().checks['4'].violation?.message ?? '', /미작성/)
  assert.equal(h.guard.snapshot().checks['1'].violation, undefined)
  assert.equal(h.guard.snapshot().checks['2'].violation, undefined)
  assert.equal(h.guard.snapshot().checks['5'].enforced, false)
  assert.equal(h.guard.snapshot().checks['6'].source, 'app')
  assert.equal(
    judgeBuy(trades[3], { ...h.settings, forceSell: { enabled: false } }, h.watch, 0, '20261127')
      ?.enforced,
    false,
  )
})
