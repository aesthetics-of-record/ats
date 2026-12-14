import type { DailyBar } from '../../../shared/daily-bars'
import type { MinuteBar } from '../../../shared/market-context'

export type MinuteInterval = 'm1' | 'm3' | 'm5' | 'm10' | 'm30' | 'm60'
export type CandleInterval = 'day' | 'week' | 'month' | 'year' | MinuteInterval
export const MINUTE_INTERVALS: MinuteInterval[] = ['m1', 'm3', 'm5', 'm10', 'm30', 'm60']
export const DAILY_INTERVALS = ['day', 'week', 'month', 'year'] as const
export const candleLabels: Record<CandleInterval, string> = {
  m1: '1분',
  m3: '3분',
  m5: '5분',
  m10: '10분',
  m30: '30분',
  m60: '60분',
  day: '일',
  week: '주',
  month: '월',
  year: '년',
}
export function isMinuteInterval(value: CandleInterval): value is MinuteInterval {
  return value.startsWith('m') && value !== 'month'
}

/** Minute bars as chart rows; `date` carries YYYYMMDDHHmm so sorting and keys stay unique. */
export function minuteRows(bars: MinuteBar[], code: string, series: string): DailyBar[] {
  return bars.map((bar) => ({
    code,
    date: bar.time.slice(0, 12),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    tradeValue: null,
    series: series as DailyBar['series'],
    closeMethod: 'provider',
    adjustment: 'unadjusted',
    provisional: !bar.complete,
    quoteAt: null,
    collectedAt: '',
  }))
}
/**
 * Live 1-minute bars built in the renderer from the 1-second current-price snapshots (last trade
 * time, price and cumulative volume). They fill the minutes the stored Naver bars have not
 * reached yet; volume is the growth of the cumulative volume between snapshots.
 */
export interface LiveTape {
  day: string
  lastTime: string
  lastVolume: number | null
  minutes: MinuteBar[]
}
/** KST YYYYMMDDHHmmss of an epoch time. */
export function kstStamp(time: number) {
  return new Date(time + 9 * 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14)
}
export const EMPTY_TAPE: LiveTape = { day: '', lastTime: '', lastVolume: null, minutes: [] }

/** Adds one snapshot (`time` = KST YYYYMMDDHHmmss of the last trade). Unchanged → same tape. */
export function addTick(
  tape: LiveTape,
  tick: { time: string; price: number | null; volume: number | null },
): LiveTape {
  const price = tick.price
  if (!price || !(price > 0) || !/^\d{14}$/.test(tick.time)) return tape
  const day = tick.time.slice(0, 8)
  const base = tape.day === day ? tape : { ...EMPTY_TAPE, day }
  // Older snapshots (out of order) never move the tape back.
  if (base.lastTime && tick.time < base.lastTime) return tape
  const last = base.minutes.at(-1)
  // A smaller cumulative volume means the source changed: restart the baseline without volume.
  const delta =
    base.lastVolume === null || tick.volume === null || tick.volume < base.lastVolume
      ? 0
      : tick.volume - base.lastVolume
  const traded = !base.lastTime || delta > 0 || last?.close !== price
  if (!traded) {
    if (base.lastTime === tick.time && base.lastVolume === tick.volume) return tape
    return { ...base, lastTime: tick.time, lastVolume: tick.volume ?? base.lastVolume }
  }
  const time = `${tick.time.slice(0, 12)}00`
  const minutes = base.minutes.slice()
  if (last?.time === time)
    minutes[minutes.length - 1] = {
      ...last,
      high: Math.max(last.high, price),
      low: Math.min(last.low, price),
      close: price,
      volume: last.volume + delta,
    }
  else
    minutes.push({
      time,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: delta,
      complete: false,
    })
  return {
    day,
    lastTime: tick.time,
    lastVolume: tick.volume ?? base.lastVolume,
    minutes: minutes.slice(-180),
  }
}

/**
 * Stored 1-minute bars with the live tape on top: a finished stored minute wins, a forming one
 * takes the live high/low/close (and the larger volume), and live minutes newer than the last
 * stored bar are appended. Live minutes the stored data has already passed are dropped.
 */
