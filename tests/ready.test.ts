import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MinuteBar } from '../src/shared/market-context.ts'
import {
  analysisAlerts,
  defaultAiSettings,
  defaultCondition,
  defaultReadyRules,
  defaultSignalSettings,
  describeCondition,
  detectSignals,
  evaluateReadyRules,
  inReadySession,
  parseAiSettings,
  parseReadyCommand,
  parseReadyReply,
  parseReadyRules,
  parseSignalSettings,
  type ReadyDayBar,
  type ReadyRules,
  readyRejection,
  rulesLookback,
} from '../src/shared/ready.ts'

const TODAY = '20261214'
const NOW = Date.parse('2026-12-14T10:00:00+09:00')

/** Flat weekday bars ending on Friday 2026-12-11, oldest first; `edit` changes single days. */
function history(count: number, edit: Record<string, Partial<ReadyDayBar>> = {}) {
  const bars: ReadyDayBar[] = []
  const cursor = new Date(Date.UTC(2026, 11, 11))
  while (bars.length < count) {
    const day = cursor.getUTCDay()
    if (day !== 0 && day !== 6) {
      const date = cursor.toISOString().slice(0, 10).replaceAll('-', '')
      bars.unshift({
        date,
        open: 10000,
        high: 10100,
        low: 9900,
        close: 10000,
        volume: 100_000,
        ...edit[date],
      })
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return bars
}
const judge = (rules: ReadyRules, bars: ReadyDayBar[], extra: object = {}) =>
  evaluateReadyRules(rules, {
    symbol: '005930',
    bars,
    today: TODAY,
    state: 'ready',
    now: NOW,
    ...extra,
  })
/** +30% close on 1,150억 of trade value. */
const LIMIT_UP = { open: 10000, high: 13000, low: 10000, close: 13000, volume: 10_000_000 }

test('default rules need a limit-up day and a 1,000억 day within a year', () => {
  const rules = defaultReadyRules()
  assert.equal(rulesLookback(rules), 365)
  assert.equal(describeCondition(rules.conditions[0]), '최근 1년 상한가 1회 이상')
  assert.equal(describeCondition(rules.conditions[1]), '최근 1년 일 거래대금 1,000억 이상 1회 이상')

  const quiet = judge(rules, history(260))
  assert.equal(quiet.state, 'ready')
  assert.equal(quiet.passed, false)
  assert.deepEqual(
    quiet.results.map((item) => item.passed),
    [false, false],
  )
  assert.match(quiet.results[0].text, /최근 1년 상한가 없음/)
  assert.match(quiet.results[1].text, /1,000억 미달/)
  const reason = readyRejection(rules, quiet) ?? ''
  assert.match(reason, /준비된 종목 등록 조건 미충족/)
  assert.match(reason, /상한가/)
  assert.match(reason, /거래대금/)

  const hot = judge(rules, history(260, { '20261110': LIMIT_UP }))
  assert.equal(hot.passed, true)
  assert.equal(hot.results[0].count, 1)
  assert.equal(hot.results[0].hits?.[0].date, '20261110')
  assert.match(hot.results[0].text, /상한가 1회 · 최근 26\.11\.10/)
  assert.equal(Math.round(hot.results[1].best?.value ?? 0), 1150)
  assert.equal(readyRejection(rules, hot), undefined)
  assert.deepEqual(hot.coverage, {
    firstDate: hot.coverage?.firstDate,
    lastDate: '20261211',
    bars: 260,
  })
})

test('history conditions only count days inside their own period', () => {
  const bars = history(260, { '20261110': LIMIT_UP })
  const rules = (days: number): ReadyRules => ({
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [{ ...defaultCondition('limitUp', 'a'), days } as ReadyRules['conditions'][number]],
  })
  // 34 days ago: outside one month, inside three.
  assert.equal(judge(rules(30), bars).passed, false)
  assert.equal(judge(rules(90), bars).passed, true)
  // The required count applies to matching days.
  const twice: ReadyRules = {
    ...rules(365),
    conditions: [{ id: 'a', enabled: true, kind: 'limitUp', days: 365, count: 2, basis: 'close' }],
  }
  const once = judge(twice, bars)
  assert.equal(once.passed, false)
  assert.match(once.results[0].text, /2회 필요/)
  assert.equal(
    judge(
      twice,
      history(260, {
        '20261110': LIMIT_UP,
        '20261111': { ...LIMIT_UP, open: 13000, high: 16900, low: 13000, close: 16900 },
      }),
    ).passed,
    true,
  )
})

test('limit-up and surge days: close or intraday basis, corporate actions ignored', () => {
  const touched = history(260, {
    '20261110': { open: 10000, high: 13000, low: 10000, close: 11000 },
  })
  const rules = (basis: 'close' | 'high'): ReadyRules => ({
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [{ id: 'a', enabled: true, kind: 'limitUp', days: 365, count: 1, basis }],
  })
  assert.equal(judge(rules('close'), touched).passed, false)
  assert.equal(judge(rules('high'), touched).passed, true)

  // A doubling in unadjusted data is a split or merger, not a rally.
  const split = history(260, { '20261110': { open: 20000, high: 20000, low: 20000, close: 20000 } })
  const surge: ReadyRules = {
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [
      { id: 'a', enabled: true, kind: 'surge', days: 365, ratio: 20, count: 1, basis: 'close' },
    ],
  }
  assert.equal(judge(rules('close'), split).passed, false)
  assert.equal(judge(surge, split).passed, false)
  const rally = judge(
    surge,
    history(260, { '20261110': { open: 10000, high: 12500, low: 10000, close: 12200 } }),
  )
  assert.equal(rally.passed, true)
  assert.match(rally.results[0].text, /\+20% 이상 1회 · 최근 26\.11\.10 \+22\.00%/)
})

test('daily volume spikes compare with the 20 trading days before', () => {
  const rules: ReadyRules = {
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [
      { id: 'a', enabled: true, kind: 'volumeSpike', days: 365, multiple: 10, count: 1 },
    ],
  }
  assert.equal(judge(rules, history(260)).passed, false)
  const spiked = judge(rules, history(260, { '20261110': { volume: 2_000_000 } }))
  assert.equal(spiked.passed, true)
  assert.equal(spiked.results[0].best?.value, 20)
})

test('"any" passes on one condition; range conditions need no history', () => {
  const any: ReadyRules = { ...defaultReadyRules(), match: 'any' }
  // A limit-up day on thin volume: only the first condition passes.
  const bars = history(260, { '20261110': { ...LIMIT_UP, volume: 100_000 } })
  assert.equal(judge(any, bars).passed, true)
  assert.equal(judge(defaultReadyRules(), bars).passed, false)
  assert.match(readyRejection(any, judge(any, history(260))) ?? '', /하나 이상 충족 필요/)

  const ranges: ReadyRules = {
    enabled: true,
    mode: 'block',
    match: 'all',
    conditions: [
      { id: 'cap', enabled: true, kind: 'marketCap', min: 500, max: null },
      { id: 'price', enabled: true, kind: 'price', min: 1000, max: 500_000 },
    ],
  }
  assert.equal(rulesLookback(ranges), 0)
  // The daily history is still loading, which these conditions do not care about.
  const ok = judge(ranges, [], { state: 'pending', marketCap: 600e8, price: 12_000 })
  assert.equal(ok.state, 'ready')
  assert.equal(ok.passed, true)
  assert.equal(judge(ranges, [], { marketCap: 400e8, price: 12_000 }).passed, false)
  const unknown = judge(ranges, [], { marketCap: null, price: 12_000 })
  assert.equal(unknown.passed, false)
  assert.match(unknown.results[0].text, /시가총액 정보 없음/)
})

test('a stock cannot be judged while its daily history is missing', () => {
  const rules = defaultReadyRules()
  const pending = judge(rules, [], { state: 'pending' })
  assert.equal(pending.state, 'pending')
  assert.equal(pending.passed, false)
  assert.match(readyRejection(rules, pending) ?? '', /일봉 데이터를 준비하는 중/)
  const empty = judge(rules, [])
  assert.equal(empty.state, 'empty')
  assert.match(readyRejection(rules, empty) ?? '', /저장된 일봉이 없어/)
  const failed = judge(rules, [], { state: 'error', error: 'DB 잠김' })
  assert.match(readyRejection(rules, failed) ?? '', /확인하지 못했습니다: DB 잠김/)
  // Even "any" must not pass on data that could not be read.
  assert.equal(judge({ ...rules, match: 'any' }, [], { state: 'pending' }).passed, false)
})

test('switched-off rules and conditions let every stock through', () => {
  const off = judge({ ...defaultReadyRules(), enabled: false }, [])
  assert.equal(off.state, 'off')
  assert.equal(off.passed, true)
  assert.equal(rulesLookback({ ...defaultReadyRules(), enabled: false }), 0)
  const rules = defaultReadyRules()
  for (const condition of rules.conditions) condition.enabled = false
  assert.equal(judge(rules, []).state, 'off')
  // A disabled condition is not judged.
  rules.conditions[0].enabled = true
  const one = judge(rules, history(260, { '20261110': { ...LIMIT_UP, volume: 100_000 } }))
  assert.equal(one.results.length, 1)
  assert.equal(one.passed, true)
})

test('rules are validated before they are saved', () => {
  assert.deepEqual(parseReadyRules(structuredClone(defaultReadyRules())), defaultReadyRules())
  const rules = defaultReadyRules()
  const invalid = (edit: (value: Record<string, unknown>) => void) => {
    const value = structuredClone(rules) as unknown as Record<string, unknown>
    edit(value)
    assert.throws(() => parseReadyRules(value))
  }
  invalid((value) => {
    value.mode = 'ignore'
  })
  invalid((value) => {
    value.conditions = [rules.conditions[0], rules.conditions[0]]
  })
  invalid((value) => {
    value.conditions = [{ ...rules.conditions[0], days: 1 }]
  })
  invalid((value) => {
    value.conditions = [{ ...rules.conditions[0], kind: 'rsi' }]
  })
  invalid((value) => {
    value.conditions = [{ id: 'a', enabled: true, kind: 'price', min: 5000, max: 1000 }]
  })
  invalid((value) => {
    value.conditions = Array.from({ length: 13 }, (_, index) => ({
      ...rules.conditions[0],
      id: `c${index}`,
    }))
  })
  assert.throws(() => parseReadyRules(undefined))
})

// ---- Intraday signals --------------------------------------------------------------------------

function minute(clock: string, close: number, volume: number, edit: Partial<MinuteBar> = {}) {
  return {
    time: `${TODAY}${clock.replace(':', '')}00`,
    open: close,
    high: close,
    low: close,
    close,
    volume,
    complete: true,
    ...edit,
  } satisfies MinuteBar
}
/** `count` consecutive one-minute bars starting at `from`. */
function run(from: string, count: number, close = 10000, volume = 10_000) {
  const start = Number(from.slice(0, 2)) * 60 + Number(from.slice(3))
  return Array.from({ length: count }, (_, index) => {
    const at = start + index
    return minute(
      `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`,
      close,
      volume,
    )
  })
}
const kinds = (bars: MinuteBar[], settings = defaultSignalSettings(), since?: string) =>
  detectSignals(bars, settings, since).map((signal) => signal.kind)

test('a one-minute volume spike is measured against the minutes before it', () => {
  // 1억 a minute, then 8억 in one minute.
  const bars = [...run('10:00', 20), minute('10:20', 10000, 80_000)]
  const found = detectSignals(bars, defaultSignalSettings())
  assert.deepEqual(
    found.map((signal) => signal.kind),
    ['volumeSpike'],
  )
  assert.equal(found[0].value, 8)
  assert.equal(found[0].time, `${TODAY}102000`)
  assert.match(found[0].text, /직전 20분 평균의 8\.0배 · 약 8억/)
  // The same multiple on a stock that barely trades is noise.
  assert.deepEqual(kinds([...run('10:00', 20, 10000, 100), minute('10:20', 10000, 800)]), [])
  // Below the multiple.
  assert.deepEqual(kinds([...run('10:00', 20), minute('10:20', 10000, 40_000)]), [])
  assert.deepEqual(kinds([]), [])
})

test('minutes without a trade count as zero; the opening is not diluted', () => {
  const settings = defaultSignalSettings()
  settings.valueBurst.enabled = false
  // One trade twenty minutes ago, then 4억 at once.
  const sparse = detectSignals(
    [minute('10:00', 10000, 10_000), minute('10:20', 10000, 40_000)],
    settings,
  )
  assert.equal(sparse[0]?.kind, 'volumeSpike')
  assert.equal(sparse[0]?.value, 80)
  // Right after the open only the minutes since the first bar are averaged, so a normal second
  // minute after a big opening auction is not a spike.
  const opening = [minute('09:00', 10000, 500_000), minute('09:01', 10000, 200_000)]
  assert.deepEqual(kinds(opening, settings), [])
  // The auction bars themselves are skipped unless asked for, and the first bar of the day has
  // nothing to compare with either way.
  assert.deepEqual(kinds([minute('09:00', 10000, 500_000)], settings), [])
  assert.deepEqual(
    kinds([minute('09:00', 10000, 500_000)], { ...settings, excludeAuction: false }),
    [],
  )
  const close = [...run('15:10', 20), minute('15:30', 10000, 900_000)]
  assert.deepEqual(kinds(close, settings), [])
  assert.deepEqual(kinds(close, { ...settings, excludeAuction: false }), ['volumeSpike'])
})

test('trade value bursts, fast moves and new day highs', () => {
  // 15억 a minute for three minutes.
  const burst = detectSignals(run('10:00', 3, 10000, 150_000), defaultSignalSettings())
  assert.deepEqual(
    burst.map((signal) => [signal.kind, signal.value]),
    [['valueBurst', 45]],
  )

  const up = detectSignals(
    [...run('10:00', 6), minute('10:06', 10400, 10_000)],
    defaultSignalSettings(),
  )
  assert.deepEqual(
    up.map((signal) => [signal.kind, signal.value]),
    [['priceMove', 4]],
  )
  assert.match(up[0].text, /3분 동안 \+4\.00% 급등/)
  const falling = [...run('10:00', 6), minute('10:06', 9600, 10_000)]
  assert.deepEqual(kinds(falling), [])
  const both = defaultSignalSettings()
  both.priceMove.direction = 'both'
  const down = detectSignals(falling, both)
  assert.equal(down[0].value, -4)
  assert.match(down[0].text, /급락/)

  const high = defaultSignalSettings()
  high.dayHigh.enabled = true
  const bars = run('09:00', 60)
  bars[10] = minute('09:10', 10000, 10_000, { high: 10100 })
  assert.deepEqual(kinds([...bars, minute('10:00', 10000, 10_000, { high: 10200 })], high), [
    'dayHigh',
  ])
  // A high that was set a few minutes ago is not news.
  bars[55] = minute('09:55', 10000, 10_000, { high: 10150 })
  assert.deepEqual(kinds([...bars, minute('10:00', 10000, 10_000, { high: 10200 })], high), [])
})

test('bars that closed between two checks are still judged', () => {
  const bars = [...run('10:00', 20), minute('10:20', 10000, 80_000), minute('10:21', 10000, 10_000)]
  assert.deepEqual(kinds(bars), [])
  assert.deepEqual(kinds(bars, defaultSignalSettings(), `${TODAY}102000`), ['volumeSpike'])
  // At most the last three bars, however long ago the previous check was.
  const late = [...bars, ...run('10:22', 3)]
  assert.deepEqual(kinds(late, defaultSignalSettings(), `${TODAY}100000`), [])
})

test('sessions follow KST weekdays', () => {
  const at = (value: string) => Date.parse(`${value}+09:00`)
  assert.equal(inReadySession('regular', at('2026-12-14T09:00:00')), true)
  assert.equal(inReadySession('regular', at('2026-12-14T08:59:00')), false)
  assert.equal(inReadySession('regular', at('2026-12-14T15:30:00')), true)
  assert.equal(inReadySession('regular', at('2026-12-14T15:31:00')), false)
  assert.equal(inReadySession('extended', at('2026-12-14T08:00:00')), true)
  assert.equal(inReadySession('extended', at('2026-12-14T20:01:00')), false)
  assert.equal(inReadySession('extended', at('2026-12-12T10:00:00')), false)
  assert.equal(inReadySession('always', at('2026-12-13T03:00:00')), true)
})

test('signal settings are validated as a whole', () => {
  assert.deepEqual(parseSignalSettings(defaultSignalSettings()), defaultSignalSettings())
  assert.throws(() => parseSignalSettings({ ...defaultSignalSettings(), intervalSeconds: 1 }))
  assert.throws(() => parseSignalSettings({ ...defaultSignalSettings(), session: 'night' }))
  assert.throws(() =>
    parseSignalSettings({
      ...defaultSignalSettings(),
      priceMove: { ...defaultSignalSettings().priceMove, direction: 'sideways' },
    }),
  )
  assert.throws(() => parseSignalSettings({ enabled: true }))
})

// ---- AI analysis -------------------------------------------------------------------------------

test('analysis settings accept partial updates and are off by default', () => {
  assert.equal(defaultAiSettings().enabled, false)
  assert.deepEqual(parseAiSettings({ intervalMinutes: 15 }), { intervalMinutes: 15 })
  assert.deepEqual(parseAiSettings({ enabled: true, agentId: 'claude', config: { model: 'x' } }), {
    enabled: true,
    agentId: 'claude',
    config: { model: 'x' },
  })
  assert.throws(() => parseAiSettings({ intervalMinutes: 0 }))
  assert.throws(() => parseAiSettings({ prompt: '   ' }))
  assert.throws(() => parseAiSettings({ agentId: 'nobody' }))
  assert.throws(() => parseAiSettings({ include: { quote: true } }))
  assert.throws(() => parseAiSettings({ notify: { mode: 'always', minScore: 50 } }))
  const include = { ...defaultAiSettings().include, dailyBars: 60, minutes: 'summary' }
  assert.deepEqual(parseAiSettings({ include }).include, include)
})

test('an analysis reply is read from loose model output', () => {
  const result = parseReadyReply(
    [
      '분석 결과입니다.',
      '```json',
      JSON.stringify({
        stance: '매수 관심',
        score: '86',
        headline: '  거래대금 동반한\n전고점 돌파 시도 ',
        summary: '10시 20분 거래량이 직전 평균의 8배로 늘었습니다.',
        points: ['거래량 급증', '', '전고점 12,000원', 3, 'a', 'b', 'c'],
        plan: { entry: '12,000원 돌파 확인 후', stop: '11,600원 이탈', target: '12,800원' },
        risks: ['시장 약세'],
        urgent: 'true',
      }),
      '```',
    ].join('\n'),
  )
  assert.equal(result.stance, '매수 관심')
  assert.equal(result.score, 86)
  assert.equal(result.headline, '거래대금 동반한 전고점 돌파 시도')
  assert.deepEqual(result.points, ['거래량 급증', '전고점 12,000원', 'a', 'b'])
  assert.equal(result.plan.stop, '11,600원 이탈')
  assert.equal(result.urgent, true)

  const loose = parseReadyReply('{"stance":"강력 매수","score":180,"summary":"요약만 있습니다."}')
  assert.equal(loose.stance, '관망')
  assert.equal(loose.score, 100)
  assert.equal(loose.headline, '요약만 있습니다.')
  assert.equal(loose.urgent, false)
  assert.deepEqual(loose.plan, { entry: '', stop: '', target: '' })
  assert.throws(() => parseReadyReply('죄송합니다. 분석할 수 없습니다.'), /찾지 못했습니다/)
  assert.throws(() => parseReadyReply('{"score": 50}'), /요약이 없습니다/)
})

test('analysis alerts follow the notify setting', () => {
  const result = parseReadyReply('{"headline":"h","score":82,"urgent":false}')
  assert.equal(analysisAlerts({ mode: 'off', minScore: 0 }, { ...result, urgent: true }), false)
  assert.equal(analysisAlerts({ mode: 'urgent', minScore: 0 }, result), false)
  assert.equal(analysisAlerts({ mode: 'urgent', minScore: 100 }, { ...result, urgent: true }), true)
  assert.equal(analysisAlerts({ mode: 'score', minScore: 80 }, result), true)
  assert.equal(analysisAlerts({ mode: 'score', minScore: 90 }, result), false)
})

test('ready commands are validated', () => {
  assert.deepEqual(parseReadyCommand({ type: 'analyze' }), { type: 'analyze' })
  assert.deepEqual(parseReadyCommand({ type: 'analyze', symbol: '0001a0' }), {
    type: 'analyze',
    symbol: '0001A0',
  })
  assert.deepEqual(parseReadyCommand({ type: 'cancel', symbol: '005930' }), {
    type: 'cancel',
    symbol: '005930',
  })
  assert.deepEqual(parseReadyCommand({ type: 'recheck', extra: 1 }), { type: 'recheck' })
  assert.deepEqual(parseReadyCommand({ type: 'rules', rules: defaultReadyRules() }), {
    type: 'rules',
    rules: defaultReadyRules(),
  })
  assert.throws(() => parseReadyCommand({ type: 'analyze', symbol: '../etc' }))
  assert.throws(() => parseReadyCommand({ type: 'rules', rules: {} }))
  assert.throws(() => parseReadyCommand({ type: 'delete-all' }))
  assert.throws(() => parseReadyCommand(null))
})
