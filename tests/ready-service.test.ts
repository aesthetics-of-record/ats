import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { ReadyService } from '../src/main/ready-service.ts'
import { WatchlistService } from '../src/main/watchlist-service.ts'
import type { AlertInput } from '../src/shared/alerts.ts'
import type { DailyBar, DailyResult } from '../src/shared/daily-bars.ts'
import type { MinuteBar, MinutePeak, WatchDailyStats } from '../src/shared/market-context.ts'
import {
  defaultReadyRules,
  defaultSignalConditions,
  defaultSignalMonitor,
} from '../src/shared/ready.ts'
import type { StockQuote } from '../src/shared/stock-cache.ts'
import { parseWatchCommand, type WatchState, type WatchStock } from '../src/shared/watchlist.ts'

const NOW = Date.parse('2026-12-14T10:20:30+09:00')
const TODAY = '20261214'

/** Flat weekday daily bars ending on Friday 2026-12-11; `hot` adds a limit-up day on 1,150억. */
function daily(hot: boolean) {
  const bars: Partial<DailyBar>[] = []
  const cursor = new Date(Date.UTC(2026, 11, 11))
  while (bars.length < 120) {
    const day = cursor.getUTCDay()
    if (day !== 0 && day !== 6) {
      const date = cursor.toISOString().slice(0, 10).replaceAll('-', '')
      bars.unshift(
        hot && date === '20261110'
          ? { date, open: 10000, high: 13000, low: 10000, close: 13000, volume: 10_000_000 }
          : { date, open: 10000, high: 10100, low: 9900, close: 10000, volume: 100_000 },
      )
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return bars as DailyBar[]
}
/** A rising one-minute bar: opens a tick below its close. */
function minute(clock: string, volume: number, close = 10000): MinuteBar {
  return {
    time: `${TODAY}${clock.replace(':', '')}00`,
    open: close - 10,
    high: close,
    low: close - 10,
    close,
    volume,
    complete: true,
  }
}
/** Twenty quiet minutes from 10:00, then `volume` at 10:20. */
const spike = (volume: number) => [
  ...Array.from({ length: 20 }, (_, index) =>
    minute(`10:${String(index).padStart(2, '0')}`, 10_000),
  ),
  minute('10:20', volume),
]
const stock = (symbol: string, name: string, tier: WatchStock['tier']): WatchStock => ({
  symbol,
  name,
  addedAt: '2026-12-01T00:00:00.000Z',
  comment: tier === 'ready' ? '전고점 돌파 대기' : '',
  tier,
  ...(tier === 'ready'
    ? {
        readyAt: '2026-12-10T00:00:00.000Z',
        buyLimits: { yearPercent: 50, peakEok: 5 },
        signalConditions: {
          ...defaultSignalConditions(),
          volumeSpike: { ...defaultSignalConditions().volumeSpike, minAmount: 3 },
        },
      }
    : {}),
})

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-ready-'))
  const file = join(directory, 'ready.json')
  let now = NOW
  const env = {
    file,
    stocks: [stock('086520', '에코프로', 'ready'), stock('005930', '삼성전자', 'watch')],
    candidates: [{ symbol: '000660', name: 'SK하이닉스' }],
    /** Codes whose history has a limit-up day on heavy volume. */
    hot: new Set(['086520']),
    minutes: {} as Record<string, MinuteBar[]>,
    alerts: [] as AlertInput[],
    volume: 500_000,
    stats: {
      '086520': {
        code: '086520',
        state: 'ready',
        computedAt: new Date(now).toISOString(),
        includesToday: true,
        maxVolume3y: { volume: 1_000_000, date: '20261110' },
      },
    } as Record<string, WatchDailyStats>,
    peaks: {
      '086520': {
        value: 5e8,
        time: `${TODAY}1018`,
        size: 3,
        checkedAt: new Date(now).toISOString(),
      },
    } as Record<string, MinutePeak>,
    prompts: [] as string[],
    reply:
      '{"stance":"매수 관심","score":88,"headline":"거래량 동반 돌파","urgent":true,"plan":{"entry":"12,000원 돌파"}}' as
        | string
        | Error,
    advance: (ms: number) => {
      now += ms
    },
  }
  const services: ReadyService[] = []
  t.after(async () => {
    for (const service of services) await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  async function start() {
    const service = new ReadyService({
      file,
      watchlist: () =>
        ({
          stocks: env.stocks,
          candidateDay: TODAY,
          candidates: env.candidates,
          marketNote: { text: '코스닥 강세' },
          principles: { text: '손절 -3%' },
        }) as unknown as WatchState,
      daily: {
        query: async (input) => {
          const request = input as { kind: string; code: string }
          return {
            data: request.kind === 'history' ? daily(env.hot.has(request.code)) : [],
            readiness: { state: 'ready' },
          } as unknown as DailyResult
        },
      },
      quotes: (codes) =>
        codes.map(
          (code) =>
            ({
              code,
              price: 10_400,
              ratio: 4,
              volume: env.volume,
              tradeValue: 500e8,
              quoteAt: new Date(now).toISOString(),
              collectedAt: new Date(now).toISOString(),
              marketCap: 3e12,
            }) as StockQuote,
        ),
      stats: () => env.stats,
      peaks: () => env.peaks,
      minutes: (code) => env.minutes[code] ?? [],
      analyzer: () => ({
        run: async (_id, _config, prompt) => {
          env.prompts.push(prompt)
          if (env.reply instanceof Error) throw env.reply
          return { text: env.reply, model: 'test-model' }
        },
        models: async () => [],
        setReady: () => {},
        reset: () => {},
        dispose: () => {},
      }),
      alert: (input) => env.alerts.push(input),
      changed: () => {},
      now: () => now,
    })
    services.push(service)
    await service.initialize()
    return service
  }
  return { ...env, env, start }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('the gate lets a stock onto the ready list only when it passes the rules', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  assert.equal(await service.gate({ symbol: '086520', name: '에코프로' }, false), undefined)
  const reason = await service.gate({ symbol: '005930', name: '삼성전자' }, false)
  assert.match(reason ?? '', /준비된 종목 등록 조건 미충족/)
  assert.match(reason ?? '', /최근 1년 상한가 1회 이상/)
  // "force" means nothing while the rules block.
  assert.ok(await service.gate({ symbol: '005930', name: '삼성전자' }, true))
  // The result is kept for the lists.
  assert.equal(service.snapshot().checks['005930'].passed, false)
  assert.equal(service.snapshot().checks['086520'].passed, true)

  await service.command({ type: 'rules', rules: { ...defaultReadyRules(), mode: 'warn' } })
  assert.ok(await service.gate({ symbol: '005930', name: '삼성전자' }, false))
  assert.equal(await service.gate({ symbol: '005930', name: '삼성전자' }, true), undefined)

  await service.command({ type: 'rules', rules: { ...defaultReadyRules(), enabled: false } })
  assert.equal(await service.gate({ symbol: '005930', name: '삼성전자' }, false), undefined)
})

test('draft rules are previewed over the lists without being saved', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const strict = defaultReadyRules()
  strict.conditions = [
    { id: 'a', enabled: true, kind: 'limitUp', days: 365, count: 2, basis: 'close' },
  ]
  const checks = await service.evaluate(strict)
  // Both lists and today's candidates.
  assert.deepEqual(Object.keys(checks).sort(), ['000660', '005930', '086520'])
  assert.equal(checks['086520'].passed, false)
  assert.match(checks['086520'].results[0].text, /2회 필요/)
  assert.deepEqual(service.snapshot().settings.rules, defaultReadyRules())
  assert.equal(await service.gate({ symbol: '086520', name: '에코프로' }, false), undefined)
})

test('an anomaly of a ready stock alerts once, then stays quiet for the cooldown', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  env.minutes = { '086520': spike(80_000), '005930': spike(80_000) }
  service.checkSignals()
  // Only the ready stock is watched.
  assert.equal(env.alerts.length, 1)
  const alert = env.alerts[0]
  assert.equal(alert.kind, 'signal')
  assert.equal(alert.title, '에코프로 · 거래량 급증')
  assert.equal(alert.subtitle, '10,400원 +4.00% · 10:20')
  assert.match(alert.body, /직전 20분 평균의 8\.0배/)
  assert.equal(alert.tone, 'up')
  assert.deepEqual(alert.target, { type: 'stock', symbol: '086520', name: '에코프로' })
  let state = service.snapshot()
  assert.equal(state.signals.length, 1)
  assert.equal(state.signals[0].symbol, '086520')
  assert.equal(state.signals[0].ratio, 4)
  assert.equal(state.monitor.checked, 1)

  // The same bar on the next pass, and another spike inside the cooldown, do not alert again.
  env.advance(10_000)
  service.checkSignals()
  env.advance(60_000)
  env.minutes['086520'] = [...spike(80_000), minute('10:21', 90_000)]
  service.checkSignals()
  assert.equal(env.alerts.length, 1)

  // After the cooldown a new spike does.
  env.advance(10 * 60_000)
  env.minutes['086520'] = [
    ...spike(10_000),
    ...Array.from({ length: 10 }, (_, index) => minute(`10:${21 + index}`, 10_000)),
    minute('10:31', 120_000),
  ]
  service.checkSignals()
  assert.equal(env.alerts.length, 2)
  state = service.snapshot()
  assert.equal(state.signals.length, 2)
  assert.equal(state.signals[0].time, `${TODAY}103100`)

  await service.command({ type: 'clear-signals' })
  assert.equal(service.snapshot().signals.length, 0)
})

test('a day high is measured against the previous close of the quote', async (t) => {
  // The quote is 10,400 at +4%, so the previous close was 10,000.
  const settings = defaultSignalConditions()
  settings.volumeSpike.enabled = false
  settings.dayHigh = { enabled: true, quietMinutes: 10, minRatio: 5, bullishOnly: false }
  /** A high set at 10:05 that the 10:20 bar breaks. */
  const broken = (high: number) =>
    spike(10_000).map((bar, index) =>
      index === 5 ? { ...bar, high } : index === 20 ? { ...bar, high: high + 100 } : bar,
    )

  const { env, start } = await setup(t)
  const service = await start()
  env.stocks[0].signalConditions = settings
  env.minutes = { '086520': broken(10_600) }
  service.checkSignals()
  assert.equal(env.alerts.length, 1)
  assert.equal(env.alerts[0].title, '에코프로 · 당일 고가 돌파')
  assert.equal(env.alerts[0].body, '당일 고가 10,600원(+6.00%) 돌파 · 15분 만의 신고가')

  // A high only 3% up is not worth an alert.
  const { env: other, start: startOther } = await setup(t)
  const quiet = await startOther()
  other.stocks[0].signalConditions = settings
  other.minutes = { '086520': broken(10_300) }
  quiet.checkSignals()
  assert.equal(other.alerts.length, 0)
})

test('stale minute bars and switched-off signals raise nothing', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  // The collector stopped ten minutes ago: an old spike is not news.
  env.minutes = { '086520': spike(80_000) }
  env.advance(10 * 60_000)
  service.checkSignals()
  assert.equal(env.alerts.length, 0)
  assert.equal(service.snapshot().monitor.checked, 1)

  const { env: other, start: startOther } = await setup(t)
  const quiet = await startOther()
  const settings = defaultSignalConditions()
  settings.volumeSpike.enabled = false
  other.stocks[0].signalConditions = settings
  other.minutes = { '086520': spike(80_000) }
  quiet.checkSignals()
  assert.equal(other.alerts.length, 0)
})

