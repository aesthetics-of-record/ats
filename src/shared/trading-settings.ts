import { kstStamp } from './market-context.ts'
import { allowsReadyBuy, type ReadyBuyCheck } from './ready-buy.ts'

/**
 * Which stocks an order side may trade: any, the ready list only, the whole watchlist (ready and
 * observed stocks), or the watchlist plus today's candidates.
 */
export type SymbolScope = 'any' | 'ready' | 'watchlist' | 'watchlist-candidates'
export const SYMBOL_SCOPES: SymbolScope[] = ['any', 'ready', 'watchlist', 'watchlist-candidates']
export const SYMBOL_SCOPE_LABELS: Record<SymbolScope, string> = {
  any: '모든 종목',
  ready: '준비된 종목만',
  watchlist: '관심종목만',
  'watchlist-candidates': '관심종목 + 오늘 후보군',
}
/** Where a scope's stocks are listed, for messages. */
const SCOPE_LISTS: Record<Exclude<SymbolScope, 'any'>, string> = {
  ready: '준비된 종목',
  watchlist: '관심종목(준비된 종목·관찰종목)',
  'watchlist-candidates': '관심종목·오늘 후보군',
}

export interface BuyPeriod {
  start: string
  end: string
}

/** The first interval stays in the legacy fields so single-window files round trip unchanged. */
export interface BuyWindow extends BuyPeriod {
  enabled: boolean
  additional?: BuyPeriod[]
}

/** User trading rules applied to manual and agent orders. */
export interface TradingSettings {
  revision: number
  /** Pyramiding: one buy order may not exceed this share of estimated total assets. */
  pyramiding: { enabled: boolean; maxBuyPercent: number }
  /** Show a confirmation dialog before order-book double-click orders and cancels. */
  confirmOrders: boolean
  /** Stocks new buy and sell orders may target. */
  symbols: { buy: SymbolScope; sell: SymbolScope }
  /**
   * Buys and buy modifications must fall in any one enabled interval (KST HH:MM,
   * start inclusive, end exclusive). Sells are never time-restricted.
   */
  buyWindow: BuyWindow
  /**
   * Market-sell what today's buys placed outside ATS (Kiwoom HTS/MTS) bought against the buy
   * symbol, time or pyramiding rule, since those orders can't be stopped before they are sent.
   * Judged once per order when first seen; holding past the window or into the next day never
   * triggers a sale. ATS's own orders are checked before sending instead.
   */
  forceSell: { enabled: boolean }
}
export type TradingSettingsInput = Omit<TradingSettings, 'revision'>
export const DEFAULT_TRADING_SETTINGS: TradingSettingsInput = {
  pyramiding: { enabled: false, maxBuyPercent: 25 },
  confirmOrders: true,
  symbols: { buy: 'any', sell: 'any' },
  buyWindow: { enabled: false, start: '09:00', end: '15:20' },
  forceSell: { enabled: false },
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

export function buyPeriods(window: BuyWindow): BuyPeriod[] {
  return [{ start: window.start, end: window.end }, ...(window.additional ?? [])]
}

/** Validate the entire edit before applying any changes to the active time gate. */
export function buildBuyWindow(enabled: boolean, periods: BuyPeriod[]): BuyWindow {
  if (typeof enabled !== 'boolean' || !periods.length)
    throw new Error('매수 가능 시간을 한 구간 이상 설정해 주세요.')
  const sorted = periods
    .map((period) => {
      if (
        typeof period?.start !== 'string' ||
        typeof period.end !== 'string' ||
        !CLOCK.test(period.start) ||
        !CLOCK.test(period.end)
      )
        throw new Error('각 구간의 시작과 끝 시각을 모두 입력해 주세요.')
      if (period.start >= period.end) throw new Error('시작 시각은 끝 시각보다 빨라야 합니다.')
      return { start: period.start, end: period.end }
    })
    .sort((a, b) => a.start.localeCompare(b.start))
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end)
      throw new Error('매수 가능 시간이 겹칩니다. 구간을 조정해 주세요.')
  }
  const [first, ...additional] = sorted
  return { enabled, ...first, ...(additional.length ? { additional } : {}) }
}

