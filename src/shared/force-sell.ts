import type { AccountHolding, AccountOrder, AccountTrade } from './account.ts'
import {
  buyLimitAmount,
  kstClock,
  type OrderRuleViolation,
  ruleViolationAt,
  type TradingSettingsInput,
  type WatchScope,
} from './trading-settings.ts'

/**
 * Forced selling of rule-breaking buys placed outside ATS (Kiwoom HTS/MTS on a phone).
 *
 * ATS checks its own orders (order book and agent CLI) before sending them, so those are never
 * judged again here. Every other buy order is judged once, the first time the account monitor
 * sees it (open or filled), against the buy rules in force then: its order time (Kiwoom `ord_tm`)
 * against the buy window, its symbol against the buy scope (watchlist membership at that moment),
 * its ready-list daily limits against daily volume and 3-minute turnover, and its amount against the pyramiding cap (that share of 추정자산 at that moment). The verdict
 * is kept for the day, so later edits never re-judge a past buy, and shares bought within the
 * rules are never sold for being held past the window or into the next day.
 */

/** One of today's buy orders, judged when first seen. */
export interface BuyCheck {
  orderNumber: string
  symbol: string
  name: string
  /** Order time, HHmmss (KST). */
  time: string
  /** `app`: sent by ATS after its own pre-send checks, never force-sold. */
  source: 'app' | 'external'
  /** Time or symbol rule the buy broke at its order time: every filled share is sold. */
  violation?: OrderRuleViolation
  /** Still awaiting volume or turnover data. The other rules and cap are already locked in. */
  pendingReady?: boolean
  /** Pyramiding cap (won) when first seen: filled shares above it are sold. */
  cap?: number
  /** Filled shares above `cap` at the last check, for display. */
  excess?: number
  /** Whether violations of this buy are sold (forced selling on, not a credit buy). */
  enforced: boolean
  /** Why a violation is not sold. */
  note?: string
}
export interface ForceSellRecord {
  /** ISO time the order was sent. */
  at: string
  symbol: string
  name: string
  quantity: number
  status: 'accepted' | 'rejected' | 'unknown' | 'error'
  /** How the order went out (older records: KRX market). */
  route?: SellRoute
  orderNumber?: string
  message: string
}
export interface ForceSellState {
  /** 2: buys of an earlier session can no longer be recorded as this day's. */
  version?: 2
  /** KST trading day (YYYYMMDD) the checks and sells belong to. */
  day: string
  /** Today's buy orders by normalized order number. */
  checks: Record<string, BuyCheck>
  /** Forced sell orders sent today, oldest first. */
  sells: ForceSellRecord[]
  /** Rule-breaking shares a previous day could not sell; sold first thing today. */
  carried?: ForceSellItem[]
  /** Rule-breaking shares still unsold after the last check (carried to the next day). */
  left?: ForceSellItem[]
  /** Why rule-breaking shares are still held, if any are. */
  waiting?: string
}
export interface ForceSellItem {
  symbol: string
  name: string
  quantity: number
}

/**
 * How a forced sell goes out. Kiwoom has no market order outside the KRX session, so the NXT
 * pre- and after-market get a limit at the day's lower limit (하한가): it trades at the best bids
 * like a market order does.
 */
export type SellRoute = 'krx-market' | 'nxt-floor' | 'krx-after-close'
export const SELL_ROUTE_LABELS: Record<SellRoute, string> = {
  'krx-market': 'KRX 시장가',
  'nxt-floor': 'NXT 하한가 지정가(즉시 체결)',
  'krx-after-close': 'KRX 장후 시간외종가',
}

/**
 * Where a forced sell can go at `now` (KST weekdays), or why it waits:
 * NXT pre-market 08:00~08:50 and after-market 15:30~20:00 for NXT-listed stocks, the KRX
 * auction and session 08:30~15:30 (market orders), and the KRX after-hours closing-price trade
 * 15:40~16:00 for the rest. NXT takes precedence while it is open because it fills at once.
 */
