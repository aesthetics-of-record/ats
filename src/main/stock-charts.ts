import { type DailyBar, shiftDate } from '../shared/daily-bars.ts'
import type { MinuteBar } from '../shared/market-context.ts'

/**
 * Chart images attached to stock alerts sent to chat channels: the last 150 daily candles, up to
 * 150 monthly candles and the day's 3-minute candles, drawn as SVG (rasterized elsewhere), plus
 * the trade-value lines that go with them.
 */

/** One candle of an alert chart. */
export interface ChartCandle {
  /** YYYYMMDD (day), YYYYMM (month) or YYYYMMDDHHmm (minute bucket start). */
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  /** Trade value in won. */
  value: number
  /** The trade value is volume × (O+H+L+C)/4, not a reported figure. */
  estimated: boolean
  /** Still forming (the current minutes). */
  forming?: boolean
}

export const DAILY_CANDLES = 150
export const MONTHLY_CANDLES = 150
export const MINUTE_SIZE = 3
/** Moving-average periods, as in the app's chart. */
export const CHART_AVERAGES = [5, 20, 60, 120] as const
export const CHART_WIDTH = 1200
export const CHART_HEIGHT = 675

const UP = '#e5484d'
const DOWN = '#3b82f6'
const INK = '#16181d'
const MUTED = '#6b7280'
const FAINT = '#9ca3af'
const GRID = '#eef0f3'
const AVERAGE_COLORS: Record<number, string> = {
  5: '#c0369f',
  20: '#d48a00',
  60: '#0f9f6e',
  120: '#8b8d98',
}
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', 'Segoe UI', sans-serif"

const pad2 = (value: number) => String(value).padStart(2, '0')
const average = (bar: { open: number; high: number; low: number; close: number }) =>
  (bar.open + bar.high + bar.low + bar.close) / 4
export function validPrices(open: unknown, high: unknown, low: unknown, close: unknown) {
  const values = [open, high, low, close]
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value) && value > 0))
    return false
  const [o, h, l, c] = values as number[]
  return h >= Math.max(o, c) && l <= Math.min(o, c)
}

// ---- Candles -----------------------------------------------------------------------------------

/**
 * Daily candles: the validated history before `today`, then today's live bar. Past days carry no
 * trade value, so theirs is estimated; today's is the reported one when present.
 */
export function dailyCandles(history: DailyBar[], today: string, current?: DailyBar) {
  const byDate = new Map<string, ChartCandle>()
  for (const bar of history) {
    if (bar.date >= today || bar.quality === 'provider-inconsistent') continue
    if (!validPrices(bar.open, bar.high, bar.low, bar.close)) continue
    const candle = {
      time: bar.date,
      open: Number(bar.open),
      high: Number(bar.high),
      low: Number(bar.low),
      close: Number(bar.close),
      volume: Math.max(0, Number(bar.volume) || 0),
    }
    byDate.set(bar.date, { ...candle, value: candle.volume * average(candle), estimated: true })
  }
  const candles = [...byDate.values()].sort((a, b) => a.time.localeCompare(b.time))
  if (
    current &&
    current.date === today &&
    validPrices(current.open, current.high, current.low, current.close)
  ) {
    const candle = {
      time: today,
      open: Number(current.open),
      high: Number(current.high),
      low: Number(current.low),
      close: Number(current.close),
      volume: Math.max(0, Number(current.volume) || 0),
    }
    const reported = current.tradeValue !== null && Number.isFinite(current.tradeValue)
    candles.push({
      ...candle,
      value: reported ? Number(current.tradeValue) : candle.volume * average(candle),
      estimated: !reported,
    })
  }
  return candles
}

/** Calendar-month candles from daily ones (oldest first). */
export function monthlyCandles(days: ChartCandle[]) {
  const months: ChartCandle[] = []
  for (const day of days) {
    const time = day.time.slice(0, 6)
    const last = months.at(-1)
    if (last?.time !== time) {
      months.push({ ...day, time, forming: undefined })
      continue
    }
    last.high = Math.max(last.high, day.high)
    last.low = Math.min(last.low, day.low)
    last.close = day.close
    last.volume += day.volume
    last.value += day.value
    last.estimated ||= day.estimated
  }
  return months
}

