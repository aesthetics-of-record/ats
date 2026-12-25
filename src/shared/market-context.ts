/** Shared contracts for watchlist minute bars, daily records, world markets and AI context. */

export type GlobalRegion = 'korea' | 'us' | 'asia' | 'europe' | 'macro'
export type GlobalKind = 'index' | 'futures' | 'fx' | 'commodity' | 'rate'
export interface GlobalMarketItem {
  id: string
  name: string
  region: GlobalRegion
  kind: GlobalKind
  price: number | null
  change: number | null
  /** Percent, e.g. 1.25 means +1.25%. */
  ratio: number | null
  status: 'open' | 'closed' | 'unknown'
  /** Provider trade time as ISO string. */
  tradedAt: string | null
  /** Provider delay in minutes (0 = real time). */
  delayMinutes: number
  collectedAt: string
}
export interface GlobalMarketState {
  revision: number
  intervalMs: number
  items: GlobalMarketItem[]
  updatedAt?: string
  error?: string
}

export interface MinuteBar {
  /** KST YYYYMMDDHHmmss of the minute start. */
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  /** False for the still-forming current minute. */
  complete: boolean
}
export type MinuteSeries = 'KRX' | 'NXT' | 'KRX_NXT'
/** Stored watchlist minute bars for the chart; `available` is false for non-watchlist codes. */
export interface MinuteHistory {
  code: string
  series: MinuteSeries
  available: boolean
  bars: MinuteBar[]
}
export interface WatchMinuteStatus {
  code: string
  day: string
  bars: number
  firstTime?: string
  lastTime?: string
  close?: number
  /** Distinct stored days (integrated series) and the first stored day. */
  days?: number
  since?: string
  checkedAt?: string
  nxt: 'yes' | 'no' | 'unknown'
  error?: string
}
export interface WatchDailyStats {
  code: string
  computedAt: string
  state: 'ready' | 'pending' | 'empty' | 'error'
  error?: string
  firstDate?: string
  lastDate?: string
  includesToday: boolean
  allTimeHigh?: { price: number; date: string }
  /** Highest completed daily volume in the preceding three calendar years, excluding today. */
  maxVolume3y?: { volume: number; date: string }
  maxGain3y?: { ratio: number; date: string; close: number; previousClose: number }
  today?: { close: number | null; volume: number | null; ratio: number | null }
}
/**
 * Today's highest clock-aligned 3-minute trade value of one stock (KRX+NXT). Minute bars carry no
 * trade value, so each 1-minute bar counts volume × its average price ((O+H+L+C)/4): an estimate.
 */
export interface MinutePeak {
  /** Estimated trade value in won. */
  value: number
  /** Bucket start, KST YYYYMMDDHHmm. */
  time: string
  /** Bucket size in minutes. */
  size: number
  /** Oldest current-day venue refresh, empty until both venue requests succeed. */
  checkedAt: string
}
export interface WatchMarketState {
  revision: number
  minutes: Record<string, WatchMinuteStatus>
  stats: Record<string, WatchDailyStats>
  /** Highest 3-minute trade value today, for watchlist stocks and today's candidates. */
  peaks: Record<string, MinutePeak>
  blockedUntil?: string
  error?: string
}

export type MinuteDetail = 'off' | 'summary' | 'recent30' | 'all'
export const MINUTE_DETAILS: MinuteDetail[] = ['off', 'summary', 'recent30', 'all']
/** Bar size (minutes) of today's bars listed in the context; larger bars cost fewer tokens. */
export type MinuteSize = 1 | 3 | 5 | 15
export const MINUTE_SIZES: MinuteSize[] = [1, 3, 5, 15]

const pad = (value: number) => String(value).padStart(2, '0')
/** KST YYYYMMDDHHmmss of an epoch time. */
export function kstStamp(time: number) {
  return new Date(time + 9 * 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14)
}

/**
 * Groups time-ordered 1-minute bars into clock-aligned N-minute bars within each day
 * (09:00, 09:15, …); `time` is the bucket start. A bucket is complete when all its minutes are
 * complete and it has ended: a later bar exists, its final minute is stored, or `now` is past it.
 */