export function sellRoute(now: number, nxt: boolean): { route: SellRoute } | { wait: string } {
  const weekday = new Date(now + 9 * 3_600_000).getUTCDay()
  const nextDay = '다음 거래일 첫 거래 시간에 매도합니다.'
  if (weekday === 0 || weekday === 6) return { wait: nextDay }
  const clock = kstClock(now)
  if (clock < '08:00')
    return { wait: nxt ? 'NXT 프리마켓이 열리는 08:00에 매도합니다.' : '08:30에 매도합니다.' }
  if (clock < '08:50' && nxt) return { route: 'nxt-floor' }
  if (clock < '08:30') return { wait: 'KRX 동시호가가 열리는 08:30에 매도합니다.' }
  if (clock < '15:30') return { route: 'krx-market' }
  if (clock < '20:00' && nxt) return { route: 'nxt-floor' }
  if (clock < '15:40') return { wait: 'KRX 장후 시간외종가가 열리는 15:40에 매도합니다.' }
  if (clock < '16:00') return { route: 'krx-after-close' }
  return { wait: `오늘은 주문할 수 있는 장이 끝나 ${nextDay}` }
}

/** Order numbers compared without zero padding (ka10076 and order receipts differ). */
export function orderKey(value: string) {
  return /^\d+$/.test(value) ? BigInt(value).toString() : value
}

/** HHmmss → HH:MM, or undefined when Kiwoom sent no usable time. */
function clockOf(time: string) {
  return /^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(time)
    ? `${time.slice(0, 2)}:${time.slice(2, 4)}`
    : undefined
}

/**
 * Judges one buy placed outside ATS at its order time. `assets` is today's 추정자산 (won).
 * Returns undefined when it can't be judged yet (the watchlist for a scoped rule or the assets for
 * the pyramiding cap aren't known), so it is retried on the next refresh.
 */
export function judgeBuy(
  trade: Pick<AccountTrade, 'orderNumber' | 'symbol' | 'name' | 'time' | 'sideText'>,
  settings: TradingSettingsInput,
  watch: WatchScope | undefined,
  assets: number | null | undefined,
  day?: string,
): BuyCheck | undefined {
  if (settings.symbols.buy !== 'any' && !watch) return undefined
  const capped = settings.pyramiding.enabled
  const clock = clockOf(trade.time)
  // Without an order time only the symbol rule can be judged.
  let violation = ruleViolationAt(
    clock ? settings : { ...settings, buyWindow: { ...settings.buyWindow, enabled: false } },
    'buy',
    trade.symbol,
    watch,
    clock ?? '',
    day && clock ? day + trade.time : undefined,
  )
  if (
    day &&
    !clock &&
    (violation?.code === 'READY_BUY_PENDING' || violation?.code === 'READY_BUY_REQUIRED')
  )
    violation = undefined
  const pendingReady = violation?.code === 'READY_BUY_PENDING'
  if (pendingReady) violation = undefined
  if (capped && !violation && !(assets && assets > 0)) return undefined
  const check: BuyCheck = {
    orderNumber: trade.orderNumber,
    symbol: trade.symbol,
    name: trade.name,
    time: trade.time,
    source: 'external',
    enforced: false,
  }
  if (pendingReady && settings.forceSell.enabled && !trade.sideText.includes('신용'))
    check.pendingReady = true
  if (violation) check.violation = violation
  if (capped && assets && assets > 0)
    check.cap = Number(
      buyLimitAmount(BigInt(Math.floor(assets ?? 0)), settings.pyramiding.maxBuyPercent),
    )
  if (!violation && check.cap === undefined) return check
  if (!settings.forceSell.enabled) check.note = '강제 매도가 꺼져 있을 때 확인된 매수입니다.'
  else if (trade.sideText.includes('신용'))
    // A cash sell (kt10001) would sell other cash shares; credit repayment needs its own order.
    check.note = '신용 매수는 자동으로 매도하지 않습니다. 직접 상환해 주세요.'
  else check.enforced = true
  return check
}

