import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DailyStore } from '../src/main/daily-store.ts'
import { type DailyBar, kstDate } from '../src/shared/daily-bars.ts'

const directory = await mkdtemp(join(tmpdir(), 'ats-live-store-'))
const store = new DailyStore(join(directory, 'daily.sqlite'))
const timings: number[] = []
try {
  for (let cycle = 0; cycle < 5; cycle++) {
    const now = Date.now()
    const rows = Array.from({ length: 4330 }, (_, index) =>
      ['KRX', 'KRX_NXT'].map(
        (series) =>
          ({
            code: String(index).padStart(6, '0'),
            date: kstDate(now),
            series,
            open: 100,
            high: 110,
            low: 90,
            close: 101 + cycle,
            volume: 1000 + cycle,
            tradeValue: 100000,
            closeMethod: 'provider',
            adjustment: 'unadjusted',
            provisional: true,
            quoteAt: new Date(now).toISOString(),
            collectedAt: new Date(now).toISOString(),
          }) as DailyBar,
      ),
    ).flat()
    const start = performance.now()
    store.saveCurrent(rows, now)
    timings.push(performance.now() - start)
    await delay(Math.max(0, 1000 - (Date.now() - now)))
  }
  const report = {
    symbols: 4330,
    barsPerCycle: 8660,
    cycles: 5,
    saveMs: timings,
    storedRows: store.db.prepare('SELECT COUNT(*) AS n FROM daily_current').get()?.n,
    syntheticFixture: true,
  }
  await writeFile(
    'docs/experiments/current-store-2026-11-14.json',
    `${JSON.stringify(report, null, 2)}\n`,
  )
  console.log(report)
} finally {
  store.close()
  await rm(directory, { recursive: true, force: true })
}
