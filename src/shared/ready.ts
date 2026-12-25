import { type AgentId, isAgentId } from './agents.ts'
import { shiftDate } from './daily-bars.ts'
import {
  MINUTE_DETAILS,
  MINUTE_SIZES,
  type MinuteBar,
  type MinuteDetail,
  type MinuteSize,
} from './market-context.ts'
import type { ModelConfig } from './models.ts'
import { extractJson } from './news.ts'

/**
 * 준비된 종목 (ready list): the second-stage list of stocks being considered for trading. Stocks enter it
 * only when they pass the registration rules; while listed they are watched for intraday
 * anomalies and analysed by an AI agent on a schedule.
 */

// ---- Registration rules ------------------------------------------------------------------------

/** Close-to-close gain counted as a limit-up day (+30% rounded down to a price tick). */
export const LIMIT_UP_RATIO = 29.5
/** Daily moves beyond the ±30% limit are corporate actions (splits, mergers), not trades. */
export const MAX_DAILY_RATIO = 30.5
export const READY_CONDITION_LIMIT = 12
export const READY_PERIODS = [
  { days: 30, label: '1개월' },
  { days: 90, label: '3개월' },
  { days: 180, label: '6개월' },
  { days: 365, label: '1년' },
  { days: 730, label: '2년' },
  { days: 1095, label: '3년' },
] as const
export const READY_DAYS_MAX = 1825
/** Trading days averaged as the baseline of the daily volume-spike condition. */
export const VOLUME_BASELINE_DAYS = 20

interface ConditionBase {
  id: string
  enabled: boolean
}
/** Upper-limit days within the last `days` calendar days. */
export interface LimitUpCondition extends ConditionBase {
  kind: 'limitUp'
  days: number
  count: number
  /** `close`: closed at the limit. `high`: touched it intraday. */
  basis: 'close' | 'high'
}
/** Days that rose at least `ratio` percent. */
export interface SurgeCondition extends ConditionBase {
  kind: 'surge'
  days: number
  ratio: number
  count: number
  basis: 'close' | 'high'
}
/** Days whose trade value reached `amount` (억원). */
export interface TradeValueCondition extends ConditionBase {
  kind: 'tradeValue'
  days: number
  amount: number
  count: number
}
/** Days whose volume reached `multiple` times the average of the 20 trading days before. */
export interface VolumeSpikeCondition extends ConditionBase {
  kind: 'volumeSpike'
  days: number
  multiple: number
  count: number
}
/** Market capitalisation range in 억원; null leaves that side open. */
export interface MarketCapCondition extends ConditionBase {
  kind: 'marketCap'
  min: number | null
  max: number | null
}
/** Current price range in won. */
export interface PriceCondition extends ConditionBase {
  kind: 'price'
  min: number | null
  max: number | null
}
export type ReadyCondition =
  | LimitUpCondition
  | SurgeCondition
  | TradeValueCondition
  | VolumeSpikeCondition
  | MarketCapCondition
  | PriceCondition
export type ReadyConditionKind = ReadyCondition['kind']
export const READY_CONDITION_KINDS: ReadyConditionKind[] = [
  'limitUp',
  'tradeValue',
  'surge',
  'volumeSpike',
  'marketCap',
  'price',
]
export const READY_CONDITION_LABELS: Record<ReadyConditionKind, string> = {
  limitUp: '상한가 이력',
  tradeValue: '거래대금 이력',
  surge: '급등 이력',
  volumeSpike: '거래량 급증 이력',
  marketCap: '시가총액 범위',
  price: '현재가 범위',
}
export const READY_CONDITION_HINTS: Record<ReadyConditionKind, string> = {
  limitUp: '기간 안에 상한가를 기록한 날이 있는 종목만',
  tradeValue: '기간 안에 하루 거래대금이 기준을 넘긴 날이 있는 종목만',
  surge: '기간 안에 하루 상승률이 기준을 넘긴 날이 있는 종목만',
  volumeSpike: '기간 안에 거래량이 평소의 몇 배로 터진 날이 있는 종목만',
  marketCap: '시가총액이 범위 안인 종목만',
  price: '현재가가 범위 안인 종목만',
}

export interface ReadyRules {
  /** Check the conditions when a stock is registered. */
  enabled: boolean
  /** `block` refuses a stock that fails; `warn` lets the user register it anyway. */
  mode: 'block' | 'warn'
  /** `all`: every enabled condition must pass. `any`: one is enough. */
  match: 'all' | 'any'
  conditions: ReadyCondition[]
}

export function defaultCondition(kind: ReadyConditionKind, id: string): ReadyCondition {
  const base = { id, enabled: true }
  switch (kind) {
    case 'limitUp':
      return { ...base, kind, days: 365, count: 1, basis: 'close' }
    case 'surge':
      return { ...base, kind, days: 365, ratio: 20, count: 1, basis: 'close' }
    case 'tradeValue':
      return { ...base, kind, days: 365, amount: 1000, count: 1 }
    case 'volumeSpike':
      return { ...base, kind, days: 365, multiple: 10, count: 1 }
    case 'marketCap':
      return { ...base, kind, min: 500, max: null }
    case 'price':
      return { ...base, kind, min: 1000, max: null }
  }
}

export function defaultReadyRules(): ReadyRules {
  return {
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [defaultCondition('limitUp', 'limit-up'), defaultCondition('tradeValue', 'value')],
  }
}

/** "1년", "3개월" or "45일" for a look-back period. */
export function periodLabel(days: number) {
  return READY_PERIODS.find((item) => item.days === days)?.label ?? `${days}일`
}
const eok = (value: number) =>
  value >= 10000
    ? `${(value / 10000).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}조`
    : `${value.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}억`
const range = (min: number | null, max: number | null, unit: (value: number) => string) =>
  min !== null && max !== null
    ? `${unit(min)}~${unit(max)}`
    : min !== null
      ? `${unit(min)} 이상`
      : max !== null
        ? `${unit(max)} 이하`
        : '제한 없음'

