import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  alertCharts,
  type ChartCandle,
  chartSvg,
  dailyCandles,
  minuteCandles,
  money,
  monthlyCandles,
  movingAverages,
  summarizeTradeValue,
  tradeValueLines,
} from '../src/main/stock-charts.ts'
import { StockSnapshots } from '../src/main/stock-snapshot.ts'
import { type DailyBar, type DailyResult, shiftDate } from '../src/shared/daily-bars.ts'
import type { MinuteBar } from '../src/shared/market-context.ts'
import type { StockQuote } from '../src/shared/stock-cache.ts'

const TODAY = '20261218'
const NOW = Date.parse('2026-12-18T10:30:00+09:00')

function day(date: string, close: number, volume = 1000, edit: Partial<DailyBar> = {}): DailyBar {
  return {
    code: '086520',
    date,
    open: close,
    high: close + 100,
    low: close - 100,
    close,
    volume,
    tradeValue: null,
    series: 'KRX_NXT',
    closeMethod: 'provider',
    adjustment: 'unverified',
    provisional: false,
    quoteAt: null,
    collectedAt: '',
    ...edit,
  }
}
/** `count` consecutive calendar days ending the day before `end`, prices rising by 10. */
function days(count: number, end = TODAY) {
  return Array.from({ length: count }, (_, index) =>
    day(shiftDate(end, index - count), 10_000 + index * 10),
  )
}
function minute(clock: string, close: number, volume: number, edit: Partial<MinuteBar> = {}) {
  return {
    time: `${TODAY}${clock.replace(':', '')}00`,
    open: close - 10,
    high: close,
    low: close - 10,
    close,
    volume,
    complete: true,
    ...edit,
  } satisfies MinuteBar
}

test('daily candles keep valid history before today and the live bar of today', () => {
  const history = [
    day('20261215', 10_000, 1_000),
    day('20261216', 10_100, 2_000, { quality: 'provider-inconsistent' }),
    day('20261217', 10_200, 3_000),
    // Broken prices never reach a chart.
    day('20261214', 10_000, 1_000, { high: 9_000 }),
    day('20261213', 10_000, 1_000, { open: null }),
    // A stale "today" row in the history is replaced by the live bar.
    day(TODAY, 1, 1),
  ]
  const candles = dailyCandles(history, TODAY, day(TODAY, 10_500, 4_000, { tradeValue: 4.2e7 }))
  assert.deepEqual(
    candles.map((candle) => candle.time),
    ['20261215', '20261217', TODAY],
  )
  // Past values are volume × average price; today's is the reported one.
  assert.equal(candles[0].value, 1_000 * 10_000)
  assert.equal(candles[0].estimated, true)
  assert.equal(candles[2].value, 4.2e7)
  assert.equal(candles[2].estimated, false)
  // Without a reported value, today's is estimated too.
  const estimated = dailyCandles([], TODAY, day(TODAY, 10_500, 4_000))
  assert.equal(estimated[0].value, 4_000 * 10_500)
  assert.equal(estimated[0].estimated, true)
  // Yesterday's live bar is not today's.
  assert.equal(dailyCandles([], TODAY, day('20261217', 10_500)).length, 0)
})