test('a ready stock is analysed on request with the configured prompt and data', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  await service.inspect('086520')
  await assert.rejects(service.command({ type: 'analyze', symbol: '005930' }), /준비된 종목에 없는/)
  await service.command({ type: 'ai', ai: { prompt: '나만의 분석 지침' } })
  await service.command({ type: 'analyze', symbol: '086520' })
  await settle()

  assert.equal(env.prompts.length, 1)
  const prompt = env.prompts[0]
  assert.ok(prompt.startsWith('나만의 분석 지침'))
  for (const part of [
    '[종목] 에코프로 (086520)',
    '[내 코멘트] 전고점 돌파 대기',
    '[현재 시세] 10,400원 +4.00%',
    '[보유] 없음',
    '- 최근 1년 상한가 1회 이상: 충족',
    '[최근 일봉 20개]',
    '[오늘 감지된 특이점]\n- 없음',
    '[내 시장 메모]\n코스닥 강세',
    '[내 매매원칙] (최우선 판단 기준)\n손절 -3%',
    '[출력 형식]',
  ])
    assert.ok(prompt.includes(part), part)
  const analysis = service.snapshot().analyses['086520']
  assert.equal(analysis.status, 'done')
  assert.equal(analysis.trigger, 'manual')
  assert.equal(analysis.model, 'test-model')
  assert.equal(analysis.result?.score, 88)
  assert.equal(analysis.price, 10_400)
  // An analysis the user asked for is on screen already; it does not alert.
  assert.equal(env.alerts.length, 0)

  // The preview shows the same prompt, and leaves out what is switched off.
  const include = { ...service.snapshot().settings.ai.include, comment: false, dailyBars: 0 }
  await service.command({ type: 'ai', ai: { include } })
  const preview = await service.preview()
  assert.equal(preview.symbol, '086520')
  assert.equal(preview.chars, preview.text.length)
  assert.ok(!preview.text.includes('[내 코멘트]'))
  assert.ok(!preview.text.includes('[최근 일봉'))

  // A failed run keeps the earlier result next to the error.
  env.reply = new Error('에이전트 연결 실패')
  await service.command({ type: 'analyze' })
  await settle()
  const failed = service.snapshot().analyses['086520']
  assert.equal(failed.status, 'error')
  assert.equal(failed.error, '에이전트 연결 실패')
  assert.equal(failed.result?.score, 88)
})