function buyHoursText(window: BuyWindow) {
  return buyPeriods(window)
    .map(({ start, end }) => `${start}~${end}`)
    .join(', ')
}

/**
 * Files saved with the old buy blackout (`buyBlackout`) get the equivalent buy window when one
 * exists: a blackout running into the evening leaves the morning, one starting before the market
 * opens leaves the rest of the day. A mid-session blackout has no single-window equivalent.
 */
function legacyBuyWindow(value: unknown): TradingSettingsInput['buyWindow'] {
  const old = value as { enabled?: unknown; start?: unknown; end?: unknown } | undefined
  const start = String(old?.start)
  const end = String(old?.end)
  if (old?.enabled === true && CLOCK.test(start) && CLOCK.test(end) && start < end) {
    if (end >= '20:00' && start > '00:00') return { enabled: true, start: '00:00', end: start }
    if (start <= '08:00' && end < '23:59') return { enabled: true, start: end, end: '23:59' }
  }
  return { ...DEFAULT_TRADING_SETTINGS.buyWindow }
}

/** Validates saved or submitted rules; rules added later default when absent (older files). */
export function parseTradingSettings(value: unknown): TradingSettingsInput {
  const input = value as Partial<TradingSettingsInput> | undefined
  const percent = input?.pyramiding?.maxBuyPercent
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.pyramiding?.enabled !== 'boolean' ||
    typeof percent !== 'number' ||
    !Number.isFinite(percent) ||
    percent < 0.1 ||
    percent > 100 ||
    Math.round(percent * 10) !== percent * 10 ||
    typeof input.confirmOrders !== 'boolean'
  )
    throw new Error('피라미딩 설정을 확인해 주세요. 비율은 0.1~100% 사이입니다.')
  const symbols = input.symbols ?? DEFAULT_TRADING_SETTINGS.symbols
  if (
    !symbols ||
    typeof symbols !== 'object' ||
    !SYMBOL_SCOPES.includes(symbols.buy) ||
    !SYMBOL_SCOPES.includes(symbols.sell)
  )
    throw new Error('매수·매도 가능 종목 설정을 확인해 주세요.')
  const window =
    input.buyWindow ?? legacyBuyWindow((input as { buyBlackout?: unknown }).buyBlackout)
  if (
    !window ||
    typeof window !== 'object' ||
    (window.additional !== undefined && !Array.isArray(window.additional))
  )
    throw new Error('매수 가능 시간 설정을 확인해 주세요.')
  const forceSell = input.forceSell ?? DEFAULT_TRADING_SETTINGS.forceSell
  if (!forceSell || typeof forceSell !== 'object' || typeof forceSell.enabled !== 'boolean')
    throw new Error('강제 매도 설정을 확인해 주세요.')
  return {
    pyramiding: { enabled: input.pyramiding.enabled, maxBuyPercent: percent },
    confirmOrders: input.confirmOrders,
    symbols: { buy: symbols.buy, sell: symbols.sell },
    buyWindow: buildBuyWindow(window.enabled, buyPeriods(window)),
    forceSell: { enabled: forceSell.enabled },
  }
}

/** Codes on the watchlist (both lists), its ready list and today's candidates, for the symbol rules. */
export interface WatchScope {
  stocks: string[]
  /** Codes on the ready list (a subset of `stocks`). */
  ready: string[]
  candidates: string[]
  /** 'prior' exempts only external orders placed before rollout or ready registration. */
  rationaleAt?: (symbol: string, placedAt?: string) => 'O' | 'X' | 'prior' | undefined
  /** Market thresholds are independent of the daily rationale. */
  readyBuy?: (symbol: string) => ReadyBuyCheck
  /** Last registration or threshold change, for orders first seen after an edit. */
  readySince?: Record<string, string>
}