/** One-sentence description of a condition, as shown in summaries and error messages. */
export function describeCondition(condition: ReadyCondition) {
  switch (condition.kind) {
    case 'limitUp':
      return `최근 ${periodLabel(condition.days)} 상한가${condition.basis === 'high' ? '(장중 터치 포함)' : ''} ${condition.count}회 이상`
    case 'surge':
      return `최근 ${periodLabel(condition.days)} ${condition.basis === 'high' ? '장중 ' : ''}+${condition.ratio}% 이상 상승 ${condition.count}회 이상`
    case 'tradeValue':
      return `최근 ${periodLabel(condition.days)} 일 거래대금 ${eok(condition.amount)} 이상 ${condition.count}회 이상`
    case 'volumeSpike':
      return `최근 ${periodLabel(condition.days)} 거래량 ${condition.multiple}배 이상 급증 ${condition.count}회 이상`
    case 'marketCap':
      return `시가총액 ${range(condition.min, condition.max, eok)}`
    case 'price':
      return `현재가 ${range(condition.min, condition.max, (value) => `${value.toLocaleString('ko-KR')}원`)}`
  }
}

const HISTORY_KINDS: ReadyConditionKind[] = ['limitUp', 'surge', 'tradeValue', 'volumeSpike']
/** Longest look-back (calendar days) the enabled conditions need, 0 when none uses history. */
export function rulesLookback(rules: ReadyRules) {
  if (!rules.enabled) return 0
  let days = 0
  for (const condition of rules.conditions)
    if (condition.enabled && 'days' in condition) days = Math.max(days, condition.days)
  return days
}

function integer(value: unknown, min: number, max: number, message: string) {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    throw new Error(message)
  return Number(value)
}
function decimal(value: unknown, min: number, max: number, message: string) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error(message)
  return Math.round(value * 100) / 100
}
function bound(value: unknown, max: number, message: string) {
  if (value === null || value === undefined) return null
  return decimal(value, 0, max, message)
}
function basis(value: unknown): 'close' | 'high' {
  if (value !== 'close' && value !== 'high') throw new Error('상승률 기준을 확인해 주세요.')
  return value
}

function parseCondition(value: unknown): ReadyCondition {
  if (!value || typeof value !== 'object') throw new Error('등록 조건 형식이 올바르지 않습니다.')
  const input = value as Record<string, unknown>
  const id = typeof input.id === 'string' ? input.id : ''
  if (!/^[\w-]{1,40}$/.test(id) || typeof input.enabled !== 'boolean')
    throw new Error('등록 조건 형식이 올바르지 않습니다.')
  const base = { id, enabled: input.enabled }
  const days = () => integer(input.days, 5, READY_DAYS_MAX, '기간은 5~1,825일로 입력해 주세요.')
  const count = () => integer(input.count, 1, 100, '횟수는 1~100회로 입력해 주세요.')
  switch (input.kind) {
    case 'limitUp':
      return { ...base, kind: 'limitUp', days: days(), count: count(), basis: basis(input.basis) }
    case 'surge':
      return {
        ...base,
        kind: 'surge',
        days: days(),
        ratio: decimal(input.ratio, 1, 30, '상승률은 1~30%로 입력해 주세요.'),
        count: count(),
        basis: basis(input.basis),
      }
    case 'tradeValue':
      return {
        ...base,
        kind: 'tradeValue',
        days: days(),
        amount: decimal(input.amount, 1, 1_000_000, '거래대금은 1억~100조원으로 입력해 주세요.'),
        count: count(),
      }
    case 'volumeSpike':
      return {
        ...base,
        kind: 'volumeSpike',
        days: days(),
        multiple: decimal(input.multiple, 1.5, 1000, '거래량 배수는 1.5~1,000배로 입력해 주세요.'),
        count: count(),
      }
    case 'marketCap':
    case 'price': {
      const message =
        input.kind === 'marketCap' ? '시가총액 범위를 확인해 주세요.' : '가격 범위를 확인해 주세요.'
      const min = bound(input.min, 100_000_000, message)
      const max = bound(input.max, 100_000_000, message)
      if (min !== null && max !== null && min > max) throw new Error(message)
      return { ...base, kind: input.kind, min, max }
    }
    default:
      throw new Error('지원하지 않는 등록 조건입니다.')
  }
}

export function parseReadyRules(value: unknown): ReadyRules {
  const input = value as Record<string, unknown> | undefined
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.enabled !== 'boolean' ||
    (input.mode !== 'block' && input.mode !== 'warn') ||
    (input.match !== 'all' && input.match !== 'any') ||
    !Array.isArray(input.conditions) ||
    input.conditions.length > READY_CONDITION_LIMIT
  )
    throw new Error('등록 조건 설정을 확인해 주세요.')
  const conditions = input.conditions.map(parseCondition)
  if (new Set(conditions.map((item) => item.id)).size !== conditions.length)
    throw new Error('등록 조건 설정을 확인해 주세요.')
  return { enabled: input.enabled, mode: input.mode, match: input.match, conditions }
}

/** One daily bar used for the history conditions (oldest first). */
export interface ReadyDayBar {
  date: string
  open: number | null
  high: number | null
  low: number | null
  close: number | null
  volume: number | null
  /** Reported trade value (won) when the source has one; otherwise it is estimated. */
  tradeValue?: number | null
}
export interface ReadyHit {
  date: string
  /** Percent, 억원 or multiple, depending on the condition. */
  value: number
}
export interface ReadyConditionResult {
  id: string
  kind: ReadyConditionKind
  passed: boolean
  /** Matching days for history conditions. */
  count?: number
  /** Most recent matching days, newest first. */
  hits?: ReadyHit[]
  /** Strongest day in the period, even when it did not reach the threshold. */
  best?: ReadyHit
  /** Short result, e.g. "상한가 2회 · 최근 26.03.14". */
  text: string
}
export type ReadyDataState = 'ready' | 'pending' | 'empty' | 'error'
export interface ReadyCheck {
  symbol: string
  checkedAt: string
  /** `off`: no condition applies. Otherwise the state of the daily history used. */
  state: ReadyDataState | 'off'
  passed: boolean
  results: ReadyConditionResult[]
  coverage?: { firstDate: string; lastDate: string; bars: number }
  error?: string
}

