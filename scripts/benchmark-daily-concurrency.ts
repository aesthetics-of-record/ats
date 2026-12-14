import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { parseVenueDaily } from '../src/main/naver-daily.ts'
import { NaverQuotes } from '../src/main/naver-quotes.ts'
import { type DailyVenue, kstDate, shiftDate } from '../src/shared/daily-bars.ts'
import type { StockSymbol } from '../src/shared/stock-cache.ts'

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
const cache = new DatabaseSync(join(directory, 'quotes.sqlite'), { readOnly: true })
const symbols = cache
  .prepare('SELECT code,name,market FROM quotes ORDER BY code')
  .all() as unknown as StockSymbol[]
cache.close()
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
const phases = [
  { spacing: 200, concurrency: 8, count: 80 },
  { spacing: 100, concurrency: 16, count: 80 },
  { spacing: 50, concurrency: 32, count: 160 },
  { spacing: 25, concurrency: 64, count: 160 },
  { spacing: 0, concurrency: 32, count: 128 },
  { spacing: 0, concurrency: 64, count: 128 },
  { spacing: 25, concurrency: 32, count: 32, full: true },
]
const quantiles = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b)
  return {
    median: v[Math.floor(v.length / 2)],
    p95: v[Math.min(v.length - 1, Math.floor(v.length * 0.95))],
    max: v.at(-1),
  }
}
try {
  for (const [phaseIndex, phase] of phases.entries()) {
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
          const code = codes[(phaseIndex * 139 + Math.floor(index / 2) * 97) % codes.length]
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
  // Current OHLCV is in the existing 100-symbol polling response, not separate chart calls.
  if (!halted)
    for (let cycle = 0; cycle < 3; cycle++) {
      let calls = 0,
        peak = 0,
        active = 0
      const providerIntervals = new Set<unknown>()
      const naver = new NaverQuotes(
        async (input, options) => {
          calls++
          active++
          peak = Math.max(peak, active)
          try {
            const res = await fetch(input, options)
            if (!res.ok) halted = true
            const text = await res.text()
            if (res.ok) providerIntervals.add(JSON.parse(text).pollingInterval)
            return new Response(text, { status: res.status, headers: res.headers })
          } finally {
            active--
          }
        },
        Date.now,
        { concurrency: 16, retries: 0 },
      )
      const start = performance.now()
      const result = await naver.poll(symbols, AbortSignal.timeout(20000))
      const elapsedMs = performance.now() - start
      const bars = [...result.quotes.values()].flatMap((quote) => quote.dailyBars ?? [])
      const complete = bars.filter((row) =>
        [row.open, row.high, row.low, row.close, row.volume, row.tradeValue].every(
          (value) => value !== null,
        ),
      )
      const summary = {
        cycle: cycle + 1,
        requestedSymbols: symbols.length,
        receivedSymbols: result.quotes.size,
        calls,
        peak,
        elapsedMs,
        providerIntervals: [...providerIntervals],
        bars: bars.length,
        completeOHLCVAndValue: complete.length,
        krx: bars.filter((row) => row.series === 'KRX').length,
        integrated: bars.filter((row) => row.series === 'KRX_NXT').length,
        dates: [...new Set(bars.map((row) => row.date))],
        todayBars: bars.filter((row) => row.date === kstDate(Date.now())).length,
        errors: result.failures.map((e) => e.message),
      }
      report.quotes.push(summary)
      console.log(JSON.stringify(summary))
      if (result.failures.length || halted) break
      await delay(Math.max(0, 1000 - elapsedMs))
    }
} finally {
  report.finishedAt = new Date().toISOString()
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`)
}