/** KST HH:MM of epoch milliseconds. */
export function kstClock(now: number) {
  return new Date(now + 9 * 3_600_000).toISOString().slice(11, 16)
}

export type OrderRuleCode =
  | 'SYMBOL_NOT_ALLOWED'
  | 'BUY_OUTSIDE_WINDOW'
  | 'READY_BUY_REQUIRED'
  | 'READY_BUY_PENDING'
export interface OrderRuleViolation {
  code: OrderRuleCode
  message: string
}

/** Why a buy at KST `clock` (HH:MM) falls outside the buy window, if it does. */
export function buyWindowViolation(
  window: TradingSettingsInput['buyWindow'],
  clock: string,
): OrderRuleViolation | undefined {
  if (!window.enabled || buyPeriods(window).some(({ start, end }) => clock >= start && clock < end))
    return undefined
  return {
    code: 'BUY_OUTSIDE_WINDOW',
    message: `매매원칙 위반: 매수는 ${buyHoursText(window)}에만 할 수 있습니다(${clock}).`,
  }
}

/**
 * Why an order on `symbol` at KST `clock` breaks the symbol or buy-time rules, or undefined.
 * Missing watchlist data counts as outside a watchlist scope.
 */
export function ruleViolationAt(
  settings: Pick<TradingSettingsInput, 'symbols' | 'buyWindow'>,
  side: 'buy' | 'sell',
  symbol: string,
  watch: WatchScope | undefined,
  clock: string,
  placedAt?: string,
): OrderRuleViolation | undefined {
  const action = side === 'buy' ? '매수' : '매도'
  const scope = settings.symbols[side]
  if (scope !== 'any') {
    const allowed =
      scope === 'ready'
        ? watch?.ready.includes(symbol)
        : watch?.stocks.includes(symbol) ||
          (scope === 'watchlist-candidates' && watch?.candidates.includes(symbol))
    if (!allowed)
      return {
        code: 'SYMBOL_NOT_ALLOWED',
        message: `매매원칙 위반: ${SYMBOL_SCOPE_LABELS[scope]} ${action}할 수 있습니다. ${symbol}은(는) ${SCOPE_LISTS[scope]}에 없습니다.`,
      }
  }
  if (side !== 'buy') return undefined
  const outside = buyWindowViolation(settings.buyWindow, clock)
  if (outside) return outside
  if (watch?.ready.includes(symbol)) {
    const verdict = watch.rationaleAt?.(symbol, placedAt)
    if (verdict !== 'O' && !(placedAt && verdict === 'prior'))
      return {
        code: 'READY_BUY_REQUIRED',
        message: `매매원칙 위반: ${symbol} 오늘의 명분 ${verdict === 'X' ? 'X' : '미작성'} · 준비된 종목에서 15자 이상 작성하고 O로 저장해야 매수할 수 있습니다.`,
      }
  }
  return readyBuyViolation(symbol, watch, placedAt)
}

/** A daily gate is independent of time, scope and order size. Never apply later edits to a past order. */
export function readyBuyViolation(
  symbol: string,
  watch: WatchScope | undefined,
  placedAt?: string,
): OrderRuleViolation | undefined {
  if (!watch?.ready.includes(symbol)) return undefined
  if (placedAt) {
    const since = Date.parse(watch.readySince?.[symbol] ?? '')
    if (Number.isFinite(since) && kstStamp(since) > placedAt) return undefined
  }
  const check = watch.readyBuy?.(symbol)
  if (allowsReadyBuy(check)) return undefined
  if (placedAt && check?.status === 'below' && check.belowAsOf && check.belowAsOf < placedAt)
    return {
      code: 'READY_BUY_PENDING',
      message: '매수 주문 이후의 거래량·3분봉 거래대금 자료를 기다리고 있습니다.',
    }
  return {
    code: !check || check.status === 'pending' ? 'READY_BUY_PENDING' : 'READY_BUY_REQUIRED',
    message: `매매원칙 위반: ${symbol} 당일 매수 조건 · ${check?.reason ?? '자료 대기 중입니다.'}`,
  }
}