/**
 * Clock-aligned N-minute candles of one day's 1-minute bars. Each minute's trade value is volume ×
 * its average price, as for the trade-value peak the app tracks.
 */
export function minuteCandles(bars: MinuteBar[], size = MINUTE_SIZE) {
  const candles: ChartCandle[] = []
  for (const bar of bars) {
    if (!validPrices(bar.open, bar.high, bar.low, bar.close)) continue
    const minutes = Number(bar.time.slice(8, 10)) * 60 + Number(bar.time.slice(10, 12))
    const start = Math.floor(minutes / size) * size
    const time = `${bar.time.slice(0, 8)}${pad2(Math.floor(start / 60))}${pad2(start % 60)}`
    const volume = Math.max(0, bar.volume)
    const value = volume > 0 ? volume * average(bar) : 0
    const last = candles.at(-1)
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high)
      last.low = Math.min(last.low, bar.low)
      last.close = bar.close
      last.volume += volume
      last.value += value
      if (!bar.complete) last.forming = true
      continue
    }
    candles.push({
      time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume,
      value,
      estimated: true,
      ...(bar.complete ? {} : { forming: true }),
    })
  }
  return candles
}

/** Simple moving averages of the close, aligned with `candles`; null until a window is full. */
export function movingAverages(
  candles: ChartCandle[],
  periods: readonly number[] = CHART_AVERAGES,
) {
  return periods.map((period) => {
    const values: (number | null)[] = []
    let sum = 0
    for (let index = 0; index < candles.length; index++) {
      sum += candles[index].close
      if (index >= period) sum -= candles[index - period].close
      values.push(index >= period - 1 ? sum / period : null)
    }
    return { period, values }
  })
}

/** Index of the highest trade value (the earliest on a tie). */
export function peakIndex(candles: ChartCandle[]) {
  let peak = -1
  for (let index = 0; index < candles.length; index++)
    if (candles[index].value > 0 && (peak < 0 || candles[index].value > candles[peak].value))
      peak = index
  return peak
}

// ---- Trade value -------------------------------------------------------------------------------

export interface TradeValueSummary {
  /** Day the current value belongs to (YYYYMMDD). */
  day: string
  /** That day's trade value so far, in won. */
  current?: number
  /** Highest daily trade value in the year before `day` (past days are estimates). */
  yearHigh?: { value: number; date: string; estimated: boolean }
  /** Highest 3-minute trade value of the minute chart's day. */
  peak?: { value: number; time: string; size: number; day: string }
}

export function summarizeTradeValue(input: {
  days: ChartCandle[]
  /** Day the reported trade value is for. */
  day: string
  /** Reported trade value of that day (KRX+NXT quote), if any. */
  current?: number | null
  minutes: ChartCandle[]
  size?: number
}): TradeValueSummary {
  const { days, day } = input
  const summary: TradeValueSummary = { day }
  const todayCandle = days.at(-1)?.time === day ? days.at(-1) : undefined
  const reported =
    input.current !== null && input.current !== undefined && Number.isFinite(input.current)
      ? input.current
      : undefined
  const minuteDay = input.minutes[0]?.time.slice(0, 8)
  const current =
    reported ??
    todayCandle?.value ??
    (minuteDay === day ? input.minutes.reduce((sum, bar) => sum + bar.value, 0) : undefined)
  if (current !== undefined && current > 0) summary.current = current
  const from = shiftDate(day, -365)
  for (const candle of days) {
    if (candle.time < from || candle.time >= day || !(candle.value > 0)) continue
    if (!summary.yearHigh || candle.value > summary.yearHigh.value)
      summary.yearHigh = { value: candle.value, date: candle.time, estimated: candle.estimated }
  }
  const peak = peakIndex(input.minutes)
  if (peak >= 0) {
    const bar = input.minutes[peak]
    summary.peak = {
      value: bar.value,
      time: bar.time,
      size: input.size ?? MINUTE_SIZE,
      day: bar.time.slice(0, 8),
    }
  }
  return summary
}