test('monthly and 3-minute candles add up their parts', () => {
  const daily = dailyCandles(
    [
      day('20261027', 1000, 10),
      day('20261130', 1100, 20, { high: 3000 }),
      day('20261201', 1200, 30, { low: 500 }),
    ],
    TODAY,
    day(TODAY, 1300, 40, { tradeValue: 9_999 }),
  )
  const months = monthlyCandles(daily)
  assert.deepEqual(
    months.map(({ time, open, high, low, close, volume }) => ({
      time,
      open,
      high,
      low,
      close,
      volume,
    })),
    [
      { time: '202610', open: 1000, high: 1100, low: 900, close: 1000, volume: 10 },
      { time: '202611', open: 1100, high: 3000, low: 1000, close: 1100, volume: 20 },
      { time: '202612', open: 1200, high: 1400, low: 500, close: 1300, volume: 70 },
    ],
  )
  // December: an estimated day plus today's reported value.
  assert.equal(months[2].value, 30 * ((1200 + 1300 + 500 + 1200) / 4) + 9_999)
  assert.equal(months[2].estimated, true)

  const bars = [
    minute('09:00', 1000, 10),
    minute('09:01', 1010, 20),
    minute('09:02', 1005, 30, { low: 900 }),
    minute('09:03', 1020, 40, { complete: false }),
  ]
  const candles = minuteCandles(bars)
  assert.deepEqual(
    candles.map((candle) => [candle.time, candle.open, candle.high, candle.low, candle.close]),
    [
      ['202612180900', 990, 1010, 900, 1005],
      ['202612180903', 1010, 1020, 1010, 1020],
    ],
  )
  // Each minute counts volume × its own average price.
  const average = (bar: MinuteBar) => (bar.open + bar.high + bar.low + bar.close) / 4
  assert.equal(
    candles[0].value,
    10 * average(bars[0]) + 20 * average(bars[1]) + 30 * average(bars[2]),
  )
  assert.equal(candles[0].forming, undefined)
  assert.equal(candles[1].forming, true)
})

test('trade value: today against the year before it and the highest 3 minutes', () => {
  const history = [
    // Older than a year: ignored even though it is the largest.
    day(shiftDate(TODAY, -400), 10_000, 900_000),
    day(shiftDate(TODAY, -300), 10_000, 200_000),
    day(shiftDate(TODAY, -10), 10_000, 50_000),
  ]
  const candles = dailyCandles(history, TODAY, day(TODAY, 10_000, 30_000, { tradeValue: 1.5e9 }))
  const minutes = minuteCandles([
    minute('09:00', 1000, 1000),
    minute('09:03', 1000, 5000),
    minute('09:05', 1000, 5000),
    minute('09:06', 1000, 100),
  ])
  const summary = summarizeTradeValue({ days: candles, day: TODAY, current: 1e9, minutes })
  assert.equal(summary.current, 1e9)
  assert.deepEqual(summary.yearHigh, {
    value: 200_000 * 10_000,
    date: shiftDate(TODAY, -300),
    estimated: true,
  })
  assert.deepEqual(summary.peak, {
    value: minutes[1].value,
    time: '202612180903',
    size: 3,
    day: TODAY,
  })
  assert.deepEqual(tradeValueLines(summary), [
    '거래대금 10억원 · 1년 최고 대비 50%',
    `1년 최고 거래대금 20억원(추정) · ${shiftDate(TODAY, -300).slice(2, 4)}.${shiftDate(TODAY, -300).slice(4, 6)}.${shiftDate(TODAY, -300).slice(6)}`,
    '3분봉 최고 거래대금 995만원(추정) · 09:03~09:06',
  ])
  // Without a quote, today's live bar gives the value; beating the year is called out.
  const record = summarizeTradeValue({ days: candles, day: TODAY, minutes: [] })
  assert.equal(record.current, 1.5e9)
  assert.equal(record.peak, undefined)
  assert.match(tradeValueLines(record)[0], /^거래대금 15억원 · 1년 최고 대비 75%$/)
  const beaten = summarizeTradeValue({ days: candles, day: TODAY, current: 3e9, minutes: [] })
  assert.match(tradeValueLines(beaten)[0], /대비 150% \(1년 최고 경신\)$/)
  // Minutes of an earlier day say which day they are.
  const friday = summarizeTradeValue({
    days: candles,
    day: '20261221',
    current: 1e9,
    minutes: minuteCandles([{ ...minute('09:03', 1000, 5000), time: '20261218090300' }]),
  })
  assert.match(tradeValueLines(friday).at(-1) ?? '', /· 12\.18 09:03~09:06$/)
  assert.deepEqual(tradeValueLines({ day: TODAY }), [])

  assert.equal(money(1.234e12), '1.23조원')
  assert.equal(money(1.2345e11), '1,235억원')
  assert.equal(money(7.64e9), '76.4억원')
  assert.equal(money(5.3e7), '5,300만원')
  assert.equal(money(900), '900원')
})

