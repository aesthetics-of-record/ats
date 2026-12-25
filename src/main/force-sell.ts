import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AccountSnapshot } from '../shared/account.ts'
import { BrokerError } from '../shared/broker.ts'
import { kstDate } from '../shared/daily-bars.ts'
import {
  appBuy,
  type ForceSellItem,
  type ForceSellRecord,
  type ForceSellState,
  forceSellPlan,
  judgeBuy,
  orderKey,
  ruleBreakingShares,
  type SellRoute,
  sellRoute,
} from '../shared/force-sell.ts'
import { placedLaterToday } from '../shared/market-day.ts'
import type { OrderReceipt } from '../shared/orders.ts'
import {
  forceSellActive,
  readyBuyViolation,
  type TradingSettingsInput,
  type WatchScope,
} from '../shared/trading-settings.ts'

/** Account parts older than this are not trusted for a sell decision. */
const FRESH_MS = 30_000
/** Wait before another forced sell of the same symbol, so the last one shows up in the lists. */
const RETRY_MS = 60_000
/** Consecutive unresolved forced sells of one symbol before handing it back to the user. */
const MAX_ATTEMPTS = 5
/** Unsold rule-breaking shares are carried over a weekend and a holiday, not older gaps. */
const CARRY_DAYS = 4

export interface ForceSellSources {
  settings: () => TradingSettingsInput
  watch: () => WatchScope | undefined
  /** Sends a sell order the way `route` says (KRX market, NXT limit at 하한가, ...). */
  sell: (
    symbol: string,
    quantity: number,
    requestId: string,
    route: SellRoute,
  ) => Promise<OrderReceipt>
  /** Whether the stock trades on NXT (pre- and after-market). */
  nxt?: (symbol: string) => boolean
  /** Whether ATS sent this order (checked before sending, so never judged here). */
  sentByApp?: (orderNumber: string) => boolean
  /** Whether the market was seen trading today. Nothing is judged or sold before that. */
  tradedToday?: () => boolean
  /** ATS is sending an order whose number isn't known yet. */
  sending?: () => boolean
  changed?: (state: ForceSellState) => void
  /** A forced sell order was sent (or failed to send). */
  sent?: (record: ForceSellRecord) => void
  now?: () => number
}

/**
 * Runs after each account refresh: judges newly seen buy orders placed outside ATS against the
 * buy rules and market-sells their rule-breaking shares that are still held (see
 * shared/force-sell.ts). Checks and sent orders are stored per KST day so a restart neither
 * re-judges nor re-sells.
 */
