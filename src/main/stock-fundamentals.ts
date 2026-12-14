import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import type { FundamentalStatus, StockFundamentals } from '../shared/stock-fundamentals.ts'
import { CollectionError, type NaverQuotes } from './naver-quotes.ts'

export function fundamentalDay(now: number) {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10)
}

export function parseFundamentals(
  code: string,
  data: Record<string, unknown>,
  now: number,
): StockFundamentals {
  if (!Array.isArray(data.totalInfos) || !data.totalInfos.length)
    throw new Error('재무 정보 응답 형식이 올바르지 않습니다.')
  const fields: StockFundamentals['fields'] = Object.create(null)
  for (const item of data.totalInfos) {
    if (!item || typeof item.code !== 'string' || typeof item.value !== 'string') continue
    const text = item.value.replaceAll(',', '').trim()
    const match = /^([+-]?\d+(?:\.\d+)?)\s*(?:배|원|%|주)?$/.exec(text)
    fields[item.code] = {
      label: typeof item.key === 'string' ? item.key : item.code,
      value: item.value,
      numeric: match && Number.isFinite(Number(match[1])) ? Number(match[1]) : null,
      basis: typeof item.valueDesc === 'string' ? item.valueDesc : undefined,
    }
  }
  if (!Object.keys(fields).length) throw new Error('상세 정보가 비어 있습니다.')
  const num = (key: string) => fields[key]?.numeric ?? null
  return {
    code,
    source: 'naver',
    collectedAt: new Date(now).toISOString(),
    fields,
    per: num('per'),
    pbr: num('pbr'),
    eps: num('eps'),
    bps: num('bps'),
    estimatedPer: num('cnsPer'),
    estimatedEps: num('cnsEps'),
    dividendYield: num('dividendYieldRatio'),
    dividend: num('dividend'),
    foreignRate: num('foreignRate'),
    high52Week: num('highPriceOf52Weeks'),
    low52Week: num('lowPriceOf52Weeks'),
  }
}