test('the alert charts: 150 days, up to 150 months and every 3 minutes of the day', () => {
  const history = days(400)
  const candles = dailyCandles(history, TODAY, day(TODAY, 20_000, 10, { tradeValue: 1e8 }))
  const minutes = minuteCandles(
    Array.from({ length: 30 }, (_, index) =>
      minute(`09:${String(index).padStart(2, '0')}`, 1000 + index, 100),
    ),
  )
  const charts = alertCharts({
    symbol: '086520',
    name: '에코프로',
    days: candles,
    minutes,
    previousClose: 990,
    now: NOW,
  })
  assert.deepEqual(
    charts.map((chart) => chart.file),
    ['086520-daily.png', '086520-monthly.png', '086520-3min.png'],
  )
  const [daily, monthly, three] = charts
  assert.equal(daily.spec.candles.length, 150)
  assert.equal(daily.spec.candles.at(-1)?.time, TODAY)
  assert.equal(daily.title, '에코프로 일봉 150개')
  // The averages are computed on the whole history, so the first visible ones are complete.
  const average = daily.spec.averages?.find((item) => item.period === 120)
  assert.equal(average?.values.length, 150)
  assert.ok(average?.values.every((value) => value !== null))
  // 401 days span 14 months: fewer than 150 is what there is.
  assert.equal(monthly.spec.candles.length, 14)
  assert.equal(monthly.title, '에코프로 월봉 14개')
  assert.equal(three.spec.candles.length, 10)
  assert.equal(three.spec.reference?.price, 990)
  assert.equal(three.spec.base, 990)
  assert.equal(three.title, '에코프로 3분봉 12.18 (10개)')
  // The 3-minute peak is marked.
  assert.equal(three.spec.mark?.index, 9)

  // A long history is cut to 150 months.
  const long = dailyCandles(
    Array.from({ length: 200 }, (_, index) =>
      day(`${2000 + Math.floor(index / 12)}${String((index % 12) + 1).padStart(2, '0')}15`, 10_000),
    ),
    TODAY,
  )
  const [, months] = alertCharts({ symbol: 'A', name: 'A', days: long, minutes: [], now: NOW })
  assert.equal(months.spec.candles.length, 150)
  assert.equal(months.spec.candles.at(-1)?.time, '201608')

  // Nothing to draw, nothing to send.
  assert.deepEqual(alertCharts({ symbol: 'A', name: 'A', days: [], minutes: [], now: NOW }), [])
  assert.deepEqual(
    alertCharts({ symbol: 'A', name: 'A', days: [], minutes, now: NOW }).map((item) => item.file),
    ['A-3min.png'],
  )
})

test('chart SVGs draw every candle and escape what they print', () => {
  const candles: ChartCandle[] = Array.from({ length: 12 }, (_, index) => ({
    time: `202612${String(index + 1).padStart(2, '0')}`,
    open: 100 + index,
    high: 110 + index,
    low: 90 + index,
    close: index % 2 ? 105 + index : 95 + index,
    volume: 10,
    value: 1000 * (index + 1),
    estimated: true,
  }))
  const svg = chartSvg({
    interval: 'day',
    name: '<script>alert(1)</script> & "주"',
    symbol: '086520',
    label: '일봉 12개',
    candles,
    averages: movingAverages(candles, [5]),
    mark: { index: 11, label: '최대 <1>' },
    changeLabel: '전일 대비',
    stamp: '2026.12.18 10:30 기준',
  })
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1200 675"/)
  assert.doesNotMatch(svg, /<script/)
  assert.match(svg, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;주&quot;/)
  assert.match(svg, /최대 &lt;1&gt;/)
  // A wick and a body per candle plus a trade-value bar.
  assert.equal(svg.match(/<line [^>]*stroke-width="1"/g)?.length, 12)
  assert.equal(svg.match(/opacity="0.45"/g)?.length, 11)
  assert.match(svg, /stroke="#c0369f"/)
  assert.match(svg, /거래대금 \(추정 포함\)/)
  // 116 against the previous close of 105.
  assert.match(svg, /\+10\.48% · 전일 대비/)
  assert.match(chartSvg({ ...minimal(), candles: [] }), /데이터 없음/)
})
function minimal() {
  return {
    interval: 'minute' as const,
    name: 'A',
    symbol: 'A',
    label: '',
    candles: [] as ChartCandle[],
    changeLabel: '',
    stamp: '',
  }
}

