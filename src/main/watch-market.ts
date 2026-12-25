import { DatabaseSync } from 'node:sqlite'
import type { DailyBar, DailyResult } from '../shared/daily-bars.ts'
import { isDailyDate, kstDate, shiftDate } from '../shared/daily-bars.ts'
import type {
  MinuteBar,
  MinutePeak,
  MinuteSeries,
  WatchDailyStats,
  WatchMarketState,
  WatchMinuteStatus,
} from '../shared/market-context.ts'
import { volumeWindowStart } from '../shared/ready-buy.ts'
import { validPrices } from './stock-charts.ts'

type Venue = 'KRX' | 'NXT'
type Fetcher = typeof fetch
type RawBar = Omit<MinuteBar, 'complete'>
interface DailyReader {
  query: (input: unknown) => Promise<DailyResult>
}

const KST = 9 * 3600_000
/** Calendar days requested when filling earlier days; Naver serves what it still keeps. */
const BACKFILL_DAYS = 14
/** Revisit of today's candidates (not on the watchlist) while the market is open. */
const CANDIDATE_REVISIT = 60_000
/** Bucket size of the trade-value peak. */
export const PEAK_MINUTES = 3
function minuteStart(time: string) {
  return Date.parse(
    `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}T${time.slice(8, 10)}:${time.slice(10, 12)}:00+09:00`,
  )
}
/** KST YYYYMMDDHHmm for an epoch time. */
function kstMinute(time: number) {
  return new Date(time + KST).toISOString().replace(/\D/g, '').slice(0, 12)
}
function kstClock(now: number) {
  const date = new Date(now + KST)
  return { weekday: date.getUTCDay(), minutes: date.getUTCHours() * 60 + date.getUTCMinutes() }
}
/** Weekday 07:50-20:10 KST covers NXT pre-market through after-market. */
export function inTradingWindow(now: number) {
  const { weekday, minutes } = kstClock(now)
  return weekday >= 1 && weekday <= 5 && minutes >= 7 * 60 + 50 && minutes <= 20 * 60 + 10
}

/**
 * Synthetic KRX+NXT minute: summed volume, widest traded range, and the open/close of the
 * venue with more volume in that minute (KRX on ties). No tick order exists across venues.
 */
export function mergeVenues(krx: RawBar[], nxt: RawBar[]): RawBar[] {
  const byTime = new Map<string, RawBar[]>()
  for (const bar of [...krx, ...nxt]) byTime.set(bar.time, [...(byTime.get(bar.time) ?? []), bar])
  return [...byTime.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, rows]) => {
      const traded = rows.filter((row) => row.volume > 0)
      const valid = traded.length ? traded : rows
      const lead = valid.reduce((best, row) => (row.volume > best.volume ? row : best), valid[0])
      return {
        time,
        open: lead.open,
        high: Math.max(...valid.map((row) => row.high)),
        low: Math.min(...valid.map((row) => row.low)),
        close: lead.close,
        volume: rows.reduce((sum, row) => sum + row.volume, 0),
      }
    })
}

/** Parses one Naver minute chart response; throws on any malformed row. */
export function parseMinuteResponse(text: string, venue: Venue, day: string, lastDay = day) {
  const data = JSON.parse(text) as Record<string, unknown>
  if (data.stockExchangeType !== venue || !Array.isArray(data.priceInfos))
    throw new Error('분봉 응답 형식이 올바르지 않습니다.')
  const bars: RawBar[] = []
  const seen = new Set<string>()
  for (const row of data.priceInfos as Record<string, unknown>[]) {
    const time = String(row?.localDateTime ?? '')
    const values = [
      row?.openPrice,
      row?.highPrice,
      row?.lowPrice,
      row?.currentPrice,
      row?.accumulatedTradingVolume,
    ]
    if (
      !/^\d{14}$/.test(time) ||
      seen.has(time) ||
      values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    )
      throw new Error('분봉 행 형식이 올바르지 않습니다.')
    seen.add(time)
    const date = time.slice(0, 8)
    if (date < day || date > lastDay) continue
    const [open, high, low, close, volume] = values as number[]
    bars.push({ time, open, high, low, close, volume: Math.round(volume) })
  }
  return {
    bars,
    status: typeof data.marketStatus === 'string' ? data.marketStatus : undefined,
  }
}