export function mergeLiveMinutes(stored: MinuteBar[], tape: LiveTape, now: number): MinuteBar[] {
  if (!tape.minutes.length) return stored
  const current = `${kstStamp(now).slice(0, 12)}00`
  const result = stored.slice()
  const recent = new Map<string, number>()
  for (let i = Math.max(0, stored.length - 400); i < stored.length; i++)
    recent.set(stored[i].time, i)
  const lastStored = stored.at(-1)?.time ?? ''
  for (const live of tape.minutes) {
    const index = recent.get(live.time)
    if (index !== undefined) {
      const bar = result[index]
      if (bar.complete) continue
      result[index] = {
        ...bar,
        high: Math.max(bar.high, live.high),
        low: Math.min(bar.low, live.low),
        close: live.close,
        volume: Math.max(bar.volume, live.volume),
        complete: live.time < current,
      }
    } else if (live.time > lastStored) result.push({ ...live, complete: live.time < current })
  }
  return result
}

export type ChartBar = DailyBar & { endDate?: string }
export type ChartViewport = { count: number; offset: number }

/** Zoom kept per interval: a period preset (calendar months) or a number of candles. */
export type ChartZoom = { months: number } | { count: number }
/** The last interval and zoom, reused for the next stock and after a restart. */
export interface ChartPreference {
  interval: CandleInterval
  zooms: Partial<Record<CandleInterval, ChartZoom>>
}
export const DEFAULT_CHART_PREFERENCE: ChartPreference = { interval: 'day', zooms: {} }
const INTERVALS: readonly CandleInterval[] = [...MINUTE_INTERVALS, ...DAILY_INTERVALS]

/** Stored preference JSON; anything unknown falls back to the defaults. */
export function parseChartPreference(text: string | null | undefined): ChartPreference {
  let value: unknown
  try {
    value = JSON.parse(text ?? '')
  } catch {
    return DEFAULT_CHART_PREFERENCE
  }
  const row = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const interval = INTERVALS.includes(row.interval as CandleInterval)
    ? (row.interval as CandleInterval)
    : DEFAULT_CHART_PREFERENCE.interval
  const zooms: ChartPreference['zooms'] = {}
  const stored = row.zooms && typeof row.zooms === 'object' ? row.zooms : {}
  for (const [key, zoom] of Object.entries(stored as Record<string, unknown>)) {
    if (!INTERVALS.includes(key as CandleInterval) || !zoom || typeof zoom !== 'object') continue
    const { months, count } = zoom as { months?: unknown; count?: unknown }
    if (Number.isInteger(months) && Number(months) >= 1 && Number(months) <= 360)
      zooms[key as CandleInterval] = { months: Number(months) }
    else if (Number.isInteger(count) && Number(count) >= 5 && Number(count) <= 1200)
      zooms[key as CandleInterval] = { count: Number(count) }
  }
  return { interval, zooms }
}

function periodKey(date: string, interval: CandleInterval) {
  if (isMinuteInterval(interval)) {
    // Buckets aligned to the clock within each day (09:00, 09:05, ...).
    const size = Number(interval.slice(1))
    const minutes = Number(date.slice(8, 10)) * 60 + Number(date.slice(10, 12))
    return `${date.slice(0, 8)}:${Math.floor(minutes / size) * size}`
  }
  if (interval === 'year') return date.slice(0, 4)
  if (interval === 'month') return date.slice(0, 6)
  if (interval === 'day') return date
  const monday = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6))),
  )
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

// Input is a single symbol/venue's validated daily history; never mutate the cache rows.
export function aggregateCandles(rows: DailyBar[], interval: CandleInterval): ChartBar[] {
  const result: ChartBar[] = []
  let key = ''
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const next = periodKey(row.date, interval)
    const bar = result.at(-1)
    if (!bar || next !== key) {
      result.push({ ...row, endDate: row.date })
      key = next
      continue
    }
    bar.endDate = row.date
    bar.high = Math.max(Number(bar.high), Number(row.high))
    bar.low = Math.min(Number(bar.low), Number(row.low))
    bar.close = row.close
    bar.volume = bar.volume === null || row.volume === null ? null : bar.volume + row.volume
    bar.tradeValue =
      bar.tradeValue === null || row.tradeValue === null ? null : bar.tradeValue + row.tradeValue
    bar.provisional ||= row.provisional
  }
  return result
}

