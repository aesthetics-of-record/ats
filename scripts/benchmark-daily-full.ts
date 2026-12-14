import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { parseVenueDaily } from '../src/main/naver-daily.ts'
import { type DailyVenue, kstDate, shiftDate } from '../src/shared/daily-bars.ts'

// Explicit, bounded public read benchmark; never writes the user's DB or sends orders.
const directory = process.argv[2]
const output = process.argv[3]
if (!directory || !output)
  throw new Error('Usage: benchmark-daily-concurrency.ts CACHE_DIRECTORY REPORT.json')
const history = new DatabaseSync(join(directory, 'daily.sqlite'), { readOnly: true })
const cooldown = Number(
  history.prepare("SELECT value FROM daily_meta WHERE key='blockedUntil'").get()?.value ?? 0,
)
if (cooldown > Date.now())
  throw new Error('An existing provider cooldown is active; benchmark postponed.')
const codes = history
  .prepare("SELECT code FROM daily_series_sync WHERE series='KRX' ORDER BY code")
  .all()
  .map((row) => String(row.code))
history.close()
const report: {
  startedAt: string
  calendarDateKST: string
  history: unknown[]
  quotes: unknown[]
  finishedAt?: string
} = {
  startedAt: new Date().toISOString(),
  calendarDateKST: kstDate(Date.now()),
  history: [],
  quotes: [],
}
let halted = false
const through = shiftDate(kstDate(Date.now()), -1)
const spacing = process.argv[4] === '0' ? 0 : 25
const phases = [{ spacing, concurrency: 32, count: codes.length * 2, full: true }]

const quantiles = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b)
  return {
    median: v[Math.floor(v.length / 2)],
    p95: v[Math.min(v.length - 1, Math.floor(v.length * 0.95))],
    max: v.at(-1),
  }
}
try {
  for (const phase of phases) {
    if (halted) break
    let cursor = 0,
      nextStart = 0,
      active = 0,
      peak = 0
    const requests: {
      code: string
      venue: string
      status: number
      ms: number
      bytes: number
      rows: number
      error?: string
    }[] = []
    const start = performance.now()
    await Promise.all(
      Array.from({ length: phase.concurrency }, async () => {
        while (!halted && cursor < phase.count) {
          const index = cursor++
          const code = codes[Math.floor(index / 2)]
          const venue: DailyVenue = index % 2 ? 'NXT' : 'KRX'
          const from = phase.full
            ? venue === 'KRX'
              ? '19900101'
              : '20250304'
            : shiftDate(through, -6)
          const scheduled = Math.max(performance.now(), nextStart)
          nextStart = scheduled + phase.spacing
          await delay(Math.max(0, scheduled - performance.now()))
          if (halted) return
          const mark = performance.now()
          active++
          peak = Math.max(peak, active)
          let status = 0,
            bytes = 0,
            rows = 0
          try {
            const response = await fetch(
              `https://api.stock.naver.com/chart/domestic/${venue === 'NXT' ? 'NXT/' : ''}item/${code}/day?startDateTime=${from}000000&endDateTime=${through}235959&wrapper=true`,
              {
                headers: { 'User-Agent': 'ATS-Desktop/0.1 DailyCache' },
                redirect: 'error',
                signal: AbortSignal.timeout(20000),
              },
            )
            status = response.status
            if (!response.ok) {
              await response.body?.cancel()
              throw new Error(
                `HTTP ${status}; Retry-After=${response.headers.get('retry-after') ?? ''}`,
              )
            }
            const text = await response.text()
            bytes = Buffer.byteLength(text)
            rows = parseVenueDaily(
              text,
              code,
              venue,
              from,
              through,
              new Date().toISOString(),
            ).length
            requests.push({ code, venue, status, ms: performance.now() - mark, bytes, rows })
          } catch (error) {
            halted = true
            requests.push({
              code,
              venue,
              status,
              ms: performance.now() - mark,
              bytes,
              rows,
              error: String(error),
            })
          } finally {
            active--
          }
        }
      }),
    )
    const elapsedMs = performance.now() - start
    const result = {
      ...phase,
      full: Boolean(phase.full),
      requests: requests.length,
      peak,
      elapsedMs,
      rps: requests.length / (elapsedMs / 1000),
      latencyMs: quantiles(requests.map((row) => row.ms)),
      bytes: requests.reduce((n, row) => n + row.bytes, 0),
      rows: requests.reduce((n, row) => n + row.rows, 0),
      errors: requests.filter((row) => row.error),
      halted,
    }
    report.history.push(result)
    console.log(JSON.stringify(result))
    await writeFile(output, JSON.stringify(report, null, 2))
    if (!halted) await delay(1000)
  }
} finally {
  report.finishedAt = new Date().toISOString()
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`)
}