/**
 * Highest clock-aligned `size`-minute trade value in the bars (any venues; each 1-minute bar
 * counts volume × (O+H+L+C)/4, an estimate since minute bars carry no trade value).
 */
export function peakTradeValue(bars: RawBar[], size = PEAK_MINUTES) {
  const buckets = new Map<string, number>()
  for (const bar of bars) {
    if (
      !(bar.volume > 0) ||
      !Number.isFinite(bar.volume) ||
      !validPrices(bar.open, bar.high, bar.low, bar.close)
    )
      continue
    const minutes = Number(bar.time.slice(8, 10)) * 60 + Number(bar.time.slice(10, 12))
    const start = Math.floor(minutes / size) * size
    const key = `${bar.time.slice(0, 8)}${String(Math.floor(start / 60)).padStart(2, '0')}${String(start % 60).padStart(2, '0')}`
    const value = (bar.volume * (bar.open + bar.high + bar.low + bar.close)) / 4
    buckets.set(key, (buckets.get(key) ?? 0) + value)
  }
  let peak: { value: number; time: string } | undefined
  for (const [time, value] of buckets)
    if (!peak || value > peak.value || (value === peak.value && time < peak.time))
      peak = { value, time }
  return peak
}

export function completeBars(bars: RawBar[], now: number): MinuteBar[] {
  return bars.map((bar) => ({ ...bar, complete: minuteStart(bar.time) + 60_000 <= now }))
}

export interface TodayBar {
  date: string
  open: number | null
  high: number | null
  low: number | null
  close: number | null
  volume: number | null
}

/**
 * All-time high (max daily high), 3-year max daily volume and 3-year max close-to-close gain
 * on the integrated (KRX_NXT) series, with today's provisional bar used for price and gain only.
 */
export function computeDailyStats(
  history: DailyBar[],
  today: TodayBar | undefined,
  day: string,
): Omit<WatchDailyStats, 'code' | 'computedAt' | 'state'> {
  const bars: TodayBar[] = history
    .filter(
      (bar) =>
        bar.date < day &&
        !bar.provisional &&
        bar.quality !== 'provider-inconsistent' &&
        isDailyDate(bar.date),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
  const includesToday = !!today && today.close !== null && today.date === day
  if (includesToday && today) bars.push(today)
  const cutoff = volumeWindowStart(day)
  const result: Omit<WatchDailyStats, 'code' | 'computedAt' | 'state'> = {
    includesToday,
    firstDate: bars[0]?.date,
    lastDate: bars.at(-1)?.date,
  }
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]
    const high = bar.high ?? bar.close
    if (high !== null && high > 0 && (!result.allTimeHigh || high > result.allTimeHigh.price))
      result.allTimeHigh = { price: high, date: bar.date }
    if (bar.date < cutoff) continue
    if (
      bar.date < day &&
      bar.volume !== null &&
      Number.isSafeInteger(bar.volume) &&
      bar.volume > 0 &&
      validPrices(bar.open, bar.high, bar.low, bar.close) &&
      (!result.maxVolume3y || bar.volume > result.maxVolume3y.volume)
    )
      result.maxVolume3y = { volume: bar.volume, date: bar.date }
    const previous = bars[index - 1]?.close
    if (bar.close !== null && previous) {
      const ratio = (bar.close / previous - 1) * 100
      if (!result.maxGain3y || ratio > result.maxGain3y.ratio)
        result.maxGain3y = {
          ratio: Math.round(ratio * 100) / 100,
          date: bar.date,
          close: bar.close,
          previousClose: previous,
        }
    }
  }
  if (includesToday && today) {
    const previous = bars.at(-2)?.close
    result.today = {
      close: today.close,
      volume: today.volume,
      ratio:
        today.close !== null && previous
          ? Math.round((today.close / previous - 1) * 10000) / 100
          : null,
    }
  }
  return result
}

interface Task {
  due: number
  /** Last stored minute, used for incremental requests. */
  last?: string
  day: string
  ineligible?: boolean
  /** Time the last successful request began, excluding local history and backfills. */
  checked?: number
}