/** Moving-average periods drawn on every candle interval (5·20·60·120 bars of that interval). */
export const MOVING_AVERAGE_PERIODS = [5, 20, 60, 120] as const
export type MovingAverage = { period: number; values: (number | null)[] }

/**
 * Simple moving averages of the close, aligned with `bars`; null until a full window exists.
 * Computed on the whole series so the first visible candles of a zoomed view are correct.
 */
export function movingAverages(
  bars: { close: number | null }[],
  periods: readonly number[] = MOVING_AVERAGE_PERIODS,
): MovingAverage[] {
  return periods.map((period) => {
    const values: (number | null)[] = []
    let sum = 0
    for (let i = 0; i < bars.length; i++) {
      sum += Number(bars[i].close)
      if (i >= period) sum -= Number(bars[i - period].close)
      values.push(i >= period - 1 ? sum / period : null)
    }
    return { period, values }
  })
}

export function clampViewport(total: number, view: ChartViewport): ChartViewport {
  const count = Math.min(
    total,
    Math.max(Math.min(5, total), Math.min(1200, Math.round(view.count))),
  )
  return { count, offset: Math.max(0, Math.min(total - count, Math.round(view.offset))) }
}

export function zoomViewport(total: number, view: ChartViewport, factor: number, anchor: number) {
  const current = clampViewport(total, view)
  const count = clampViewport(total, { count: current.count * factor, offset: 0 }).count
  const fraction = Math.max(0, Math.min(1, anchor))
  const position = total - current.offset - current.count + fraction * (current.count - 1)
  const start = Math.round(position - fraction * (count - 1))
  return clampViewport(total, { count, offset: total - start - count })
}

export function chartBars(rows: DailyBar[]) {
  return rows
    .filter(
      (row) =>
        row.quality !== 'provider-inconsistent' &&
        [row.open, row.high, row.low, row.close].every(
          (value) => value !== null && Number.isFinite(value) && value > 0,
        ) &&
        Number(row.high) >= Math.max(Number(row.open), Number(row.close)) &&
        Number(row.low) <= Math.min(Number(row.open), Number(row.close)),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
}
export function dailyWindow(rows: DailyBar[], months: number, offset: number) {
  const end = Math.max(0, rows.length - 1 - offset)
  const last = rows[end]
  if (!last) return []
  const year = Number(last.date.slice(0, 4)),
    month = Number(last.date.slice(4, 6)) - 1
  const start = new Date(Date.UTC(year, month - months, 1))
  const finalDay = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  ).getUTCDate()
  start.setUTCDate(Math.min(Number(last.date.slice(6)), finalDay))
  const from = start.toISOString().slice(0, 10).replaceAll('-', '')
  return rows.slice(0, end + 1).filter((row) => row.date >= from)
}
export function chartDate(date: string) {
  if (date.length >= 12)
    return `${date.slice(4, 6)}.${date.slice(6, 8)} ${date.slice(8, 10)}:${date.slice(10, 12)}`
  return `${date.slice(0, 4)}.${date.slice(4, 6)}.${date.slice(6)}`
}
export function chartNumber(value: number | null | undefined) {
  return value === null || value === undefined
    ? '—'
    : value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
}

// Replace a date's snapshot, never add cumulative volume repeatedly.
export function mergeLiveCandles(
  history: DailyBar[],
  current: DailyBar[],
  code: string,
  series: string,
): DailyBar[] {
  const rows = new Map(
    history
      .filter((row) => row.code === code && row.series === series)
      .map((row) => [row.date, row]),
  )
  for (const row of current) {
    if (row.code === code && row.series === series) rows.set(row.date, row)
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date))
}