const shortDate = (date: string) => `${date.slice(2, 4)}.${date.slice(4, 6)}.${date.slice(6, 8)}`
const percent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`

/** Trade value of a daily bar in won: reported, or volume × average price as an estimate. */
export function dayTradeValue(bar: ReadyDayBar) {
  if (typeof bar.tradeValue === 'number' && bar.tradeValue > 0) return bar.tradeValue
  if (bar.volume === null || bar.close === null) return null
  const prices = [bar.open, bar.high, bar.low, bar.close].filter(
    (price): price is number => typeof price === 'number' && price > 0,
  )
  return prices.length
    ? (bar.volume * prices.reduce((sum, price) => sum + price, 0)) / prices.length
    : null
}

function historyResult(
  condition: LimitUpCondition | SurgeCondition | TradeValueCondition | VolumeSpikeCondition,
  bars: ReadyDayBar[],
  today: string,
): ReadyConditionResult {
  const from = shiftDate(today, -condition.days)
  const hits: ReadyHit[] = []
  let best: ReadyHit | undefined
  const consider = (date: string, value: number, threshold: number) => {
    if (!best || value > best.value) best = { date, value }
    if (value >= threshold) hits.push({ date, value })
  }
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]
    if (bar.date <= from || bar.date > today) continue
    if (condition.kind === 'tradeValue') {
      const value = dayTradeValue(bar)
      if (value !== null) consider(bar.date, value / 1e8, condition.amount)
      continue
    }
    if (condition.kind === 'volumeSpike') {
      const before = bars
        .slice(Math.max(0, index - VOLUME_BASELINE_DAYS), index)
        .map((item) => item.volume)
        .filter((volume): volume is number => typeof volume === 'number' && volume > 0)
      if (before.length < 5 || !bar.volume) continue
      const average = before.reduce((sum, volume) => sum + volume, 0) / before.length
      consider(bar.date, bar.volume / average, condition.multiple)
      continue
    }
    const previous = bars[index - 1]?.close
    const price = condition.basis === 'high' ? (bar.high ?? bar.close) : bar.close
    if (!previous || !price) continue
    const ratio = (price / previous - 1) * 100
    // A move beyond the daily limit is a split or merger in unadjusted data, not a rally.
    if (Math.abs(((bar.close ?? price) / previous - 1) * 100) > MAX_DAILY_RATIO) continue
    if (ratio > MAX_DAILY_RATIO) continue
    consider(bar.date, ratio, condition.kind === 'limitUp' ? LIMIT_UP_RATIO : condition.ratio)
  }
  hits.sort((a, b) => b.date.localeCompare(a.date))
  const passed = hits.length >= condition.count
  const period = periodLabel(condition.days)
  let text: string
  if (condition.kind === 'limitUp')
    text = hits.length
      ? `상한가 ${hits.length}회 · 최근 ${shortDate(hits[0].date)}`
      : `최근 ${period} 상한가 없음${best ? ` · 최고 ${percent(best.value)}(${shortDate(best.date)})` : ''}`
  else if (condition.kind === 'surge')
    text = hits.length
      ? `+${condition.ratio}% 이상 ${hits.length}회 · 최근 ${shortDate(hits[0].date)} ${percent(hits[0].value)}`
      : `최근 ${period} +${condition.ratio}% 이상 없음${best ? ` · 최고 ${percent(best.value)}(${shortDate(best.date)})` : ''}`
  else if (condition.kind === 'tradeValue')
    text = hits.length
      ? `${eok(condition.amount)} 이상 ${hits.length}회${best ? ` · 최대 ${eok(Math.round(best.value))}(${shortDate(best.date)})` : ''}`
      : best
        ? `최대 ${eok(Math.round(best.value * 10) / 10)}(${shortDate(best.date)}) · ${eok(condition.amount)} 미달`
        : `최근 ${period} 거래 기록 없음`
  else
    text = hits.length
      ? `${condition.multiple}배 이상 ${hits.length}회${best ? ` · 최대 ${best.value.toFixed(1)}배(${shortDate(best.date)})` : ''}`
      : best
        ? `최대 ${best.value.toFixed(1)}배(${shortDate(best.date)}) · ${condition.multiple}배 미달`
        : `최근 ${period} 비교할 거래량 없음`
  if (hits.length && !passed) text += ` · ${condition.count}회 필요`
  return {
    id: condition.id,
    kind: condition.kind,
    passed,
    count: hits.length,
    hits: hits.slice(0, 3),
    best,
    text,
  }
}

function rangeResult(
  condition: MarketCapCondition | PriceCondition,
  value: number | null | undefined,
): ReadyConditionResult {
  const label = condition.kind === 'marketCap' ? '시가총액' : '현재가'
  if (value === null || value === undefined || !Number.isFinite(value))
    return {
      id: condition.id,
      kind: condition.kind,
      passed: false,
      text: `${label} 정보 없음`,
    }
  const amount = condition.kind === 'marketCap' ? value / 1e8 : value
  const passed =
    (condition.min === null || amount >= condition.min) &&
    (condition.max === null || amount <= condition.max)
  const shown =
    condition.kind === 'marketCap'
      ? eok(Math.round(amount))
      : `${Math.round(amount).toLocaleString('ko-KR')}원`
  return {
    id: condition.id,
    kind: condition.kind,
    passed,
    text: passed ? `${label} ${shown}` : `${label} ${shown} · 범위 밖`,
  }
}

export interface ReadyRuleInput {
  symbol: string
  /** Daily bars, oldest first, including today's provisional bar when there is one. */
  bars: ReadyDayBar[]
  /** KST YYYYMMDD. */
  today: string
  /** State of the daily history; conditions on history cannot be judged unless `ready`. */
  state: ReadyDataState
  error?: string
  price?: number | null
  /** Market capitalisation in won. */
  marketCap?: number | null
  now: number
}

/** Judges one stock against the registration rules. */
export function evaluateReadyRules(rules: ReadyRules, input: ReadyRuleInput): ReadyCheck {
  const checkedAt = new Date(input.now).toISOString()
  const enabled = rules.enabled ? rules.conditions.filter((item) => item.enabled) : []
  if (!enabled.length)
    return { symbol: input.symbol, checkedAt, state: 'off', passed: true, results: [] }
  const needsHistory = enabled.some((item) => HISTORY_KINDS.includes(item.kind))
  const bars = [...input.bars].sort((a, b) => a.date.localeCompare(b.date))
  const usable = !needsHistory || (input.state === 'ready' && bars.length > 0)
  const state: ReadyDataState = !needsHistory
    ? 'ready'
    : input.state === 'ready' && !bars.length
      ? 'empty'
      : input.state
  const results = enabled.map((condition): ReadyConditionResult => {
    if (condition.kind === 'marketCap') return rangeResult(condition, input.marketCap)
    if (condition.kind === 'price') return rangeResult(condition, input.price)
    if (!usable)
      return {
        id: condition.id,
        kind: condition.kind,
        passed: false,
        text:
          state === 'pending'
            ? '일봉 준비 중'
            : state === 'empty'
              ? '일봉 없음'
              : `일봉 확인 실패${input.error ? `(${input.error})` : ''}`,
      }
    return historyResult(condition, bars, input.today)
  })
  const passed =
    usable &&
    (rules.match === 'all'
      ? results.every((item) => item.passed)
      : results.some((item) => item.passed))
  return {
    symbol: input.symbol,
    checkedAt,
    state,
    passed,
    results,
    coverage: bars.length
      ? { firstDate: bars[0].date, lastDate: bars[bars.length - 1].date, bars: bars.length }
      : undefined,
    error: input.error,
  }
}

/** Why a stock may not be registered, as one line; undefined when it passes. */
export function readyRejection(rules: ReadyRules, check: ReadyCheck) {
  if (check.passed) return undefined
  if (check.state === 'pending')
    return '일봉 데이터를 준비하는 중이라 등록 조건을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  if (check.state === 'empty') return '저장된 일봉이 없어 등록 조건을 확인할 수 없습니다.'
  if (check.state === 'error')
    return `등록 조건을 확인하지 못했습니다${check.error ? `: ${check.error}` : '.'}`
  const failed = check.results.filter((item) => !item.passed)
  const lines = failed.map((item) => {
    const condition = rules.conditions.find((entry) => entry.id === item.id)
    return condition ? `${describeCondition(condition)} → ${item.text}` : item.text
  })
  return `준비된 종목 등록 조건 미충족${rules.match === 'any' ? '(하나 이상 충족 필요)' : ''}: ${lines.join(' / ')}`
}

// ---- Intraday anomaly detection ----------------------------------------------------------------

export type SignalKind = 'volumeSpike' | 'valueBurst' | 'priceMove' | 'dayHigh'
export const SIGNAL_KINDS: SignalKind[] = ['volumeSpike', 'valueBurst', 'priceMove', 'dayHigh']
export const SIGNAL_LABELS: Record<SignalKind, string> = {
  volumeSpike: '거래량 급증',
  valueBurst: '거래대금 집중',
  priceMove: '급등락',
  dayHigh: '당일 고가 돌파',
}
/** When the monitor and the scheduled analysis run (KST weekdays). */
export type ReadySession = 'regular' | 'extended' | 'always'
export const READY_SESSIONS: { value: ReadySession; label: string; hint: string }[] = [
  { value: 'regular', label: '정규장', hint: '평일 09:00~15:30' },
  { value: 'extended', label: '정규장 + NXT', hint: '평일 08:00~20:00' },
  { value: 'always', label: '항상', hint: '시간 제한 없음' },
]
export const SIGNAL_INTERVALS = [5, 10, 15, 30, 60] as const

export interface ReadySignalMonitor {
  enabled: boolean
  /** How often every ready stock's minute bars are checked. */
  intervalSeconds: number
  session: ReadySession
  /** The same signal of the same stock stays quiet this long after it fired. */
  cooldownMinutes: number
  /** Skip the opening (09:00) and closing (15:30) auction bars for the volume-spike signal. */
  excludeAuction: boolean
}

/** A complete set belongs to one ready stock. Never infer confirmation from the defaults. */
export interface ReadySignalConditions {
  /**
   * A 1-minute bar's volume vs the average of the `window` minutes before it. With `bullishOnly`
   * the bar must also be a rising candle (close above open).
   */
  volumeSpike: {
    enabled: boolean
    window: number
    multiple: number
    minAmount: number
    bullishOnly: boolean
  }
  /**
   * Trade value (억원) summed over the last `minutes` minutes. With `bullishOnly` those minutes
   * taken as one candle must rise (latest close above the open of the first of them).
   */
  valueBurst: { enabled: boolean; minutes: number; amount: number; bullishOnly: boolean }
  /** Price change over the last `minutes` minutes. */
  priceMove: {
    enabled: boolean
    minutes: number
    ratio: number
    direction: 'up' | 'down' | 'both'
  }
  /**
   * A new day high after the previous high stood for `quietMinutes`. That high must be at least
   * `minRatio` percent above the previous close (0: any high); with `bullishOnly` the bar that
   * breaks it must also be a rising candle.
   */
  dayHigh: { enabled: boolean; quietMinutes: number; minRatio: number; bullishOnly: boolean }
}

export type ReadySignalSettings = ReadySignalMonitor & ReadySignalConditions

export function defaultSignalMonitor(): ReadySignalMonitor {
  return {
    enabled: true,
    intervalSeconds: 10,
    session: 'extended',
    cooldownMinutes: 10,
    excludeAuction: true,
  }
}

/** Shown in the editor before the first explicit save, never used as a fallback during monitoring. */
export function defaultSignalConditions(): ReadySignalConditions {
  return {
    volumeSpike: { enabled: true, window: 20, multiple: 4, minAmount: 20, bullishOnly: true },
    valueBurst: { enabled: true, minutes: 3, amount: 50, bullishOnly: true },
    priceMove: { enabled: true, minutes: 1, ratio: 4, direction: 'up' },
    dayHigh: { enabled: true, quietMinutes: 10, minRatio: 12, bullishOnly: false },
  }
}

export function enabledSignalCount(conditions?: ReadySignalConditions) {
  return conditions ? SIGNAL_KINDS.filter((kind) => conditions[kind].enabled).length : 0
}

export function defaultSignalSettings(): ReadySignalSettings {
  return { ...defaultSignalMonitor(), ...defaultSignalConditions() }
}

export function parseSignalMonitor(value: unknown): ReadySignalMonitor {
  const input = value as Partial<ReadySignalMonitor> | undefined
  if (
    !input ||
    typeof input.enabled !== 'boolean' ||
    typeof input.excludeAuction !== 'boolean' ||
    !READY_SESSIONS.some((item) => item.value === input.session)
  )
    throw new Error('특이점 감시 설정을 확인해 주세요.')
  return {
    enabled: input.enabled,
    intervalSeconds: integer(input.intervalSeconds, 5, 300, '확인 주기는 5~300초입니다.'),
    session: input.session as ReadySession,
    cooldownMinutes: integer(input.cooldownMinutes, 1, 240, '재알림 간격은 1~240분입니다.'),
    excludeAuction: input.excludeAuction,
  }
}

export function parseSignalConditions(value: unknown): ReadySignalConditions {
  const input = value as Partial<ReadySignalConditions> | undefined
  const spike = input?.volumeSpike
  const burst = input?.valueBurst
  const move = input?.priceMove
  const high = input?.dayHigh
  if (
    !spike ||
    !burst ||
    !move ||
    !high ||
    ![
      spike.enabled,
      burst.enabled,
      move.enabled,
      high.enabled,
      spike.bullishOnly,
      burst.bullishOnly,
      high.bullishOnly,
    ].every((value) => typeof value === 'boolean') ||
    !['up', 'down', 'both'].includes(move.direction)
  )
    throw new Error('종목별 특이점 감지 조건을 모두 확인해 주세요.')
  const threshold = (value: number, min: number, max: number, message: string) => {
    const rounded = decimal(value, min, max, message)
    if (rounded !== value) throw new Error('특이점 감지 기준은 소수 둘째 자리까지 입력해 주세요.')
    return value
  }
  return {
    volumeSpike: {
      enabled: spike.enabled,
      window: integer(spike.window, 3, 120, '비교 구간은 3~120분입니다.'),
      multiple: threshold(spike.multiple, 1.5, 1000, '거래량 배수는 1.5~1,000배입니다.'),
      minAmount: threshold(spike.minAmount, 0, 100_000, '1분 거래대금은 0~100,000억 원입니다.'),
      bullishOnly: spike.bullishOnly,
    },
    valueBurst: {
      enabled: burst.enabled,
      minutes: integer(burst.minutes, 1, 60, '거래대금 구간은 1~60분입니다.'),
      amount: threshold(burst.amount, 0.1, 1_000_000, '거래대금 합계는 0.1~1,000,000억 원입니다.'),
      bullishOnly: burst.bullishOnly,
    },
    priceMove: {
      enabled: move.enabled,
      minutes: integer(move.minutes, 1, 60, '등락 구간은 1~60분입니다.'),
      ratio: threshold(move.ratio, 0.5, 30, '등락률은 0.5~30%입니다.'),
      direction: move.direction,
    },
    dayHigh: {
      enabled: high.enabled,
      quietMinutes: integer(high.quietMinutes, 1, 390, '고가 유지 시간은 1~390분입니다.'),
      minRatio: threshold(high.minRatio, 0, 30, '당일 고가 등락률은 0~30%입니다.'),
      bullishOnly: high.bullishOnly,
    },
  }
}

/** Whether KST `now` falls in a session (weekdays only, except `always`). */
export function inReadySession(session: ReadySession, now: number) {
  if (session === 'always') return true
  const date = new Date(now + 9 * 3_600_000)
  const day = date.getUTCDay()
  if (day === 0 || day === 6) return false
  const clock = date.toISOString().slice(11, 16)
  return session === 'regular'
    ? clock >= '09:00' && clock < '15:31'
    : clock >= '08:00' && clock < '20:01'
}

export interface DetectedSignal {
  kind: SignalKind
  /** Minute bar that triggered it, KST YYYYMMDDHHmmss. */
  time: string
  /** Close of that bar. */
  price: number
  /** Multiple, 억원 or percent, depending on the kind. */
  value: number
  /** Short description, e.g. "1분 거래량 6.3배 · 약 12.4억". */
  text: string
}

const minuteOf = (time: string) => Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12))
/** Estimated trade value of a minute bar in won (volume × average price). */
export const minuteValue = (bar: Pick<MinuteBar, 'open' | 'high' | 'low' | 'close' | 'volume'>) =>
  (bar.volume * (bar.open + bar.high + bar.low + bar.close)) / 4
const shortEok = (won: number) => {
  const value = won / 1e8
  return value >= 100
    ? `${Math.round(value).toLocaleString('ko-KR')}억`
    : `${value.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}억`
}

/**
 * Anomalies in today's 1-minute bars (oldest first). Bars from `since` on are judged, at most the
 * last three, so a bar that closed between two checks is not missed; without `since` only the
 * latest bar is. The caller applies the per-stock cooldown. `previousClose` is what the day-high
 * signal measures a high against; without it a minimum ratio cannot be met.
 */
export function detectSignals(
  bars: MinuteBar[],
  settings: ReadySignalSettings,
  since?: string,
  previousClose?: number | null,
): DetectedSignal[] {
  const last = bars.at(-1)
  if (!last) return []
  const day = last.time.slice(0, 8)
  const today = bars.filter((bar) => bar.time.startsWith(day))
  let start = today.length - 1
  if (since) {
    const index = today.findIndex((bar) => bar.time >= since)
    if (index >= 0) start = Math.max(index, today.length - 3)
  }
  const found = new Map<SignalKind, DetectedSignal>()
  const first = minuteOf(today[0].time)
  for (let index = Math.max(0, start); index < today.length; index++) {
    const bar = today[index]
    const minute = minuteOf(bar.time)
    const earlier = today.slice(0, index)
    const spike = settings.volumeSpike
    const auction = minute === 9 * 60 || minute === 15 * 60 + 30
    // The day's first bar has nothing to compare with.
    if (
      spike.enabled &&
      bar.volume > 0 &&
      earlier.length &&
      !(settings.excludeAuction && auction) &&
      !(spike.bullishOnly && bar.close <= bar.open)
    ) {
      let sum = 0
      for (const item of earlier) {
        const at = minuteOf(item.time)
        if (at >= minute - spike.window && at < minute) sum += item.volume
      }
      // Minutes without a trade have no bar, so the average is over elapsed minutes, not bars.
      // Early in the day only the minutes since the first bar count, or the average would be
      // diluted and every opening bar would look like a spike.
      const span = Math.max(1, Math.min(spike.window, minute - first))
      const average = sum / span
      const value = minuteValue(bar)
      // Compare integer quantities before division so an exact custom threshold still qualifies.
      if (
        value >= Math.round(spike.minAmount * 1e8) &&
        bar.volume * span * 100 >= sum * Math.round(spike.multiple * 100)
      ) {
        const multiple = average > 0 ? bar.volume / average : 0
        found.set('volumeSpike', {
          kind: 'volumeSpike',
          time: bar.time,
          price: bar.close,
          value: Math.round(multiple * 10) / 10,
          text: `1분 거래량 ${
            average > 0
              ? `직전 ${span}분 평균의 ${multiple >= 100 ? Math.round(multiple) : multiple.toFixed(1)}배`
              : `급증(직전 ${span}분 거래 없음)`
          } · 약 ${shortEok(value)}`,
        })
      }
    }
    const burst = settings.valueBurst
    if (burst.enabled) {
      let sum = 0
      // Open of the oldest bar in the window: the window is judged as one candle.
      let open = bar.open
      for (let other = index; other >= 0; other--) {
        const at = minuteOf(today[other].time)
        if (at <= minute - burst.minutes) break
        sum += minuteValue(today[other])
        open = today[other].open
      }
      if (sum >= Math.round(burst.amount * 1e8) && !(burst.bullishOnly && bar.close <= open))
        found.set('valueBurst', {
          kind: 'valueBurst',
          time: bar.time,
          price: bar.close,
          value: Math.round(sum / 1e7) / 10,
          text: `최근 ${burst.minutes}분 거래대금 약 ${shortEok(sum)}`,
        })
    }
    const move = settings.priceMove
    if (move.enabled) {
      const base =
        earlier.findLast((item) => minuteOf(item.time) <= minute - move.minutes)?.close ??
        today[0].open
      if (base > 0) {
        const ratio = ((bar.close - base) * 100) / base
        const up = move.direction !== 'down' && ratio >= move.ratio
        const down = move.direction !== 'up' && ratio <= -move.ratio
        if (up || down)
          found.set('priceMove', {
            kind: 'priceMove',
            time: bar.time,
            price: bar.close,
            value: Math.round(ratio * 100) / 100,
            text: `${move.minutes}분 동안 ${percent(ratio)} ${up ? '급등' : '급락'}`,
          })
      }
    }
    const high = settings.dayHigh
    if (
      high.enabled &&
      earlier.length &&
      minute - first >= high.quietMinutes &&
      !(high.bullishOnly && bar.close <= bar.open)
    ) {
      let peak = earlier[0]
      for (const item of earlier) if (item.high >= peak.high) peak = item
      // How far above the previous close the high that is being broken stood.
      const ratio =
        previousClose && previousClose > 0
          ? ((peak.high - previousClose) * 100) / previousClose
          : undefined
      if (
        bar.high > peak.high &&
        minute - minuteOf(peak.time) >= high.quietMinutes &&
        (high.minRatio <= 0 || (ratio !== undefined && ratio >= high.minRatio))
      )
        found.set('dayHigh', {
          kind: 'dayHigh',
          time: bar.time,
          price: bar.close,
          value: bar.high,
          text: `당일 고가 ${peak.high.toLocaleString('ko-KR')}원${
            ratio === undefined ? '' : `(${percent(ratio)})`
          } 돌파 · ${minute - minuteOf(peak.time)}분 만의 신고가`,
        })
    }
  }
  return SIGNAL_KINDS.flatMap((kind) => found.get(kind) ?? [])
}

/** A fired anomaly of one ready stock. */
export interface ReadySignal extends DetectedSignal {
  id: string
  symbol: string
  name: string
  /** When the app detected it (ISO). */
  at: string
  /** Change versus the previous close at detection, percent. */
  ratio?: number | null
}

// ---- Scheduled AI analysis ---------------------------------------------------------------------

export const READY_PROMPT_LIMIT = 20_000
export const READY_AI_INTERVALS = [5, 10, 15, 30, 60, 120, 240] as const
export const READY_DAILY_BARS = [0, 10, 20, 60] as const
export const READY_STANCES = ['매수 관심', '관망', '주의', '제외 검토'] as const
export type ReadyStance = (typeof READY_STANCES)[number]

export interface ReadyAiInclude {
  /** Current quote from the Naver cache. */
  quote: boolean
  /** All-time high, 3-year volume and gain records. */
  dailyStats: boolean
  /** Most recent daily bars listed (0 = none). */
  dailyBars: number
  /** Today's 1-minute bars: off, summary, the latest 30 or all. */
  minutes: MinuteDetail
  minuteSize: MinuteSize
  /** How the stock met the registration rules. */
  eligibility: boolean
  /** Today's detected anomalies of this stock. */
  signals: boolean
  /** Recent 급등일보 analyses that named this stock. */
  news: boolean
  /** The user's comment on the stock. */
  comment: boolean
  marketNote: boolean
  principles: boolean
  globalMarket: boolean
  /** The position in this stock, when held. */
  holdings: boolean
}

export interface ReadyAiSettings {
  enabled: boolean
  intervalMinutes: number
  session: ReadySession
  /** Also analyse a stock right after one of its anomalies fires. */
  onSignal: boolean
  agentId: AgentId
  /** ACP session config values by config id (model, reasoning level, ...). */
  config: Record<string, string>
  /** Editable guidelines; the app appends the data and the fixed output format. */
  prompt: string
  include: ReadyAiInclude
  /** Which analyses raise an alert: none, the ones the AI flags as urgent, or by score. */
  notify: { mode: 'off' | 'urgent' | 'score'; minScore: number }
}

export const DEFAULT_READY_PROMPT = `당신은 한국 주식 단기매매(데이트레이딩·스윙) 트레이더를 돕는 보조 애널리스트입니다.
아래는 사용자가 매매 대상으로 '준비된 종목'에 올려 둔 종목 하나의 최신 자료입니다. 지금 이 종목을 어떻게 다뤄야 하는지 간결하게 판단합니다.