test('an anomaly triggers an analysis that alerts when the AI flags it', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  await service.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  env.minutes = { '086520': spike(80_000) }
  service.checkSignals()
  await settle()
  assert.deepEqual(
    env.alerts.map((alert) => alert.kind),
    ['signal', 'analysis'],
  )
  const alert = env.alerts[1]
  assert.equal(alert.title, '에코프로 · 매수 관심 88점')
  assert.match(alert.subtitle ?? '', /AI 분석 · 즉시 확인/)
  assert.equal(alert.body, '거래량 동반 돌파\n진입: 12,000원 돌파')
  assert.deepEqual(alert.target, { type: 'ready', symbol: '086520' })
  assert.equal(service.snapshot().analyses['086520'].trigger, 'signal')
  // The anomaly is part of what the model saw.
  assert.match(env.prompts[0], /\[오늘 감지된 특이점\]\n- 10:20 거래량 급증/)

  // With alerts by score, a weaker result stays quiet.
  await service.command({ type: 'ai', ai: { notify: { mode: 'score', minScore: 95 } } })
  env.advance(15 * 60_000)
  env.minutes['086520'] = [
    ...Array.from({ length: 20 }, (_, index) => minute(`10:${15 + index}`, 10_000)),
    minute('10:35', 90_000),
  ]
  service.checkSignals()
  await settle()
  assert.deepEqual(
    env.alerts.map((item) => item.kind),
    ['signal', 'analysis', 'signal'],
  )
  assert.equal(env.prompts.length, 2)
})

