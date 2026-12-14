export function brokerNumber(value: unknown, absolute = false) {
  if (typeof value !== 'string' && typeof value !== 'number') return '—'
  const raw = String(value).trim().replaceAll(',', '')
  if (!/^[+-]?\d+(\.\d+)?$/.test(raw)) return '—'
  const negative = raw.startsWith('-') && !absolute
  const [whole, fraction] = raw.replace(/^[+-]/, '').split('.')
  return `${negative ? '−' : ''}${BigInt(whole).toLocaleString('ko-KR')}${fraction === undefined ? '' : `.${fraction}`}`
}
export function percentage(value: unknown) {
  const result = brokerNumber(value)
  return result === '—'
    ? result
    : `${typeof value === 'string' && value.startsWith('+') ? '+' : ''}${result}%`
}
export function trendClass(value: unknown) {
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : 0
  return number > 0
    ? 'text-red-600 dark:text-red-400'
    : number < 0
      ? 'text-blue-600 dark:text-blue-400'
      : 'text-foreground'
}
export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
export function receivedTime(value: string) {
  return new Date(value).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function orderBookLevels(value: unknown) {
  const data = record(value)
  return [
    ...Array.from({ length: 10 }, (_, index) => ({ side: 'ask', level: 10 - index })),
    ...Array.from({ length: 10 }, (_, index) => ({ side: 'bid', level: index + 1 })),
  ].map(({ side, level }) => {
    const prefix = side === 'ask' ? 'sel' : 'buy'
    // ka10004 uses 2th/3th, rather than English ordinal suffixes.
    const field = level === 1 ? `${prefix}_fpr` : `${prefix}_${level}th_pre`
    return { side, level, price: data[`${field}_bid`], quantity: data[`${field}_req`] }
  })
}

/** KRX stock tick size (unified KOSPI/KOSDAQ table since 2023). */
export function krxTick(price: number) {
  if (price < 2_000) return 1
  if (price < 5_000) return 5
  if (price < 20_000) return 10
  if (price < 50_000) return 50
  if (price < 200_000) return 100
  if (price < 500_000) return 500
  return 1_000
}

/**
 * Static VI trigger prices: the nearest valid prices at least 10% above and below the reference
 * (the last single-price auction: previous close before the open, then the open, then each VI's
 * closing auction).
 */
export function staticViPrices(reference: number | null | undefined) {
  if (!reference || !Number.isInteger(reference) || reference <= 0) return undefined
  const upTick = krxTick((reference * 11) / 10)
  const downTick = krxTick((reference * 9) / 10)
  return {
    up: Math.ceil((reference * 11) / (10 * upTick)) * upTick,
    down: Math.floor((reference * 9) / (10 * downTick)) * downTick,
  }
}

export interface ViEvent {
  /** HHmmss the VI started. */
  time: string
  /** HHmmss it ended; null while it is still in force. */
  release: string | null
  price: number
  kind: string
}

/** Latest KRX VI of `symbol` in a ka10054 response. */
export function latestKrxVi(value: unknown, symbol: string): ViEvent | undefined {
  const rows = record(value).motn_stk
  if (!Array.isArray(rows)) return undefined
  let latest: ViEvent | undefined
  for (const item of rows) {
    const row = record(item)
    const time = String(row.trde_cntr_proc_time ?? '')
    if (
      String(row.stk_cd ?? '').replace(/_(AL|NX)$/, '') !== symbol ||
      (row.stex_tp && row.stex_tp !== 'KRX') ||
      !/^\d{6}$/.test(time) ||
      (latest && latest.time >= time)
    )
      continue
    const release = String(row.virelis_time ?? '')
    latest = {
      time,
      release: /^\d{6}$/.test(release) && release !== '000000' && release >= time ? release : null,
      price: Math.abs(Number(String(row.motn_pric ?? '').replaceAll(',', ''))) || 0,
      kind: String(row.viaplc_tp ?? ''),
    }
  }
  return latest
}

/**
 * Price of the single-price auction that ended a VI: the open of the first KRX 1-minute bar with
 * volume at or after the release minute (trading is halted until then), from a ka10080 response.
 */
export function viAuctionPrice(value: unknown, day: string, release: string) {
  const rows = record(value).stk_min_pole_chart_qry
  if (!Array.isArray(rows)) return undefined
  const from = `${day}${release.slice(0, 4)}00`
  let best: { time: string; open: number } | undefined
  for (const item of rows) {
    const row = record(item)
    const time = String(row.cntr_tm ?? '')
    const open = Math.abs(Number(String(row.open_pric ?? '').replaceAll(',', '')))
    const volume = Number(String(row.trde_qty ?? '').replaceAll(',', ''))
    if (
      !/^\d{14}$/.test(time) ||
      time.slice(0, 8) !== day ||
      time < from ||
      !(open > 0) ||
      !(volume > 0) ||
      (best && best.time <= time)
    )
      continue
    best = { time, open }
  }
  return best?.open
}

/**
 * Reference price of the static VI: the last VI's auction price once it is known, otherwise the
 * KRX open, otherwise the previous close. `active` while a VI is in force (no reference yet);
 * `pending` after a VI until its auction price has been read. `now` is KST HHmmss.
 */
export function viReference(input: {
  previousClose?: number | null
  krxOpen?: number | null
  vi?: ViEvent
  auction?: number
  now: string
}):
  | { state: 'ready'; price: number; basis: 'auction' | 'open' | 'close' }
  | { state: 'active' | 'pending' | 'unknown' } {
  // A VI "later" than now is a leftover from the previous session.
  if (input.vi && input.vi.time <= input.now) {
    if (!input.vi.release || input.vi.release > input.now) return { state: 'active' }
    return input.auction
      ? { state: 'ready', price: input.auction, basis: 'auction' }
      : { state: 'pending' }
  }
  if (input.krxOpen && input.krxOpen > 0)
    return { state: 'ready', price: input.krxOpen, basis: 'open' }
  if (input.previousClose && input.previousClose > 0)
    return { state: 'ready', price: input.previousClose, basis: 'close' }
  return { state: 'unknown' }
}

/** Price level nearest to the average cost, if it lies within the shown levels (± half a tick). */
export function averageLevel(prices: number[], average: number | null | undefined) {
  const sorted = prices.filter((price) => price > 0).sort((a, b) => a - b)
  if (!average || average <= 0 || !sorted.length) return { price: undefined, position: undefined }
  let tick = Number.POSITIVE_INFINITY
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i] > sorted[i - 1]) tick = Math.min(tick, sorted[i] - sorted[i - 1])
  const half = Number.isFinite(tick) ? tick / 2 : 0
  if (average < sorted[0] - half) return { price: undefined, position: 'below' as const }
  if (average > (sorted.at(-1) ?? 0) + half) return { price: undefined, position: 'above' as const }
  const price = sorted.reduce((best, value) =>
    Math.abs(value - average) < Math.abs(best - average) ? value : best,
  )
  return { price, position: 'inside' as const }
}
