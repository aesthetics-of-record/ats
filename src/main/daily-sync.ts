import { type DailyStatus, type DailyVenue, kstDate, shiftDate } from '../shared/daily-bars.ts'
import type { DailyStore } from './daily-store.ts'
import { DAILY_CONCURRENCY, DAILY_REQUEST_SPACING, NaverDaily } from './naver-daily.ts'
import { CollectionError } from './naver-quotes.ts'

export class DailySync {
  private store: DailyStore
  private naver: NaverDaily
  private now: () => number
  private changed: (state: DailyStatus) => void
  private codes: string[] = []
  private enabled = false
  private controller?: AbortController
  private pending?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  private audited = new Set<string>()
  private priority = new Set<string>()
  private active = new Set<string>()
  private throttleState = ''
  private state: DailyStatus = {
    enabled: false,
    syncing: false,
    total: 0,
    ready: 0,
    failed: 0,
    rows: 0,
  }
  constructor(
    store: DailyStore,
    naver = new NaverDaily(),
    now = Date.now,
    changed: (state: DailyStatus) => void = () => {},
  ) {
    this.store = store
    this.naver = naver
    this.now = now
    this.changed = changed
    // The retired siseJson parser shared these keys with the venue collector.
    // Only discard its exact parser failure; never erase an HTTP/provider cooldown.
    if (store.meta('throttleSource') !== 'naver-venue-day-v1') {
      if (store.meta('blockedReason') === '네이버 일봉 응답 형식이 바뀌었습니다.') {
        store.setMeta('blockedUntil', '0')
        store.setMeta('blockedReason', '')
        store.setMeta('requestSpacing', String(DAILY_REQUEST_SPACING))
      }
      store.setMeta('throttleSource', 'naver-venue-day-v1')
    }
    this.naver.blockedUntil = Number(store.meta('blockedUntil') ?? 0)
    this.naver.blockedReason = store.meta('blockedReason')
    // Upgrade the old healthy default once without resetting provider backoff.
    if (store.meta('collectionPolicy') !== '25ms-32-v1') {
      if (
        !this.naver.blockedReason &&
        this.naver.blockedUntil <= this.now() &&
        store.meta('requestSpacing') === '200'
      )
        store.setMeta('requestSpacing', String(DAILY_REQUEST_SPACING))
      store.setMeta('collectionPolicy', '25ms-32-v1')
    }
    this.naver.spacing = Math.max(
      DAILY_REQUEST_SPACING,
      Math.min(
        2000,
        Number(store.meta('requestSpacing') ?? DAILY_REQUEST_SPACING) || DAILY_REQUEST_SPACING,
      ),
    )
  }
  snapshot() {
    return { ...this.state, enabled: this.enabled, syncing: Boolean(this.pending) }
  }
  private persistThrottle() {
    const state = JSON.stringify([
      this.naver.blockedUntil,
      this.naver.blockedReason,
      this.naver.spacing,
    ])
    if (state === this.throttleState) return
    this.throttleState = state
    this.store.setMeta('blockedUntil', String(this.naver.blockedUntil))
    this.store.setMeta('blockedReason', this.naver.blockedReason ?? '')
    this.store.setMeta('requestSpacing', String(this.naver.spacing))
  }
  configure(codes: string[], enabled: boolean) {
    const next = [...new Set(codes)].filter((code) => /^[A-Z0-9]{6}$/.test(code))
    if (next.join(',') !== this.codes.join(',')) this.state.through = undefined
    this.codes = next
    for (const code of this.priority) if (!next.includes(code)) this.priority.delete(code)
    this.enabled = enabled
    if (!enabled) this.controller?.abort()
    else void this.run()
    this.publish()
  }
  universeCodes() {
    return [...this.codes]
  }
  prioritize(code: string) {
    if (!this.codes.includes(code) || !this.enabled || this.closed) return
    if (this.store.sync(code, 'KRX_NXT')?.checkedThrough === shiftDate(kstDate(this.now()), -1))
      return
    if (!this.active.has(code)) this.priority.add(code)
    void this.run()
  }
  private schedule() {
    clearTimeout(this.timer)
    if (!this.closed && this.enabled) {
      this.timer = setTimeout(() => {
        void this.run()
      }, 60000)
      this.timer.unref()
    }
  }
  private publish() {
    const through = shiftDate(kstDate(this.now()), -1)
    const records = this.store.db
      .prepare('SELECT code,series,checkedThrough,rowCount,error FROM daily_series_sync')
      .all()
    const byCode = new Map<string, typeof records>()
    for (const row of records) {
      const list = byCode.get(String(row.code)) ?? []
      list.push(row)
      byCode.set(String(row.code), list)
    }
    let ready = 0,
      failed = 0,
      rows = 0
    const series = {
      KRX: { ready: 0, rows: 0 },
      NXT: { ready: 0, rows: 0 },
      KRX_NXT: { ready: 0, rows: 0 },
    }
    for (const code of this.codes) {
      const records = byCode.get(code) ?? []
      if (records.some((row) => row.error)) failed++
      for (const row of records) {
        const target = series[row.series as keyof typeof series]
        if (!target) continue
        target.rows += Number(row.rowCount)
        rows += Number(row.rowCount)
        if (row.checkedThrough === through && !row.error) {
          target.ready++
          if (row.series === 'KRX_NXT') ready++
        }
      }
    }
    this.state = { ...this.state, total: this.codes.length, ready, failed, rows, through, series }
    this.changed(this.snapshot())
  }
  run(): Promise<void> {
    if (this.pending) return this.pending
    if (this.closed || !this.enabled || !this.codes.length) return Promise.resolve()
    clearTimeout(this.timer)
    // Once settled, the minute tick is an O(1) date check: no SQL scan or network.
    if (
      !this.priority.size &&
      this.state.total === this.codes.length &&
      this.state.ready === this.codes.length &&
      this.state.through === shiftDate(kstDate(this.now()), -1)
    ) {
      this.schedule()
      return Promise.resolve()
    }
    const controller = new AbortController()
    this.controller = controller
    this.pending = this.collect(controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted)
          this.state.error = error instanceof Error ? error.message : '일봉 동기화 오류입니다.'
      })
      .finally(() => {
        this.pending = undefined
        this.controller = undefined
        this.active.clear()
        this.schedule()
        this.publish()
      })
    return this.pending
  }
  private async collect(signal: AbortSignal) {
    if (this.naver.blockedUntil > this.now()) {
      this.state.retryAt = new Date(this.naver.blockedUntil).toISOString()
      this.state.error = this.naver.blockedReason
      return
    }
    this.state.error = undefined
    this.state.retryAt = undefined
    const through = shiftDate(kstDate(this.now()), -1)
    // Existing histories catch up first; new listings/bootstrap follow in the same bounded pool.
    const records = new Map(this.codes.map((code) => [code, this.store.sync(code)]))
    const codes = [...this.codes].sort(
      (a, b) =>
        Number(Boolean(records.get(b)?.checkedThrough)) -
        Number(Boolean(records.get(a)?.checkedThrough)),
    )
    let cursor = 0,
      lastProgress = 0
    const visited = new Set<string>()
    const nextCode = () => {
      for (const code of this.priority) {
        this.priority.delete(code)
        if (!visited.has(code)) {
          visited.add(code)
          return code
        }
      }
      while (cursor < codes.length) {
        const code = codes[cursor++]
        if (!visited.has(code)) {
          visited.add(code)
          return code
        }
      }
      return undefined
    }
    const outcomes = await Promise.allSettled(
      Array.from({ length: Math.min(DAILY_CONCURRENCY, codes.length) }, async () => {
        while (!signal.aborted && this.naver.blockedUntil <= this.now()) {
          const code = nextCode()
          if (!code) break
          this.active.add(code)
          for (const venue of ['KRX', 'NXT'] as DailyVenue[]) {
            if (signal.aborted || this.naver.blockedUntil > this.now()) break
            const key = `${code}:${venue}`
            const previous = this.store.sync(code, venue)
            if (previous && previous.retryAt > this.now()) continue
            const needsRepair =
              !this.audited.has(key) && this.store.count(code, venue) !== (previous?.rowCount ?? 0)
            this.audited.add(key)
            if (!needsRepair && previous?.checkedThrough === through && !previous.error) continue
            try {
              let full = needsRepair || !previous?.checkedThrough
              const first = venue === 'NXT' ? '20250304' : '19900101'
              const from = full
                ? first
                : ([first, shiftDate(previous?.checkedThrough ?? through, -6)].sort().at(-1) ??
                  first)
              let rows = await this.naver.load(code, from, through, signal, venue)
              if (!full && this.store.changedPrices(code, rows, venue)) {
                rows = await this.naver.load(code, first, through, signal, venue)
                full = true
              }
              if (full && !rows.length && (previous?.rowCount ?? 0) > 0)
                throw new Error('기존 일봉이 빈 응답으로 바뀌어 저장을 보류합니다.')
              signal.throwIfAborted()
              this.store.saveHistory(code, rows, through, full, this.now(), venue)
              this.persistThrottle()
            } catch (error) {
              this.audited.delete(key)
              if (signal.aborted) break
              const message = error instanceof Error ? error.message : '일봉 조회 오류입니다.'
              this.store.fail(code, message, this.now(), venue)
              this.state.error = message
              if (error instanceof CollectionError && error.cooldown) {
                this.persistThrottle()
                this.state.error = this.naver.blockedReason ?? message
                this.state.retryAt = new Date(this.naver.blockedUntil).toISOString()
              }
            }
          }
          if (!signal.aborted) {
            try {
              const integrated = this.store.sync(code, 'KRX_NXT')
              const key = `${code}:KRX_NXT`
              const repair =
                !this.audited.has(key) &&
                this.store.count(code, 'KRX_NXT') !== this.store.integratedBaseRows(code)
              this.audited.add(key)
              if (
                (integrated?.retryAt ?? 0) <= this.now() &&
                (repair || integrated?.error || integrated?.checkedThrough !== through)
              )
                this.store.rebuildIntegrated(code, through, this.now(), repair)
            } catch (error) {
              this.audited.delete(`${code}:KRX_NXT`)
              this.store.fail(
                code,
                error instanceof Error ? error.message : '통합 봉 저장 오류입니다.',
                this.now(),
                'KRX_NXT',
              )
            }
          }
          this.active.delete(code)
          if (performance.now() - lastProgress >= 1000) {
            lastProgress = performance.now()
            this.publish()
          }
        }
      }),
    )
    // Do not let a failing worker release the run lock while other workers still write.
    const failure = outcomes.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  async close() {
    this.closed = true
    clearTimeout(this.timer)
    this.controller?.abort()
    await this.pending
  }
}