test('settings survive a restart, and one bad part does not reset the others', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  const rules = { ...defaultReadyRules(), match: 'any' as const }
  const signals = { ...defaultSignalMonitor(), intervalSeconds: 30, cooldownMinutes: 5 }
  await service.command({ type: 'rules', rules })
  await service.command({ type: 'signals', signals })
  await service.command({ type: 'ai', ai: { intervalMinutes: 15, agentId: 'claude' } })
  env.minutes = { '086520': spike(80_000) }
  service.checkSignals()
  await service.dispose()

  const again = await start()
  const settings = again.snapshot().settings
  assert.deepEqual(settings.rules, rules)
  assert.deepEqual(settings.signals, signals)
  assert.equal(settings.ai.intervalMinutes, 15)
  assert.equal(settings.ai.agentId, 'claude')
  assert.equal(again.snapshot().signals.length, 1)
  await again.dispose()

  const saved = JSON.parse(await readFile(env.file, 'utf8'))
  saved.settings.rules = { enabled: 'yes' }
  await writeFile(env.file, JSON.stringify(saved))
  const partial = await start()
  assert.deepEqual(partial.snapshot().settings.rules, defaultReadyRules())
  assert.deepEqual(partial.snapshot().settings.signals, signals)
  assert.equal(partial.snapshot().settings.ai.intervalMinutes, 15)
})

