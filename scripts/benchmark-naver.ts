import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { NAVER_CONCURRENCY } from '../src/main/naver-quotes.ts'
import { StockCache } from '../src/main/stock-cache.ts'

// Explicit live, read-only benchmark. Uses an isolated DB; never contacts Kiwoom or starts agents.
const output =
  process.argv.slice(2).find((value) => !value.startsWith('--')) ??
  join(tmpdir(), 'ats-naver-concurrency.json')
const directory = await mkdtemp(join(tmpdir(), 'ats-naver-benchmark-'))
const report: { startedAt: string; finishedAt?: string; runs: unknown[] } = {
  startedAt: new Date().toISOString(),
  runs: [],
}
async function run(concurrency: number, label: string) {
  const requests: { status: number; ms: number; bytes: number; type: string }[] = []
  let active = 0,
    peak = 0
  const fetcher: typeof fetch = async (input, options) => {
    active++
    peak = Math.max(peak, active)
    const start = performance.now()
    try {
      const response = await fetch(input, options)
      const body = await response.text()
      requests.push({
        status: response.status,
        ms: Math.round(performance.now() - start),
        bytes: Buffer.byteLength(body),
        type: String(input).includes('polling.finance') ? 'polling' : 'catalog',
      })
      return new Response(body, { status: response.status, headers: response.headers })
    } finally {
      active--
    }
  }
  const cache = new StockCache(directory, () => {}, fetcher, Date.now, { concurrency })
  try {
    await cache.initialize(false)
    const start = performance.now()
    await cache.refresh()
    const elapsedMs = Math.round(performance.now() - start)
    const state = cache.snapshot()
    const times = requests.map((row) => row.ms).sort((a, b) => a - b)
    const result = {
      label,
      concurrency,
      peak,
      elapsedMs,
      count: state.count,
      requests: requests.length,
      catalogRequests: requests.filter((row) => row.type === 'catalog').length,
      pollingRequests: requests.filter((row) => row.type === 'polling').length,
      responseBytes: requests.reduce((n, row) => n + row.bytes, 0),
      latencyMs: {
        median: times[Math.floor(times.length / 2)],
        p95: times[Math.floor(times.length * 0.95)],
        max: times.at(-1),
      },
      non200: requests.filter((row) => row.status !== 200),
      error: state.error,
    }
    report.runs.push(result)
    console.log(JSON.stringify(result))
    if (state.error) throw new Error(`Benchmark stopped: ${state.error}`)
  } finally {
    await cache.dispose()
  }
}
try {
  await run(NAVER_CONCURRENCY, 'cold-start-catalog-and-polling')
  for (const concurrency of process.argv.includes('--cold-only') ? [] : [8, 16, 44, 44, 16, 8]) {
    await delay(7000)
    await run(concurrency, 'warm-catalog-polling')
  }
} finally {
  report.finishedAt = new Date().toISOString()
  await writeFile(output, JSON.stringify(report, null, 2))
  await rm(directory, { recursive: true, force: true })
  console.log(`Report: ${output}`)
}
