import type { AgentId } from '../shared/agents.ts'
import type { ModelConfig } from '../shared/models.ts'
import {
  kstLabel,
  NEWS_AUTO_WINDOW_MS,
  NEWS_OUTPUT_FORMAT,
  NEWS_PAGE_LIMIT,
  NEWS_POLL_MS,
  NEWS_STATE_LIMIT,
  type NewsAnalysis,
  type NewsAnalyzerStatus,
  type NewsCommand,
  type NewsFeedStatus,
  type NewsMessage,
  type NewsNotice,
  type NewsResult,
  type NewsRole,
  type NewsSettings,
  type NewsState,
  type NewsStock,
  type NewsTheme,
  type NewsThemeStock,
  nameKey,
  parseNewsReply,
  type QuoteSnap,
  type RawNewsResult,
} from '../shared/news.ts'
import type { StockQuote, StockSymbol } from '../shared/stock-cache.ts'
import { StockMatcher } from '../shared/stock-mentions.ts'
import type { AnalyzerReply, AnalyzerStatus } from './news-analyzer.ts'
import { NewsStore } from './news-store.ts'
import { TelegramChannel, TelegramError, type TelegramPost } from './telegram-channel.ts'

export interface NewsAnalyzerPort {
  run: (
    id: AgentId,
    config: Record<string, string>,
    prompt: string,
    signal: AbortSignal,
  ) => Promise<AnalyzerReply>
  models: (id: AgentId, config: Record<string, string>) => Promise<ModelConfig[]>
  setReady: (target: { id: AgentId; config: Record<string, string> } | null) => void
  reset: () => void
  dispose: () => void
}

/** Read-only Kiwoom TR access for theme data. */
export interface KiwoomReader {
  available: () => boolean
  call: (apiId: string, body: Record<string, string>) => Promise<Record<string, unknown>>
}

export interface NewsOptions {
  file: string
  symbols: () => StockSymbol[]
  quotes: (codes: string[]) => StockQuote[]
  analyzer: (status: (status: AnalyzerStatus, error?: string) => void) => NewsAnalyzerPort
  changed: (state: NewsState) => void
  /** Shows a desktop notification; false when the system cannot show one. */
  notify?: (notice: NewsNotice) => boolean
  kiwoom?: KiwoomReader
  fetcher?: typeof fetch
  now?: () => number
  pollMs?: number
}

interface KiwoomTheme {
  code: string
  name: string
  ratio: number | null
}
interface AnalysisContext {
  mentioned: StockSymbol[]
  quotes: Map<string, StockQuote>
  stockThemes: { stock: StockSymbol; themes: KiwoomTheme[] }[]
  themeList: { code: string; name: string }[]
  notes: string[]
}

const CONCURRENCY = 2
const FULL_REFRESH_MS = 60_000
const KIWOOM_BUDGET_MS = 8000
const SYMBOL = /^[A-Z0-9]{6}$/

const number = (value: unknown) => {
  const text = String(value ?? '')
    .trim()
    .replaceAll(',', '')
  return /^[+-]?\d+(\.\d+)?$/.test(text) ? Number(text) : null
}
const rows = (value: unknown) =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
      )
    : []
const code = (value: unknown) => {
  let text = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/_(AL|NX)$/, '')
  if (/^A[A-Z0-9]{6}$/.test(text)) text = text.slice(1)
  return SYMBOL.test(text) ? text : undefined
}
const won = (value: number | null) => {
  if (value === null) return '—'
  if (Math.abs(value) >= 1e12) return `${(value / 1e12).toFixed(2)}조`
  if (Math.abs(value) >= 1e8) return `${Math.round(value / 1e8).toLocaleString('ko-KR')}억`
  return `${Math.round(value).toLocaleString('ko-KR')}원`
}
const percent = (value: number | null) =>
  value === null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
/** The value, or undefined once `ms` passes (the work itself keeps running and stays cached). */
async function budget<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const snap = (quote?: StockQuote): QuoteSnap | undefined =>
  quote ? { price: quote.price, ratio: quote.ratio, tradeValue: quote.tradeValue } : undefined

