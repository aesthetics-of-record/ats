import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DailyService } from '../src/main/daily-service.ts'
import { NaverQuotes } from '../src/main/naver-quotes.ts'

// Public read-only endpoints, isolated worker/SQLite. No broker credentials or agents.
const directory = await mkdtemp(join(tmpdir(), 'ats-daily-benchmark-'))
const output =
  process.argv.find((value) => value.startsWith('--output='))?.slice(9) ??
  '/tmp/ats-daily-benchmark.json'
const service = new DailyService(directory, new URL('../out/main/daily-worker.js', import.meta.url))
const report: Record<string, unknown> = { startedAt: new Date().toISOString(), runs: [] }
const runs: unknown[] = []
try {
  const naver = new NaverQuotes()
  const start = performance.now()
  const catalog = await naver.catalog(AbortSignal.timeout(120000))
  const symbols = [...catalog.values()].map(({ code, name, market }) => ({ code, name, market }))
  report.catalogMs = Math.round(performance.now() - start)
  report.symbols = symbols.length
  const codes = process.argv.includes('--full-history')
    ? symbols.map((row) => row.code)
    : symbols.slice(0, 20).map((row) => row.code)
  const historyStart = performance.now()
  service.configure(codes, true)
  for (let i = 0; i < 10; i++) {
    const cycle = performance.now()
    const result = await naver.poll(symbols, AbortSignal.timeout(20000))
    const fetchMs = Math.round(performance.now() - cycle)
    if (result.failures.length) throw result.failures[0]
    const quotes = [...result.quotes.values()]
    service.accept(quotes)
    const stored = await service.query({ kind: 'today' })
    const ms = Math.round(performance.now() - cycle)
    const complete = stored.data.filter((row) =>
      [row.open, row.high, row.low, row.close, row.volume, row.tradeValue].every(
        (value) => value !== null,
      ),
    )
    const run = {
      cycle: i + 1,
      fetchMs,
      fetchAndSqliteMs: ms,
      bars: stored.data.length,
      completeBars: complete.length,
      integrated: stored.data.filter((row) => row.series === 'KRX_NXT').length,
      history: stored.status,
    }
    runs.push(run)
    console.log(JSON.stringify(run))
    await delay(Math.max(0, 1000 - (performance.now() - cycle)))
  }
  while (performance.now() - historyStart < 600000) {
    const result = await service.query({ kind: 'status' })
    report.history = { ...result.status, elapsedMs: Math.round(performance.now() - historyStart) }
    console.log(JSON.stringify({ history: report.history }))
    if (!result.status.syncing && result.status.ready + result.status.failed >= codes.length) break
    if (result.status.retryAt) break
    await delay(10000)
  }
  report.historySample = await service.query({ kind: 'history', code: codes[0], limit: 3 })
  const { DatabaseSync } = await import('node:sqlite')
  const database = new DatabaseSync(join(directory, 'daily.sqlite'), { readOnly: true })
  report.failures = database
    .prepare('SELECT code,error,retryAt FROM daily_series_sync WHERE error IS NOT NULL')
    .all()
  database.close()
  report.databaseBytes = (await stat(join(directory, 'daily.sqlite'))).size
} finally {
  report.runs = runs
  report.finishedAt = new Date().toISOString()
  await service.close()
  await writeFile(output, JSON.stringify(report, null, 2))
  await rm(directory, { recursive: true, force: true })
  console.log(`Report: ${output}`)
}