test('a stock that leaves the ready list drops its analysis and checks', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  await service.command({ type: 'analyze', symbol: '086520' })
  await settle()
  await service.inspect('086520')
  assert.ok(service.snapshot().analyses['086520'])
  env.stocks[0] = { ...env.stocks[0], tier: 'watch' }
  service.watchlistChanged()
  assert.equal(service.snapshot().analyses['086520'], undefined)
  // Still listed, so its registration check stays.
  assert.ok(service.snapshot().checks['086520'])
  env.stocks.splice(0, 1)
  service.watchlistChanged()
  assert.equal(service.snapshot().checks['086520'], undefined)
  await assert.rejects(service.command({ type: 'analyze' }), /준비된 종목이 없습니다/)
})

test('only eligible symbols produce alerts and signal-triggered AI, without spending cooldown on blocked stocks', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  const other = stock('000660', 'SK하이닉스', 'ready')
  other.buyLimits = { yearPercent: 50, peakEok: 5.01 }
  env.stocks.push(other)
  env.stats['000660'] = { ...env.stats['086520'], code: '000660' }
  env.peaks['000660'] = { ...env.peaks['086520'] }
  env.minutes = { '086520': spike(80_000), '000660': spike(80_000) }
  await service.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  service.checkSignals()
  await settle()
  assert.deepEqual(
    env.alerts.map((x) => [x.kind, x.symbol]),
    [
      ['signal', '086520'],
      ['analysis', '086520'],
    ],
  )
  assert.equal(service.snapshot().signals.length, 1)
  assert.equal(env.prompts.length, 1)
  env.peaks['000660'].value = 5.01e8
  service.checkSignals()
  await settle()
  assert.deepEqual(
    env.alerts.slice(2).map((x) => [x.kind, x.symbol]),
    [
      ['signal', '000660'],
      ['analysis', '000660'],
    ],
  )
})

test('legacy stocks, low ratios and unavailable values are silent even with registration rules disabled', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  env.minutes = { '086520': spike(80_000) }
  await service.command({ type: 'rules', rules: { ...defaultReadyRules(), enabled: false } })
  delete env.stocks[0].buyLimits
  service.checkSignals()
  env.stocks[0].buyLimits = { yearPercent: 50, peakEok: 5 }
  env.volume = 500_000 - 1
  service.checkSignals()
  env.volume = 500_000
  env.stats['086520'].state = 'pending'
  service.checkSignals()
  assert.deepEqual(service.snapshot().signals, [])
  assert.deepEqual(env.alerts, [])
  env.stats['086520'].state = 'ready'
  service.checkSignals()
  assert.equal(env.alerts.length, 1)
})

test('a limit tightened while an automatic analysis is running suppresses its alert', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  await service.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  env.minutes = { '086520': spike(80_000) }
  service.checkSignals()
  env.stocks[0] = { ...env.stocks[0], buyLimits: { yearPercent: 75, peakEok: 5 } }
  await settle()
  assert.equal(service.snapshot().analyses['086520'].status, 'done')
  assert.deepEqual(
    env.alerts.map((x) => x.kind),
    ['signal'],
  )
})