/** "2026-12-14 (월) 14:02 KST · 정규장 진행 중" for prompts. */
export function sessionLabel(now: number) {
  const date = new Date(now + 9 * 3_600_000)
  const day = date.getUTCDay()
  const clock = date.toISOString().slice(11, 16)
  const weekday = '일월화수목금토'[day]
  const phase =
    day === 0 || day === 6
      ? '주말 휴장'
      : clock < '08:00'
        ? '장 시작 전'
        : clock < '09:00'
          ? '장 시작 전 · NXT 프리마켓'
          : clock < '15:30'
            ? '정규장 진행 중'
            : clock < '20:00'
              ? '정규장 마감 · NXT 애프터마켓'
              : '장 마감'
  return `${date.toISOString().slice(0, 10)} (${weekday}) ${clock} KST · ${phase}`
}

function samePost(message: NewsMessage, post: TelegramPost) {
  return (
    message.text === post.text &&
    message.date === post.date &&
    Boolean(message.edited) === Boolean(post.edited) &&
    Boolean(message.media) === Boolean(post.media) &&
    message.forwardedFrom === post.forwardedFrom &&
    JSON.stringify(message.links) === JSON.stringify(post.links) &&
    JSON.stringify(message.preview ?? null) === JSON.stringify(post.preview ?? null)
  )
}

const ROLE_ORDER: NewsRole[] = ['직접', '수혜', '테마', '피해', '언급']
const shorten = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text
/** Message lines without bare URLs. */
const lines = (message: NewsMessage) =>
  message.text
    .split('\n')
    .map((line) => line.replace(/https?:\/\/\S+/g, '').trim())
    .filter(Boolean)

/** The notification for a post whose analysis finished (or failed). */
export function newsNotice(
  message: NewsMessage,
  analysis: NewsAnalysis,
  silent: boolean,
): NewsNotice {
  const [first = message.preview?.title ?? '새 메시지', ...rest] = lines(message)
  const base = { channel: message.channel, id: message.id, silent }
  const result = analysis.status === 'done' ? analysis.result : undefined
  if (!result)
    return {
      ...base,
      title: shorten(first, 80),
      subtitle: '급등일보 · AI 분석 실패',
      body: shorten(rest.join(' ') || message.preview?.title || analysis.error || '', 200),
    }
  const mark = result.sentiment === '호재' ? '▲ ' : result.sentiment === '악재' ? '▼ ' : ''
  const stocks = [...result.stocks]
    .sort(
      (a, b) =>
        ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
        (b.at?.ratio ?? -1000) - (a.at?.ratio ?? -1000),
    )
    .slice(0, 3)
    .map((stock) =>
      typeof stock.at?.ratio === 'number' ? `${stock.name} ${percent(stock.at.ratio)}` : stock.name,
    )
  return {
    ...base,
    title: shorten(`${mark}강도 ${result.strength} · ${result.headline || first}`, 80),
    subtitle: ['급등일보', result.sentiment, result.category].filter(Boolean).join(' · '),
    body: [stocks.join(' · '), shorten(result.summary, 160)].filter(Boolean).join('\n'),
  }
}

function analyzable(message: NewsMessage) {
  return (
    message.text.replace(/https?:\/\/\S+/g, '').trim().length >= 6 ||
    Boolean(message.preview?.title)
  )
}

/**
 * Mirrors the 급등일보 Telegram channel: polls new posts every second, stores every post, and
 * has an AI agent analyse each new post with the related stocks, themes and current quotes.
 */
export class NewsService {
  private store: NewsStore
  private options: NewsOptions
  private analyzer: NewsAnalyzerPort
  private now: () => number
  private settings: NewsSettings
  private feed: NewsFeedStatus = { status: 'off' }
  private analyzerStatus: Omit<NewsAnalyzerStatus, 'queued' | 'running'> = { status: 'idle' }
  private models: NewsState['models']
  private revision = 0
  private client: TelegramChannel
  private lastId = 0
  private primed = false
  private nextFull = 0
  private retryAt = 0
  private failures = 0
  private polling?: Promise<void>
  private pollController = new AbortController()
  private timer?: ReturnType<typeof setInterval>
  private publishTimer?: ReturnType<typeof setTimeout>
  private queue: { channel: string; id: number }[] = []
  private running = new Map<string, { controller: AbortController; previous?: NewsAnalysis }>()
  /** Older messages whose analysis was requested stay in the pushed state. */
  private pinned = new Set<number>()
  /** New posts analysed automatically; each notifies once its analysis finishes. */
  private alerts = new Set<string>()
  private matcher?: { source: StockSymbol[]; matcher: StockMatcher }
  private kiwoomCache = new Map<string, { until: number; value: Promise<unknown> }>()
  /** Analyses wait until the agent installations have been scanned. */
  private analyzerStarted = false
  private disposed = false

