import { kstDate } from './daily-bars.ts'
import { kstStamp } from './market-context.ts'

/**
 * Which session broker and quote data belong to. Kiwoom's "today" lists (ka10076, ka10075) carry
 * only a time, and keep returning the last session until the next one starts: overnight, on
 * weekends and on holidays yesterday's buys look like today's. Nothing may be judged or sold from
 * them until the market is seen trading today.
 */

/** Allowed difference between this computer's clock and the broker's or the quote provider's. */
const CLOCK_SKEW_MS = 60_000
/** One odd timestamp is not a session; thousands of stocks trade within its first minutes. */
const MIN_TRADED_STOCKS = 10

export interface TradedQuote {
  quoteAt: string | null
  afterHours?: { quoteAt: string | null }
}

/**
 * The newest KST day (YYYYMMDD) on which stocks really traded, from their last trade times. This
 * needs no holiday calendar, so temporary holidays and late openings are covered too.
 */
export function lastTradedDay(quotes: Iterable<TradedQuote>, now: number): string | undefined {
  const counts = new Map<string, number>()
  for (const quote of quotes) {
    let last = Number.NEGATIVE_INFINITY
    for (const value of [quote.quoteAt, quote.afterHours?.quoteAt]) {
      const time = Date.parse(value ?? '')
      if (time > last && time <= now + CLOCK_SKEW_MS) last = time
    }
    if (last === Number.NEGATIVE_INFINITY) continue
    const day = kstDate(last)
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  let newest: string | undefined
  for (const [day, count] of counts)
    if (count >= MIN_TRADED_STOCKS && (!newest || day > newest)) newest = day
  return newest
}

/** An order time (HHmmss) still ahead of the clock: the order was placed on an earlier day. */
export function placedLaterToday(time: string, now: number) {
  return /^\d{6}$/.test(time) && kstDate(now) + time > kstStamp(now + CLOCK_SKEW_MS)
}
