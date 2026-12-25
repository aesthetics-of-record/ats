import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { kstDate } from '../shared/daily-bars.ts'
import { lastTradedDay, type TradedQuote } from '../shared/market-day.ts'
import {
  isStockCacheInterval,
  isStockCacheIntervalSeconds,
  parseQuoteSymbols,
  STOCK_CACHE_DEFAULT_SECONDS,
  type StockCacheState,
  type StockQuote,
  type StockQuoteResult,
  type StockQuotesResult,
  type StockSymbol,
} from '../shared/stock-cache.ts'
import { catalogSlot } from './catalog-schedule.ts'
import { CollectionError, type NaverOptions, NaverQuotes } from './naver-quotes.ts'
import { FundamentalCollector } from './stock-fundamentals.ts'

export { parseNaverQuote } from './naver-quotes.ts'

export class StockCache {
  private db?: DatabaseSync
  private fundamentals?: FundamentalCollector
  private background = false
  private enabled = true
  private readonly intervalSeconds = STOCK_CACHE_DEFAULT_SECONDS
  private lastStartedAt?: number
  private retryNotBefore = 0
  private disposed = false
  private revision = 0
  private indexRevision = 0
  private updatedAt?: string
  /** Newest KST day the market was seen trading. */
  private tradedDay?: string
  private nextRefreshAt?: string
  private error?: string
  private count = 0
  private symbols: StockSymbol[] = []
  private master: StockSymbol[] = []
  private quoteSymbols: StockSymbol[] = []
  private fingerprint = ''
  private pending?: Promise<void>
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private closing?: Promise<void>
  private directory: string
  private changed: (state: StockCacheState) => void
  private naver: NaverQuotes
  private catalogSymbols: StockSymbol[] = []
  private catalogUpdatedAt?: string
  private catalogPending?: Promise<void>
  private catalogController?: AbortController
  private catalogStartup = true
  private catalogSlot?: string
  private catalogRetryAt = 0
  private catalogFailures = 0
  private catalogError?: string
  private now: () => number
  private options: NaverOptions & {
    interval?: number
    realtime?: boolean
    onQuotes?: (quotes: StockQuote[]) => void
  }
  constructor(
    directory: string,
    changed: (state: StockCacheState) => void = () => {},
    fetcher: typeof fetch = fetch,
    now: () => number = Date.now,
    options: NaverOptions & {
      interval?: number
      realtime?: boolean
      onQuotes?: (quotes: StockQuote[]) => void
    } = {},
  ) {
    this.directory = directory
    this.changed = changed
    this.naver = new NaverQuotes(fetcher, now, options)
    this.now = now
    this.options = options
  }