  constructor(options: NewsOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.store = new NewsStore(options.file)
    this.store.interrupted()
    this.settings = this.store.settings()
    this.models = this.store.models()
    this.client = new TelegramChannel(this.settings.channel, options.fetcher)
    this.lastId = this.store.lastId(this.settings.channel)
    this.feed = { status: this.settings.enabled ? 'starting' : 'off' }
    this.analyzer = options.analyzer((status, error) => {
      this.analyzerStatus = { status, error }
      this.publish()
    })
  }

  /** Starts mirroring the channel. */
  start() {
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? NEWS_POLL_MS)
    this.timer.unref?.()
    this.tick()
  }

  /** Starts analysing once agent installations are known. */
  startAnalyzer() {
    this.analyzerStarted = true
    this.syncAnalyzer()
    this.pump()
  }

  snapshot(): NewsState {
    const channel = this.settings.channel
    const messages = this.store.list(channel, NEWS_STATE_LIMIT)
    const first = messages[0]?.id
    const extra = [...this.pinned]
      .filter((id) => first === undefined || id < first)
      .map((id) => this.store.get(channel, id))
      .filter((message): message is NewsMessage => Boolean(message))
    return {
      revision: this.revision,
      settings: structuredClone(this.settings),
      feed: { ...this.feed },
      analyzer: {
        ...this.analyzerStatus,
        queued: this.queue.length,
        running: this.running.size,
      },
      models: structuredClone(this.models),
      messages: [...extra, ...messages].sort((a, b) => a.id - b.id),
      hasOlder: first !== undefined && this.store.hasBefore(channel, first),
    }
  }

  private publish() {
    if (this.disposed || this.publishTimer) return
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined
      if (this.disposed) return
      this.revision++
      this.options.changed(this.snapshot())
    }, 50)
  }

  /** Recent analysed posts that named a stock (directly or in a theme), newest first. */
  related(code: string, sinceMs: number, limit = 5) {
    const since = this.now() - sinceMs
    return this.store
      .list(this.settings.channel, NEWS_STATE_LIMIT)
      .filter((message) => Date.parse(message.date) >= since)
      .flatMap((message) => {
        const result = message.analysis?.status === 'done' ? message.analysis.result : undefined
        if (!result) return []
        const stock = result.stocks.find((item) => item.code === code)
        const theme = result.themes.find((item) => item.stocks.some((entry) => entry.code === code))
        if (!stock && !theme) return []
        return [
          {
            date: message.date,
            headline: result.headline,
            summary: result.summary,
            sentiment: result.sentiment,
            strength: result.strength,
            role: stock ? stock.role : `테마(${theme?.name})`,
          },
        ]
      })
      .reverse()
      .slice(0, limit)
  }

  /** Older posts of the current channel, for scrolling back past the pushed window. */
  older(before: unknown) {
    if (!Number.isSafeInteger(before) || Number(before) <= 0)
      throw new Error('잘못된 메시지 위치입니다.')
    const messages = this.store.list(this.settings.channel, NEWS_PAGE_LIMIT, Number(before))
    return {
      messages,
      hasOlder: Boolean(messages[0]) && this.store.hasBefore(this.settings.channel, messages[0].id),
    }
  }

  async command(command: NewsCommand) {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    if (command.type === 'settings') return this.updateSettings(command.settings)
    if (command.type === 'refresh') {
      this.retryAt = 0
      this.nextFull = 0
      this.tick()
      return
    }
    if (command.type === 'cancel') return this.cancel(this.settings.channel, command.id)
    if (command.type === 'test-notify') return this.testNotice()
    if (!this.store.get(this.settings.channel, command.id))
      throw new Error('메시지를 찾을 수 없습니다.')
    this.pinned.add(command.id)
    this.enqueue(this.settings.channel, command.id)
  }

  async listModels(agentId: AgentId, config: Record<string, string>) {
    const options = await this.analyzer.models(agentId, config)
    this.models = {
      ...this.models,
      [agentId]: { options, checkedAt: new Date(this.now()).toISOString() },
    }
    this.store.saveModels(this.models)
    this.publish()
    return options
  }

  /** After a login or reinstall, the analysis agent reconnects with the new state. */
  agentsChanged() {
    if (this.analyzerStarted && this.analyzerStatus.status === 'error') this.analyzer.reset()
  }

  private updateSettings(patch: Partial<NewsSettings>) {
    const previous = this.settings
    const next: NewsSettings = { ...previous, ...patch }
    if (patch.agentId && patch.agentId !== previous.agentId && !patch.config) next.config = {}
    this.settings = next
    this.store.saveSettings(next)
    if (next.channel !== previous.channel) {
      this.pollController.abort()
      this.pollController = new AbortController()
      this.client = new TelegramChannel(next.channel, this.options.fetcher)
      this.lastId = this.store.lastId(next.channel)
      this.primed = false
      this.retryAt = 0
      this.failures = 0
      this.pinned.clear()
      this.feed = { status: next.enabled ? 'starting' : 'off' }
    } else if (next.enabled !== previous.enabled) {
      this.feed = { ...this.feed, status: next.enabled ? 'starting' : 'off', error: undefined }
      this.retryAt = 0
      if (next.enabled) this.primed = false
    }
    this.syncAnalyzer()
    this.publish()
    this.tick()
  }

  private syncAnalyzer() {
    if (!this.analyzerStarted || this.disposed) return
    const { autoAnalyze, enabled, agentId, config } = this.settings
    this.analyzer.setReady(autoAnalyze && enabled ? { id: agentId, config } : null)
  }

  // ---- Telegram ------------------------------------------------------------------------------

  private tick() {
    if (this.disposed || !this.settings.enabled || this.polling || this.now() < this.retryAt) return
    const signal = this.pollController.signal
    this.polling = this.poll(signal).finally(() => {
      this.polling = undefined
    })
  }

  private async poll(signal: AbortSignal) {
    const client = this.client
    const channel = client.channel
    try {
      if (!this.primed || this.now() >= this.nextFull) {
        const page = await client.latest(signal)
        if (signal.aborted) return
        let posts = page.posts
        const known = this.store.lastId(channel)
        if (!this.primed && known && posts[0] && posts[0].id > known + 1) {
          // Fill the gap since the last run, up to five pages (about 100 posts).
          let before = posts[0].id
          for (let page = 0; page < 5 && before > known + 1; page++) {
            const older = await client.before(before, signal)
            if (signal.aborted) return
            if (!older.length || older[0].id >= before) break
            posts = [...older.filter((post) => post.id > known && post.id < before), ...posts]
            before = older[0].id
          }
        }
        this.accept(channel, posts)
        if (page.title) this.feed.title = page.title
        this.primed = true
        this.nextFull = this.now() + FULL_REFRESH_MS
      } else {
        const posts = await client.after(this.lastId, signal)
        if (signal.aborted) return
        this.accept(channel, posts)
      }
      const recovered = this.feed.status !== 'live' || this.feed.error
      this.failures = 0
      this.retryAt = 0
      if (recovered) {
        this.feed = { ...this.feed, status: 'live', error: undefined, retryAt: undefined }
        this.publish()
      }
    } catch (error) {
      if (signal.aborted || this.disposed) return
      this.failures++
      const status = error instanceof TelegramError ? error.status : undefined
      const delay =
        error instanceof TelegramError && error.retryAfter
          ? error.retryAfter * 1000
          : status === 404
            ? 30_000
            : Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6))
      this.retryAt = this.now() + delay
      this.feed = {
        ...this.feed,
        status: 'error',
        error: error instanceof Error ? error.message : '텔레그램 조회에 실패했습니다.',
        retryAt: new Date(this.retryAt).toISOString(),
      }
      this.publish()
    }
  }

  private accept(channel: string, posts: TelegramPost[]) {
    if (channel !== this.settings.channel) return
    let changed = false
    const now = this.now()
    for (const post of posts) {
      this.lastId = Math.max(this.lastId, post.id)
      const existing = this.store.get(channel, post.id)
      if (existing) {
        if (samePost(existing, post)) continue
        const { analysis: _analysis, ...rest } = existing
        this.store.save({ ...rest, ...post, edited: post.edited || rest.edited })
        changed = true
        continue
      }
      const message: NewsMessage = {
        ...post,
        channel,
        firstSeenAt: new Date(now).toISOString(),
      }
      this.store.save(message)
      changed = true
      this.feed.lastPostAt = post.date
      if (
        this.settings.autoAnalyze &&
        now - Date.parse(post.date) <= NEWS_AUTO_WINDOW_MS &&
        analyzable(message)
      ) {
        this.alerts.add(this.key(channel, post.id))
        this.enqueue(channel, post.id)
      }
    }
    if (changed) this.publish()
  }

  // ---- Analysis queue ------------------------------------------------------------------------

  private key(channel: string, id: number) {
    return `${channel}/${id}`
  }

  private enqueue(channel: string, id: number) {
    const key = this.key(channel, id)
    if (this.running.has(key) || this.queue.some((item) => this.key(item.channel, item.id) === key))
      return
    const previous = this.store.get(channel, id)?.analysis
    this.store.saveAnalysis(channel, id, {
      ...(previous?.status === 'done' ? { result: previous.result } : {}),
      status: 'queued',
      requestedAt: new Date(this.now()).toISOString(),
      agentId: this.settings.agentId,
    })
    this.queue.push({ channel, id })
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
      // The newest post first: it is the one the market is reacting to now.
      this.queue.sort((a, b) => b.id - a.id)
      const next = this.queue.shift()
      if (next) void this.analyze(next.channel, next.id)
    }
  }

  private cancel(channel: string, id: number) {
    const key = this.key(channel, id)
    const index = this.queue.findIndex((item) => this.key(item.channel, item.id) === key)
    if (index >= 0) {
      this.queue.splice(index, 1)
      this.alerts.delete(key)
      const analysis = this.store.get(channel, id)?.analysis
      this.store.saveAnalysis(
        channel,
        id,
        analysis?.result ? { ...analysis, status: 'done', error: undefined } : undefined,
      )
      this.publish()
      return
    }
    this.running.get(key)?.controller.abort()
  }

  private async analyze(channel: string, id: number) {
    const key = this.key(channel, id)
    const controller = new AbortController()
    const message = this.store.get(channel, id)
    if (!message) return
    const previous = message.analysis
    this.running.set(key, { controller, previous })
    const settings = structuredClone(this.settings)
    let analysis: NewsAnalysis = {
      ...(previous ?? { requestedAt: new Date(this.now()).toISOString() }),
      status: 'running',
      startedAt: new Date(this.now()).toISOString(),
      agentId: settings.agentId,
      error: undefined,
    }
    this.store.saveAnalysis(channel, id, analysis)
    this.publish()
    let cancelled = false
    try {
      const context = await this.context(message, settings, controller.signal)
      controller.signal.throwIfAborted()
      const reply = await this.analyzer.run(
        settings.agentId,
        settings.config,
        this.prompt(message, context, settings),
        controller.signal,
      )
      const raw = parseNewsReply(reply.text)
      const result = await this.resolve(raw, context, controller.signal)
      analysis = {
        ...analysis,
        status: 'done',
        finishedAt: new Date(this.now()).toISOString(),
        model: reply.model,
        effort: reply.effort,
        notes: context.notes.length ? context.notes : undefined,
        result,
      }
    } catch (error) {
      cancelled = controller.signal.aborted
      analysis = {
        ...analysis,
        status: 'error',
        finishedAt: new Date(this.now()).toISOString(),
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.running.delete(key)
    }
    if (this.disposed) return
    // A cancelled re-analysis restores the earlier result.
    this.store.saveAnalysis(
      channel,
      id,
      cancelled
        ? previous?.result
          ? { ...previous, status: 'done', error: undefined }
          : undefined
        : analysis,
    )
    if (this.alerts.delete(key) && !cancelled) this.alert(message, analysis)
    this.publish()
    this.pump()
  }

  private alert(message: NewsMessage, analysis: NewsAnalysis) {
    const { notify, notifyMinStrength, notifySound, channel } = this.settings
    if (!notify || message.channel !== channel) return
    const strength = analysis.status === 'done' ? analysis.result?.strength : undefined
    if (strength === undefined ? notifyMinStrength > 0 : strength < notifyMinStrength) return
    this.options.notify?.(newsNotice(message, analysis, !notifySound))
  }

  /** Shows the latest analysed post the way a new one would notify. */
  private testNotice() {
    const messages = this.store.list(this.settings.channel, NEWS_STATE_LIMIT).reverse()
    const sample = messages.find((item) => item.analysis?.status === 'done')
    const notice: NewsNotice = sample?.analysis
      ? newsNotice(sample, sample.analysis, !this.settings.notifySound)
      : {
          channel: this.settings.channel,
          id: messages[0]?.id ?? 0,
          title: '급등일보 알림',
          subtitle: '급등일보',
          body: '새 뉴스의 AI 분석이 끝나면 강도와 관련 종목을 이렇게 알립니다.',
          silent: !this.settings.notifySound,
        }
    if (!this.options.notify?.({ ...notice, subtitle: `알림 테스트 · ${notice.subtitle}` }))
      throw new Error('이 시스템에서는 데스크탑 알림을 쓸 수 없습니다.')
  }

  // ---- Data ----------------------------------------------------------------------------------

  private stockMatcher() {
    const source = this.options.symbols()
    if (this.matcher?.source !== source)
      this.matcher = { source, matcher: new StockMatcher(source) }
    return this.matcher.matcher
  }

  private kiwoom<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const cached = this.kiwoomCache.get(key)
    if (cached && cached.until > this.now()) return cached.value as Promise<T>
    const value = load()
    this.kiwoomCache.set(key, { until: this.now() + ttl, value })
    value.catch(() => this.kiwoomCache.delete(key))
    return value
  }

  private themeList(reader: KiwoomReader) {
    return this.kiwoom('ka10106', 6 * 3_600_000, async () =>
      rows((await reader.call('ka10106', {})).list)
        .map((row) => ({
          code: String(row.code ?? '').trim(),
          name: String(row.name ?? '').trim(),
        }))
        .filter((row) => row.code && row.name)
        .slice(0, 1500),
    )
  }

  private stockThemes(reader: KiwoomReader, stock: string) {
    return this.kiwoom(`ka90001:${stock}`, 10 * 60_000, async () =>
      rows(
        (
          await reader.call('ka90001', {
            qry_tp: '2',
            stk_cd: stock,
            date_tp: '1',
            flu_pl_amt_tp: '3',
            stex_tp: '1',
          })
        ).thema_grp,
      )
        .map((row) => ({
          code: String(row.thema_grp_cd ?? '').trim(),
          name: String(row.thema_nm ?? '').trim(),
          ratio: number(row.flu_rt),
        }))
        .filter((row) => row.code && row.name)
        .slice(0, 12),
    )
  }

  private themeStocks(reader: KiwoomReader, theme: string) {
    return this.kiwoom(`ka10107:${theme}`, 6 * 3_600_000, async () =>
      rows((await reader.call('ka10107', { code: theme })).list)
        .map((row) => code(row.stk_cd))
        .filter((item): item is string => Boolean(item)),
    )
  }

  private async context(
    message: NewsMessage,
    settings: NewsSettings,
    signal: AbortSignal,
  ): Promise<AnalysisContext> {
    const symbols = new Map(this.options.symbols().map((row) => [row.code, row]))
    // URLs are not company names (n.news.naver.com must not match NAVER).
    const text = [message.text, message.preview?.title ?? '']
      .join('\n')
      .replace(/https?:\/\/\S+/g, ' ')
    const mentioned = [
      ...new Set(
        this.stockMatcher()
          .find(text)
          .map((match) => match.code),
      ),
    ]
      .map((item) => symbols.get(item))
      .filter((row): row is StockSymbol => Boolean(row))
      .slice(0, 6)
    const quotes = new Map(
      (mentioned.length ? this.options.quotes(mentioned.map((row) => row.code)) : []).map(
        (quote) => [quote.code, quote],
      ),
    )
    const context: AnalysisContext = {
      mentioned,
      quotes,
      stockThemes: [],
      themeList: [],
      notes: [],
    }
    const reader = this.options.kiwoom
    if (!settings.kiwoomThemes) return context
    if (!reader?.available()) {
      context.notes.push('키움 미연결: 테마 구성종목은 AI가 고른 종목만 표시합니다.')
      return context
    }
    const work = Promise.allSettled([
      this.themeList(reader),
      ...mentioned.slice(0, 3).map((stock) => this.stockThemes(reader, stock.code)),
    ])
    const results = await budget(work, KIWOOM_BUDGET_MS)
    signal.throwIfAborted()
    if (!results) {
      context.notes.push('키움 테마 조회가 늦어 테마 자료 없이 분석했습니다.')
      return context
    }
    const [list, ...themes] = results
    if (list.status === 'fulfilled') context.themeList = list.value as AnalysisContext['themeList']
    else context.notes.push('키움 테마 목록(ka10106)을 불러오지 못했습니다.')
    themes.forEach((result, index) => {
      if (result.status === 'fulfilled' && (result.value as KiwoomTheme[]).length)
        context.stockThemes.push({
          stock: mentioned[index],
          themes: result.value as KiwoomTheme[],
        })
    })
    return context
  }

  private prompt(message: NewsMessage, context: AnalysisContext, settings: NewsSettings) {
    const sections = [settings.prompt.trim(), NEWS_OUTPUT_FORMAT]
    // Stable sections first so providers can reuse the cached prefix across posts.
    if (context.themeList.length)
      sections.push(
        `[키움 테마 목록 · 코드:이름]\n${context.themeList.map((row) => `${row.code}:${row.name}`).join(' | ')}`,
      )
    const posted = Date.parse(message.date)
    const ago = Math.max(0, Math.round((this.now() - posted) / 60_000))
    const lines = [
      `채널: 급등일보 t.me/${message.channel}/${message.id}`,
      `게시: ${kstLabel(message.date, true)} (${ago ? `${ago}분 전` : '방금'})${message.edited ? ' · 수정됨' : ''}`,
      ...(message.forwardedFrom ? [`전달: ${message.forwardedFrom}`] : []),
      '본문:',
      message.text || '(본문 없음)',
    ]
    const preview = message.preview
    if (preview?.title || preview?.description)
      lines.push(
        `링크 미리보기: ${[preview.site, preview.title, preview.description].filter(Boolean).join(' — ')}`,
      )
    sections.push(`[현재]\n${sessionLabel(this.now())}`, `[뉴스]\n${lines.join('\n')}`)
    const stocks = context.mentioned.map((stock) => {
      const quote = context.quotes.get(stock.code)
      return `- ${stock.name}(${stock.code}, ${stock.market}) 현재가 ${quote?.price == null ? '—' : `${quote.price.toLocaleString('ko-KR')}원`} · 등락률 ${percent(quote?.ratio ?? null)} · 거래대금 ${won(quote?.tradeValue ?? null)} · 시가총액 ${won(quote?.marketCap ?? null)}`
    })
    sections.push(
      `[본문에서 찾은 종목 · 네이버 시세 캐시]\n${stocks.length ? stocks.join('\n') : '본문에서 종목명을 찾지 못했습니다.'}`,
    )
    if (context.stockThemes.length)
      sections.push(
        `[위 종목이 속한 키움 테마 · 오늘 테마 등락률]\n${context.stockThemes
          .map(
            ({ stock, themes }) =>
              `- ${stock.name}: ${themes.map((theme) => `${theme.name}(${theme.code}) ${percent(theme.ratio)}`).join(', ')}`,
          )
          .join('\n')}`,
      )
    sections.push('위 뉴스를 분석해 JSON 객체 하나만 출력하세요.')
    return sections.join('\n\n')
  }

  private async resolve(
    raw: RawNewsResult,
    context: AnalysisContext,
    signal: AbortSignal,
  ): Promise<NewsResult> {
    const symbols = this.options.symbols()
    const byCode = new Map(symbols.map((row) => [row.code, row]))
    const byName = new Map<string, StockSymbol[]>()
    for (const row of symbols) {
      const key = nameKey(row.name)
      byName.set(key, [...(byName.get(key) ?? []), row])
    }
    const matcher = this.stockMatcher()
    const find = (name: string, value = '') => {
      const key = nameKey(name)
      const byCodeRow = byCode.get(value)
      if (byCodeRow && (!key || nameKey(byCodeRow.name) === key)) return byCodeRow
      const named = byName.get(key)
      if (named?.length === 1) return named[0]
      const matches = matcher.find(name)
      if (matches.length === 1 && matches[0].end - matches[0].start >= name.trim().length - 2)
        return byCode.get(matches[0].code)
      return key ? undefined : byCodeRow
    }
    const stocks: NewsStock[] = []
    for (const item of raw.stocks) {
      const row = find(item.name, item.code)
      if (!row || stocks.some((stock) => stock.code === row.code)) continue
      stocks.push({ code: row.code, name: row.name, role: item.role, reason: item.reason })
    }
    for (const row of context.mentioned)
      if (!stocks.some((stock) => stock.code === row.code))
        stocks.push({ code: row.code, name: row.name, role: '언급', reason: '본문에 언급된 종목' })

    const reader = this.options.kiwoom
    const known = new Map(context.themeList.map((row) => [row.code, row]))
    for (const { themes } of context.stockThemes)
      for (const theme of themes)
        if (!known.has(theme.code)) known.set(theme.code, { code: theme.code, name: theme.name })
    const byThemeName = new Map([...known.values()].map((row) => [nameKey(row.name), row]))
    const themes: NewsTheme[] = []
    for (const item of raw.themes.slice(0, 3)) {
      const kiwoom = known.get(item.code) ?? byThemeName.get(nameKey(item.name))
      const picks: NewsThemeStock[] = []
      for (const name of item.stocks) {
        const row = find(name)
        if (row && !picks.some((stock) => stock.code === row.code))
          picks.push({ code: row.code, name: row.name, pick: true })
      }
      let members: string[] = []
      if (kiwoom && reader?.available()) {
        try {
          const found = await budget(this.themeStocks(reader, kiwoom.code), KIWOOM_BUDGET_MS)
          if (found) members = found
          else context.notes.push(`키움 테마 구성종목(${kiwoom.name}) 조회가 늦어 생략했습니다.`)
        } catch {
          context.notes.push(`키움 테마 구성종목(${kiwoom.name})을 불러오지 못했습니다.`)
        }
        signal.throwIfAborted()
      }
      const extra = members
        .map((member) => byCode.get(member))
        .filter((row): row is StockSymbol => Boolean(row))
        .filter((row) => !picks.some((stock) => stock.code === row.code))
        .slice(0, 60)
        .map((row) => ({ code: row.code, name: row.name, pick: false }))
      themes.push({
        name: kiwoom?.name ?? item.name,
        reason: item.reason,
        ...(kiwoom ? { kiwoom } : {}),
        stocks: [...picks, ...extra],
      })
    }
    const codes = [
      ...new Set([
        ...stocks.map((row) => row.code),
        ...themes.flatMap((t) => t.stocks.map((s) => s.code)),
      ]),
    ]
    const quotes = new Map<string, StockQuote>()
    for (let index = 0; index < codes.length; index += 200)
      for (const quote of this.options.quotes(codes.slice(index, index + 200)))
        quotes.set(quote.code, quote)
    for (const stock of stocks) stock.at = snap(quotes.get(stock.code))
    for (const theme of themes)
      for (const stock of theme.stocks) stock.at = snap(quotes.get(stock.code))
    return {
      headline: raw.headline,
      summary: raw.summary,
      points: raw.points,
      sentiment: raw.sentiment,
      category: raw.category,
      freshness: raw.freshness,
      strength: raw.strength,
      trend: raw.trend,
      rationale: raw.rationale,
      checkpoints: raw.checkpoints,
      stocks,
      themes,
    }
  }

  async dispose() {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.timer)
    clearTimeout(this.publishTimer)
    this.pollController.abort()
    for (const item of this.running.values()) item.controller.abort()
    this.analyzer.dispose()
    await this.polling?.catch(() => {})
    this.store.close()
  }
}
