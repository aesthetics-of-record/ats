import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AccountSnapshot } from '../shared/account.ts'
import type { AgentId } from '../shared/agents.ts'
import type { AlertInput } from '../shared/alerts.ts'
import { type DailyResult, kstDate, shiftDate } from '../shared/daily-bars.ts'
import {
  aggregateMinuteBars,
  type GlobalMarketState,
  type MinuteBar,
  type MinutePeak,
  type WatchDailyStats,
} from '../shared/market-context.ts'
import {
  analysisAlerts,
  defaultReadySettings,
  describeCondition,
  detectSignals,
  enabledSignalCount,
  evaluateReadyRules,
  inReadySession,
  parseAiSettings,
  parseReadyReply,
  parseReadyRules,
  parseSignalMonitor,
  READY_OUTPUT_FORMAT,
  type ReadyAiSettings,
  type ReadyAnalysis,
  type ReadyCheck,
  type ReadyCommand,
  type ReadyDataState,
  type ReadyDayBar,
  type ReadyPromptPreview,
  type ReadyRules,
  type ReadySettings,
  type ReadySignal,
  type ReadySignalConditions,
  type ReadyState,
  readyRejection,
  rulesLookback,
  SIGNAL_LABELS,
} from '../shared/ready.ts'
import { allowsReadyBuy, checkReadyBuy, readyBuyDescription } from '../shared/ready-buy.ts'
import type { StockQuote } from '../shared/stock-cache.ts'
import { koreaDay, type WatchState, type WatchStock } from '../shared/watchlist.ts'
import { globalMarketText, summarizeMinutes } from './ai-context.ts'
import type { AnalyzerStatus } from './news-analyzer.ts'
import { type NewsAnalyzerPort, sessionLabel } from './news-service.ts'
import type { ReadyGate } from './watchlist-service.ts'

/** A recent 급등일보 analysis that named the stock. */
export interface RelatedNews {
  date: string
  headline: string
  summary: string
  sentiment: string
  strength: number
  role: string
}

export interface ReadyOptions {
  file: string
  watchlist: () => WatchState | undefined
  daily: { query: (input: unknown) => Promise<DailyResult> }
  quotes: (codes: string[]) => StockQuote[]
  /** Today's integrated 1-minute bars of a watched stock, oldest first. */
  minutes: (code: string) => MinuteBar[]
  stats?: () => Record<string, WatchDailyStats>
  peaks?: () => Record<string, MinutePeak>
  global?: () => GlobalMarketState | undefined
  account?: () => AccountSnapshot | undefined
  news?: (code: string) => RelatedNews[]
  analyzer: (status: (status: AnalyzerStatus, error?: string) => void) => NewsAnalyzerPort
  alert: (input: AlertInput) => void
  changed: (state: ReadyState) => void
  now?: () => number
}

const VERSION = 1
const CONCURRENCY = 2
const SIGNAL_HISTORY = 200
/** Bars older than this are not judged: the collector has no fresh data for the stock. */
const FRESH_BAR_MS = 3 * 60_000
const RECHECK_MS = 10 * 60_000
const PENDING_RETRIES = 6
const PENDING_WAIT_MS = 1500
/** An anomaly re-triggers the analysis of a stock at most this often. */
const SIGNAL_ANALYSIS_GAP = 3 * 60_000
/** A stock whose analysis keeps qualifying alerts again after this long. */
const ANALYSIS_ALERT_GAP = 60 * 60_000

const number = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('ko-KR', { maximumFractionDigits: digits })
const signed = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
function won(value: number | null | undefined) {
  if (value === null || value === undefined) return '—'
  if (Math.abs(value) >= 1e12) return `${(value / 1e12).toFixed(2)}조원`
  if (Math.abs(value) >= 1e8) return `${Math.round(value / 1e8).toLocaleString('ko-KR')}억원`
  return `${number(value)}원`
}
const clock = (time: string) => `${time.slice(8, 10)}:${time.slice(10, 12)}`
const day = (value?: string) =>
  value ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : '—'
function kst(iso?: string) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
function minuteStart(time: string) {
  return Date.parse(
    `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}T${time.slice(8, 10)}:${time.slice(10, 12)}:00+09:00`,
  )
}

/** Only explicitly configured stocks with at least one active rule enter the daily check. */
function canMonitor(
  stock: WatchStock,
): stock is WatchStock & { signalConditions: ReadySignalConditions } {
  return !!stock.buyLimits && enabledSignalCount(stock.signalConditions) > 0
}

const monitorKey = (stock: WatchStock) => JSON.stringify([stock.buyLimits, stock.signalConditions])
type AnalysisTask =
  | { symbol: string; trigger: 'manual' | 'schedule' }
  | { symbol: string; trigger: 'signal'; key: string }

/**
 * Runs the ready list: checks stocks against the registration rules, watches the listed stocks'
 * minute bars for anomalies, and has an AI agent analyse them on a schedule.
 */
