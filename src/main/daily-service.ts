import { Worker } from 'node:worker_threads'
import {
  type DailyBar,
  type DailyQuery,
  type DailyResult,
  type DailyStatus,
  parseDailyQuery,
} from '../shared/daily-bars.ts'
import type { StockQuote } from '../shared/stock-cache.ts'

export class DailyService {
  private worker: Worker
  private sequence = 0
  private pending = new Map<
    number,
    {
      resolve: (value: DailyResult) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private queued = new Map<string, DailyBar>()
  private saving = false
  private closed = false
  private enabled = true
  private codes: string[] = []
  private fingerprint = ''
  private state: DailyStatus = {
    enabled: true,
    syncing: false,
    total: 0,
    ready: 0,
    failed: 0,
    rows: 0,
  }
  constructor(directory: string, workerUrl: URL = new URL('./daily-worker.js', import.meta.url)) {
    this.worker = new Worker(workerUrl, { workerData: { directory } })
    this.worker.on('message', (message) => {
      if (message.state) this.state = message.state
      if (message.quotesSaved) {
        this.saving = false
        if (message.error) this.state.error = message.error
        this.flush()
      }
      const pending = this.pending.get(message.id)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(message.error))
        else pending.resolve(message.result)
      }
    })
    const failed = (error: Error) => {
      this.state = { ...this.state, syncing: false, error: error.message }
      this.closed = true
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(error)
      }
      this.pending.clear()
    }
    this.worker.on('error', failed)
    this.worker.on('exit', (code) => {
      if (!this.closed)
        failed(new Error(`일봉 작업 스레드가 종료되었습니다 (${code}). 앱을 다시 실행해 주세요.`))
    })
  }
  snapshot() {
    return { ...this.state, enabled: this.enabled }
  }
  configure(codes: string[], enabled: boolean) {
    this.enabled = enabled
    this.codes = codes
    const fingerprint = `${enabled}:${codes.join(',')}`
    if (this.closed || fingerprint === this.fingerprint) return
    this.fingerprint = fingerprint
    if (!enabled) this.queued.clear()
    this.worker.postMessage({ type: 'configure', codes, enabled })
  }
  accept(quotes: StockQuote[]) {
    if (this.closed || !this.enabled) return
    for (const quote of quotes)
      for (const row of quote.dailyBars ?? []) this.queued.set(`${row.code}:${row.series}`, row)
    this.flush()
  }
  private flush() {
    if (this.closed || this.saving || !this.queued.size) return
    this.saving = true
    const rows = [...this.queued.values()]
    this.queued.clear()
    // At most one snapshot in flight and one coalesced latest snapshot, never a 1 Hz backlog.
    this.worker.postMessage({ type: 'quotes', rows })
  }
  private rpc(type: string, query?: DailyQuery): Promise<DailyResult> {
    if (this.closed)
      return Promise.reject(new Error(this.state.error ?? '일봉 저장소가 닫혔습니다.'))
    if (this.pending.size >= 16)
      return Promise.reject(new Error('일봉 조회가 많습니다. 잠시 후 다시 조회하세요.'))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('일봉 조회 시간이 초과되었습니다.'))
      }, 15000)
      this.pending.set(id, { resolve, reject, timer })
      this.worker.postMessage({ id, type, query })
    })
  }
  query(input: unknown): Promise<DailyResult> {
    return this.rpc('query', parseDailyQuery(input))
  }
  async close() {
    if (this.closed) return
    this.configure(this.codes, false)
    await this.rpc('close').catch(() => {})
    this.closed = true
    await this.worker.terminate()
  }
}