/**
 * Collects today's 1-minute KRX and NXT bars for watchlist stocks in a continuous round robin,
 * stores them with a synthetic integrated series, and recomputes daily records every minute.
 * Today's candidates are collected too, once a minute and without history or records, for the
 * 3-minute trade-value peak.
 */
export class WatchMarketService {
  private db: DatabaseSync
  private codes: string[] = []
  /** Candidate codes as given, and those not already on the watchlist (collected lightly). */
  private candidates: string[] = []
  private extra: string[] = []
  /** Codes whose stored bars changed since the last peak calculation. */
  private dirty = new Set<string>()
  private turn = 0
  private tasks = new Map<string, Task>()
  private state: WatchMarketState = { revision: 0, minutes: {}, stats: {}, peaks: {} }
  private history = new Map<string, { at: number; day: string; bars: DailyBar[] }>()
  private timer?: ReturnType<typeof setInterval>
  private statsTimer?: ReturnType<typeof setInterval>
  private publishTimer?: ReturnType<typeof setTimeout>
  private inflight?: Promise<void>
  /** Backfill retry time per `code:venue` after a failure. */
  private backfillRetry = new Map<string, number>()
  private statsRun?: Promise<void>
  private blockedUntil = 0
  private disposed = false
  private controller = new AbortController()
  private fetcher: Fetcher
  private daily: DailyReader
  private changed: (state: WatchMarketState) => void
  private now: () => number
  /** Minimum revisit per stock and venue while the market is open. */
  readonly revisitMs: number
  constructor(
    file: string,
    daily: DailyReader,
    changed: (state: WatchMarketState) => void,
    fetcher: Fetcher = fetch,
    now: () => number = Date.now,
    revisitMs = 2000,
  ) {
    this.daily = daily
    this.changed = changed
    this.fetcher = fetcher
    this.now = now
    this.revisitMs = revisitMs
    this.db = new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS minute_bars(code TEXT NOT NULL, series TEXT NOT NULL, time TEXT NOT NULL,
        open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume INTEGER NOT NULL,
        PRIMARY KEY(code, series, time)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS minute_backfill(code TEXT NOT NULL, series TEXT NOT NULL, day TEXT NOT NULL,
        PRIMARY KEY(code, series)) WITHOUT ROWID;`)
    // Keep a month of collected days for later review; older rows are not used.
    this.db
      .prepare('DELETE FROM minute_bars WHERE time < ?')
      .run(`${shiftDate(kstDate(now()), -31)}000000`)
  }

  start() {
    this.timer = setInterval(() => void this.step(), 150)
    this.timer.unref()
    this.statsTimer = setInterval(() => void this.refreshStats(), 60_000)
    this.statsTimer.unref()
    void this.refreshStats()
  }
  snapshot() {
    this.refreshPeaks()
    return structuredClone(this.state)
  }
  private emit() {
    this.state.revision++
    this.changed(this.snapshot())
  }
  private publish(immediate = false) {
    if (this.disposed) return
    if (immediate) {
      clearTimeout(this.publishTimer)
      this.publishTimer = undefined
      this.emit()
      return
    }
    // Coalesce per-request updates to at most one renderer message per second.
    this.publishTimer ??= setTimeout(() => {
      this.publishTimer = undefined
      this.emit()
    }, 1000)
  }
  /** Recomputes the 3-minute peaks of changed codes; drops other days and untracked codes. */
  private refreshPeaks() {
    const day = kstDate(this.now())
    const tracked = new Set([...this.codes, ...this.extra])
    const read = this.db.prepare(
      "SELECT time,open,high,low,close,volume FROM minute_bars WHERE code=? AND series='KRX_NXT' AND time BETWEEN ? AND ?",
    )
    for (const code of this.dirty) {
      if (!tracked.has(code)) continue
      const rows = (read.all(code, `${day}000000`, `${day}235959`) as unknown as RawBar[]).map(
        (row) => ({ ...row, volume: Number(row.volume) }),
      )
      const peak = peakTradeValue(rows)
      if (peak) {
        const krx = this.tasks.get(`${code}:KRX`)
        const nxt = this.tasks.get(`${code}:NXT`)
        // Cached bars may be from before launch. A partial refresh can understate the peak.
        const verified =
          krx?.day === day && nxt?.day === day && krx.checked && nxt.checked
            ? nxt.ineligible
              ? krx.checked
              : Math.min(krx.checked, nxt.checked)
            : undefined
        this.state.peaks[code] = {
          ...peak,
          size: PEAK_MINUTES,
          checkedAt: verified ? new Date(verified).toISOString() : '',
        } satisfies MinutePeak
      } else delete this.state.peaks[code]
    }
    this.dirty.clear()
    for (const [code, peak] of Object.entries(this.state.peaks))
      if (!tracked.has(code) || !peak.time.startsWith(day)) delete this.state.peaks[code]
  }

  /** Today's candidates: collected once a minute for the trade-value peak only. */
  setCandidates(codes: string[]) {
    const next = [...new Set(codes)]
    if (next.join(',') === this.candidates.join(',')) return
    this.candidates = next
    this.updateExtra()
    this.publish(true)
  }
  private updateExtra() {
    this.extra = this.candidates.filter((code) => !this.codes.includes(code))
    const tracked = new Set([...this.codes, ...this.extra])
    for (const key of this.tasks.keys()) if (!tracked.has(key.slice(0, 6))) this.tasks.delete(key)
    // Peaks of newly tracked codes may already be computable from stored bars.
    for (const code of tracked) if (!this.state.peaks[code]) this.dirty.add(code)
  }

  setSymbols(codes: string[]) {
    const next = [...new Set(codes)]
    if (next.join(',') === this.codes.join(',')) return
    const added = next.filter((code) => !this.codes.includes(code))
    this.codes = next
    this.updateExtra()
    for (const code of Object.keys(this.state.minutes))
      if (!next.includes(code)) delete this.state.minutes[code]
    for (const code of Object.keys(this.state.stats))
      if (!next.includes(code)) delete this.state.stats[code]
    for (const code of added) {
      // Ask the daily cache to prioritize history for newly watched stocks.
      void this.daily.query({ kind: 'prepare', code }).catch(() => {})
      this.history.delete(code)
    }
    this.publish(true)
    if (added.length) void this.refreshStats(added)
  }

  /** Stored bars for one stock and series on a KST day (default today). */
  bars(code: string, series: MinuteSeries = 'KRX_NXT', day = kstDate(this.now())): MinuteBar[] {
    const rows = this.db
      .prepare(
        'SELECT time,open,high,low,close,volume FROM minute_bars WHERE code=? AND series=? AND time BETWEEN ? AND ? ORDER BY time',
      )
      .all(code, series, `${day}000000`, `${day}235959`) as unknown as RawBar[]
    return completeBars(
      rows.map((row) => ({ ...row, volume: Number(row.volume) })),
      this.now(),
    )
  }

  private step(): Promise<void> {
    if (this.inflight || this.disposed || (!this.codes.length && !this.extra.length))
      return Promise.resolve()
    const now = this.now()
    if (now < this.blockedUntil) return Promise.resolve()
    const day = kstDate(now)
    const due = (codes: string[]) => {
      let next: { key: string; task: Task } | undefined
      for (const code of codes)
        for (const venue of ['KRX', 'NXT'] as const) {
          const key = `${code}:${venue}`
          let task = this.tasks.get(key)
          if (!task || task.day !== day) {
            task = { due: 0, day }
            this.tasks.set(key, task)
          }
          if (task.due <= now && (!next || task.due < next.task.due)) next = { key, task }
        }
      return next
    }
    const live = due(this.codes)
    const light = due(this.extra)
    const backfill = this.pendingBackfill(day, now)
    // Every third request fills earlier days and the next one serves a candidate; otherwise
    // watchlist stocks come first and the others take whatever turn is free.
    const turn = this.turn % 3
    const pick = (
      turn === 0
        ? ['backfill', 'light', 'live']
        : turn === 1
          ? ['light', 'live', 'backfill']
          : ['live', 'light', 'backfill']
    ).find((kind) => (kind === 'backfill' ? backfill : kind === 'light' ? light : live))
    if (!pick) return Promise.resolve()
    this.turn++
    if (pick === 'backfill' && backfill) {
      this.inflight = this.fetchBackfill(backfill.slice(0, 6), backfill.slice(7) as Venue, day)
        .catch(() => {})
        .finally(() => {
          this.inflight = undefined
        })
      return this.inflight
    }
    const next = pick === 'light' ? light : live
    if (!next) return Promise.resolve()
    const { key, task } = next
    this.inflight = this.fetchVenue(key.slice(0, 6), key.slice(7) as Venue, task)
      .catch(() => {})
      .finally(() => {
        this.inflight = undefined
      })
    return this.inflight
  }
  /** Makes every request that is currently due, one at a time (tests and manual refresh). */
  async drain() {
    for (let guard = 0; guard < 1000; guard++) {
      const now = this.now()
      if (
        now < this.blockedUntil ||
        (![...this.tasks.values()].some((task) => task.due <= now) &&
          !this.pendingBackfill(kstDate(now), now))
      )
        if (guard > 0) break
      await this.step()
    }
  }

  private async fetchVenue(code: string, venue: Venue, task: Task) {
    const now = this.now()
    const day = task.day
    // Candidates only feed the peak: no collection status, slower revisits.
    const light = !this.codes.includes(code)
    const status: WatchMinuteStatus | undefined = light
      ? undefined
      : (this.state.minutes[code] ?? { code, day, bars: 0, nxt: 'unknown' })
    if (status) this.state.minutes[code] = status
    // Re-read two minutes before the last stored bar so forming bars are corrected.
    const from = task.last
      ? kstMinute(Math.max(minuteStart(task.last) - 120_000, minuteStart(`${day}000000`)))
      : `${day}0000`
    try {
      const text = await this.download(code, venue, `${from}00`, `${day}235959`)
      const parsed = parseMinuteResponse(text, venue, day)
      if (this.disposed || task.day !== kstDate(this.now())) return
      if (venue === 'NXT' && !parsed.bars.length && !parsed.status) {
        // Stocks outside NXT return an empty list without a market status.
        task.ineligible = true
        if (status) status.nxt = 'no'
        task.due = now + 10 * 60_000
      } else {
        task.ineligible = false
        if (status && venue === 'NXT') status.nxt = 'yes'
        this.store(code, venue, parsed.bars)
        task.last = parsed.bars.at(-1)?.time ?? task.last
        const open = parsed.status === 'OPEN' && inTradingWindow(now)
        task.due =
          now +
          (open
            ? light
              ? CANDIDATE_REVISIT
              : this.revisitMs
            : inTradingWindow(now)
              ? light
                ? 2 * CANDIDATE_REVISIT
                : 30_000
              : 10 * 60_000)
      }
      task.checked = now
      this.dirty.add(code)
      if (status) {
        this.refreshStatus(status, day)
        status.error = undefined
      }
      if (this.blockedUntil <= this.now()) {
        this.state.blockedUntil = undefined
        this.state.error = undefined
      }
    } catch (error) {
      if (this.controller.signal.aborted) return
      if (status) status.error = error instanceof Error ? error.message : '분봉 갱신 실패'
      task.due = this.now() + (light ? CANDIDATE_REVISIT : 15_000)
    } finally {
      this.publish()
    }
  }

  /** GET one Naver minute chart range; applies the shared 403/429 cooldown. */
  private async download(code: string, venue: Venue, start: string, end: string) {
    const response = await this.fetcher(
      `https://api.stock.naver.com/chart/domestic/${venue === 'NXT' ? 'NXT/' : ''}item/${code}/minute?startDateTime=${start}&endDateTime=${end}&wrapper=true`,
      {
        headers: { 'User-Agent': 'ATS-Desktop/0.1 WatchMinutes' },
        redirect: 'error',
        signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(20_000)]),
      },
    )
    if (!response.ok) {
      await response.body?.cancel()
      const retry = Number(response.headers.get('retry-after'))
      if (response.status === 403 || response.status === 429) {
        const wait = Math.max(
          response.status === 403 ? 600_000 : 60_000,
          Number.isFinite(retry) ? retry * 1000 : 0,
        )
        this.blockedUntil = this.now() + wait
        this.state.blockedUntil = new Date(this.blockedUntil).toISOString()
        this.state.error = `네이버 분봉 요청 제한(${response.status})으로 ${Math.round(wait / 60_000)}분 대기합니다.`
      }
      throw new Error(`네이버 분봉 응답 오류 (${response.status})`)
    }
    const text = await response.text()
    if (text.length > 8_000_000) throw new Error('분봉 응답이 예상 크기를 초과했습니다.')
    return text
  }

  /** The next `code:venue` whose earlier days have not been filled today, if any. */
  private pendingBackfill(day: string, now: number) {
    const done = this.db.prepare('SELECT day FROM minute_backfill WHERE code=? AND series=?')
    for (const code of this.codes)
      for (const venue of ['KRX', 'NXT'] as const) {
        const key = `${code}:${venue}`
        if ((this.backfillRetry.get(key) ?? 0) > now) continue
        const row = done.get(code, venue) as { day: string } | undefined
        if (row?.day !== day) return key
      }
    return undefined
  }

  /**
   * Fills the days before today with everything Naver still serves (about 7 trading days for
   * KRX, 5 for NXT). Runs once per stock, venue and day; today's bars come from live polling.
   */
  private async fetchBackfill(code: string, venue: Venue, day: string) {
    const key = `${code}:${venue}`
    const from = shiftDate(day, -BACKFILL_DAYS)
    const to = shiftDate(day, -1)
    try {
      const text = await this.download(code, venue, `${from}000000`, `${to}235959`)
      const parsed = parseMinuteResponse(text, venue, from, to)
      if (this.disposed || !this.codes.includes(code)) return
      this.store(code, venue, parsed.bars)
      this.db.prepare('INSERT OR REPLACE INTO minute_backfill VALUES (?,?,?)').run(code, venue, day)
      this.backfillRetry.delete(key)
      const status = this.state.minutes[code]
      if (status) this.refreshStatus(status, kstDate(this.now()))
    } catch (error) {
      if (this.controller.signal.aborted) return
      this.backfillRetry.set(key, this.now() + 60_000)
      const status = this.state.minutes[code]
      if (status) status.error = error instanceof Error ? error.message : '과거 분봉 수집 실패'
    } finally {
      this.publish()
    }
  }

  private refreshStatus(status: WatchMinuteStatus, day: string) {
    const code = status.code
    const merged = this.db
      .prepare(
        "SELECT COUNT(*) AS n, MIN(time) AS first, MAX(time) AS last FROM minute_bars WHERE code=? AND series='KRX_NXT' AND time BETWEEN ? AND ?",
      )
      .get(code, `${day}000000`, `${day}235959`) as { n: number; first?: string; last?: string }
    const latest = merged.last
      ? (this.db
          .prepare("SELECT close FROM minute_bars WHERE code=? AND series='KRX_NXT' AND time=?")
          .get(code, merged.last) as { close: number } | undefined)
      : undefined
    const days = this.db
      .prepare(
        "SELECT COUNT(DISTINCT substr(time,1,8)) AS n, MIN(time) AS first FROM minute_bars WHERE code=? AND series='KRX_NXT'",
      )
      .get(code) as { n: number; first?: string }
    Object.assign(status, {
      day,
      bars: Number(merged.n),
      firstTime: merged.first ?? undefined,
      lastTime: merged.last ?? undefined,
      close: latest?.close,
      days: Number(days.n),
      since: days.first?.slice(0, 8),
      checkedAt: new Date(this.now()).toISOString(),
    })
  }

  /** Stored bars from `fromDay` through today, oldest first (multi-day chart view). */
  range(code: string, series: MinuteSeries = 'KRX_NXT', fromDay?: string): MinuteBar[] {
    const start = fromDay ?? shiftDate(kstDate(this.now()), -31)
    const rows = this.db
      .prepare(
        'SELECT time,open,high,low,close,volume FROM minute_bars WHERE code=? AND series=? AND time >= ? ORDER BY time',
      )
      .all(code, series, `${start}000000`) as unknown as RawBar[]
    return completeBars(
      rows.map((row) => ({ ...row, volume: Number(row.volume) })),
      this.now(),
    )
  }
  /** Whether a code is on the watchlist and therefore has collected minute bars. */
  watching(code: string) {
    return this.codes.includes(code)
  }

  private store(code: string, venue: Venue, bars: RawBar[]) {
    if (!bars.length) return
    this.dirty.add(code)
    const insert = this.db.prepare('INSERT OR REPLACE INTO minute_bars VALUES (?,?,?,?,?,?,?,?)')
    const from = bars[0].time
    const to = `${(bars.at(-1)?.time ?? from).slice(0, 8)}235959`
    this.db.exec('BEGIN')
    try {
      for (const bar of bars)
        insert.run(code, venue, bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume)
      const read = (series: Venue) =>
        (
          this.db
            .prepare(
              'SELECT time,open,high,low,close,volume FROM minute_bars WHERE code=? AND series=? AND time BETWEEN ? AND ?',
            )
            .all(code, series, from, to) as unknown as RawBar[]
        ).map((row) => ({ ...row, volume: Number(row.volume) }))
      for (const bar of mergeVenues(read('KRX'), read('NXT')))
        insert.run(code, 'KRX_NXT', bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Today's integrated bar: the quote cache snapshot, or the merged minutes as fallback. */
  async todayBar(code: string): Promise<TodayBar | undefined> {
    const day = kstDate(this.now())
    const today = await this.daily
      .query({ kind: 'today', code, series: 'KRX_NXT' })
      .then((result) => result.data.find((bar) => bar.date === day))
      .catch(() => undefined)
    if (today && today.close !== null) return today
    const bars = this.bars(code, 'KRX_NXT', day)
    if (!bars.length) return undefined
    return {
      date: day,
      open: bars[0].open,
      high: Math.max(...bars.map((bar) => bar.high)),
      low: Math.min(...bars.map((bar) => bar.low)),
      close: bars.at(-1)?.close ?? null,
      volume: bars.reduce((sum, bar) => sum + bar.volume, 0),
    }
  }

  refreshStats(codes = this.codes): Promise<void> {
    if (this.statsRun || this.disposed) return this.statsRun ?? Promise.resolve()
    this.statsRun = (async () => {
      for (const code of codes) {
        if (this.disposed || !this.codes.includes(code)) continue
        this.state.stats[code] = await this.computeStats(code)
      }
      this.publish(true)
    })().finally(() => {
      this.statsRun = undefined
    })
    return this.statsRun
  }
  private async computeStats(code: string): Promise<WatchDailyStats> {
    const now = this.now()
    const day = kstDate(now)
    const computedAt = new Date(now).toISOString()
    try {
      let cached = this.history.get(code)
      // History changes at most once per day; re-read every 30 minutes or when not ready.
      if (!cached || cached.day !== day || now - cached.at > 30 * 60_000 || !cached.bars.length) {
        const result = await this.daily.query({
          kind: 'history',
          code,
          series: 'KRX_NXT',
          limit: 20000,
        })
        if (!result.data.length) {
          const state = result.readiness?.state
          if (state !== 'empty') void this.daily.query({ kind: 'prepare', code }).catch(() => {})
          return {
            code,
            computedAt,
            state: state === 'empty' ? 'empty' : 'pending',
            includesToday: false,
            error: result.readiness?.error,
          }
        }
        cached = { at: now, day, bars: result.data }
        // A partial high could let a stock pass too early. Retry on the next stats pass.
        if (result.truncated || (result.readiness && result.readiness.state !== 'ready')) {
          const stats = computeDailyStats(cached.bars, await this.todayBar(code), day)
          delete stats.maxVolume3y
          delete stats.allTimeHigh
          this.history.delete(code)
          return { code, computedAt, state: 'ready', ...stats }
        }
        this.history.set(code, cached)
      }
      return {
        code,
        computedAt,
        state: 'ready',
        ...computeDailyStats(cached.bars, await this.todayBar(code), day),
      }
    } catch (error) {
      return {
        code,
        computedAt,
        state: 'error',
        includesToday: false,
        error: error instanceof Error ? error.message : '일봉 기록 계산 실패',
      }
    }
  }

  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    clearInterval(this.statsTimer)
    clearTimeout(this.publishTimer)
    this.controller.abort()
    await this.inflight
    await this.statsRun
    this.db.close()
  }
}