  async initialize(schedule = true) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(this.directory, 'quotes.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS quotes (code TEXT PRIMARY KEY, name TEXT NOT NULL, market TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    const meta = (key: string) =>
      this.db?.prepare('SELECT value FROM metadata WHERE key = ?').get(key)?.value
    if (meta('turnoverBasisVersion') !== '1') {
      // Preserve legacy KRX numbers with explicit labels until a successful integrated refresh.
      // Invalidating the complete-snapshot time prevents them being presented as freshly migrated totals.
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec(`UPDATE quotes SET payload = json_set(payload,
          '$.volumeBasis', COALESCE(json_extract(payload, '$.volumeBasis'), CASE WHEN json_type(payload, '$.volume') IN ('integer', 'real') THEN 'KRX' ELSE 'unknown' END),
          '$.tradeValueBasis', COALESCE(json_extract(payload, '$.tradeValueBasis'), CASE WHEN json_type(payload, '$.tradeValue') IN ('integer', 'real') THEN 'KRX' ELSE 'unknown' END));
          DELETE FROM metadata WHERE key = 'updatedAt';
          INSERT OR REPLACE INTO metadata VALUES ('turnoverBasisVersion', '1');`)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
    this.fundamentals = new FundamentalCollector(this.db, this.naver, this.now)
    this.background = schedule
    this.enabled = meta('enabled') !== 'false'
    this.db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run('intervalSeconds', '1')
    this.updatedAt = typeof meta('updatedAt') === 'string' ? String(meta('updatedAt')) : undefined
    this.catalogUpdatedAt =
      typeof meta('catalogUpdatedAt') === 'string' ? String(meta('catalogUpdatedAt')) : undefined
    try {
      const symbols: unknown = JSON.parse(String(meta('catalogSymbols') ?? 'null'))
      if (
        Array.isArray(symbols) &&
        symbols.length <= 10_000 &&
        symbols.every(
          (row) =>
            typeof row?.code === 'string' &&
            /^[A-Z0-9]{6}$/.test(row.code) &&
            typeof row.name === 'string' &&
            typeof row.market === 'string',
        )
      )
        this.catalogSymbols = symbols
    } catch {
      /* Rediscover an absent or incompatible catalog. */
    }
    if (!Number.isFinite(Date.parse(this.catalogUpdatedAt ?? ''))) this.catalogUpdatedAt = undefined
    this.quoteSymbols = this.db
      .prepare('SELECT code,name,market FROM quotes')
      .all() as unknown as StockSymbol[]
    this.count = this.quoteSymbols.length
    this.noteTrades(
      this.db
        .prepare(
          "SELECT json_extract(payload,'$.quoteAt') AS quoteAt, json_extract(payload,'$.afterHours.quoteAt') AS after FROM quotes",
        )
        .all()
        .map((row) => ({
          quoteAt: row.quoteAt as string | null,
          afterHours: { quoteAt: row.after as string | null },
        })),
    )
    this.rebuildIndex()
    this.configureFundamentals()
    if (schedule && this.enabled) void this.refresh()
  }
  private noteTrades(quotes: Iterable<TradedQuote>) {
    const day = lastTradedDay(quotes, this.now())
    if (day && (!this.tradedDay || day > this.tradedDay)) this.tradedDay = day
  }
  /** Whether the market has traded today (KST): false overnight, on weekends and on holidays. */
  tradedToday() {
    return this.tradedDay === kstDate(this.now())
  }
  private configureFundamentals() {
    this.fundamentals?.configure(
      this.catalogSymbols.map((row) => row.code),
      this.background && this.enabled,
    )
  }
  collectionStatus() {
    return {
      quotes: {
        enabled: this.enabled,
        count: this.count,
        updatedAt: this.updatedAt,
        error: this.error ?? this.catalogError,
      },
      fundamentals: this.fundamentals?.status(),
    }
  }
  snapshot(): StockCacheState {
    return {
      revision: this.revision,
      indexRevision: this.indexRevision,
      enabled: this.enabled,
      intervalMinutes: this.intervalSeconds / 60,
      intervalSeconds: this.intervalSeconds,
      refreshing: Boolean(this.pending),
      updatedAt: this.updatedAt,
      nextRefreshAt: this.nextRefreshAt,
      error: this.error ?? this.catalogError,
      count: this.count,
      symbols: this.enabled ? this.symbols : [],
    }
  }
  private publish() {
    if (this.disposed) return
    this.revision++
    this.changed(this.snapshot())
  }
  setSymbols(symbols: StockSymbol[]) {
    this.master = symbols
    if (this.rebuildIndex()) this.publish()
  }
  private rebuildIndex() {
    const rows = new Map(this.quoteSymbols.map((row) => [row.code, row]))
    for (const row of this.master) rows.set(row.code, row)
    const symbols = [...rows.values()].sort((a, b) => a.code.localeCompare(b.code))
    const fingerprint = JSON.stringify(symbols)
    if (fingerprint === this.fingerprint) return false
    this.fingerprint = fingerprint
    this.symbols = symbols
    this.indexRevision++
    return true
  }
  quote(code: unknown): StockQuoteResult {
    if (typeof code !== 'string' || !/^[A-Za-z0-9]{6}$/.test(code))
      throw new Error('잘못된 종목코드입니다.')
    const row = this.enabled
      ? this.db?.prepare('SELECT payload FROM quotes WHERE code = ?').get(code.toUpperCase())
      : undefined
    return {
      quote: row
        ? {
            ...JSON.parse(String(row.payload)),
            fundamentals: this.fundamentals?.read(code.toUpperCase()),
          }
        : undefined,
      enabled: this.enabled,
      refreshing: Boolean(this.pending),
      updatedAt: this.updatedAt,
      error: this.error ?? this.catalogError,
    }
  }
  quotes(input: unknown): StockQuotesResult {
    const symbols = parseQuoteSymbols(input)
    const missing: string[] = []
    const ambiguous: StockQuotesResult['ambiguous'] = []
    const selected = new Set<string>()
    const data: StockQuote[] = []
    const byCode = new Map(this.quoteSymbols.map((row) => [row.code, row]))
    const byName = new Map<string, StockSymbol[]>()
    for (const row of this.quoteSymbols) {
      const rows = byName.get(row.name) ?? []
      rows.push(row)
      byName.set(row.name, rows)
    }
    const statement = this.enabled
      ? this.db?.prepare('SELECT payload FROM quotes WHERE code = ?')
      : undefined
    for (const symbol of symbols) {
      const codeMatch = /^[a-z0-9]{6}$/i.test(symbol) ? byCode.get(symbol.toUpperCase()) : undefined
      const matches = codeMatch ? [codeMatch] : (byName.get(symbol) ?? [])
      if (!statement || !matches.length) {
        missing.push(symbol)
        continue
      }
      if (matches.length > 1) {
        ambiguous.push({ input: symbol, matches })
        continue
      }
      const code = matches[0].code
      if (selected.has(code)) continue
      const row = statement.get(code)
      if (!row) {
        missing.push(symbol)
        continue
      }
      selected.add(code)
      data.push({ ...JSON.parse(String(row.payload)), fundamentals: this.fundamentals?.read(code) })
    }
    const collected = Date.parse(this.updatedAt ?? '')
    const age = Number.isFinite(collected) ? Math.max(0, this.now() - collected) : null
    return {
      source: 'naver',
      cacheOnly: true,
      servedAt: new Date(this.now()).toISOString(),
      marketBasis: 'provider',
      units: {
        price: 'KRW',
        change: 'KRW',
        ratio: 'percent',
        volume: 'shares',
        tradeValue: 'KRW',
        marketCap: 'KRW',
      },
      updatedAt: this.updatedAt,
      enabled: this.enabled,
      refreshing: Boolean(this.pending),
      intervalMinutes: this.intervalSeconds / 60,
      intervalSeconds: this.intervalSeconds,
      cacheAgeSeconds: age === null ? null : Math.floor(age / 1000),
      stale:
        !this.enabled || age === null || age >= this.intervalSeconds * 1000 || Boolean(this.error),
      error: this.error ?? this.catalogError,
      data,
      missing,
      ambiguous,
    }
  }
  async setEnabled(enabled: unknown) {
    if (typeof enabled !== 'boolean' || this.disposed) throw new Error('잘못된 설정입니다.')
    if (this.enabled === enabled) return this.snapshot()
    this.db?.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run('enabled', String(enabled))
    this.enabled = enabled
    this.configureFundamentals()
    clearTimeout(this.timer)
    this.nextRefreshAt = undefined
    this.controller?.abort()
    this.catalogController?.abort()
    this.publish()
    if (enabled) {
      await this.pending
      if (!this.disposed && this.enabled) void this.refresh()
    }
    return this.snapshot()
  }
  setIntervalMinutes(minutes: unknown) {
    if (!isStockCacheInterval(minutes) || this.disposed)
      throw new Error('갱신 간격은 1·2·3·5·10·15·30·60분 중 선택해 주세요.')
    return this.setIntervalSeconds(minutes * 60)
  }
  setIntervalSeconds(seconds: unknown) {
    if (!isStockCacheIntervalSeconds(seconds) || this.disposed)
      throw new Error('수집 간격은 설정에 표시된 초·분 단위 중 선택해 주세요.')
    // Compatibility for older IPC callers: cadence is no longer configurable.
    return this.snapshot()
  }
  private schedule() {
    clearTimeout(this.timer)
    this.nextRefreshAt = undefined
    if (!this.enabled || this.disposed || this.pending) return
    const now = this.now()
    const interval = this.options.interval ?? this.intervalSeconds * 1000
    const deadline = Math.max(this.retryNotBefore, (this.lastStartedAt ?? now) + interval)
    const wait = Math.max(1, deadline - now)
    this.nextRefreshAt = new Date(now + wait).toISOString()
    this.timer = setTimeout(() => {
      void this.refresh()
    }, wait)
    this.timer.unref()
  }
  refresh(): Promise<void> {
    if (this.pending) return this.pending
    if (!this.enabled || this.disposed) return Promise.resolve()
    clearTimeout(this.timer)
    this.nextRefreshAt = undefined
    this.error = undefined
    this.lastStartedAt = this.now()
    const controller = new AbortController()
    this.controller = controller
    const task = this.collect(controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted || this.disposed) return
        this.error =
          error instanceof CollectionError
            ? error.message
            : '종목 정보를 갱신하지 못했습니다. 저장된 정보를 유지합니다.'
        this.retryNotBefore = this.now() + (error instanceof CollectionError ? error.cooldown : 0)
      })
      .finally(() => {
        this.pending = undefined
        this.controller = undefined
        if (this.enabled && !this.disposed && !controller.signal.aborted) {
          this.schedule()
        }
        this.publish()
      })
    this.pending = task
    this.publish()
    return task
  }
  private async collect(cancel: AbortSignal) {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(120_000)])
    if (this.options.realtime === false) {
      const quotes = await this.discover(signal)
      this.store(quotes, true)
      return
    }
    const due =
      this.catalogStartup ||
      (catalogSlot(this.now()) !== undefined && catalogSlot(this.now()) !== this.catalogSlot)
    if (due && this.now() >= this.catalogRetryAt) {
      const discovery = this.refreshCatalog()
      // Bootstrap needs a universe; subsequent discovery never blocks the 1 Hz quote loop.
      if (!this.catalogSymbols.length) await discovery
    }
    if (!this.catalogSymbols.length) return
    signal.throwIfAborted()
    const { quotes, failures, missing } = await this.naver.poll(this.catalogSymbols, signal)
    signal.throwIfAborted()
    this.store(quotes, failures.length === 0 && missing.length === 0)
    if (!failures.length) {
      if (missing.length)
        this.error = `${missing.length}개 종목의 시세가 제공되지 않아 이전 데이터를 유지합니다.`
    }
    if (failures.length) {
      const cooldown = Math.max(...failures.map((error) => error.cooldown))
      throw new CollectionError(
        `${failures.length}개 시세 묶음을 갱신하지 못했습니다. 실패한 종목은 이전 시세를 유지합니다. ${failures[0].message}`,
        cooldown,
      )
    }
  }
  private refreshCatalog(): Promise<void> {
    if (this.catalogPending) return this.catalogPending
    const controller = new AbortController()
    this.catalogController = controller
    const slot = catalogSlot(this.now())
    const task = this.discover(AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]))
      .then((quotes) => {
        if (controller.signal.aborted || this.disposed || !this.enabled) return
        this.store(quotes, false, true)
        this.catalogStartup = false
        this.catalogSlot = slot
        this.catalogFailures = 0
        this.catalogRetryAt = 0
        this.catalogError = undefined
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || this.disposed) return
        this.catalogError =
          '종목 목록 갱신에 실패했습니다. 기존 목록으로 수집하며 자동 재시도합니다.'
        const delay = Math.min(900_000, 60000 * 2 ** Math.min(this.catalogFailures++, 4))
        this.catalogRetryAt =
          this.now() + Math.max(delay, error instanceof CollectionError ? error.cooldown : 0)
      })
      .finally(() => {
        this.catalogPending = undefined
        this.catalogController = undefined
        if (!this.disposed) this.publish()
      })
    this.catalogPending = task
    return task
  }
  private async discover(signal: AbortSignal) {
    const quotes = await this.naver.catalog(signal)
    if (this.count > 100 && quotes.size < this.count * 0.8)
      throw new CollectionError('종목 목록 일부가 누락되어 이전 목록을 유지합니다.')
    return quotes
  }
  private store(quotes: Map<string, StockQuote>, complete: boolean, catalog = false) {
    if (!quotes.size) return
    const updatedAt = new Date(this.now()).toISOString()
    const db = this.db
    if (!db || !this.enabled || this.disposed) return
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare("DELETE FROM quotes WHERE json_extract(payload, '$.collectedAt') < ?").run(
        new Date(this.now() - 7 * 24 * 3600_000).toISOString(),
      )
      const insert = db.prepare(
        catalog
          ? 'INSERT INTO quotes VALUES (?,?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name,market=excluded.market'
          : 'INSERT OR REPLACE INTO quotes VALUES (?,?,?,?)',
      )
      for (const quote of quotes.values())
        insert.run(quote.code, quote.name, quote.market, JSON.stringify(quote))
      if (complete)
        db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run('updatedAt', updatedAt)
      if (catalog) {
        const symbols = [...quotes.values()].map(({ code, name, market }) => ({
          code,
          name,
          market,
        }))
        db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run(
          'catalogSymbols',
          JSON.stringify(symbols),
        )
        db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run(
          'catalogUpdatedAt',
          updatedAt,
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    this.quoteSymbols = db
      .prepare('SELECT code,name,market FROM quotes')
      .all() as unknown as StockSymbol[]
    this.count = this.quoteSymbols.length
    if (complete) {
      this.updatedAt = updatedAt
    }
    if (catalog) {
      this.catalogSymbols = [...quotes.values()].map(({ code, name, market }) => ({
        code,
        name,
        market,
      }))
      this.catalogUpdatedAt = updatedAt
      this.configureFundamentals()
    }
    this.rebuildIndex()
    this.noteTrades(quotes.values())
    if (!catalog) this.options.onQuotes?.([...quotes.values()])
  }
  dispose(): Promise<void> {
    if (this.closing) return this.closing
    this.disposed = true
    clearTimeout(this.timer)
    this.nextRefreshAt = undefined
    this.controller?.abort()
    this.catalogController?.abort()
    this.closing = (async () => {
      await this.fundamentals?.close()
      await this.pending
      await this.catalogPending
      this.db?.close()
      this.db = undefined
    })()
    return this.closing
  }
}