/** Won in 억/조 as Korean traders read trade value. */
export function money(value: number) {
  const size = Math.abs(value)
  if (size >= 1e12)
    return `${(value / 1e12).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}조원`
  if (size >= 1e8)
    return `${(value / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: size >= 1e10 ? 0 : 1 })}억원`
  if (size >= 1e4) return `${Math.round(value / 1e4).toLocaleString('ko-KR')}만원`
  return `${Math.round(value).toLocaleString('ko-KR')}원`
}
const shortDate = (date: string) => `${date.slice(2, 4)}.${date.slice(4, 6)}.${date.slice(6, 8)}`
const monthDay = (date: string) => `${date.slice(4, 6)}.${date.slice(6, 8)}`
const clock = (time: string) => `${time.slice(8, 10)}:${time.slice(10, 12)}`
function bucketEnd(time: string, size: number) {
  const minutes = Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12)) + size
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`
}

/** The trade-value lines of a chat alert. */
export function tradeValueLines(summary: TradeValueSummary) {
  const lines: string[] = []
  const { current, yearHigh, peak } = summary
  const high = yearHigh
    ? `${money(yearHigh.value)}${yearHigh.estimated ? '(추정)' : ''} · ${shortDate(yearHigh.date)}`
    : undefined
  if (current !== undefined) {
    const ratio = yearHigh ? (current / yearHigh.value) * 100 : undefined
    lines.push(
      `거래대금 ${money(current)}${
        ratio !== undefined
          ? ` · 1년 최고 대비 ${ratio.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%${ratio > 100 ? ' (1년 최고 경신)' : ''}`
          : ''
      }`,
    )
    if (high) lines.push(`1년 최고 거래대금 ${high}`)
  } else if (high) lines.push(`1년 최고 거래대금 ${high}`)
  if (peak)
    lines.push(
      `3분봉 최고 거래대금 ${money(peak.value)}(추정) · ${peak.day !== summary.day ? `${monthDay(peak.day)} ` : ''}${clock(peak.time)}~${bucketEnd(peak.time, peak.size)}`,
    )
  return lines
}

// ---- SVG ---------------------------------------------------------------------------------------

export type ChartInterval = 'day' | 'month' | 'minute'
export interface ChartSpec {
  interval: ChartInterval
  name: string
  symbol: string
  /** What the chart shows, e.g. `일봉 150개`. */
  label: string
  /** Visible candles, oldest first. */
  candles: ChartCandle[]
  /** Moving averages aligned with `candles`. */
  averages?: { period: number; values: (number | null)[] }[]
  /** At least this many candle slots, so a short day keeps its candles narrow. */
  slots?: number
  /** Where the candles sit when there are fewer than the slots. */
  align?: 'left' | 'right'
  /** A candle whose trade value is called out. */
  mark?: { index: number; label: string }
  /** A dashed price line, e.g. the previous close. */
  reference?: { price: number; label: string }
  /** What the change in the header is measured against. */
  changeLabel: string
  /** Price the change is measured against; the previous candle's close by default. */
  base?: number
  /** Footer note on the right, e.g. `2026.12.18 10:23 기준`. */
  stamp: string
}

const xml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const price = (value: number) => value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
const fixed = (value: number) => (Math.round(value * 10) / 10).toString()
const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`

function niceStep(range: number, count: number) {
  const raw = range / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw))
  for (const factor of [1, 2, 2.5, 5, 10]) if (raw <= factor * power) return factor * power
  return 10 * power
}

/** Where the x-axis labels go: the first candle of each month, year or hour. */
function axisLabels(candles: ChartCandle[], interval: ChartInterval) {
  const labels: { index: number; text: string }[] = []
  for (let index = 0; index < candles.length; index++) {
    const time = candles[index].time
    const previous = candles[index - 1]?.time
    if (interval === 'day') {
      if (!previous || previous.slice(0, 6) !== time.slice(0, 6))
        labels.push({ index, text: `${time.slice(2, 4)}.${time.slice(4, 6)}` })
    } else if (interval === 'month') {
      if (!previous || previous.slice(0, 4) !== time.slice(0, 4))
        labels.push({ index, text: time.slice(0, 4) })
    } else if (!previous || previous.slice(8, 10) !== time.slice(8, 10))
      labels.push({ index, text: `${time.slice(8, 10)}:00` })
  }
  return labels
}