export function aggregateMinuteBars(bars: MinuteBar[], size: MinuteSize, now?: number) {
  if (size === 1) return bars
  const result: (MinuteBar & { end: string })[] = []
  for (const bar of bars) {
    const minutes = Number(bar.time.slice(8, 10)) * 60 + Number(bar.time.slice(10, 12))
    const start = Math.floor(minutes / size) * size
    const day = bar.time.slice(0, 8)
    const time = `${day}${pad(Math.floor(start / 60))}${pad(start % 60)}00`
    const last = result.at(-1)
    if (last?.time === time) {
      last.high = Math.max(last.high, bar.high)
      last.low = Math.min(last.low, bar.low)
      last.close = bar.close
      last.volume += bar.volume
      last.complete &&= bar.complete
      continue
    }
    const end = start + size
    result.push({ ...bar, time, end: `${day}${pad(Math.floor(end / 60))}${pad(end % 60)}00` })
  }
  const last = result.at(-1)
  const lastMinute = bars.at(-1)
  if (last?.complete && lastMinute) {
    const finalMinute = Number(last.end.slice(8, 10)) * 60 + Number(last.end.slice(10, 12)) - 1
    const stamp = `${last.time.slice(0, 8)}${pad(Math.floor(finalMinute / 60))}${pad(finalMinute % 60)}00`
    last.complete =
      lastMinute.time.slice(0, 12) >= stamp.slice(0, 12) ||
      (now !== undefined && kstStamp(now) >= last.end)
  }
  return result.map(({ end: _end, ...bar }) => bar)
}
export interface ContextSettings {
  /** Sections of the watchlist context (CLI/skill and watchlist-question attachment). */
  include: {
    principles: boolean
    marketNote: boolean
    comments: boolean
    quotes: boolean
    dailyStats: boolean
    minutes: MinuteDetail
    /** Size of the listed bars for `recent30`/`all` (the summary always uses 1-minute bars). */
    minuteSize: MinuteSize
    candidates: boolean
    globalMarket: boolean
    /** Kiwoom holdings and account summary (refreshed every 10 seconds). */
    holdings: boolean
    /** Today's executions and open orders (refreshed every 10 seconds). */
    trades: boolean
    /** Latest real-time inquiry ranking (refreshed every 30 seconds). */
    ranking: boolean
  }
  /** Automatic attachment to chat prompts. */
  attach: {
    watchlistOnMention: boolean
    principles: boolean
    globalMarket: boolean
  }
}
export const DEFAULT_CONTEXT: ContextSettings = {
  include: {
    principles: true,
    marketNote: true,
    comments: true,
    quotes: true,
    dailyStats: true,
    minutes: 'summary',
    minuteSize: 1,
    candidates: true,
    globalMarket: true,
    holdings: true,
    trades: true,
    ranking: true,
  },
  attach: { watchlistOnMention: true, principles: true, globalMarket: true },
}

/**
 * Validates context settings. Keys added in later versions take their defaults when missing so
 * settings saved by an older version keep loading; unknown keys and wrong types are rejected.
 */
export function parseContextSettings(value: unknown): ContextSettings {
  const input = value as Record<string, unknown> | undefined
  const merge = (part: unknown, defaults: Record<string, unknown>) =>
    part === undefined
      ? { ...defaults }
      : part && typeof part === 'object' && !Array.isArray(part)
        ? { ...defaults, ...(part as Record<string, unknown>) }
        : undefined
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => key !== 'include' && key !== 'attach')
  )
    throw new Error('AI 컨텍스트 설정을 확인해 주세요.')
  const include = merge(input.include, DEFAULT_CONTEXT.include)
  const attach = merge(input.attach, DEFAULT_CONTEXT.attach)
  const valid = (row: Record<string, unknown> | undefined, defaults: Record<string, unknown>) =>
    !!row &&
    Object.keys(row).length === Object.keys(defaults).length &&
    Object.entries(row).every(([key, item]) =>
      key === 'minutes'
        ? MINUTE_DETAILS.includes(item as MinuteDetail)
        : key === 'minuteSize'
          ? MINUTE_SIZES.includes(item as MinuteSize)
          : Object.hasOwn(defaults, key) && typeof item === 'boolean',
    )
  if (!valid(include, DEFAULT_CONTEXT.include) || !valid(attach, DEFAULT_CONTEXT.attach))
    throw new Error('AI 컨텍스트 설정을 확인해 주세요.')
  return structuredClone({ include, attach }) as ContextSettings
}

export type ContextMode = 'watchlist' | 'general'
export interface ContextPreview {
  mode: ContextMode
  text: string
  labels: string[]
  chars: number
  generatedAt: string
}

/**
 * True when a chat message is about the watchlist, one of its stocks, the account (holdings,
 * trades, P&L) or the inquiry ranking.
 */
export function mentionsWatchlist(text: string, stocks: { symbol: string; name: string }[]) {
  const lower = text.toLowerCase()
  if (
    /관심\s*종목|관찰\s*종목|준비된?\s*종목|후보군|워치\s*리스트|watch\s*list|보유|잔고|계좌|체결|매매|매수|매도|손익|수익률|포트폴리오|조회\s*순위/.test(
      lower,
    )
  )
    return true
  return stocks.some(
    (stock) =>
      (stock.name.length >= 2 && text.includes(stock.name)) ||
      new RegExp(`(^|[^0-9A-Z])${stock.symbol}([^0-9A-Z]|$)`, 'i').test(text),
  )
}
