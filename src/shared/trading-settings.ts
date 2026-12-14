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
   * Buys (new orders and buy modifications) only from `start` to `end` (KST HH:MM, end
   * exclusive); every other time is blocked. Sells are never time-restricted.
   */
  buyWindow: { enabled: boolean; start: string; end: string }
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
    typeof window.enabled !== 'boolean' ||
    !CLOCK.test(String(window.start)) ||
    !CLOCK.test(String(window.end)) ||
    window.start >= window.end
  )
    throw new Error('매수 가능 시간은 HH:MM 형식이고 시작이 끝보다 빨라야 합니다.')
  const forceSell = input.forceSell ?? DEFAULT_TRADING_SETTINGS.forceSell
  if (!forceSell || typeof forceSell !== 'object' || typeof forceSell.enabled !== 'boolean')
    throw new Error('강제 매도 설정을 확인해 주세요.')
  return {
    pyramiding: { enabled: input.pyramiding.enabled, maxBuyPercent: percent },
    confirmOrders: input.confirmOrders,
    symbols: { buy: symbols.buy, sell: symbols.sell },
    buyWindow: { enabled: window.enabled, start: window.start, end: window.end },
    forceSell: { enabled: forceSell.enabled },
  }
}

/** Codes on the watchlist (both lists), its ready list and today's candidates, for the symbol rules. */
export interface WatchScope {
  stocks: string[]
  /** Codes on the ready list (a subset of `stocks`). */
  ready: string[]
  candidates: string[]
}

/** KST HH:MM of epoch milliseconds. */
export function kstClock(now: number) {
  return new Date(now + 9 * 3_600_000).toISOString().slice(11, 16)
}

export type OrderRuleCode = 'SYMBOL_NOT_ALLOWED' | 'BUY_OUTSIDE_WINDOW'
export interface OrderRuleViolation {
  code: OrderRuleCode
  message: string
}

/** Why a buy at KST `clock` (HH:MM) falls outside the buy window, if it does. */
export function buyWindowViolation(
  window: TradingSettingsInput['buyWindow'],
  clock: string,
): OrderRuleViolation | undefined {
  if (!window.enabled || (clock >= window.start && clock < window.end)) return undefined
  return {
    code: 'BUY_OUTSIDE_WINDOW',
    message: `매매원칙 위반: 매수는 ${window.start}~${window.end}에만 할 수 있습니다(${clock}).`,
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
  return side === 'buy' ? buyWindowViolation(settings.buyWindow, clock) : undefined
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

/** Whether forced selling has a buy rule (symbol scope, buy window or pyramiding) to enforce. */
export function forceSellActive(settings: TradingSettingsInput) {
  return (
    settings.forceSell.enabled &&
    (settings.symbols.buy !== 'any' || settings.buyWindow.enabled || settings.pyramiding.enabled)
  )
}

/** One line per active rule, for the AI context and the settings summary. */
export function tradingRuleLines(settings: TradingSettingsInput) {
  const lines: string[] = []
  if (settings.symbols.buy !== 'any')
    lines.push(`매수 가능 종목: ${SYMBOL_SCOPE_LABELS[settings.symbols.buy]}`)
  if (settings.symbols.sell !== 'any')
    lines.push(`매도 가능 종목: ${SYMBOL_SCOPE_LABELS[settings.symbols.sell]}`)
  if (settings.buyWindow.enabled)
    lines.push(
      `매수 가능 시간: ${settings.buyWindow.start}~${settings.buyWindow.end} (그 외 시간 매수 금지)`,
    )
  if (settings.pyramiding.enabled)
    lines.push(`피라미딩: 1회 매수 금액 ≤ 추정자산의 ${settings.pyramiding.maxBuyPercent}%`)
  if (forceSellActive(settings))
    lines.push(
      '강제 매도: 키움 HTS·MTS 등 앱 밖에서 위 매수 조건을 어긴 매수는 위반 수량(피라미딩은 한도 초과분)을 앱이 바로 매도합니다(매수 시점 기준, 정규장 시장가, 프리·애프터마켓은 즉시 체결되는 지정가).',
    )
  return lines
}

/** Per-order buy cap in won, rounded down. Percent has at most one decimal place. */
export function buyLimitAmount(assets: bigint, percent: number): bigint {
  return (assets * BigInt(Math.round(percent * 10))) / 1000n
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
