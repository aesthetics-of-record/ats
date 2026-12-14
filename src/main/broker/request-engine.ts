import { BrokerError } from '../../shared/broker.ts'

// Official notices 66/68: kt00018 is 3/s now; these account TRs become 1/s
// after 2026-11-12 18:00 KST. Intervals include a small scheduling margin.
const ACCOUNT_LIMIT_CHANGE = Date.parse('2026-11-12T18:00:00+09:00')
const ACCOUNT_TRS = new Set([
  'kt00001',
  'kt00002',
  'kt00003',
  'kt00004',
  'kt00005',
  'kt00007',
  'kt00008',
  'kt00009',
  'kt00013',
  'kt00015',
  'kt00016',
  'kt00017',
  'kt00018',
  'kt50020',
  'kt50021',
  'kt50030',
  'kt50031',
  'kt50032',
  'kt50075',
])

export function requestInterval(apiId: string, now: number): number {
  if (apiId === 'oauth2') return 1100
  if (ACCOUNT_TRS.has(apiId) && now >= ACCOUNT_LIMIT_CHANGE) return 1050
  return apiId === 'kt00018' ? 350 : 220
}

export function abortError(signal: AbortSignal): BrokerError {
  return signal.reason instanceof BrokerError
    ? signal.reason
    : new BrokerError('CANCELLED', '요청을 중단했습니다.')
}

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError(signal))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export function deadline(
  milliseconds: number,
  parents: AbortSignal[],
  error = new BrokerError(
    'TIMEOUT',
    '요청 대기 및 재시도 시간을 초과했습니다. 잠시 후 다시 조회해 주세요.',
  ),
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(error), milliseconds)
  return {
    signal: AbortSignal.any([...parents, controller.signal]),
    close: () => clearTimeout(timer),
  }
}

type Priority = 'read' | 'order'
interface Job {
  apiId: string
  priority: Priority
  signal: AbortSignal
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  cleanup: () => void
}

/** Shared by UI/CLI/background work; FIFO within each API ID, independent across TRs. */
export class RequestEngine {
  private jobs: Job[] = []
  private lanes = new Map<string, { last: number; cooldown: number }>()
  private activeApis = new Set<string>()
  private active = 0
  private reads = 0
  private timer?: ReturnType<typeof setTimeout>
  private now: () => number
  private intervalOverride?: number
  private maxActive: number
  private maxReads: number
  private maxQueued: number
  constructor(
    now: () => number = Date.now,
    intervalOverride?: number,
    maxActive = 8,
    maxReads = 6,
    maxQueued = 256,
  ) {
    this.now = now
    this.intervalOverride = intervalOverride
    this.maxActive = maxActive
    this.maxReads = maxReads
    this.maxQueued = maxQueued
  }

  cooldown(apiId: string, milliseconds: number) {
    const lane = this.lanes.get(apiId) ?? { last: -Infinity, cooldown: 0 }
    lane.cooldown = Math.max(lane.cooldown, performance.now() + milliseconds)
    this.lanes.set(apiId, lane)
    this.pump()
  }

  schedule<T>(apiId: string, priority: Priority, signal: AbortSignal, run: () => Promise<T>) {
    if (signal.aborted) return Promise.reject<T>(abortError(signal))
    // Leave queue capacity and two in-flight slots for orders and authentication.
    if (
      this.jobs.length >= this.maxQueued ||
      (priority === 'read' &&
        this.jobs.filter((job) => job.priority === 'read').length >=
          this.maxQueued - Math.min(16, Math.max(1, Math.floor(this.maxQueued / 16))))
    )
      return Promise.reject<T>(
        new BrokerError('BUSY', '조회 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.'),
      )
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        const index = this.jobs.indexOf(job)
        if (index < 0) return
        this.jobs.splice(index, 1)
        job.cleanup()
        reject(abortError(signal))
        this.pump()
      }
      const job: Job = {
        apiId,
        priority,
        signal,
        run,
        resolve: (value) => resolve(value as T),
        reject,
        cleanup: () => signal.removeEventListener('abort', abort),
      }
      signal.addEventListener('abort', abort, { once: true })
      this.jobs.push(job)
      this.pump()
    })
  }

  private pump() {
    clearTimeout(this.timer)
    this.timer = undefined
    let nextWake = Infinity
    while (this.active < this.maxActive) {
      const clock = performance.now()
      const seen = new Set<string>()
      let selected = -1
      nextWake = Infinity
      for (let index = 0; index < this.jobs.length; index++) {
        const job = this.jobs[index]
        if (seen.has(job.apiId)) continue
        seen.add(job.apiId)
        if (
          this.activeApis.has(job.apiId) ||
          (job.priority === 'read' && this.reads >= this.maxReads)
        )
          continue
        const lane = this.lanes.get(job.apiId)
        const interval = this.intervalOverride ?? requestInterval(job.apiId, this.now())
        const ready = Math.max((lane?.last ?? -Infinity) + interval, lane?.cooldown ?? 0)
        if (ready > clock) {
          nextWake = Math.min(nextWake, ready)
          continue
        }
        if (selected < 0 || job.priority === 'order') selected = index
        if (job.priority === 'order') break
      }
      if (selected < 0) break
      const job = this.jobs.splice(selected, 1)[0]
      job.cleanup()
      const lane = this.lanes.get(job.apiId) ?? { last: -Infinity, cooldown: 0 }
      this.lanes.set(job.apiId, lane)
      this.active++
      this.activeApis.add(job.apiId)
      if (job.priority === 'read') this.reads++
      const finish = () => {
        this.active--
        this.activeApis.delete(job.apiId)
        if (job.priority === 'read') this.reads--
        this.pump()
      }
      Promise.resolve()
        .then(() => {
          if (job.signal.aborted) throw abortError(job.signal)
          lane.last = performance.now()
          return job.run()
        })
        .then(job.resolve, job.reject)
        .finally(finish)
    }
    if (this.jobs.length && Number.isFinite(nextWake))
      this.timer = setTimeout(
        () => this.pump(),
        Math.min(30_000, Math.max(1, nextWake - performance.now())),
      )
  }
}