export class ReadyService {
  private options: ReadyOptions
  private now: () => number
  private settings: ReadySettings = defaultReadySettings()
  private checks = new Map<string, ReadyCheck>()
  private analyses: Record<string, ReadyAnalysis> = {}
  private signals: ReadySignal[] = []
  private models: ReadyState['models'] = {}
  private analyzer: NewsAnalyzerPort
  private analyzerStatus: { status: AnalyzerStatus; error?: string } = { status: 'idle' }
  private analyzerStarted = false
  private queue: AnalysisTask[] = []
  private running = new Map<string, AbortController>()
  /** `symbol:kind` → time until which that signal stays quiet. */
  private cooldown = new Map<string, number>()
  /** Last minute bar judged per stock. */
  private judged = new Map<string, string>()
  private monitorKeys = new Map<string, string>()
  private signalAnalysisAt = new Map<string, number>()
  private analysisAlertAt = new Map<string, { at: number; score: number }>()
  private nextSignalCheck = 0
  private nextAnalysisAt = 0
  private nextRecheck = 0
  private lastCheckAt?: string
  private lastAnalysisAt?: string
  private checkedCount = 0
  private checking?: Promise<void>
  private recheckAll = false
  private pendingChecks = new Set<string>()
  private checkDay = ''
  private revision = 0
  private timer?: ReturnType<typeof setInterval>
  private publishTimer?: ReturnType<typeof setTimeout>
  private saving = Promise.resolve()
  private saveTimer?: ReturnType<typeof setTimeout>
  private disposed = false

  constructor(options: ReadyOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.analyzer = options.analyzer((status, error) => {
      this.analyzerStatus = { status, error }
      this.publish()
    })
  }