[판단 원칙]
1. 제공된 자료에 있는 수치만 근거로 삼습니다. 자료에 없는 뉴스·수급·일정을 지어내지 않습니다.
2. 사용자의 매매원칙과 종목 코멘트가 있으면 그 기준을 최우선으로 따릅니다.
3. 분봉의 거래량·거래대금 변화, 당일 고가·저가 대비 현재가 위치, 일봉 기록(역사적 고점·최고 거래량 대비)을 함께 봅니다.
4. 점수(0~100)는 '지금 매매를 준비해야 하는 정도'입니다.
   80 이상: 거래대금이 붙으며 의미 있는 가격대를 돌파·지지하는 등 바로 확인이 필요한 상황
   60~79: 조건이 갖춰지는 중. 진입 가격대를 정해 두고 지켜볼 구간
   40~59: 뚜렷한 신호 없음. 관망
   0~39: 거래 소강·추세 이탈 등 당분간 볼 이유가 약함
5. 진입·손절·목표는 구체적인 가격이나 조건으로 적습니다. 판단할 근거가 부족하면 빈 문자열로 둡니다.
6. 문장은 짧은 한국어 평서문으로 씁니다.`

/** Fixed contract the parser relies on; it is not editable in settings. */
export const READY_OUTPUT_FORMAT = `[출력 형식]
도구·검색·파일·명령 실행 없이 위 자료와 배경지식만으로 즉시 답합니다.
설명이나 코드 블록 없이 아래 키를 가진 JSON 객체 하나만 출력합니다.
- stance: "매수 관심" | "관망" | "주의" | "제외 검토"
- score: 0~100 정수 (지금 매매를 준비해야 하는 정도)
- headline: 현재 상황 한 줄 요약 (40자 이내)
- summary: 지금 흐름과 판단 2~3문장
- points: 판단 근거가 된 수치·사실 문자열 배열 (최대 4개)
- plan: {"entry": 진입 조건·가격, "stop": 손절 기준, "target": 목표·청산 기준} (근거가 부족한 항목은 "")
- risks: 유의할 점 문자열 배열 (최대 3개)
- urgent: 지금 바로 확인해야 하는 특이 상황이면 true, 아니면 false`

export function defaultAiSettings(): ReadyAiSettings {
  return {
    enabled: false,
    intervalMinutes: 30,
    session: 'regular',
    onSignal: true,
    agentId: 'codex',
    config: {},
    prompt: DEFAULT_READY_PROMPT,
    include: {
      quote: true,
      dailyStats: true,
      dailyBars: 20,
      minutes: 'recent30',
      minuteSize: 3,
      eligibility: true,
      signals: true,
      news: true,
      comment: true,
      marketNote: true,
      principles: true,
      globalMarket: false,
      holdings: true,
    },
    notify: { mode: 'urgent', minScore: 80 },
  }
}

function modelConfig(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('모델 설정을 확인해 주세요.')
  const entries = Object.entries(value as Record<string, unknown>)
  if (
    entries.length > 10 ||
    entries.some(
      ([key, item]) =>
        !key || key.length > 200 || typeof item !== 'string' || !item || item.length > 1000,
    )
  )
    throw new Error('모델 설정을 확인해 주세요.')
  return Object.fromEntries(entries) as Record<string, string>
}

/** Validates a partial update of the analysis settings. */
export function parseAiSettings(value: unknown): Partial<ReadyAiSettings> {
  if (!value || typeof value !== 'object') throw new Error('AI 분석 설정을 확인해 주세요.')
  const input = value as Record<string, unknown>
  const output: Partial<ReadyAiSettings> = {}
  for (const key of ['enabled', 'onSignal'] as const) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') throw new Error('AI 분석 설정을 확인해 주세요.')
    output[key] = input[key]
  }
  if (input.intervalMinutes !== undefined)
    output.intervalMinutes = integer(input.intervalMinutes, 1, 1440, '분석 주기는 1~1,440분입니다.')
  if (input.session !== undefined) {
    if (!READY_SESSIONS.some((item) => item.value === input.session))
      throw new Error('분석 시간대를 확인해 주세요.')
    output.session = input.session as ReadySession
  }
  if (input.agentId !== undefined) {
    if (!isAgentId(input.agentId)) throw new Error('에이전트를 확인해 주세요.')
    output.agentId = input.agentId
  }
  if (input.config !== undefined) output.config = modelConfig(input.config)
  if (input.prompt !== undefined) {
    if (
      typeof input.prompt !== 'string' ||
      !input.prompt.trim() ||
      input.prompt.length > READY_PROMPT_LIMIT
    )
      throw new Error(
        `분석 프롬프트는 1~${READY_PROMPT_LIMIT.toLocaleString('ko-KR')}자로 입력해 주세요.`,
      )
    output.prompt = input.prompt
  }
  if (input.include !== undefined) {
    const include = input.include as Partial<ReadyAiInclude> | null
    const defaults = defaultAiSettings().include
    if (
      !include ||
      typeof include !== 'object' ||
      Object.keys(include).length !== Object.keys(defaults).length ||
      !MINUTE_DETAILS.includes(include.minutes as MinuteDetail) ||
      !MINUTE_SIZES.includes(include.minuteSize as MinuteSize) ||
      !READY_DAILY_BARS.some((count) => count === include.dailyBars) ||
      (Object.keys(defaults) as (keyof ReadyAiInclude)[]).some(
        (key) =>
          !['minutes', 'minuteSize', 'dailyBars'].includes(key) &&
          typeof include[key] !== 'boolean',
      )
    )
      throw new Error('분석에 포함할 정보를 확인해 주세요.')
    output.include = { ...(include as ReadyAiInclude) }
  }
  if (input.notify !== undefined) {
    const notify = input.notify as ReadyAiSettings['notify'] | null
    if (!notify || typeof notify !== 'object' || !['off', 'urgent', 'score'].includes(notify.mode))
      throw new Error('분석 알림 설정을 확인해 주세요.')
    output.notify = {
      mode: notify.mode,
      minScore: integer(notify.minScore, 0, 100, '알림 점수는 0~100입니다.'),
    }
  }
  return output
}

export interface ReadyAnalysisResult {
  stance: ReadyStance
  /** How much the stock needs attention now, 0-100. */
  score: number
  headline: string
  summary: string
  points: string[]
  plan: { entry: string; stop: string; target: string }
  risks: string[]
  urgent: boolean
}
export interface ReadyAnalysis {
  status: 'queued' | 'running' | 'done' | 'error'
  /** Why it ran: the schedule, the user, or an anomaly of the stock. */
  trigger: 'schedule' | 'manual' | 'signal'
  requestedAt: string
  startedAt?: string
  finishedAt?: string
  agentId: AgentId
  model?: string
  effort?: string
  error?: string
  /** Price and change when the analysis finished. */
  price?: number | null
  ratio?: number | null
  result?: ReadyAnalysisResult
}

const clip = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
const list = (value: unknown, count: number, limit: number) =>
  Array.isArray(value)
    ? value
        .map((item) => clip(item, limit))
        .filter(Boolean)
        .slice(0, count)
    : []

/** Reads the analysis JSON written by the model, tolerating fences and loose types. */
export function parseReadyReply(text: string): ReadyAnalysisResult {
  const data = extractJson(text)
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('AI 응답 형식이 올바르지 않습니다.')
  const value = data as Record<string, unknown>
  const headline = clip(value.headline, 80)
  const summary = clip(value.summary, 600)
  if (!headline && !summary) throw new Error('AI 응답에 요약이 없습니다.')
  const score = typeof value.score === 'string' ? Number(value.score) : value.score
  const plan = (value.plan && typeof value.plan === 'object' ? value.plan : {}) as Record<
    string,
    unknown
  >
  return {
    stance: READY_STANCES.includes(value.stance as ReadyStance)
      ? (value.stance as ReadyStance)
      : '관망',
    score:
      typeof score === 'number' && Number.isFinite(score)
        ? Math.round(Math.min(100, Math.max(0, score)))
        : 0,
    headline: headline || summary.slice(0, 60),
    summary,
    points: list(value.points, 4, 200),
    plan: {
      entry: clip(plan.entry, 200),
      stop: clip(plan.stop, 200),
      target: clip(plan.target, 200),
    },
    risks: list(value.risks, 3, 200),
    urgent: value.urgent === true || value.urgent === 'true',
  }
}

/** Whether a finished analysis should raise an alert under the notify setting. */
export function analysisAlerts(notify: ReadyAiSettings['notify'], result: ReadyAnalysisResult) {
  if (notify.mode === 'off') return false
  return notify.mode === 'urgent' ? result.urgent : result.score >= notify.minScore
}

// ---- State and commands ------------------------------------------------------------------------

export interface ReadySettings {
  rules: ReadyRules
  signals: ReadySignalMonitor
  ai: ReadyAiSettings
}
export function defaultReadySettings(): ReadySettings {
  return { rules: defaultReadyRules(), signals: defaultSignalMonitor(), ai: defaultAiSettings() }
}

export interface ReadyState {
  revision: number
  settings: ReadySettings
  /** Registration check of every watched stock and today's candidates, by code. */
  checks: Record<string, ReadyCheck>
  /** Latest analysis of each ready stock, by code. */
  analyses: Record<string, ReadyAnalysis>
  /** Recent anomalies, newest first. */
  signals: ReadySignal[]
  monitor: {
    /** Signals are being checked right now (enabled and inside the session). */
    watching: boolean
    lastCheckAt?: string
    /** Stocks checked on the last pass. */
    checked: number
    /** Next scheduled analysis of all ready stocks. */
    nextAnalysisAt?: string
    lastAnalysisAt?: string
  }
  analyzer: { status: 'idle' | 'connecting' | 'ready' | 'error'; error?: string } & {
    queued: number
    running: number
  }
  /** Options offered by the last model lookup, per agent. */
  models: Partial<Record<AgentId, { options: ModelConfig[]; checkedAt: string }>>
}

export type ReadyCommand =
  | { type: 'rules'; rules: ReadyRules }
  | { type: 'signals'; signals: ReadySignalMonitor }
  | { type: 'ai'; ai: Partial<ReadyAiSettings> }
  /** Analyse one ready stock now, or all of them. */
  | { type: 'analyze'; symbol?: string }
  | { type: 'cancel'; symbol?: string }
  /** Re-run the registration checks. */
  | { type: 'recheck' }
  | { type: 'clear-signals' }

const SYMBOL = /^[A-Z0-9]{6}$/
export function parseReadyCommand(value: unknown): ReadyCommand {
  if (!value || typeof value !== 'object') throw new Error('잘못된 준비된 종목 요청입니다.')
  const command = value as Record<string, unknown>
  if (command.type === 'rules') return { type: 'rules', rules: parseReadyRules(command.rules) }
  if (command.type === 'signals')
    return { type: 'signals', signals: parseSignalMonitor(command.signals) }
  if (command.type === 'ai') return { type: 'ai', ai: parseAiSettings(command.ai) }
  if (command.type === 'recheck' || command.type === 'clear-signals') return { type: command.type }
  if (command.type === 'analyze' || command.type === 'cancel') {
    if (command.symbol === undefined) return { type: command.type }
    const symbol = typeof command.symbol === 'string' ? command.symbol.toUpperCase() : ''
    if (!SYMBOL.test(symbol)) throw new Error('종목코드를 확인해 주세요.')
    return { type: command.type, symbol }
  }
  throw new Error('잘못된 준비된 종목 요청입니다.')
}

/** The prompt an analysis would send right now, for the settings preview. */
export interface ReadyPromptPreview {
  symbol: string
  name: string
  text: string
  chars: number
  generatedAt: string
}