test('a stock snapshot reads the caches, draws three charts and survives what is missing', async () => {
  const queries: Record<string, unknown>[] = []
  const rendered: string[] = []
  const minuteDays: string[] = []
  let minuteBars: Record<string, MinuteBar[]> = {
    [TODAY]: [minute('09:00', 10_100, 1000), minute('09:03', 10_200, 3000)],
  }
  let failOn = ''
  const result = (data: DailyBar[]) => ({ data }) as unknown as DailyResult
  const snapshots = new StockSnapshots({
    daily: {
      query: async (input) => {
        const query = input as Record<string, unknown>
        queries.push(query)
        if (query.kind === 'history') return result(days(300))
        if (query.kind === 'today') return result([day(TODAY, 10_200, 5000, { tradeValue: 5e10 })])
        return result([])
      },
    },
    quote: (code) =>
      ({
        code,
        name: '에코프로',
        price: 10_200,
        ratio: 2,
        tradeValue: 6e10,
        quoteAt: new Date(NOW).toISOString(),
      }) as StockQuote,
    minutes: (_code, value) => {
      minuteDays.push(value)
      return minuteBars[value] ?? []
    },
    render: async (svg) => {
      if (failOn && svg.includes(failOn)) throw new Error('render failed')
      rendered.push(svg)
      return new Uint8Array([rendered.length])
    },
    now: () => NOW,
  })
  const first = await snapshots.take('086520')
  assert.deepEqual(
    first.images?.map((image) => [image.name, image.title, image.data[0]]),
    [
      ['086520-daily.png', '에코프로 일봉 150개', 1],
      ['086520-monthly.png', '에코프로 월봉 11개', 2],
      ['086520-3min.png', '에코프로 3분봉 12.18 (2개)', 3],
    ],
  )
  assert.match(first.lines?.[0] ?? '', /^거래대금 600억원 · 1년 최고 대비 /)
  assert.match(first.lines?.at(-1) ?? '', /^3분봉 최고 거래대금 .+ · 09:03~09:06$/)
  // The previous close comes from the quote's change.
  assert.match(rendered[2], /전일 종가 10,000/)
  assert.equal(queries.filter((query) => query.kind === 'history').length, 1)

  // History is reused for a while; a chart that cannot be drawn is left out.
  failOn = '월봉'
  const second = await snapshots.take('086520')
  assert.equal(queries.filter((query) => query.kind === 'history').length, 1)
  assert.deepEqual(
    second.images?.map((image) => image.name),
    ['086520-daily.png', '086520-3min.png'],
  )

  // Before the open the latest stored day within a week stands in.
  failOn = ''
  minuteBars = {
    '20261216': [{ ...minute('10:00', 10_000, 10), time: '20261216100000' }],
  }
  minuteDays.length = 0
  const early = await snapshots.take('086520')
  assert.deepEqual(minuteDays, ['20261218', '20261217', '20261216'])
  assert.equal(early.images?.at(-1)?.title, '에코프로 3분봉 12.16 (1개)')
  minuteBars = {}
  const none = await snapshots.take('086520')
  assert.deepEqual(
    none.images?.map((image) => image.name),
    ['086520-daily.png', '086520-monthly.png'],
  )
})