  async initialize() {
    await mkdir(dirname(this.options.file), { recursive: true, mode: 0o700 })
    try {
      this.restore(JSON.parse(await readFile(this.options.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        await rename(this.options.file, `${this.options.file}.damaged-${this.now()}`).catch(
          () => {},
        )
    }
    this.scheduleAnalysis()
  }

  /** Each part falls back to its defaults on its own, so one bad value never resets the rest. */
  private restore(data: Record<string, unknown>) {
    if (data.version !== VERSION) throw new Error('준비된 종목 저장 버전 오류')
    const saved = (data.settings ?? {}) as Record<string, unknown>
    const defaults = defaultReadySettings()
    const attempt = <T>(read: () => T, fallback: T) => {
      try {
        return read()
      } catch {
        return fallback
      }
    }
    const ai = (saved.ai ?? {}) as Partial<ReadyAiSettings>
    this.settings = {
      rules: attempt(() => parseReadyRules(saved.rules), defaults.rules),
      signals: attempt(
        () => parseSignalMonitor({ ...defaults.signals, ...(saved.signals as object) }),
        defaults.signals,
      ),
      ai: attempt(
        () => ({
          ...defaults.ai,
          ...parseAiSettings({ ...ai, include: { ...defaults.ai.include, ...ai.include } }),
        }),
        defaults.ai,
      ),
    }
    const text = (value: unknown): value is string => typeof value === 'string'
    if (data.analyses && typeof data.analyses === 'object')
      for (const [symbol, value] of Object.entries(data.analyses as Record<string, ReadyAnalysis>))
        if (/^[A-Z0-9]{6}$/.test(symbol) && value && text(value.requestedAt))
          // A run interrupted by quitting keeps its earlier result.
          this.analyses[symbol] =
            value.status === 'done' || value.status === 'error'
              ? value
              : value.result
                ? { ...value, status: 'done' }
                : { ...value, status: 'error', error: '앱이 종료되어 분석이 중단되었습니다.' }
    if (Array.isArray(data.signals))
      this.signals = (data.signals as ReadySignal[])
        .filter((item) => item && text(item.id) && text(item.symbol) && text(item.at))
        .slice(0, SIGNAL_HISTORY)
    if (text(data.lastAnalysisAt)) this.lastAnalysisAt = data.lastAnalysisAt
    if (data.models && typeof data.models === 'object')
      this.models = data.models as ReadyState['models']
  }

  /** Starts the monitor loop. */
  start() {
    this.timer = setInterval(() => this.tick(), 1000)
    this.timer.unref?.()
    this.requestRecheck()
  }

  /** Starts analysing once agent installations are known. */
  startAnalyzer() {
    this.analyzerStarted = true
    this.pump()
  }

  /** After a login or reinstall, the analysis agent reconnects with the new state. */
  agentsChanged() {
    if (this.analyzerStarted && this.analyzerStatus.status === 'error') this.analyzer.reset()
  }

  snapshot(): ReadyState {
    const signals = this.settings.signals
    return {
      revision: this.revision,
      settings: structuredClone(this.settings),
      checks: Object.fromEntries(this.checks),
      analyses: structuredClone(this.analyses),
      signals: structuredClone(this.signals),
      monitor: {
        watching:
          signals.enabled &&
          inReadySession(signals.session, this.now()) &&
          this.ready().some(canMonitor),
        lastCheckAt: this.lastCheckAt,
        checked: this.checkedCount,
        nextAnalysisAt:
          this.settings.ai.enabled && this.nextAnalysisAt
            ? new Date(this.nextAnalysisAt).toISOString()
            : undefined,
        lastAnalysisAt: this.lastAnalysisAt,
      },
      analyzer: { ...this.analyzerStatus, queued: this.queue.length, running: this.running.size },
      models: structuredClone(this.models),
    }
  }

  private publish() {
    if (this.disposed || this.publishTimer) return
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined
      if (this.disposed) return
      this.revision++
      this.options.changed(this.snapshot())
    }, 80)
  }

  private save() {
    if (this.disposed || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.flush()
    }, 300)
  }
  private flush() {
    const content = JSON.stringify({
      version: VERSION,
      settings: this.settings,
      analyses: this.analyses,
      signals: this.signals,
      lastAnalysisAt: this.lastAnalysisAt,
      models: this.models,
    })
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.options.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.options.file}.tmp`, this.options.file)
      })
    return this.saving
  }

  private stocks() {
    return this.options.watchlist()?.stocks ?? []
  }
  private ready() {
    return this.stocks().filter((stock) => stock.tier === 'ready')
  }

  // ---- Commands ------------------------------------------------------------------------------

  async command(command: ReadyCommand) {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    switch (command.type) {
      case 'rules':
        this.settings.rules = structuredClone(command.rules)
        this.requestRecheck()
        break
      case 'signals':
        this.settings.signals = parseSignalMonitor(command.signals)
        this.judged.clear()
        this.checkedCount = 0
        this.nextSignalCheck = 0
        break
      case 'ai': {
        const previous = this.settings.ai
        const next = { ...previous, ...command.ai }
        if (command.ai.agentId && command.ai.agentId !== previous.agentId && !command.ai.config)
          next.config = {}
        this.settings.ai = next
        if (next.enabled !== previous.enabled || next.intervalMinutes !== previous.intervalMinutes)
          this.scheduleAnalysis(true)
        break
      }
      case 'recheck':
        this.requestRecheck()
        return
      case 'clear-signals':
        this.signals = []
        break
      case 'analyze': {
        const targets = command.symbol
          ? this.ready().filter((stock) => stock.symbol === command.symbol)
          : this.ready()
        if (command.symbol && !targets.length) throw new Error('준비된 종목에 없는 종목입니다.')
        if (!targets.length) throw new Error('준비된 종목이 없습니다.')
        for (const stock of targets) this.enqueue(stock, 'manual')
        return
      }
      case 'cancel':
        this.cancel(command.symbol)
        return
    }
    this.save()
    this.publish()
  }

  async listModels(agentId: AgentId, config: Record<string, string>) {
    const options = await this.analyzer.models(agentId, config)
    this.models = {
      ...this.models,
      [agentId]: { options, checkedAt: new Date(this.now()).toISOString() },
    }
    this.save()
    this.publish()
    return options
  }

  /** The watchlist changed: check new stocks and forget what belongs to removed ones. */
  watchlistChanged() {
    if (this.disposed) return
    const state = this.options.watchlist()
    if (!state) return
    const ready = new Set(this.ready().map((stock) => stock.symbol))
    const known = new Set([...state.stocks, ...this.candidates(state)].map((item) => item.symbol))
    let changed = false
    for (const symbol of this.checks.keys())
      if (!known.has(symbol)) {
        this.checks.delete(symbol)
        changed = true
      }
    for (const symbol of Object.keys(this.analyses))
      if (!ready.has(symbol) && !this.running.has(symbol)) {
        delete this.analyses[symbol]
        changed = true
      }
    this.queue = this.queue.filter((item) => ready.has(item.symbol))
    for (const [symbol, controller] of this.running) if (!ready.has(symbol)) controller.abort()
    for (const symbol of this.monitorKeys.keys()) {
      if (ready.has(symbol)) continue
      this.monitorKeys.delete(symbol)
      this.judged.delete(symbol)
      this.signalAnalysisAt.delete(symbol)
      for (const key of this.cooldown.keys())
        if (key.startsWith(`${symbol}:`)) this.cooldown.delete(key)
      changed = true
    }
    for (const stock of state.stocks) {
      if (stock.tier !== 'ready') continue
      const key = monitorKey(stock)
      if (this.monitorKeys.get(stock.symbol) === key) continue
      this.monitorKeys.set(stock.symbol, key)
      this.judged.delete(stock.symbol)
      this.nextSignalCheck = 0
      changed = true
    }
    for (const symbol of known)
      if (!this.checks.has(symbol)) {
        this.pendingChecks.add(symbol)
        changed = true
      }
    if (this.pendingChecks.size) this.runChecks()
    if (changed) {
      this.save()
      this.publish()
    }
  }

  private candidates(state: WatchState) {
    return state.candidateDay === koreaDay(this.now()) ? state.candidates : []
  }

  // ---- Registration rules ----------------------------------------------------------------------

  /** Judges every listed stock and today's candidates against rules that are not saved yet. */
  async evaluate(rules: ReadyRules) {
    const state = this.options.watchlist()
    const symbols = state
      ? [...state.stocks, ...this.candidates(state)].map((item) => item.symbol)
      : []
    const checks: Record<string, ReadyCheck> = {}
    for (const symbol of new Set(symbols)) checks[symbol] = await this.check(symbol, rules)
    return checks
  }

  /** Judges one stock against the rules from the stored daily bars and quote. */
  async check(symbol: string, rules = this.settings.rules): Promise<ReadyCheck> {
    const now = this.now()
    const today = kstDate(now)
    const lookback = rulesLookback(rules)
    let bars: ReadyDayBar[] = []
    let state: ReadyDataState = 'ready'
    let error: string | undefined
    if (lookback) {
      try {
        // Extra days cover the previous close and the 20-day volume baseline of the first day.
        const result = await this.options.daily.query({
          kind: 'history',
          code: symbol,
          series: 'KRX_NXT',
          from: shiftDate(today, -(lookback + 45)),
          limit: 3000,
        })
        const readiness = result.readiness?.state
        if (!result.data.length && readiness !== 'ready' && readiness !== 'empty') {
          state = 'pending'
          error = result.readiness?.error
          void this.options.daily.query({ kind: 'prepare', code: symbol }).catch(() => {})
        } else {
          bars = result.data
            .filter((bar) => bar.date < today && bar.quality !== 'provider-inconsistent')
            .map((bar) => ({
              date: bar.date,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              volume: bar.volume,
            }))
          const current = await this.options.daily
            .query({ kind: 'today', code: symbol, series: 'KRX_NXT' })
            .then((value) => value.data.find((bar) => bar.date === today && bar.close !== null))
            .catch(() => undefined)
          if (current)
            bars.push({
              date: current.date,
              open: current.open,
              high: current.high,
              low: current.low,
              close: current.close,
              volume: current.volume,
              tradeValue: current.tradeValue,
            })
          if (!bars.length) state = 'empty'
        }
      } catch (cause) {
        state = 'error'
        error = cause instanceof Error ? cause.message : '일봉 조회 실패'
      }
    }
    const quote = this.options.quotes([symbol])[0]
    return evaluateReadyRules(rules, {
      symbol,
      bars,
      today,
      state,
      error,
      price: quote?.price,
      marketCap: quote?.marketCap,
      now,
    })
  }

  /** Judges a stock now and keeps the result for the lists. */
  async inspect(symbol: string) {
    let check = await this.check(symbol)
    // A stock seen for the first time has its daily bars fetched on demand; give that a moment.
    for (let attempt = 0; check.state === 'pending' && attempt < PENDING_RETRIES; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, PENDING_WAIT_MS))
      if (this.disposed) break
      check = await this.check(symbol)
    }
    this.checks.set(symbol, check)
    this.publish()
    return check
  }

  /** Lets a stock onto the ready list only when it passes (or the rules merely warn). */
  gate: ReadyGate = async (stock, force) => {
    const rules = this.settings.rules
    const check = await this.inspect(stock.symbol)
    if (check.passed) return undefined
    if (rules.mode === 'warn' && force) return undefined
    return readyRejection(rules, check)
  }

  private requestRecheck() {
    this.recheckAll = true
    this.runChecks()
  }

  private runChecks() {
    if (this.checking || this.disposed) return
    this.checking = (async () => {
      while (!this.disposed && (this.recheckAll || this.pendingChecks.size)) {
        const state = this.options.watchlist()
        let symbols: string[]
        if (this.recheckAll) {
          this.recheckAll = false
          this.pendingChecks.clear()
          this.checkDay = kstDate(this.now())
          this.nextRecheck = this.now() + RECHECK_MS
          symbols = state
            ? [...state.stocks, ...this.candidates(state)].map((item) => item.symbol)
            : []
        } else {
          symbols = [...this.pendingChecks]
          this.pendingChecks.clear()
        }
        for (const symbol of new Set(symbols)) {
          if (this.disposed || this.recheckAll) break
          this.checks.set(symbol, await this.check(symbol))
          this.publish()
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        this.checking = undefined
      })
  }

  // ---- Monitor loop ----------------------------------------------------------------------------

  private tick() {
    if (this.disposed) return
    const now = this.now()
    if (now >= this.nextRecheck || this.checkDay !== kstDate(now)) this.requestRecheck()
    const signals = this.settings.signals
    if (signals.enabled && now >= this.nextSignalCheck) {
      this.nextSignalCheck = now + signals.intervalSeconds * 1000
      if (inReadySession(signals.session, now)) this.checkSignals(now)
    }
    const ai = this.settings.ai
    if (
      ai.enabled &&
      this.analyzerStarted &&
      this.nextAnalysisAt &&
      now >= this.nextAnalysisAt &&
      inReadySession(ai.session, now)
    ) {
      this.nextAnalysisAt = now + ai.intervalMinutes * 60_000
      const ready = this.ready()
      if (ready.length) {
        this.lastAnalysisAt = new Date(now).toISOString()
        for (const stock of ready) this.enqueue(stock, 'schedule')
        this.save()
      }
      this.publish()
    }
  }

  /** First run a minute after it is switched on or the app starts, then every interval. */
  private scheduleAnalysis(restart = false) {
    const ai = this.settings.ai
    if (!ai.enabled) {
      this.nextAnalysisAt = 0
      return
    }
    const now = this.now()
    const last = this.lastAnalysisAt ? Date.parse(this.lastAnalysisAt) : 0
    const due = restart || !last ? now + 60_000 : last + ai.intervalMinutes * 60_000
    this.nextAnalysisAt = Math.max(due, now + 60_000)
  }

  /** Judges the newest minute bars of every ready stock and alerts on what fires. */
  checkSignals(now = this.now()) {
    const settings = this.settings.signals
    if (!settings.enabled || !inReadySession(settings.session, now)) return
    const ready = this.ready().filter(canMonitor)
    const quotes = new Map(
      (ready.length ? this.options.quotes(ready.map((stock) => stock.symbol)) : []).map((quote) => [
        quote.code,
        quote,
      ]),
    )
    const stats = this.options.stats?.()
    const peaks = this.options.peaks?.()
    let fired = false
    let checked = 0
    for (const stock of ready) {
      const quote = quotes.get(stock.symbol)
      const check = checkReadyBuy(stock, quote, stats?.[stock.symbol], peaks?.[stock.symbol], now)
      if (!allowsReadyBuy(check)) {
        // Never replay a spike from the blocked interval or use up the cooldown.
        this.judged.delete(stock.symbol)
        continue
      }
      checked++
      const bars = this.options.minutes(stock.symbol)
      const last = bars.at(-1)
      if (
        !last?.time.startsWith(kstDate(now)) ||
        minuteStart(last.time) < now - FRESH_BAR_MS ||
        minuteStart(last.time) > now
      )
        continue
      // Prefer the absolute change. A rounded percentage can move an exact breakout below its threshold.
      const previousClose =
        quote?.price == null
          ? undefined
          : quote.change != null
            ? quote.price - quote.change
            : quote.ratio != null && quote.ratio > -100
              ? quote.price / (1 + quote.ratio / 100)
              : undefined
      const found = detectSignals(
        bars,
        { ...settings, ...stock.signalConditions },
        this.judged.get(stock.symbol),
        previousClose,
      ).filter((signal) => {
        const key = `${stock.symbol}:${signal.kind}`
        if ((this.cooldown.get(key) ?? 0) > now) return false
        this.cooldown.set(key, now + settings.cooldownMinutes * 60_000)
        return true
      })
      this.judged.set(stock.symbol, last.time)
      if (!found.length) continue
      fired = true
      const at = new Date(now).toISOString()
      for (const signal of found)
        this.signals.unshift({
          ...signal,
          id: randomUUID(),
          symbol: stock.symbol,
          name: stock.name,
          at,
          ratio: quote?.ratio ?? null,
        })
      const first = found[0]
      const falling = found.some((signal) => signal.kind === 'priceMove' && signal.value < 0)
      this.options.alert({
        kind: 'signal',
        title: `${stock.name} · ${found.map((signal) => SIGNAL_LABELS[signal.kind]).join(' · ')}`,
        subtitle: `${number(quote?.price ?? first.price)}원 ${signed(quote?.ratio)} · ${clock(first.time)}`,
        body: found.map((signal) => signal.text).join('\n'),
        tone: falling ? 'down' : 'up',
        symbol: stock.symbol,
        target: { type: 'stock', symbol: stock.symbol, name: stock.name },
      })
      const ai = this.settings.ai
      if (
        ai.enabled &&
        ai.onSignal &&
        now - (this.signalAnalysisAt.get(stock.symbol) ?? 0) >= SIGNAL_ANALYSIS_GAP
      ) {
        this.signalAnalysisAt.set(stock.symbol, now)
        this.enqueue(stock, 'signal')
      }
    }
    this.signals = this.signals.slice(0, SIGNAL_HISTORY)
    this.checkedCount = checked
    this.lastCheckAt = new Date(now).toISOString()
    if (fired) this.save()
    this.publish()
  }

  // ---- AI analysis -----------------------------------------------------------------------------

  private enqueue(stock: WatchStock, trigger: ReadyAnalysis['trigger']) {
    const { symbol } = stock
    if (this.running.has(symbol) || this.queue.some((item) => item.symbol === symbol)) return
    const previous = this.analyses[symbol]
    this.analyses[symbol] = {
      ...(previous?.result ? { result: previous.result } : {}),
      price: previous?.price,
      ratio: previous?.ratio,
      model: previous?.model,
      effort: previous?.effort,
      finishedAt: previous?.finishedAt,
      status: 'queued',
      trigger,
      requestedAt: new Date(this.now()).toISOString(),
      agentId: this.settings.ai.agentId,
    }
    // A stock that just fired a signal jumps the queue.
    if (trigger === 'signal') this.queue.unshift({ symbol, trigger, key: monitorKey(stock) })
    else this.queue.push({ symbol, trigger })
    this.publish()
    this.pump()
  }

  private pump() {
    while (
      this.analyzerStarted &&
      !this.disposed &&
      this.running.size < CONCURRENCY &&
      this.queue.length
    ) {
      const next = this.queue.shift()
      if (next) void this.analyze(next)
    }
  }

  /** Puts a stock back to its last finished analysis, or none. */
  private settle(symbol: string) {
    const analysis = this.analyses[symbol]
    if (!analysis) return
    if (analysis.result) this.analyses[symbol] = { ...analysis, status: 'done', error: undefined }
    else delete this.analyses[symbol]
  }

  private cancel(symbol?: string) {
    const queued = this.queue.filter((item) => !symbol || item.symbol === symbol)
    this.queue = this.queue.filter((item) => !queued.includes(item))
    for (const item of queued) this.settle(item.symbol)
    for (const [running, controller] of this.running)
      if (!symbol || running === symbol) controller.abort()
    this.publish()
  }

  /** A queued or running signal analysis may outlive the stock settings that triggered it. */
  private currentTrigger(task: AnalysisTask, stock: WatchStock) {
    return (
      task.trigger !== 'signal' ||
      (this.settings.signals.enabled &&
        this.settings.ai.enabled &&
        this.settings.ai.onSignal &&
        canMonitor(stock) &&
        task.key === monitorKey(stock))
    )
  }

  private async analyze(task: AnalysisTask) {
    const { symbol, trigger } = task
    const stock = this.ready().find((item) => item.symbol === symbol)
    if (!stock) {
      delete this.analyses[symbol]
      this.publish()
      return
    }
    if (!this.currentTrigger(task, stock)) {
      this.settle(symbol)
      this.publish()
      return
    }
    const controller = new AbortController()
    this.running.set(symbol, controller)
    const settings = structuredClone(this.settings.ai)
    const previous = this.analyses[symbol]
    let analysis: ReadyAnalysis = {
      ...previous,
      status: 'running',
      trigger,
      requestedAt: previous?.requestedAt ?? new Date(this.now()).toISOString(),
      startedAt: new Date(this.now()).toISOString(),
      agentId: settings.agentId,
      error: undefined,
    }
    this.analyses[symbol] = analysis
    this.publish()
    let cancelled = false
    try {
      const prompt = await this.prompt(stock, settings)
      controller.signal.throwIfAborted()
      const reply = await this.analyzer.run(
        settings.agentId,
        settings.config,
        prompt,
        controller.signal,
      )
      const result = parseReadyReply(reply.text)
      const quote = this.options.quotes([symbol])[0]
      analysis = {
        ...analysis,
        status: 'done',
        finishedAt: new Date(this.now()).toISOString(),
        model: reply.model,
        effort: reply.effort,
        price: quote?.price ?? null,
        ratio: quote?.ratio ?? null,
        result,
      }
    } catch (error) {
      cancelled = controller.signal.aborted
      // A failed run keeps the earlier result on screen next to the error.
      analysis = {
        ...analysis,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.running.delete(symbol)
    }
    if (this.disposed) return
    const latest = this.ready().find((item) => item.symbol === symbol)
    if (!latest) delete this.analyses[symbol]
    else if (cancelled) this.settle(symbol)
    else {
      this.analyses[symbol] = analysis
      if (
        analysis.status === 'done' &&
        analysis.result &&
        trigger !== 'manual' &&
        this.currentTrigger(task, latest)
      )
        this.alertAnalysis(latest, analysis, settings)
    }
    this.save()
    this.publish()
    this.pump()
  }

  private alertAnalysis(stock: WatchStock, analysis: ReadyAnalysis, settings: ReadyAiSettings) {
    const result = analysis.result
    if (!result || !analysisAlerts(settings.notify, result)) {
      this.analysisAlertAt.delete(stock.symbol)
      return
    }
    const now = this.now()
    // A limit may have changed or midnight may have passed while the model was running.
    const check = checkReadyBuy(
      stock,
      this.options.quotes([stock.symbol])[0],
      this.options.stats?.()[stock.symbol],
      this.options.peaks?.()[stock.symbol],
      now,
    )
    if (!allowsReadyBuy(check)) return
    const last = this.analysisAlertAt.get(stock.symbol)
    // A stock that keeps qualifying alerts again only when it strengthens or after a while.
    if (last && result.score < last.score + 10 && now - last.at < ANALYSIS_ALERT_GAP) return
    this.analysisAlertAt.set(stock.symbol, { at: now, score: result.score })
    this.options.alert({
      kind: 'analysis',
      title: `${stock.name} · ${result.stance} ${result.score}점`,
      subtitle: `${number(analysis.price)}원 ${signed(analysis.ratio)} · AI 분석${result.urgent ? ' · 즉시 확인' : ''}`,
      body: [result.headline, result.plan.entry ? `진입: ${result.plan.entry}` : '']
        .filter(Boolean)
        .join('\n'),
      tone: result.stance === '매수 관심' ? 'up' : result.stance === '관망' ? 'info' : 'warn',
      symbol: stock.symbol,
      target: { type: 'ready', symbol: stock.symbol },
    })
  }

  /** The prompt an analysis of a ready stock would send now (the first stock by default). */
  async preview(symbol?: string): Promise<ReadyPromptPreview> {
    const ready = this.ready()
    const stock = symbol ? ready.find((item) => item.symbol === symbol) : ready[0]
    if (!stock)
      throw new Error(
        symbol ? '준비된 종목에 없는 종목입니다.' : '준비된 종목을 먼저 등록해 주세요.',
      )
    const text = await this.prompt(stock, this.settings.ai)
    return {
      symbol: stock.symbol,
      name: stock.name,
      text,
      chars: text.length,
      generatedAt: new Date(this.now()).toISOString(),
    }
  }

  private async prompt(stock: WatchStock, settings: ReadyAiSettings) {
    const include = settings.include
    const now = this.now()
    const today = kstDate(now)
    const state = this.options.watchlist()
    const quote = this.options.quotes([stock.symbol])[0]
    const sections: string[] = [settings.prompt.trim()]
    const about = [
      `[기준 시각] ${sessionLabel(now)}`,
      `[종목] ${stock.name} (${stock.symbol}) · 준비된 종목 등록 ${kst(stock.readyAt ?? stock.addedAt)}`,
    ]
    if (include.comment)
      about.push(
        `[내 코멘트] ${stock.comment.trim() ? stock.comment.trim().replace(/\n+/g, ' / ') : '(없음)'}`,
      )
    if (include.quote)
      about.push(
        quote
          ? `[현재 시세] ${number(quote.price)}원 ${signed(quote.ratio)} · 거래량 ${number(quote.volume)}주 · 거래대금 ${won(quote.tradeValue)} · 시총 ${won(quote.marketCap)} · ${kst(quote.quoteAt ?? undefined)} 기준(네이버 캐시, 주문용 실시간 호가 아님)`
          : '[현재 시세] 없음',
      )
    if (include.holdings) {
      const holding = this.options
        .account?.()
        ?.holdings?.find((item) => item.symbol === stock.symbol)
      about.push(
        holding
          ? `[보유] ${number(holding.quantity)}주 · 평균 ${number(holding.average)}원 · 평가손익 ${number(holding.profit)}원(${signed(holding.returnRate)})`
          : '[보유] 없음',
      )
    }
    sections.push(about.join('\n'))
    if (include.eligibility) {
      const buy = checkReadyBuy(
        stock,
        quote,
        this.options.stats?.()[stock.symbol],
        this.options.peaks?.()[stock.symbol],
        now,
      )
      sections.push(`[당일 매수 조건] ${readyBuyDescription(stock.buyLimits)} · ${buy.reason}`)
      const check = this.checks.get(stock.symbol)
      const rules = this.settings.rules
      if (check?.results.length)
        sections.push(
          `[등록 조건 확인]\n${check.results
            .map((item) => {
              const condition = rules.conditions.find((entry) => entry.id === item.id)
              return `- ${condition ? describeCondition(condition) : item.kind}: ${item.passed ? '충족' : '미충족'} (${item.text})`
            })
            .join('\n')}`,
        )
    }
    if (include.dailyStats) {
      const stats = this.options.stats?.()[stock.symbol]
      if (stats?.state === 'ready') {
        const price = quote?.price ?? stats.today?.close ?? null
        const high = stats.allTimeHigh
        const volume = stats.maxVolume3y
        const gain = stats.maxGain3y
        sections.push(
          `[일봉 기록] (통합 KRX+NXT 합성 일봉, 수정주가 여부 미확인)\n- 역사적 최고가: ${high ? `${number(high.price)}원(${day(high.date)}${price ? `, 현재가 대비 ${signed((price / high.price - 1) * 100)}` : ''})` : '—'}\n- 3년 최고 거래량: ${volume ? `${number(volume.volume)}주(${day(volume.date)}${stats.today?.volume ? `, 오늘 ${((stats.today.volume / volume.volume) * 100).toFixed(1)}% 수준` : ''})` : '—'}\n- 3년 최고 상승률: ${gain ? `${signed(gain.ratio)}(${day(gain.date)})` : '—'}`,
        )
      }
    }
    if (include.dailyBars) {
      const result = await this.options.daily
        .query({
          kind: 'history',
          code: stock.symbol,
          series: 'KRX_NXT',
          from: shiftDate(today, -Math.ceil(include.dailyBars * 1.6) - 10),
          limit: 200,
        })
        .catch(() => undefined)
      const bars = (result?.data ?? [])
        .filter((bar) => bar.date < today && bar.quality !== 'provider-inconsistent')
        .slice(-include.dailyBars)
      if (bars.length)
        sections.push(
          `[최근 일봉 ${bars.length}개] (오래된 순 · 날짜 시가 고가 저가 종가 거래량)\n${bars
            .map(
              (bar) =>
                `${bar.date} ${bar.open ?? '—'} ${bar.high ?? '—'} ${bar.low ?? '—'} ${bar.close ?? '—'} ${bar.volume ?? '—'}`,
            )
            .join('\n')}`,
        )
    }
    if (include.minutes !== 'off') {
      const bars = this.options.minutes(stock.symbol)
      const summary = summarizeMinutes(bars)
      const peak = this.options.peaks?.()[stock.symbol]
      const lines = [
        summary
          ? `[당일 분봉 요약] (1분봉 KRX+NXT 합성 ${summary.count}개, ${clock(summary.first)}~${clock(summary.last)}${summary.forming ? ', 마지막 봉 형성 중' : ''})\n- 시가 ${number(summary.open)} · 고가 ${number(summary.high.price)}(${clock(summary.high.time)}) · 저가 ${number(summary.low.price)}(${clock(summary.low.time)}) · 현재 ${number(summary.close)}\n- 누적 ${number(summary.volume)}주 · 근사 VWAP ${number(summary.vwap)} · 5분 ${signed(summary.change5)} · 30분 ${signed(summary.change30)} · 최대 거래량 봉 ${clock(summary.busiest.time)} ${number(summary.busiest.volume)}주`
          : '[당일 분봉] 아직 없음',
      ]
      if (peak)
        lines.push(
          `- 당일 3분 최고 거래대금(추정): ${won(peak.value)} (${peak.time.slice(8, 10)}:${peak.time.slice(10, 12)}부터 ${peak.size}분)`,
        )
      if (include.minutes !== 'summary' && bars.length) {
        const grouped = aggregateMinuteBars(bars, include.minuteSize, now)
        const shown = include.minutes === 'recent30' ? grouped.slice(-30) : grouped
        lines.push(
          `[${include.minuteSize}분봉 ${include.minutes === 'recent30' ? `최근 ${shown.length}개` : `당일 전체 ${shown.length}개`}] (시각=봉 시작 · 시가 고가 저가 종가 거래량)\n${shown
            .map(
              (bar) =>
                `${clock(bar.time)} ${bar.open} ${bar.high} ${bar.low} ${bar.close} ${bar.volume}${bar.complete ? '' : ' (형성 중)'}`,
            )
            .join('\n')}`,
        )
      }
      sections.push(lines.join('\n'))
    }
    if (include.signals) {
      const recent = this.signals
        .filter((signal) => signal.symbol === stock.symbol && signal.time.startsWith(today))
        .slice(0, 10)
        .reverse()
      sections.push(
        `[오늘 감지된 특이점]\n${
          recent.length
            ? recent
                .map(
                  (signal) =>
                    `- ${clock(signal.time)} ${SIGNAL_LABELS[signal.kind]}: ${signal.text} (${number(signal.price)}원)`,
                )
                .join('\n')
            : '- 없음'
        }`,
      )
    }
    if (include.news) {
      const news = this.options.news?.(stock.symbol) ?? []
      if (news.length)
        sections.push(
          `[급등일보 관련 뉴스] (최근 36시간, AI 분석 요약)\n${news
            .map(
              (item) =>
                `- ${kst(item.date)} ${item.sentiment} · 강도 ${item.strength} · ${item.role}: ${item.headline} — ${item.summary}`,
            )
            .join('\n')}`,
        )
    }
    if (include.marketNote && state?.marketNote.text.trim())
      sections.push(`[내 시장 메모]\n${state.marketNote.text.trim()}`)
    if (include.principles && state?.principles.text.trim())
      sections.push(`[내 매매원칙] (최우선 판단 기준)\n${state.principles.text.trim()}`)
    if (include.globalMarket) {
      const global = this.options.global?.()
      if (global?.items.length)
        sections.push(globalMarketText(global).replace(/^## (.*)$/m, '[$1]'))
    }
    sections.push(READY_OUTPUT_FORMAT)
    return sections.join('\n\n')
  }

  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    clearTimeout(this.publishTimer)
    clearTimeout(this.saveTimer)
    for (const controller of this.running.values()) controller.abort()
    this.analyzer.dispose()
    await this.checking
    await this.flush().catch(() => {})
  }
}
