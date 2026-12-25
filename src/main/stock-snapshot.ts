import { type DailyBar, type DailyResult, kstDate, shiftDate } from '../shared/daily-bars.ts'
import type { MinuteBar } from '../shared/market-context.ts'
import { turnoverTime } from '../shared/ready-buy.ts'
import type { StockQuote } from '../shared/stock-cache.ts'
import type { ChannelExtras, ChannelImage } from './alert-channels.ts'
import {
  alertCharts,
  chartSvg,
  dailyCandles,
  MINUTE_SIZE,
  MONTHLY_CANDLES,
  minuteCandles,
  summarizeTradeValue,
  tradeValueLines,
} from './stock-charts.ts'

export interface SnapshotPorts {
  daily: { query: (input: unknown) => Promise<DailyResult> }
  quote: (code: string) => StockQuote | undefined
  /** Stored integrated 1-minute bars of a stock on a KST day (YYYYMMDD), oldest first. */
  minutes: (code: string, day: string) => MinuteBar[]
  /** PNG of an SVG chart. */
  render: (svg: string) => Promise<Uint8Array>
  now?: () => number
}

/** Daily history read once covers 150 months plus the 120-month average before them. */
const HISTORY_DAYS = (MONTHLY_CANDLES + 120) * 31 + 31
const HISTORY_TTL = 10 * 60_000
const HISTORY_CACHE = 40
/** Days looked back for minute bars when the day has none yet (weekend, before the open). */
const MINUTE_LOOKBACK = 7

/**
 * Charts and trade-value lines of a stock for chat alerts: the last 150 daily candles, up to 150
 * monthly candles and the day's 3-minute candles as PNG images, read from the local caches only.
 */
export class StockSnapshots {
  private ports: SnapshotPorts
  private now: () => number
  private history = new Map<string, { at: number; day: string; bars: DailyBar[] }>()

  constructor(ports: SnapshotPorts) {
    this.ports = ports
    this.now = ports.now ?? Date.now
  }

  private async daily(code: string, today: string) {
    const cached = this.history.get(code)
    const now = this.now()
    if (cached && cached.day === today && now - cached.at < HISTORY_TTL) return cached.bars
    const result = await this.ports.daily.query({
      kind: 'history',
      code,
      series: 'KRX_NXT',
      from: shiftDate(today, -HISTORY_DAYS),
      limit: 20000,
    })
    if (!result.data.length) {
      void this.ports.daily.query({ kind: 'prepare', code }).catch(() => {})
      return []
    }
    this.history.delete(code)
    this.history.set(code, { at: now, day: today, bars: result.data })
    while (this.history.size > HISTORY_CACHE) {
      const oldest = this.history.keys().next().value
      if (oldest === undefined) break
      this.history.delete(oldest)
    }
    return result.data
  }

  private current(code: string, today: string) {
    return this.ports.daily
      .query({ kind: 'today', code, series: 'KRX_NXT' })
      .then((result) => result.data.find((bar) => bar.date === today && bar.close !== null))
      .catch(() => undefined)
  }

  /** The day's bars, or the latest stored day within a week when it has none. */
  private minutes(code: string, today: string) {
    for (let back = 0; back < MINUTE_LOOKBACK; back++) {
      const day = shiftDate(today, -back)
      const bars = this.ports.minutes(code, day)
      if (bars.length) return bars
    }
    return []
  }

  /** Never throws for missing data: a part that cannot be drawn is left out. */
  async take(symbol: string, fallbackName?: string): Promise<ChannelExtras> {
    const now = this.now()
    const today = kstDate(now)
    const quote = this.ports.quote(symbol)
    const name = quote?.name || fallbackName || symbol
    const [history, current] = await Promise.all([
      this.daily(symbol, today).catch(() => [] as DailyBar[]),
      this.current(symbol, today),
    ])
    const days = dailyCandles(history, today, current)
    const minutes = minuteCandles(this.minutes(symbol, today), MINUTE_SIZE)
    // The quote's own day: on a weekend it is still the last session's value.
    const time = quote && turnoverTime(quote)
    const quoteDay = time && Number.isFinite(time) ? kstDate(time) : today
    const summary = summarizeTradeValue({
      days,
      day: quoteDay,
      current: quote?.tradeValue,
      minutes,
      size: MINUTE_SIZE,
    })
    const minuteDay = minutes[0]?.time.slice(0, 8)
    const previousClose =
      minuteDay === quoteDay &&
      quote?.price != null &&
      quote.ratio != null &&
      quote.ratio > -100 &&
      quote.price > 0
        ? Math.round((quote.price / (1 + quote.ratio / 100)) * 100) / 100
        : // Otherwise the last daily close before the minute chart's day.
          days.filter((day) => minuteDay && day.time < minuteDay).at(-1)?.close
    const images: ChannelImage[] = []
    for (const chart of alertCharts({ symbol, name, days, minutes, previousClose, now })) {
      try {
        images.push({
          name: chart.file,
          title: chart.title,
          data: await this.ports.render(chartSvg(chart.spec)),
        })
      } catch {}
    }
    return { lines: tradeValueLines(summary), images }
  }
}