/** A candle chart with a trade-value pane, sized CHART_WIDTH × CHART_HEIGHT. */
export function chartSvg(spec: ChartSpec) {
  const W = CHART_WIDTH
  const H = CHART_HEIGHT
  const left = 24
  const right = 1100
  const priceTop = 96
  const priceBottom = 468
  const valueTop = 492
  const valueBottom = 590
  const candles = spec.candles
  const out: string[] = []
  const text = (
    x: number,
    y: number,
    content: string,
    attributes: Record<string, string | number> = {},
  ) =>
    `<text x="${fixed(x)}" y="${fixed(y)}"${Object.entries(attributes)
      .map(([key, value]) => ` ${key}="${xml(String(value))}"`)
      .join('')}>${content}</text>`

  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" height="100%" font-family="${xml(FONT)}">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
  )
  // Header: name, code and what is shown; on the right the last price and its change.
  out.push(
    text(
      left,
      44,
      `<tspan font-weight="700">${xml(spec.name)}</tspan>${spec.name === spec.symbol ? '' : `<tspan dx="10" fill="${MUTED}" font-size="17">${xml(spec.symbol)}</tspan>`}<tspan dx="14" fill="${INK}" font-size="19" font-weight="600">${xml(spec.label)}</tspan>`,
      { 'font-size': 26, fill: INK },
    ),
  )
  const legend = (spec.averages ?? [])
    .filter((item) => item.values.some((value) => value !== null))
    .map(
      (item, index) =>
        `<tspan${index ? ' dx="12"' : ''} fill="${AVERAGE_COLORS[item.period] ?? MUTED}">━</tspan><tspan dx="4">${item.period}</tspan>`,
    )
  const legendParts = [
    legend.length ? `<tspan>이동평균 </tspan>${legend.join('')}` : '',
    spec.reference
      ? `<tspan dx="${legend.length ? 16 : 0}" fill="${FAINT}">┅</tspan><tspan dx="4">${xml(spec.reference.label)}</tspan>`
      : '',
  ].join('')
  if (legendParts) out.push(text(left, 76, legendParts, { 'font-size': 13, fill: MUTED }))
  const last = candles.at(-1)
  if (last) {
    const base = spec.base ?? candles.at(-2)?.close ?? last.open
    const change = base > 0 ? (last.close / base - 1) * 100 : 0
    const tone = change > 0 ? UP : change < 0 ? DOWN : INK
    out.push(
      text(W - 24, 44, price(last.close), {
        'font-size': 26,
        'font-weight': 700,
        fill: tone,
        'text-anchor': 'end',
      }),
      text(W - 24, 76, `${signed(change)} · ${xml(spec.changeLabel)}`, {
        'font-size': 14,
        fill: tone,
        'text-anchor': 'end',
      }),
    )
  }
  out.push(
    `<line x1="${left}" x2="${W - 24}" y1="480" y2="480" stroke="#e5e7eb"/>`,
    `<line x1="${left}" x2="${W - 24}" y1="${valueBottom}" y2="${valueBottom}" stroke="#e5e7eb"/>`,
  )

  if (!candles.length) {
    out.push(
      text(W / 2, (priceTop + valueBottom) / 2, '데이터 없음', {
        'font-size': 18,
        fill: MUTED,
        'text-anchor': 'middle',
      }),
      '</svg>',
    )
    return out.join('')
  }

  const slots = Math.max(candles.length, spec.slots ?? 0, 1)
  const slot = (right - left) / slots
  const offset = spec.align === 'left' ? 0 : slots - candles.length
  const x = (index: number) => left + (offset + index + 0.5) * slot
  const body = Math.max(1, Math.min(18, slot * 0.68))

  // Price scale over the candles, the averages and the reference line.
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const candle of candles) {
    low = Math.min(low, candle.low)
    high = Math.max(high, candle.high)
  }
  for (const item of spec.averages ?? [])
    for (const value of item.values)
      if (value !== null) {
        low = Math.min(low, value)
        high = Math.max(high, value)
      }
  if (spec.reference) {
    low = Math.min(low, spec.reference.price)
    high = Math.max(high, spec.reference.price)
  }
  if (high <= low) {
    high = low * 1.01 + 1
    low = Math.max(0, low * 0.99 - 1)
  }
  const span = high - low
  const top = high + span * 0.07
  const bottom = Math.max(0, low - span * 0.07)
  const y = (value: number) =>
    priceTop + ((top - value) / (top - bottom)) * (priceBottom - priceTop)

  // Grid and price axis.
  const step = niceStep(top - bottom, 5)
  for (let tick = Math.ceil(bottom / step) * step; tick <= top; tick += step) {
    const at = y(tick)
    out.push(
      `<line x1="${left}" x2="${right}" y1="${fixed(at)}" y2="${fixed(at)}" stroke="${GRID}"/>`,
      text(right + 10, at + 4, price(Math.round(tick * 100) / 100), {
        'font-size': 12,
        fill: FAINT,
      }),
    )
  }
  let lastLabel = Number.NEGATIVE_INFINITY
  for (const label of axisLabels(candles, spec.interval)) {
    const at = x(label.index)
    if (at - lastLabel < 64) continue
    lastLabel = at
    out.push(
      `<line x1="${fixed(at)}" x2="${fixed(at)}" y1="${priceTop}" y2="${valueBottom}" stroke="${GRID}"/>`,
      text(at, valueBottom + 20, xml(label.text), {
        'font-size': 12,
        fill: MUTED,
        'text-anchor': 'middle',
      }),
    )
  }

  if (spec.reference) {
    const at = y(spec.reference.price)
    out.push(
      `<line x1="${left}" x2="${right}" y1="${fixed(at)}" y2="${fixed(at)}" stroke="${FAINT}" stroke-dasharray="5 4"/>`,
    )
  }

  // Candles.
  const rising = (index: number) => {
    const candle = candles[index]
    if (candle.close !== candle.open) return candle.close > candle.open
    const previous = candles[index - 1]?.close ?? spec.base
    return previous === undefined || candle.close >= previous
  }
  candles.forEach((candle, index) => {
    const color = rising(index) ? UP : DOWN
    const cx = x(index)
    const opacity = candle.forming ? ' opacity="0.55"' : ''
    const upper = y(Math.max(candle.open, candle.close))
    const lower = y(Math.min(candle.open, candle.close))
    out.push(
      `<line x1="${fixed(cx)}" x2="${fixed(cx)}" y1="${fixed(y(candle.high))}" y2="${fixed(y(candle.low))}" stroke="${color}" stroke-width="1"${opacity}/>`,
      `<rect x="${fixed(cx - body / 2)}" y="${fixed(upper)}" width="${fixed(body)}" height="${fixed(Math.max(1, lower - upper))}" fill="${color}"${opacity}/>`,
    )
  })

  // Moving averages, clipped to the price pane.
  out.push(
    `<clipPath id="price"><rect x="${left}" y="${priceTop}" width="${right - left}" height="${priceBottom - priceTop}"/></clipPath>`,
  )
  for (const item of spec.averages ?? []) {
    let path = ''
    let drawing = false
    item.values.forEach((value, index) => {
      if (value === null) {
        drawing = false
        return
      }
      path += `${drawing ? 'L' : 'M'}${fixed(x(index))} ${fixed(y(value))}`
      drawing = true
    })
    if (path)
      out.push(
        `<path d="${path}" fill="none" stroke="${AVERAGE_COLORS[item.period] ?? MUTED}" stroke-width="1.6" stroke-linejoin="round" clip-path="url(#price)"/>`,
      )
  }

  // Highest and lowest prices in view.
  let highest = 0
  let lowest = 0
  candles.forEach((candle, index) => {
    if (candle.high > candles[highest].high) highest = index
    if (candle.low < candles[lowest].low) lowest = index
  })
  const anchor = (cx: number) =>
    cx > right - 120 ? 'end' : cx < left + 120 ? 'start' : ('middle' as const)
  out.push(
    text(x(highest), y(candles[highest].high) - 8, `최고 ${price(candles[highest].high)}`, {
      'font-size': 12,
      fill: UP,
      'text-anchor': anchor(x(highest)),
    }),
    text(x(lowest), y(candles[lowest].low) + 18, `최저 ${price(candles[lowest].low)}`, {
      'font-size': 12,
      fill: DOWN,
      'text-anchor': anchor(x(lowest)),
    }),
  )

  // Last price tag on the axis.
  if (last) {
    const at = Math.min(priceBottom - 10, Math.max(priceTop + 10, y(last.close)))
    const tone = rising(candles.length - 1) ? UP : DOWN
    out.push(
      `<rect x="${right + 4}" y="${fixed(at - 11)}" width="${W - right - 10}" height="22" rx="4" fill="${tone}"/>`,
      text(right + 10, at + 4.5, price(last.close), {
        'font-size': 12,
        'font-weight': 700,
        fill: '#ffffff',
      }),
    )
  }

  // Trade-value pane.
  const maxValue = Math.max(...candles.map((candle) => candle.value), 0)
  const estimated = candles.some((candle) => candle.estimated)
  out.push(
    text(left + 2, valueTop + 2, `거래대금${estimated ? ' (추정 포함)' : ''}`, {
      'font-size': 12,
      fill: MUTED,
    }),
  )
  if (maxValue > 0) {
    // Headroom above the tallest bar for its label.
    const scale = (value: number) => (value / maxValue) * (valueBottom - valueTop - 30)
    out.push(
      `<line x1="${left}" x2="${right}" y1="${valueBottom - scale(maxValue)}" y2="${valueBottom - scale(maxValue)}" stroke="${GRID}" stroke-dasharray="3 3"/>`,
      text(right + 10, valueBottom - scale(maxValue) + 4, money(maxValue).replace('원', ''), {
        'font-size': 12,
        fill: FAINT,
      }),
    )
    candles.forEach((candle, index) => {
      if (!(candle.value > 0)) return
      const height = Math.max(1, scale(candle.value))
      const marked = spec.mark?.index === index
      out.push(
        `<rect x="${fixed(x(index) - body / 2)}" y="${fixed(valueBottom - height)}" width="${fixed(body)}" height="${fixed(height)}" fill="${rising(index) ? UP : DOWN}" opacity="${marked ? 1 : candle.forming ? 0.3 : 0.45}"/>`,
      )
    })
    const mark = spec.mark
    if (mark && candles[mark.index]) {
      const cx = x(mark.index)
      const at = valueBottom - scale(candles[mark.index].value)
      out.push(
        text(cx, at - 7, xml(mark.label), {
          'font-size': 12,
          'font-weight': 600,
          fill: INK,
          'text-anchor': anchor(cx),
        }),
      )
    }
  }

  out.push(
    text(
      left,
      H - 22,
      `ATS · KRX+NXT 통합${estimated ? ' · 거래대금 추정 = 거래량 × 평균가' : ''}`,
      {
        'font-size': 12,
        fill: FAINT,
      },
    ),
    text(W - 24, H - 22, xml(spec.stamp), {
      'font-size': 12,
      fill: FAINT,
      'text-anchor': 'end',
    }),
    '</svg>',
  )
  return out.join('')
}