// Independent, bounded background queue. Successful checkpoints survive app restarts.
export class FundamentalCollector {
  private codes: string[] = []
  private controller?: AbortController
  private pending?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private enabled = false
  private stopped = false
  private db: DatabaseSync
  private naver: NaverQuotes
  private now: () => number
  constructor(db: DatabaseSync, naver: NaverQuotes, now = Date.now) {
    this.db = db
    this.naver = naver
    this.now = now
    db.exec(`CREATE TABLE IF NOT EXISTS stock_fundamentals (
      code TEXT PRIMARY KEY, payload TEXT, success_day TEXT, failures INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0, error TEXT);
      CREATE TABLE IF NOT EXISTS fundamentals_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);`)
  }
  configure(codes: string[], enabled: boolean) {
    this.codes = [...new Set(codes)].filter((code) => /^[A-Z0-9]{6}$/.test(code))
    this.enabled = enabled
    clearTimeout(this.timer)
    if (!enabled) this.controller?.abort()
    else this.schedule(1)
  }
  private schedule(ms = 60_000) {
    clearTimeout(this.timer)
    if (this.stopped || !this.enabled) return
    this.timer = setTimeout(() => {
      void this.run()
        .catch(() => {})
        .finally(() => this.schedule())
    }, ms)
    this.timer.unref()
  }
  status(): FundamentalStatus {
    const codes = new Set(this.codes)
    const rows = this.db
      .prepare(
        "SELECT code,payload IS NOT NULL AS saved,json_extract(payload, '$.collectedAt') AS collected_at,success_day,retry_at,error FROM stock_fundamentals",
      )
      .all()
      .filter((row) => codes.has(String(row.code)))
    const day = fundamentalDay(this.now())
    const ready = rows.filter((row) => row.success_day === day).length
    const failures = rows.filter((row) => row.error && row.success_day !== day)
    const times = rows.flatMap((row) => (row.collected_at ? [String(row.collected_at)] : [])).sort()
    const blocked = Number(
      this.db.prepare("SELECT value FROM fundamentals_meta WHERE key='blockedUntil'").get()
        ?.value ?? 0,
    )
    const retry = failures.map((row) => Number(row.retry_at)).filter((time) => time > this.now())
    const next = blocked > this.now() ? blocked : retry.length ? Math.min(...retry) : 0
    return {
      enabled: this.enabled,
      syncing: Boolean(this.pending),
      total: codes.size,
      saved: rows.filter((row) => row.saved).length,
      ready,
      failed: failures.length,
      pending: Math.max(0, codes.size - ready - failures.length),
      updatedAt: times.at(-1),
      retryAt: next ? new Date(next).toISOString() : undefined,
      error: failures.length ? String(failures[0].error) : undefined,
    }
  }
  read(code: string): StockFundamentals | undefined {
    const row = this.db.prepare('SELECT payload FROM stock_fundamentals WHERE code=?').get(code)
    return row?.payload ? JSON.parse(String(row.payload)) : undefined
  }
  run(): Promise<void> {
    if (this.pending) return this.pending
    if (this.stopped || !this.enabled) return Promise.resolve()
    const controller = new AbortController()
    this.controller = controller
    this.pending = this.collect(controller.signal).finally(() => {
      this.pending = undefined
      this.controller = undefined
    })
    return this.pending
  }
  private async collect(signal: AbortSignal) {
    const blocked = () =>
      Number(
        this.db.prepare("SELECT value FROM fundamentals_meta WHERE key='blockedUntil'").get()
          ?.value ?? 0,
      )
    if (blocked() > this.now()) return
    const day = fundamentalDay(this.now())
    const states = new Map(
      this.db
        .prepare('SELECT code,success_day,retry_at,failures FROM stock_fundamentals')
        .all()
        .map((row) => [String(row.code), row]),
    )
    const due = this.codes.filter((code) => {
      const row = states.get(code)
      return !row || (row.success_day !== day && Number(row.retry_at) <= this.now())
    })
    let cursor = 0
    let nextStart = performance.now()
    const worker = async () => {
      while (cursor < due.length && !signal.aborted && blocked() <= this.now()) {
        const code = due[cursor++]
        const start = Math.max(nextStart, performance.now())
        nextStart = start + 100
        try {
          await delay(Math.max(0, start - performance.now()), undefined, { signal })
          if (blocked() > this.now()) return
          const data = await this.naver.detail(code, signal)
          signal.throwIfAborted()
          const result = parseFundamentals(code, data, this.now())
          this.db
            .prepare(`INSERT INTO stock_fundamentals VALUES (?,?,?,0,0,NULL)
            ON CONFLICT(code) DO UPDATE SET payload=excluded.payload,success_day=excluded.success_day,failures=0,retry_at=0,error=NULL`)
            .run(code, JSON.stringify(result), day)
        } catch (error) {
          if (signal.aborted) return
          const failures = Number(states.get(code)?.failures ?? 0) + 1
          const cooldown = error instanceof CollectionError ? error.cooldown : 0
          const retry =
            this.now() +
            Math.max(cooldown, Math.min(3600_000, 60_000 * 2 ** Math.min(failures - 1, 6)))
          this.db
            .prepare(`INSERT INTO stock_fundamentals(code,failures,retry_at,error) VALUES (?,?,?,?)
            ON CONFLICT(code) DO UPDATE SET failures=excluded.failures,retry_at=excluded.retry_at,error=excluded.error`)
            .run(code, failures, retry, error instanceof Error ? error.message : '수집 실패')
          if (cooldown)
            this.db
              .prepare(
                "INSERT INTO fundamentals_meta VALUES ('blockedUntil',?) ON CONFLICT(key) DO UPDATE SET value=MAX(value,excluded.value)",
              )
              .run(this.now() + cooldown)
        }
      }
    }
    await Promise.allSettled(Array.from({ length: Math.min(4, due.length) }, worker))
  }
  async close() {
    this.stopped = true
    clearTimeout(this.timer)
    this.controller?.abort()
    await this.pending
  }
}
