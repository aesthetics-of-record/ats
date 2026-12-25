import { type ContextSettings, parseContextSettings } from './market-context.ts'
import { parseRationale, type Rationale, type RationaleInput } from './rationale.ts'
import { parseSignalConditions, type ReadySignalConditions } from './ready.ts'
import { parseReadyBuyLimits, type ReadyBuyLimits } from './ready-buy.ts'

export const STOCK_COMMENT_LIMIT = 5_000
export const NOTE_LIMIT = 20_000
export const CANDIDATE_RANK_LIMIT = 5
export const CANDIDATE_INTERVAL = 30_000

/**
 * The two manual lists: 관찰종목 (`watch`, under observation) and 준비된 종목 (`ready`, subject to
 * separate registration and daily buy conditions). Candidates are collected automatically.
 */
export type WatchTier = 'watch' | 'ready'
export const WATCH_TIERS: WatchTier[] = ['ready', 'watch']
export const WATCH_TIER_LABELS: Record<WatchTier, string> = {
  ready: '준비된 종목',
  watch: '관찰종목',
}

/** Stock picked and maintained manually by the user. */
export interface WatchStock {
  symbol: string
  name: string
  addedAt: string
  comment: string
  commentUpdatedAt?: string
  /** Which list it is on; stocks saved before the ready list existed are `watch`. */
  tier: WatchTier
  /** When it entered the ready list. */
  readyAt?: string
  /** User-defined order within the current tier. New entries follow manually placed rows. */
  listPosition?: number
  /** Required for new ready entries. Older entries cannot buy until configured. */
  buyLimits?: ReadyBuyLimits
  buyLimitsSetAt?: string
  /** Read-only projection of today's saved decision for the current ready registration. */
  rationale?: Rationale
  /** Only explicitly confirmed conditions enable monitoring. */
  signalConditions?: ReadySignalConditions
}

/** Preserve the original registration order until the user moves a row. */
export function stocksInTier(stocks: WatchStock[], tier: WatchTier) {
  const stamp = (item: WatchStock) => item.readyAt ?? item.addedAt
  return stocks
    .filter((item) => item.tier === tier)
    .sort(
      (a, b) =>
        (a.listPosition ?? Infinity) - (b.listPosition ?? Infinity) ||
        stamp(a).localeCompare(stamp(b)),
    )
}

export type WatchReorder = {
  type: 'reorder'
  tier: WatchTier
  symbol: string
  target: string
  edge: 'before' | 'after'
}

/** Apply to a draft of the latest list so a stale drag cannot change membership or settings. */
export function reorderWatchStocks(stocks: WatchStock[], command: WatchReorder) {
  const list = stocksInTier(stocks, command.tier)
  const source = list.findIndex((item) => item.symbol === command.symbol)
  if (source < 0) throw new Error('순서를 바꿀 종목을 찾지 못했습니다.')
  const [moved] = list.splice(source, 1)
  const target = list.findIndex((item) => item.symbol === command.target)
  if (target < 0) throw new Error('같은 목록 안에서만 순서를 바꿀 수 있습니다.')
  list.splice(target + (command.edge === 'after' ? 1 : 0), 0, moved)
  list.forEach((item, index) => {
    item.listPosition = index
  })
}

/** Codes on the ready list. */
export const readySymbols = (stocks: WatchStock[]) =>
  stocks.filter((stock) => stock.tier === 'ready').map((stock) => stock.symbol)

/** Stock that entered the real-time inquiry ranking top 5 at least once today. */
export interface WatchCandidate {
  symbol: string
  name: string
  firstSeenAt: string
  lastSeenAt: string
  /** Rank in the latest ranking response, absent when it dropped out. */
  rank?: number
  bestRank: number
  /** Number of 30-second polls in which it appeared in the top 5. */
  hits: number
}

/** One row of the latest Kiwoom real-time inquiry ranking (ka00198, 30-second window). */
export interface RankingItem {
  rank: number
  symbol: string
  name: string
  /** Change versus base price, percent. */
  ratio: number | null
  /** Rank movement versus the previous window (positive = moved up), when provided. */
  rankChange: number | null
}