/**
 * Why a new order breaks the symbol or time rules, or undefined when it may be sent.
 * `now` is epoch milliseconds; the buy window is compared in KST. Missing watchlist data blocks
 * scoped orders rather than letting them through.
 */
export function orderRuleViolation(
  settings: Pick<TradingSettingsInput, 'symbols' | 'buyWindow'>,
  side: 'buy' | 'sell',
  symbol: string,
  watch: WatchScope | undefined,
  now: number,
): OrderRuleViolation | undefined {
  return ruleViolationAt(settings, side, symbol, watch, kstClock(now))
}

/** Daily buy conditions apply to ready stocks even under an unrestricted buy scope. */
export function forceSellActive(settings: TradingSettingsInput, hasReady = false) {
  return (
    settings.forceSell.enabled &&
    (hasReady ||
      settings.symbols.buy !== 'any' ||
      settings.buyWindow.enabled ||
      settings.pyramiding.enabled)
  )
}

/** One line per active rule, for the AI context and the settings summary. */
export function tradingRuleLines(settings: TradingSettingsInput, hasReady = false) {
  const lines: string[] = []
  if (settings.symbols.buy !== 'any')
    lines.push(`매수 가능 종목: ${SYMBOL_SCOPE_LABELS[settings.symbols.buy]}`)
  if (settings.symbols.sell !== 'any')
    lines.push(`매도 가능 종목: ${SYMBOL_SCOPE_LABELS[settings.symbols.sell]}`)
  if (settings.buyWindow.enabled)
    lines.push(`매수 가능 시간: ${buyHoursText(settings.buyWindow)} (그 외 시간 매수 금지)`)
  if (settings.pyramiding.enabled)
    lines.push(`피라미딩: 1회 매수 금액 ≤ 추정자산의 ${settings.pyramiding.maxBuyPercent}%`)
  if (hasReady)
    lines.push(
      '준비된 종목의 매수·매수 정정은 오늘의 명분이 O인 경우에만 가능합니다. 거래량·거래대금 기준을 켠 종목은 두 기준도 모두 충족해야 합니다.',
    )
  if (forceSellActive(settings, hasReady))
    lines.push(
      '강제 매도: 키움 HTS·MTS 등 앱 밖에서 위 매수 조건을 어긴 매수는 위반 수량(피라미딩은 한도 초과분)을 앱이 바로 매도합니다(매수 시점 기준, 정규장 시장가, 프리·애프터마켓은 즉시 체결되는 지정가).',
    )
  return lines
}

/** Per-order buy cap in won, rounded down. Percent has at most one decimal place. */
export function buyLimitAmount(assets: bigint, percent: number): bigint {
  return (assets * BigInt(Math.round(percent * 10))) / 1000n
}

/** Size whole shares from total estimated assets at the strategy rate minus one percentage point.
 * The broker cap can be lower if it comes from a different snapshot. */
export function automaticOrderQuantity(
  totalAssets: number | null | undefined,
  percent: number,
  maxAmount: bigint | undefined,
  price: string,
): string {
  if (
    totalAssets == null ||
    !Number.isSafeInteger(totalAssets) ||
    !Number.isFinite(percent) ||
    percent < 0.1 ||
    percent > 100 ||
    maxAmount === undefined ||
    maxAmount < 0n ||
    !/^[1-9]\d{0,8}$/.test(price)
  )
    return ''
  const budget = buyLimitAmount(BigInt(Math.max(0, totalAssets)), Math.max(0, percent - 1))
  const shares = (budget < maxAmount ? budget : maxAmount) / BigInt(price)
  return String(shares > 999_999_999n ? 999_999_999n : shares)
}

/** Buy cap reported alongside trading state for the order book. */
export interface BuyLimit {
  enabled: boolean
  percent: number
  /** Estimated total assets (추정자산, won) when known. */
  assets?: string
  /** Maximum amount for one buy order (won) when known. */
  maxAmount?: string
  error?: string
}
