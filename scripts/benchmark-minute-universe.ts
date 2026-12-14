import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const directory = process.argv[2],
  date = process.argv[3],
  output = process.argv[4]
if (!directory || !/^\d{8}$/.test(date ?? '') || !output)
  throw new Error('Usage: CACHE_DIRECTORY YYYYMMDD REPORT.json')
const cache = new DatabaseSync(join(directory, 'quotes.sqlite'), { readOnly: true })
const catalog = JSON.parse(
  String(
    cache.prepare("SELECT value FROM metadata WHERE key='catalogSymbols'").get()?.value ?? '[]',
  ),
) as { code: string }[]
const codes = [...new Set(catalog.map((row) => row.code))]
cache.close()
const history = new DatabaseSync(join(directory, 'daily.sqlite'), { readOnly: true })
if (
  Number(
    history.prepare("SELECT value FROM daily_meta WHERE key='blockedUntil'").get()?.value ?? 0,
  ) > Date.now()
)
  throw new Error('Provider cooldown active')
history.close()
if (!codes.length) throw new Error('No catalog')
const temporary = await mkdtemp(join(tmpdir(), 'ats-minute-benchmark-'))
const db = new DatabaseSync(join(temporary, 'minute.sqlite'))
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
 CREATE TABLE bars(code TEXT,venue TEXT,time TEXT,open REAL,high REAL,low REAL,close REAL,volume INTEGER,PRIMARY KEY(code,venue,time)) WITHOUT ROWID;`)
const insert = db.prepare('INSERT INTO bars VALUES (?,?,?,?,?,?,?,?)')
type Bar = {
  localDateTime: string
  openPrice: number
  highPrice: number
  lowPrice: number
  currentPrice: number
  accumulatedTradingVolume: number
}
const report = {
  date,
  symbols: codes.length,
  spacingMs: 25,
  concurrency: 32,
  startedAt: new Date().toISOString(),
  requests: 0,
  completedSymbols: 0,
  peak: 0,
  bytes: 0,
  krxBars: 0,
  nxtBars: 0,
  integratedBars: 0,
  krxNonempty: 0,
  nxtNonempty: 0,
  emptySymbols: 0,
  inconsistentBars: 0,
  rangeExcluded: 0,
  saveAndMergeMs: 0,
  elapsedMs: 0,
  halted: false,
  errors: [] as { code: string; venue: string; message: string }[],
  finishedAt: '',
}
let cursor = 0,
  nextStart = 0,
  active = 0
const start = performance.now()
const progress = setInterval(
  () =>
    console.log(
      JSON.stringify({
        completed: report.completedSymbols,
        requests: report.requests,
        seconds: Math.round((performance.now() - start) / 1000),
      }),
    ),
  30000,
)
try {
  await Promise.all(
    Array.from({ length: 32 }, async () => {
      while (!report.halted && cursor < codes.length) {
        const code = codes[cursor++]
        const venues = new Map<string, Bar[]>()
        for (const venue of ['KRX', 'NXT']) {
          const scheduled = Math.max(performance.now(), nextStart)
          nextStart = scheduled + 25
          await delay(Math.max(0, scheduled - performance.now()))
          if (report.halted) return
          active++
          report.peak = Math.max(report.peak, active)
          report.requests++
          try {
            const url = `https://api.stock.naver.com/chart/domestic/${venue === 'NXT' ? 'NXT/' : ''}item/${code}/minute?startDateTime=${date}000000&endDateTime=${date}235959&wrapper=true`
            const response = await fetch(url, {
              headers: { 'User-Agent': 'ATS-Desktop/0.1 MinuteBenchmark' },
              redirect: 'error',
              signal: AbortSignal.timeout(20000),
            })
            if (!response.ok) {
              await response.body?.cancel()
              throw new Error(
                `HTTP ${response.status}; Retry-After=${response.headers.get('retry-after') ?? ''}`,
              )
            }
            const text = await response.text()
            report.bytes += Buffer.byteLength(text)
            const data = JSON.parse(text)
            if (data.stockExchangeType !== venue || !Array.isArray(data.priceInfos))
              throw new Error('Unexpected schema or venue')
            const rows: Bar[] = []
            const seen = new Set<string>()
            for (const row of data.priceInfos as Bar[]) {
              if (
                !/^\d{14}$/.test(row.localDateTime) ||
                seen.has(row.localDateTime) ||
                [
                  row.openPrice,
                  row.highPrice,
                  row.lowPrice,
                  row.currentPrice,
                  row.accumulatedTradingVolume,
                ].some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)
              )
                throw new Error('Invalid or duplicate minute bar')
              seen.add(row.localDateTime)
              if (!row.localDateTime.startsWith(date)) {
                report.rangeExcluded++
                continue
              }
              if (
                row.highPrice < Math.max(row.openPrice, row.currentPrice) ||
                row.lowPrice > Math.min(row.openPrice, row.currentPrice)
              )
                report.inconsistentBars++
              rows.push(row)
            }
            venues.set(venue, rows)
            if (venue === 'KRX') {
              report.krxBars += rows.length
              if (rows.length) report.krxNonempty++
            } else {
              report.nxtBars += rows.length
              if (rows.length) report.nxtNonempty++
            }
          } catch (error) {
            report.halted = true
            report.errors.push({ code, venue, message: String(error) })
            return
          } finally {
            active--
          }
        }
        const saveStart = performance.now()
        const merged = new Map<string, Bar[]>()
        db.exec('BEGIN')
        try {
          for (const [venue, rows] of venues)
            for (const row of rows) {
              insert.run(
                code,
                venue,
                row.localDateTime,
                row.openPrice,
                row.highPrice,
                row.lowPrice,
                row.currentPrice,
                row.accumulatedTradingVolume,
              )
              const values = merged.get(row.localDateTime) ?? []
              values.push(row)
              merged.set(row.localDateTime, values)
            }
          for (const [time, rows] of merged) {
            const traded = rows.filter((row) => row.accumulatedTradingVolume > 0)
            const valid = traded.length ? traded : rows
            // Synthetic NXT-preferred open/close: not an exact consolidated tape candle.
            const chosen = valid.at(-1) as Bar
            insert.run(
              code,
              'KRX_NXT',
              time,
              chosen.openPrice,
              Math.max(...valid.map((row) => row.highPrice)),
              Math.min(...valid.map((row) => row.lowPrice)),
              chosen.currentPrice,
              rows.reduce((sum, row) => sum + row.accumulatedTradingVolume, 0),
            )
          }
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        report.saveAndMergeMs += performance.now() - saveStart
        report.integratedBars += merged.size
        if (!merged.size) report.emptySymbols++
        report.completedSymbols++
      }
    }),
  )
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
} finally {
  clearInterval(progress)
  report.elapsedMs = performance.now() - start
  report.finishedAt = new Date().toISOString()
  db.close()
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report))
  await rm(temporary, { recursive: true, force: true })
}