/** Free text written by the user, intended as AI input. */
export interface UserNote {
  text: string
  updatedAt?: string
}

export interface WatchState {
  revision: number
  collecting: boolean
  stocks: WatchStock[]
  candidateDay: string
  candidates: WatchCandidate[]
  marketNote: UserNote
  principles: UserNote
  /** What the AI receives for watchlist questions and every chat prompt. */
  context: ContextSettings
  /** Latest full ranking response (not persisted; refreshed every 30 seconds). */
  ranking?: { checkedAt: string; sourceAt?: string; items: RankingItem[] }
  rankingCheckedAt?: string
  rankingSourceAt?: string
  nextRankingAt?: string
  error?: string
}

export type WatchCommand =
  | WatchReorder
  /**
   * Adds a stock to a list (관찰종목 by default). Entering the ready list runs the registration
   * rules; `force` registers a stock that fails them when the rules only warn.
   */
  | {
      type: 'add'
      symbol: string
      name: string
      tier?: WatchTier
      force?: boolean
      buyLimits?: ReadyBuyLimits
      signalConditions?: ReadySignalConditions
    }
  /** Moves a listed stock between 관찰종목 and 준비된 종목. */
  | {
      type: 'move'
      symbol: string
      tier: WatchTier
      force?: boolean
      buyLimits?: ReadyBuyLimits
      signalConditions?: ReadySignalConditions
    }
  | { type: 'signal-conditions'; symbol: string; conditions: ReadySignalConditions }
  | { type: 'buy-limits'; limits: Record<string, ReadyBuyLimits> }
  /** Moves every ready stock back to 관찰종목. */
  | { type: 'reset-ready' }
  | { type: 'remove'; symbol: string }
  | ({ type: 'rationale'; symbol: string } & RationaleInput)
  | { type: 'comment'; symbol: string; text: string }
  | { type: 'market-note' | 'principles'; text: string }
  | { type: 'collect'; enabled: boolean }
  | { type: 'context'; settings: ContextSettings }
  | { type: 'refresh' }

const SYMBOL = /^[A-Z0-9]{6}$/

function text(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit)
    throw new Error(`메모는 ${limit.toLocaleString('ko-KR')}자 이내로 입력해 주세요.`)
  return value
}