// ---- The three alert charts --------------------------------------------------------------------

export interface AlertChart {
  /** File name of the image. */
  file: string
  /** Caption shown with the image. */
  title: string
  spec: ChartSpec
}

/** KST `YYYY.MM.DD HH:mm 기준` of an epoch time. */
export function chartStamp(now: number) {
  const time = new Date(now + 9 * 3_600_000).toISOString()
  return `${time.slice(0, 4)}.${time.slice(5, 7)}.${time.slice(8, 10)} ${time.slice(11, 16)} 기준`
}

/** The daily, monthly and minute charts of a stock; charts without candles are left out. */
export function alertCharts(input: {
  symbol: string
  name: string
  days: ChartCandle[]
  minutes: ChartCandle[]
  /** Previous close of the minute chart's day, for its reference line and change. */
  previousClose?: number
  now: number
}): AlertChart[] {
  const { symbol, name } = input
  const stamp = chartStamp(input.now)
  const charts: AlertChart[] = []
  const windowed = (all: ChartCandle[], count: number) => {
    const start = Math.max(0, all.length - count)
    return {
      candles: all.slice(start),
      averages: movingAverages(all).map((item) => ({
        period: item.period,
        values: item.values.slice(start),
      })),
    }
  }
  const markOf = (candles: ChartCandle[], format: (candle: ChartCandle) => string) => {
    const index = peakIndex(candles)
    return index < 0 ? undefined : { index, label: format(candles[index]) }
  }
  if (input.days.length) {
    const { candles, averages } = windowed(input.days, DAILY_CANDLES)
    charts.push({
      file: `${symbol}-daily.png`,
      title: `${name} 일봉 ${candles.length}개`,
      spec: {
        interval: 'day',
        name,
        symbol,
        label: `일봉 ${candles.length}개`,
        candles,
        averages,
        slots: DAILY_CANDLES,
        align: 'right',
        mark: markOf(
          candles,
          (candle) => `최대 ${money(candle.value).replace('원', '')} · ${shortDate(candle.time)}`,
        ),
        changeLabel: '전일 대비',
        stamp,
      },
    })
    const months = monthlyCandles(input.days)
    const monthly = windowed(months, MONTHLY_CANDLES)
    charts.push({
      file: `${symbol}-monthly.png`,
      title: `${name} 월봉 ${monthly.candles.length}개`,
      spec: {
        interval: 'month',
        name,
        symbol,
        label: `월봉 ${monthly.candles.length}개`,
        candles: monthly.candles,
        averages: monthly.averages,
        // A young listing keeps readable candles instead of stretching a few across the width.
        slots: Math.max(60, monthly.candles.length),
        align: 'right',
        mark: markOf(
          monthly.candles,
          (candle) =>
            `최대 ${money(candle.value).replace('원', '')} · ${candle.time.slice(2, 4)}.${candle.time.slice(4, 6)}`,
        ),
        changeLabel: '전월 대비',
        stamp,
      },
    })
  }
  if (input.minutes.length) {
    const day = input.minutes[0].time.slice(0, 8)
    const averages = movingAverages(input.minutes).filter((item) => item.period <= 60)
    const reference =
      input.previousClose && input.previousClose > 0
        ? { price: input.previousClose, label: `전일 종가 ${price(input.previousClose)}` }
        : undefined
    charts.push({
      file: `${symbol}-${MINUTE_SIZE}min.png`,
      title: `${name} ${MINUTE_SIZE}분봉 ${monthDay(day)} (${input.minutes.length}개)`,
      spec: {
        interval: 'minute',
        name,
        symbol,
        label: `${MINUTE_SIZE}분봉 ${monthDay(day)} · ${input.minutes.length}개`,
        candles: input.minutes,
        averages,
        // A full regular session (09:00–15:30) is 130 bars of 3 minutes.
        slots: Math.max(130, input.minutes.length),
        align: 'left',
        mark: markOf(
          input.minutes,
          (candle) =>
            `${MINUTE_SIZE}분 최대 ${money(candle.value).replace('원', '')} · ${clock(candle.time)}`,
        ),
        reference,
        changeLabel: reference ? '전일 종가 대비' : '시가 대비',
        base: reference?.price ?? input.minutes[0].open,
        stamp,
      },
    })
  }
  return charts
}

/** The HTML page a chart is rasterized from. */
export function chartPage(svg: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fff}svg{display:block}</style></head><body>${svg}</body></html>`
}