test('disabled rules do not monitor or trigger AI, and a changed profile silences old follow-ups', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  await service.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  env.minutes = { '086520': spike(250_000) }
  const profile = defaultSignalConditions()
  for (const rule of Object.values(profile)) rule.enabled = false
  env.stocks[0].signalConditions = profile
  service.checkSignals()
  assert.equal(service.snapshot().monitor.watching, false)
  assert.equal(service.snapshot().monitor.checked, 0)
  assert.equal(env.alerts.length, 0)
  assert.equal(env.prompts.length, 0)
  profile.volumeSpike.enabled = true
  service.checkSignals()
  assert.equal(service.snapshot().analyses['086520'].status, 'queued')
  profile.volumeSpike.minAmount = 100
  service.startAnalyzer()
  await settle()
  assert.equal(env.prompts.length, 0)
  assert.equal(service.snapshot().analyses['086520'], undefined)
  assert.deepEqual(
    env.alerts.map((a) => a.kind),
    ['signal'],
  )

  const other = await setup(t)
  const running = await other.start()
  running.startAnalyzer()
  await running.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  other.env.minutes = env.minutes
  running.checkSignals()
  const changed = defaultSignalConditions()
  changed.volumeSpike.enabled = false
  other.env.stocks[0].signalConditions = changed
  await settle()
  assert.equal(running.snapshot().analyses['086520'].status, 'done')
  assert.deepEqual(
    other.env.alerts.map((a) => a.kind),
    ['signal'],
  )
})

test('saved stock settings drive the live monitor across a restart, edits, demotion and re-registration', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  const symbol = '086520'
  env.minutes = { [symbol]: spike(80_000) }
  const openList = async () => {
    const list = new WatchlistService(
      join(dirname(env.file), 'watchlist.json'),
      {
        snapshot: () => ({ connection: { configured: false } }),
        watchRanking: async () => {
          throw new Error('No external service allowed')
        },
      },
      (state) => {
        env.stocks = state.stocks
        service.watchlistChanged()
      },
      () => NOW,
      service.gate,
    )
    await list.initialize(false)
    return list
  }
  const first = await openList()
  const buyLimits = { yearPercent: 50, peakEok: 5 }
  const profile = defaultSignalConditions()
  const add = {
    type: 'add',
    tier: 'ready',
    name: '에코프로',
    symbol,
    buyLimits,
    signalConditions: profile,
  }
  await first.command(parseWatchCommand(add))
  service.checkSignals()
  assert.equal(env.alerts.length, 0)
  assert.equal(service.snapshot().monitor.checked, 1)
  profile.volumeSpike.minAmount = 5
  await first.command(parseWatchCommand({ type: 'signal-conditions', symbol, conditions: profile }))
  await first.command(
    parseWatchCommand({
      type: 'buy-limits',
      limits: { [symbol]: { ...buyLimits, peakEok: 5.01 } },
    }),
  )
  await first.dispose()
  const second = await openList()
  try {
    service.checkSignals()
    assert.equal(env.alerts.length, 0)
    assert.equal(service.snapshot().monitor.checked, 0)
    assert.deepEqual(env.stocks[0].signalConditions, profile)
    await second.command(parseWatchCommand({ type: 'buy-limits', limits: { [symbol]: buyLimits } }))
    service.checkSignals()
    assert.equal(env.alerts.length, 1)
    assert.equal(env.alerts[0].symbol, symbol)
    await second.command(parseWatchCommand({ type: 'move', symbol, tier: 'watch' }))
    service.checkSignals()
    assert.equal(service.snapshot().monitor.watching, false)
    assert.equal(env.alerts.length, 1)
    assert.equal(env.stocks[0].signalConditions, undefined)
    assert.throws(
      () => parseWatchCommand({ type: 'move', symbol, tier: 'ready', buyLimits }),
      /특이점/,
    )
    await second.command(
      parseWatchCommand({
        type: 'move',
        symbol,
        tier: 'ready',
        buyLimits,
        signalConditions: profile,
      }),
    )
    service.checkSignals()
    assert.equal(env.alerts.length, 2)
  } finally {
    await second.dispose()
  }
})