export function parseWatchCommand(value: unknown): WatchCommand {
  if (!value || typeof value !== 'object') throw new Error('잘못된 관심종목 요청입니다.')
  const command = value as Record<string, unknown>
  if (command.type === 'refresh') return { type: 'refresh' }
  if (command.type === 'reset-ready') return { type: 'reset-ready' }
  if (command.type === 'collect' && typeof command.enabled === 'boolean')
    return { type: 'collect', enabled: command.enabled }
  if (command.type === 'context')
    return { type: 'context', settings: parseContextSettings(command.settings) }
  if (command.type === 'market-note' || command.type === 'principles')
    return { type: command.type, text: text(command.text, NOTE_LIMIT) }
  if (command.type === 'buy-limits') {
    if (!command.limits || typeof command.limits !== 'object' || Array.isArray(command.limits))
      throw new Error('종목별 당일 매수 조건을 확인해 주세요.')
    const entries = Object.entries(command.limits)
    if (!entries.length || entries.some(([code]) => !SYMBOL.test(code)))
      throw new Error('당일 매수 조건을 적용할 종목을 확인해 주세요.')
    return {
      type: 'buy-limits',
      limits: Object.fromEntries(
        entries.map(([code, value]) => [code, parseReadyBuyLimits(value)]),
      ),
    }
  }
  const symbol = typeof command.symbol === 'string' ? command.symbol.trim().toUpperCase() : ''
  if (!SYMBOL.test(symbol)) throw new Error('종목코드를 확인해 주세요.')
  if (command.type === 'rationale') return { type: 'rationale', symbol, ...parseRationale(command) }
  if (command.type === 'signal-conditions')
    return {
      type: 'signal-conditions',
      symbol,
      conditions: parseSignalConditions(command.conditions),
    }
  if (command.type === 'remove') return { type: 'remove', symbol }
  const tier = command.tier
  if (tier !== undefined && tier !== 'watch' && tier !== 'ready')
    throw new Error('목록을 확인해 주세요.')
  if (command.type === 'reorder') {
    const target = typeof command.target === 'string' ? command.target.trim().toUpperCase() : ''
    const edge = command.edge
    if (
      !tier ||
      !SYMBOL.test(target) ||
      target === symbol ||
      (edge !== 'before' && edge !== 'after')
    )
      throw new Error('목록과 이동할 위치를 확인해 주세요.')
    return { type: 'reorder', symbol, target, tier, edge }
  }
  if (command.force !== undefined && typeof command.force !== 'boolean')
    throw new Error('잘못된 관심종목 요청입니다.')
  const registration = {
    ...(command.force === true ? { force: true } : {}),
    ...(tier === 'ready'
      ? {
          buyLimits: parseReadyBuyLimits(command.buyLimits),
          signalConditions: parseSignalConditions(command.signalConditions),
        }
      : {}),
  }
  if (command.type === 'move') {
    if (!tier) throw new Error('목록을 확인해 주세요.')
    return { type: 'move', symbol, tier, ...registration }
  }
  if (command.type === 'comment')
    return { type: 'comment', symbol, text: text(command.text, STOCK_COMMENT_LIMIT) }
  if (command.type === 'add') {
    const name = typeof command.name === 'string' ? command.name.trim() : ''
    if (!name || name.length > 100 || /\p{Cc}/u.test(name))
      throw new Error('종목명을 확인해 주세요.')
    return { type: 'add', symbol, name, ...(tier ? { tier } : {}), ...registration }
  }
  throw new Error('잘못된 관심종목 요청입니다.')
}

export function koreaDay(now = Date.now()) {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '')
}

function signed(value: unknown, sign: unknown) {
  const text = String(value ?? '')
    .trim()
    .replaceAll(',', '')
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null
  const number = Number(text)
  // Kiwoom sign codes: 1/2 up, 3 flat, 4/5 down; some fields also use '+'/'-'.
  return !/^[+-]/.test(text) && ['4', '5', '-'].includes(String(sign ?? '').trim())
    ? -number
    : number
}
/** Normalizes one ka00198 row for the full ranking list. */
export function rankingItem(row: Record<string, unknown>): RankingItem | undefined {
  const rank = Number(row.bigd_rank)
  let symbol = String(row.stk_cd ?? '').replace(/_(AL|NX)$/, '')
  if (/^A[A-Z0-9]{6}$/.test(symbol)) symbol = symbol.slice(1)
  const name = typeof row.stk_nm === 'string' ? row.stk_nm.trim() : ''
  if (!Number.isInteger(rank) || rank < 1 || !SYMBOL.test(symbol) || !name) return undefined
  return {
    rank,
    symbol,
    name,
    ratio: signed(row.base_comp_chgr, row.base_comp_sign),
    rankChange: signed(row.rank_chg, row.rank_chg_sign),
  }
}

/** Normalizes one ka00198 row to a top-5 entry, or undefined when it is not usable. */
export function rankingEntry(row: Record<string, unknown>) {
  const rank = Number(row.bigd_rank)
  let symbol = String(row.stk_cd ?? '').replace(/_(AL|NX)$/, '')
  if (/^A[A-Z0-9]{6}$/.test(symbol)) symbol = symbol.slice(1)
  const name = typeof row.stk_nm === 'string' ? row.stk_nm.trim() : ''
  if (
    !Number.isInteger(rank) ||
    rank < 1 ||
    rank > CANDIDATE_RANK_LIMIT ||
    !SYMBOL.test(symbol) ||
    !name
  )
    return undefined
  return { rank, symbol, name }
}