export class ForceSellGuard {
  private state: ForceSellState
  private running?: Promise<void>
  private saving = Promise.resolve()
  /** Unresolved forced sells per symbol since its plan was last empty. */
  private streak = new Map<string, number>()
  private file: string
  private sources: ForceSellSources
  private now: () => number
  constructor(file: string, sources: ForceSellSources) {
    this.file = file
    this.sources = sources
    this.now = sources.now ?? Date.now
    this.state = empty(kstDate(this.now()))
  }
  async initialize() {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8')) as ForceSellState
      if (saved && saved.version !== 2) {
        // Older versions took the last session's buys for today's on holidays and weekends, so what
        // they carried may be shares bought within the rules. Today's own are planned again.
        saved.version = 2
        delete saved.carried
        delete saved.left
        delete saved.waiting
        if (!this.tradedToday()) saved.checks = {}
      }
      if (
        saved &&
        saved.day === this.state.day &&
        saved.checks &&
        typeof saved.checks === 'object' &&
        Array.isArray(saved.sells)
      )
        this.state = saved
      else if (
        saved &&
        typeof saved.day === 'string' &&
        dayGap(saved.day, this.state.day) <= CARRY_DAYS
      )
        this.state.carried = carry(saved)
    } catch {
      // No record for today yet, or unreadable: buys are judged again as they are seen.
    }
  }
  private tradedToday() {
    return this.sources.tradedToday?.() ?? true
  }
  snapshot(): ForceSellState {
    this.rollDay()
    return structuredClone(this.state)
  }
  private rollDay() {
    const day = kstDate(this.now())
    if (this.state.day === day) return
    const carried = carry(this.state)
    this.state = empty(day)
    this.state.carried = carried
    this.streak.clear()
  }
  /** Judges and sells from a fresh account snapshot; overlapping calls share one run. */
  check(account: AccountSnapshot): Promise<void> {
    if (this.running) return this.running
    this.running = this.run(account).finally(() => {
      this.running = undefined
    })
    return this.running
  }
  private async run(account: AccountSnapshot) {
    this.rollDay()
    const before = JSON.stringify(this.state)
    try {
      await this.enforce(account)
    } finally {
      if (JSON.stringify(this.state) !== before) {
        await this.save()
        this.sources.changed?.(this.snapshot())
      }
    }
  }
  private async enforce(account: AccountSnapshot) {
    const now = this.now()
    const fresh = (part: keyof AccountSnapshot['updated']) => {
      const updated = account.updated[part]
      return (
        !account.errors[part] && Boolean(updated) && now - Date.parse(updated ?? '') <= FRESH_MS
      )
    }
    if (account.day !== this.state.day) return
    const settings = this.sources.settings()
    // Turning forced selling off drops what earlier days left, on closed days too.
    if (!settings.forceSell.enabled) delete this.state.carried
    // Until the market trades, every listed buy is an earlier session's. Carried shares keep waiting.
    if (!this.tradedToday()) {
      this.state.waiting = this.state.carried?.length
        ? '오늘 시장 거래가 확인되면(휴장일 제외) 전날 팔지 못한 위반 수량을 매도합니다.'
        : undefined
      return
    }
    const watch = this.sources.watch()
    // During launch the rules for ready stocks are unknown, even under the 'any' scope.
    if (!watch) return
    const pending = new Set<string>()
    // Judge each buy order the first time it is seen, open or filled, with the rules of now.
    // While ATS is sending an order its number is unknown, so wait for the receipt.
    const seen = this.sources.sending?.()
      ? []
      : [
          ...(fresh('openOrders') ? (account.openOrders ?? []) : []),
          ...(fresh('trades') ? (account.trades ?? []) : []),
        ]
    const assets = fresh('holdings') ? account.summary?.assets : undefined
    for (const order of seen) {
      const key = orderKey(order.orderNumber)
      if (order.side !== 'buy' || !key || placedLaterToday(order.time, now)) continue
      const known = this.state.checks[key]
      if (known?.pendingReady) {
        // Only the missing decision can change. Keep the cap and time/scope verdict from first sight.
        const violation = settings.forceSell.enabled
          ? readyBuyViolation(known.symbol, watch, this.state.day + known.time)
          : undefined
        if (violation?.code === 'READY_BUY_PENDING') pending.add(order.name)
        else {
          delete known.pendingReady
          if (violation) {
            known.violation = violation
            known.enforced = true
            delete known.excess
          }
        }
      } else if (!known) {
        const check = this.sources.sentByApp?.(order.orderNumber)
          ? appBuy(order)
          : judgeBuy(order, settings, watch, assets, this.state.day)
        if (check) this.state.checks[key] = check
        if (check?.pendingReady || (!check && watch.ready.includes(order.symbol)))
          pending.add(order.name)
      }
    }
    // Shares above the pyramiding cap grow as an order fills; keep the count for display.
    for (const trade of fresh('trades') ? (account.trades ?? []) : []) {
      const check = this.state.checks[orderKey(trade.orderNumber)]
      if (trade.side !== 'buy' || check?.cap === undefined || check.violation) continue
      const excess = ruleBreakingShares(check, trade)
      if (excess > 0) check.excess = excess
      else delete check.excess
    }
    const enforceReady =
      watch.ready.length > 0 ||
      Boolean(this.state.carried?.length) ||
      Object.values(this.state.checks).some(
        (check) => check.enforced && check.violation?.code === 'READY_BUY_REQUIRED',
      )
    if (!forceSellActive(settings, enforceReady)) {
      // Turning forced selling off also drops what would be carried to the next day.
      this.state.waiting = undefined
      this.state.left = []
      return
    }
    if (!fresh('trades') || !fresh('openOrders') || !fresh('holdings') || !account.trades) return
    const plan = forceSellPlan({
      trades: account.trades,
      openOrders: account.openOrders ?? [],
      holdings: account.holdings ?? [],
      checks: this.state.checks,
      carried: this.state.carried,
    })
    for (const symbol of this.streak.keys())
      if (!plan.some((item) => item.symbol === symbol)) this.streak.delete(symbol)
    const waiting = [...pending].map(
      (name) => `${name} · 매수 조건 판정에 필요한 자료를 기다리고 있습니다.`,
    )
    // Shares still unsold after this round, carried to the next day if the day ends first.
    const left: ForceSellItem[] = []
    for (const item of plan) {
      const where = sellRoute(now, this.sources.nxt?.(item.symbol) ?? false)
      if ('wait' in where) {
        waiting.push(`${item.name} ${item.quantity}주: ${where.wait}`)
        left.push(item)
        continue
      }
      const tries = this.streak.get(item.symbol) ?? 0
      if (tries >= MAX_ATTEMPTS) {
        waiting.push(
          `${item.name} ${item.quantity}주: 강제 매도를 ${MAX_ATTEMPTS}회 보냈지만 아직 남아 있습니다. 직접 확인해 주세요.`,
        )
        left.push(item)
        continue
      }
      const last = this.state.sells.findLast((sell) => sell.symbol === item.symbol)
      if (last && now - Date.parse(last.at) < RETRY_MS) {
        // The last order may not be listed yet; it is carried only if it failed.
        if (last.status === 'rejected' || last.status === 'error') left.push(item)
        continue
      }
      const record: ForceSellRecord = {
        at: new Date(now).toISOString(),
        symbol: item.symbol,
        name: item.name,
        quantity: item.quantity,
        status: 'error',
        route: where.route,
        message: '',
      }
      try {
        const receipt = await this.sources.sell(
          item.symbol,
          item.quantity,
          randomUUID(),
          where.route,
        )
        record.status = receipt.status
        record.orderNumber = receipt.orderNumber
        record.message = receipt.message
      } catch (error) {
        // Another order is being sent: try again on the next refresh.
        if (error instanceof BrokerError && error.code === 'BUSY') {
          left.push(item)
          continue
        }
        record.message = error instanceof Error ? error.message : '주문을 보내지 못했습니다.'
      }
      if (record.status === 'rejected' || record.status === 'error') left.push(item)
      this.streak.set(item.symbol, tries + 1)
      this.state.sells.push(record)
      this.sources.sent?.(record)
    }
    this.state.left = left
    this.state.waiting = waiting.length ? waiting.join('\n') : undefined
  }
  private save() {
    const content = JSON.stringify(this.state)
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.file}.tmp`, this.file)
      })
    return this.saving.catch(() => {})
  }
  async dispose() {
    await this.running?.catch(() => {})
    await this.saving.catch(() => {})
  }
}

function empty(day: string): ForceSellState {
  return { version: 2, day, checks: {}, sells: [] }
}

/**
 * What a day leaves to the next: its unsold shares at the last check (an empty list once all
 * were sold), or, when it never got to check, what it was itself carrying.
 */
function carry(state: ForceSellState): ForceSellItem[] | undefined {
  const items = (state.left ?? state.carried ?? []).filter(
    (item) =>
      item &&
      typeof item.symbol === 'string' &&
      Number.isInteger(item.quantity) &&
      item.quantity > 0,
  )
  return items.length ? items : undefined
}

/** Calendar days from one KST YYYYMMDD to another. */
function dayGap(from: string, to: string) {
  const time = (day: string) =>
    Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T00:00:00Z`)
  const gap = (time(to) - time(from)) / 86_400_000
  return Number.isFinite(gap) && gap > 0 ? gap : Number.POSITIVE_INFINITY
}