test('identical live bars use the confirmed detection settings of each eligible stock only', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  const b = stock('000660', 'SK하이닉스', 'ready')
  env.stocks.push(b)
  env.stats['000660'] = { ...env.stats['086520'], code: '000660' }
  env.peaks['000660'] = { ...env.peaks['086520'] }
  env.minutes = { '086520': spike(80_000), '000660': spike(80_000) }
  delete env.stocks[0].signalConditions
  b.signalConditions = defaultSignalConditions()
  service.checkSignals()
  assert.equal(env.alerts.length, 0)
  assert.equal(service.snapshot().monitor.checked, 1)
  env.stocks[0].signalConditions = defaultSignalConditions()
  env.stocks[0].signalConditions.volumeSpike.minAmount = 5
  service.watchlistChanged()
  service.checkSignals()
  assert.deepEqual(
    env.alerts.map((a) => a.symbol),
    ['086520'],
  )
  b.signalConditions.volumeSpike.minAmount = 5
  b.buyLimits = { yearPercent: 60, peakEok: 4 }
  service.checkSignals()
  assert.equal(env.alerts.length, 1)
  b.buyLimits.yearPercent = 50
  b.signalConditions.volumeSpike.enabled = false
  service.checkSignals()
  assert.equal(env.alerts.length, 1)
  b.signalConditions.volumeSpike.enabled = true
  service.checkSignals()
  assert.deepEqual(
    env.alerts.map((a) => a.symbol),
    ['086520', '000660'],
  )
  assert.equal(service.snapshot().monitor.checked, 2)
})

test('old global thresholds never auto-enable a stock and monitor switch takes priority', async (t) => {
  const { env, start } = await setup(t)
  const old = await start()
  await old.command({
    type: 'signals',
    signals: { ...defaultSignalMonitor(), intervalSeconds: 15 },
  })
  await old.dispose()
  const saved = JSON.parse(await readFile(env.file, 'utf8'))
  saved.settings.signals = { ...saved.settings.signals, ...env.stocks[0].signalConditions }
  await writeFile(env.file, JSON.stringify(saved))
  delete env.stocks[0].signalConditions
  env.minutes = { '086520': spike(250_000) }
  const service = await start()
  service.checkSignals()
  assert.equal(service.snapshot().settings.signals.intervalSeconds, 15)
  assert.equal(service.snapshot().monitor.watching, false)
  assert.equal(service.snapshot().signals.length, 0)
  env.stocks[0].signalConditions = defaultSignalConditions()
  await service.command({ type: 'signals', signals: { ...defaultSignalMonitor(), enabled: false } })
  service.checkSignals()
  assert.equal(env.alerts.length, 0)
  await service.command({ type: 'signals', signals: defaultSignalMonitor() })
  service.checkSignals()
  assert.deepEqual(
    env.alerts.map((a) => a.symbol),
    ['086520'],
  )
})

test('an explicit per-stock opt-out allows signals and AI without volume data, keeping the signal gate', async (t) => {
  const { env, start } = await setup(t)
  const service = await start()
  service.startAnalyzer()
  const other = stock('000660', 'SK하이닉스', 'ready')
  env.stocks.push(other)
  env.stats = {}
  env.peaks = {}
  env.volume = 0
  // A declined rationale blocks buys only. It must not suppress either kind of alert.
  env.stocks[0].rationale = {
    day: TODAY,
    text: '공시의 세부 사항이 불분명해 신규 매수 보류',
    verdict: 'X',
    savedAt: new Date(NOW).toISOString(),
  }
  env.minutes = { '086520': spike(80_000), '000660': spike(80_000) }
  await service.command({ type: 'ai', ai: { enabled: true, onSignal: true } })
  env.stocks[0].buyLimits = { enabled: false }
  service.watchlistChanged()
  service.checkSignals()
  await settle()
  assert.deepEqual(
    env.alerts.map((a) => [a.kind, a.symbol]),
    [
      ['signal', '086520'],
      ['analysis', '086520'],
    ],
  )
  other.buyLimits = { enabled: false }
  delete other.signalConditions
  env.stocks[0].buyLimits = { yearPercent: 50, peakEok: 5 }
  service.watchlistChanged()
  service.checkSignals()
  assert.equal(service.snapshot().monitor.checked, 0)
  assert.equal(env.alerts.length, 2)
})
