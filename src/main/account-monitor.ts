import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AccountSnapshot } from '../shared/account.ts'
import { kstDate } from '../shared/daily-bars.ts'

interface AccountReader {
  snapshot: () => { busy?: boolean; connection: { configured: boolean; error?: string } }
  accountParts: () => Promise<
    Pick<AccountSnapshot, 'summary' | 'holdings' | 'trades' | 'openOrders' | 'errors'>
  >
}
type Part = 'holdings' | 'trades' | 'openOrders'

/**
 * Refreshes holdings, today's executions and open orders every 10 seconds within the Kiwoom
 * request engine's limits, and stores the latest successful values for AI context. Failed
 * parts keep their previous values with the error; a new KST day drops the old trades/orders.
 */
export class AccountMonitor {
  private state: AccountSnapshot
  private timer?: ReturnType<typeof setInterval>
  private running?: Promise<void>
  private saving = Promise.resolve()
  private disposed = false
  private file: string
  private broker: AccountReader
  private now: () => number
  private listener?: (snapshot: AccountSnapshot) => void
  readonly intervalMs: number
  constructor(
    file: string,
    broker: AccountReader,
    now: () => number = Date.now,
    intervalMs = 10_000,
  ) {
    this.file = file
    this.broker = broker
    this.now = now
    this.intervalMs = intervalMs
    this.state = { day: kstDate(now()), updated: {}, errors: {} }
  }
  async initialize(schedule = true) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8')) as AccountSnapshot
      if (saved && typeof saved.day === 'string' && saved.updated && saved.errors)
        this.state = saved
    } catch {
      // No snapshot yet, or unreadable: start empty and refresh.
    }
    this.rollDay()
    if (schedule) {
      this.timer = setInterval(() => void this.refresh(), this.intervalMs)
      this.timer.unref()
      void this.refresh()
    }
  }
  /** Called after every refresh that reached Kiwoom (the forced-sell guard runs from here). */
  onRefresh(listener: (snapshot: AccountSnapshot) => void) {
    this.listener = listener
  }
  snapshot(): AccountSnapshot {
    this.rollDay()
    return structuredClone(this.state)
  }
  private rollDay() {
    const day = kstDate(this.now())
    if (this.state.day === day) return
    // Executions and open orders belong to one trading day.
    this.state = {
      ...this.state,
      day,
      trades: undefined,
      openOrders: undefined,
      updated: { holdings: this.state.updated.holdings },
      errors: {},
    }
  }
  refresh(): Promise<void> {
    if (this.running || this.disposed) return this.running ?? Promise.resolve()
    this.running = this.collect().finally(() => {
      this.running = undefined
    })
    return this.running
  }
  private async collect() {
    this.rollDay()
    const broker = this.broker.snapshot()
    if (!broker.connection.configured || broker.connection.error || broker.busy) {
      this.state.idle = !broker.connection.configured
        ? '키움증권이 연결되지 않았습니다.'
        : (broker.connection.error ?? '연결 설정을 변경 중입니다.')
      return
    }
    try {
      const parts = await this.broker.accountParts()
      if (this.disposed) return
      const stamp = new Date(this.now()).toISOString()
      this.state.idle = undefined
      for (const part of ['holdings', 'trades', 'openOrders'] as Part[]) {
        const error = parts.errors[part]
        if (error) {
          this.state.errors[part] = error
          continue
        }
        this.state.errors[part] = undefined
        this.state.updated[part] = stamp
        if (part === 'holdings') {
          this.state.summary = parts.summary
          this.state.holdings = parts.holdings
        } else this.state[part] = parts[part] as never
      }
      this.save()
      this.listener?.(this.snapshot())
    } catch (error) {
      this.state.idle = error instanceof Error ? error.message : '계좌 정보를 갱신하지 못했습니다.'
    }
  }
  private save() {
    const content = JSON.stringify(this.state)
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.file}.tmp`, this.file)
      })
    return this.saving
  }
  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    await this.running
    await this.saving.catch(() => {})
  }
}