/** Buys sent by ATS passed its pre-send checks; they are recorded so they are never judged. */
export function appBuy(
  trade: Pick<AccountTrade, 'orderNumber' | 'symbol' | 'name' | 'time'>,
): BuyCheck {
  return {
    orderNumber: trade.orderNumber,
    symbol: trade.symbol,
    name: trade.name,
    time: trade.time,
    source: 'app',
    enforced: false,
  }
}

/**
 * Filled shares of one buy that break the rules: all of them after a time or symbol violation,
 * otherwise those above the pyramiding cap at the fill price (the cap keeps whole shares only).
 */
export function ruleBreakingShares(check: BuyCheck | undefined, trade: AccountTrade) {
  if (!check || check.source === 'app') return 0
  if (check.violation) return trade.filledQuantity
  if (check.cap === undefined) return 0
  const price = Math.abs(trade.filledPrice || trade.orderPrice || 0)
  if (!price) return 0
  return Math.max(0, trade.filledQuantity - Math.floor(check.cap / price))
}

/**
 * Shares to sell now, per symbol. Today's executions and open sell orders are replayed in order
 * time: an enforced buy adds its rule-breaking shares, and any sell placed after it (manual,
 * agent or a previous forced sell) closes them first. The rest is capped by the shares held and
 * not already tied up in open sell orders, so older holdings are never sold.
 */
export function forceSellPlan(input: {
  trades: AccountTrade[]
  openOrders: AccountOrder[]
  holdings: AccountHolding[]
  checks: Record<string, BuyCheck>
  /** Rule-breaking shares a previous day could not sell; any sell today closes them first. */
  carried?: ForceSellItem[]
}): ForceSellItem[] {
  const { trades, openOrders, holdings, checks, carried = [] } = input
  const breaking = (trade: AccountTrade) => {
    if (trade.side !== 'buy') return 0
    const check = checks[orderKey(trade.orderNumber)]
    return check?.enforced ? ruleBreakingShares(check, trade) : 0
  }
  const symbols = new Set([
    ...carried.filter((item) => item.quantity > 0).map((item) => item.symbol),
    ...trades.filter((trade) => breaking(trade) > 0).map((trade) => trade.symbol),
  ])
  const plan: ForceSellItem[] = []
  for (const symbol of symbols) {
    const openSells = openOrders.filter((order) => order.symbol === symbol && order.side === 'sell')
    const held = holdings.find((holding) => holding.symbol === symbol)?.quantity ?? 0
    // Carried shares sold while ATS was closed are gone: today's buys must not stand in for them.
    const heldBefore = trades
      .filter((trade) => trade.symbol === symbol)
      .reduce(
        (sum, trade) =>
          sum +
          (trade.side === 'sell' ? trade.filledQuantity : 0) -
          (trade.side === 'buy' ? trade.filledQuantity : 0),
        held,
      )
    const events = [
      ...trades
        .filter((trade) => trade.symbol === symbol && trade.side !== 'other')
        .map((trade) => ({
          time: trade.time,
          buy: trade.side === 'buy',
          quantity: trade.side === 'buy' ? breaking(trade) : trade.filledQuantity,
        })),
      ...openSells.map((order) => ({ time: order.time, buy: false, quantity: order.remaining })),
      ...carried
        .filter((item) => item.symbol === symbol)
        .map((item) => ({
          time: '000000',
          buy: true,
          quantity: Math.max(0, Math.min(item.quantity, heldBefore)),
        })),
    ].sort((a, b) => a.time.localeCompare(b.time) || Number(b.buy) - Number(a.buy))
    let excess = 0
    for (const event of events)
      excess = event.buy ? excess + event.quantity : Math.max(0, excess - event.quantity)
    const locked = openSells.reduce((sum, order) => sum + order.remaining, 0)
    const quantity = Math.min(excess, held - locked)
    if (quantity > 0)
      plan.push({
        symbol,
        name:
          trades.find((trade) => trade.symbol === symbol)?.name ??
          carried.find((item) => item.symbol === symbol)?.name ??
          symbol,
        quantity,
      })
  }
  return plan
}
