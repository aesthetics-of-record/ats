import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dailyCandles, minuteCandles, summarizeTradeValue } from '../src/main/stock-charts.ts'
import { computeDailyStats, peakTradeValue } from '../src/main/watch-market.ts'
import type { DailyBar } from '../src/shared/daily-bars.ts'
import type { MinutePeak, WatchDailyStats } from '../src/shared/market-context.ts'
import { checkReadyBuy, parseReadyBuyLimits } from '../src/shared/ready-buy.ts'
import type { StockQuote } from '../src/shared/stock-cache.ts'
import {
  DEFAULT_TRADING_SETTINGS,
  orderRuleViolation,
  SYMBOL_SCOPES,
} from '../src/shared/trading-settings.ts'

const day = '20261218'
const at = '2026-12-18T09:35:12+09:00'
const now = Date.parse(at)
const code = '005930'
const stock = { symbol: code, buyLimits: { yearPercent: 50, peakEok: 35.5 } }
const quote = {
  code,
  quoteAt: at,
  collectedAt: at,
  tradeValue: 1,
  volume: 500_000,
  volumeBasis: 'KRX_NXT',
  tradeValueBasis: 'KRX_NXT',
} as StockQuote
const stats: WatchDailyStats = {
  code,
  computedAt: at,
  state: 'ready',
  includesToday: false,
  maxVolume3y: { volume: 1_000_000, date: '20261217' },
}
const peak: MinutePeak = { size: 3, checkedAt: at, time: `${day}0903`, value: 35.5e8 }

test('both daily buy limits must be positive, finite, exact to two places and explicitly supplied', () => {
  for (const input of [null, {}, undefined, { yearPercent: 50 }, { peakEok: 30 }, [], '30']) {
    assert.throws(() => parseReadyBuyLimits(input), /당일 매수 조건/)
  }
  for (const invalid of [0, -1, 0.001, 1000001, NaN, Infinity, '1', false]) {
    assert.throws(() => parseReadyBuyLimits({ ...stock.buyLimits, yearPercent: invalid }))
    assert.throws(() => parseReadyBuyLimits({ ...stock.buyLimits, peakEok: invalid }))
  }
  const limits = { yearPercent: 102.01, peakEok: 0.01 }
  assert.deepEqual(parseReadyBuyLimits(limits), limits)
})

test('exact thresholds pass, neither condition is optional and rounded display values never qualify', () => {
  const result = checkReadyBuy(stock, quote, stats, peak, now)
  assert.equal(result.status, 'passed')
  assert.equal(result.yearPercent, 50)
  assert.equal(result.peakEok, 35.5)
  const lowDaily = checkReadyBuy(
    stock,
    { ...quote, volume: 499_999, tradeValue: 9999e8 },
    stats,
    peak,
    now,
  )
  assert.equal(lowDaily.status, 'below')
  assert.match(lowDaily.reason, /3년 최고 거래량 대비/)
  const lowPeak = checkReadyBuy(stock, quote, stats, { ...peak, value: 35.5e8 - 1 }, now)
  assert.equal(lowPeak.status, 'below')
  assert.match(lowPeak.reason, /3분봉 최고/)
  assert.equal(checkReadyBuy({ symbol: code }, quote, stats, peak, now).status, 'unset')
  assert.equal(
    checkReadyBuy(
      { ...stock, buyLimits: { yearPercent: 120, peakEok: 1 } },
      { ...quote, volume: 1_200_000, tradeValue: null },
      stats,
      peak,
      now,
    ).status,
    'passed',
  )
})

test('a saved percentage uses shares even when the most expensive day has fewer shares', () => {
  const limits = parseReadyBuyLimits({ yearPercent: 55, peakEok: 35.5 })
  const history = [
    { date: '20241125', open: 10, high: 10, low: 10, close: 10, volume: 2_000_000 },
    { date: '20261217', open: 10000, high: 10000, low: 10000, close: 10000, volume: 1_000_000 },
  ] as DailyBar[]
  const daily = { ...stats, ...computeDailyStats(history, undefined, day) }
  const evaluate = (volume: number) =>
    checkReadyBuy(
      { symbol: code, buyLimits: limits },
      { ...quote, volume, tradeValue: null },
      daily,
      peak,
      now,
    )
  assert.equal(evaluate(1_099_999).status, 'below')
  assert.equal(evaluate(1_100_000).status, 'passed')
  assert.equal(evaluate(2_500_000).yearPercent, 125)
  assert.equal(evaluate(0).yearPercent, 0)
  const noHistory = computeDailyStats([], undefined, day)
  assert.equal(
    checkReadyBuy(stock, quote, { ...stats, maxVolume3y: noHistory.maxVolume3y }, peak, now).status,
    'pending',
  )
})

test('no carry from the preceding session, missing or invalid market data, or another symbol', () => {
  const yesterday = '2026-12-17T15:30:00+09:00'
  for (const changed of [
    { quoteAt: yesterday },
    { collectedAt: yesterday },
    { code: '000660' },
    { quoteAt: null },
    { volume: null },
    { volume: Infinity },
    { volume: -1 },
  ]) {
    assert.equal(checkReadyBuy(stock, { ...quote, ...changed }, stats, peak, now).status, 'pending')
  }
  assert.equal(
    checkReadyBuy(stock, quote, { ...stats, computedAt: yesterday }, peak, now).status,
    'pending',
  )
  assert.equal(
    checkReadyBuy(stock, quote, { ...stats, code: '000660' }, peak, now).status,
    'pending',
  )
  assert.equal(
    checkReadyBuy(stock, quote, { ...stats, state: 'pending' }, peak, now).status,
    'pending',
  )
  assert.equal(
    checkReadyBuy(
      stock,
      quote,
      { ...stats, maxVolume3y: { volume: 0, date: '20261217' } },
      peak,
      now,
    ).status,
    'pending',
  )
  for (const date of ['20231217', day, '20261219', '20261300']) {
    assert.equal(
      checkReadyBuy(stock, quote, { ...stats, maxVolume3y: { volume: 1, date } }, peak, now).status,
      'pending',
    )
  }
  for (const changed of [
    { size: 5 },
    { time: '202612170933' },
    { time: `${day}0936` },
    { time: `${day}0902` },
    { value: NaN },
    { checkedAt: '' },
    { checkedAt: yesterday },
  ]) {
    assert.equal(checkReadyBuy(stock, quote, stats, { ...peak, ...changed }, now).status, 'pending')
  }
  assert.equal(
    checkReadyBuy(stock, quote, stats, peak, Date.parse('2026-12-18T15:00:00Z')).status,
    'pending',
  )
  const premarket = {
    ...quote,
    quoteAt: yesterday,
    afterHours: { price: 10000, ratio: 5, quoteAt: at },
  }
  assert.equal(checkReadyBuy(stock, premarket, stats, peak, now).status, 'passed')
  assert.equal(
    checkReadyBuy(stock, { ...premarket, volumeBasis: 'KRX' }, stats, peak, now).status,
    'pending',
  )
})

test('three-year volume excludes the current bar and invalid candles, while the minute peak matches charts', () => {
  const bar = (date: string, volume: number) =>
    ({ date, open: 10000, high: 11000, low: 9000, close: 10000, volume }) as DailyBar
  const history = [
    bar('20231217', 9e7),
    bar('20231218', 7e7),
    { ...bar('20241218', 8e7), provisional: true },
    { ...bar('20241219', 8e7), high: 10 },
    bar('20251218', 1e7),
    bar('20261120', 5e6),
    { ...bar('20261217', 8e7), quality: 'provider-inconsistent' as const },
    bar(day, 9e7),
  ]
  const minutes = ['090200', '090300', '090400', '090500', '090600'].map((clock, index) => ({
    time: day + clock,
    open: 10000,
    high: 11000,
    low: 9000,
    close: 10000,
    volume: [300000, 150000, 100000, 105000, 300000][index],
    complete: index !== 4,
  }))
  const records = computeDailyStats(history, bar(day, 9e7), day)
  const highest = peakTradeValue(minutes)
  const chart = summarizeTradeValue({
    day,
    days: dailyCandles(history, day),
    minutes: minuteCandles(minutes),
    current: quote.tradeValue,
  })
  assert.deepEqual(records.maxVolume3y, { date: '20231218', volume: 7e7 })
  const check = checkReadyBuy(stock, { ...quote, volume: 9e7 }, { ...stats, ...records }, peak, now)
  assert.equal(check.yearPercent, (9e7 * 100) / 7e7)
  assert.equal(check.status, 'passed')
  assert.equal(chart.yearHigh?.date, '20251218')
  assert.deepEqual(highest, { time: `${day}0903`, value: 35.5e8 })
  assert.equal(highest?.value, chart.peak?.value)
})

test('ready stocks need both daily thresholds under every buy scope, other stocks and sells keep their original scope', () => {
  for (const scope of SYMBOL_SCOPES) {
    const settings = { ...DEFAULT_TRADING_SETTINGS, symbols: { buy: scope, sell: 'any' as const } }
    const watch = {
      stocks: [code, '000660'],
      ready: [code],
      rationaleAt: () => 'O' as const,
      candidates: [],
    }
    const check = (value?: number) => ({
      ...watch,
      readyBuy: () => checkReadyBuy(stock, { ...quote, volume: value ?? null }, stats, peak, now),
    })
    assert.equal(orderRuleViolation(settings, 'buy', code, watch, now)?.code, 'READY_BUY_PENDING')
    assert.equal(orderRuleViolation(settings, 'buy', code, check(), now)?.code, 'READY_BUY_PENDING')
    assert.equal(
      orderRuleViolation(settings, 'buy', code, check(499_999), now)?.code,
      'READY_BUY_REQUIRED',
    )
    assert.equal(orderRuleViolation(settings, 'buy', code, check(500_000), now), undefined)
    assert.equal(orderRuleViolation(settings, 'sell', code, check(499_999), now), undefined)
    assert.equal(
      orderRuleViolation(settings, 'buy', '000660', watch, now)?.code,
      scope === 'ready' ? 'SYMBOL_NOT_ALLOWED' : undefined,
    )
  }
})

test('only explicit disablement lifts daily limits, not missing data or incomplete configuration', () => {
  for (const enabled of [null, 0, 'false', {}, 1])
    assert.throws(() => parseReadyBuyLimits({ ...stock.buyLimits, enabled }))
  assert.throws(() => parseReadyBuyLimits({ enabled: true }))
  assert.throws(() => parseReadyBuyLimits({ enabled: false, yearPercent: 10 }))
  const watch = { ready: [code], rationaleAt: () => 'O' as const, stocks: [code], candidates: [] }
  for (const pair of [{}, { ...stock.buyLimits }]) {
    const limits = parseReadyBuyLimits({ ...pair, enabled: false })
    assert.deepEqual(limits, { ...pair, enabled: false })
    const readyBuy = () =>
      checkReadyBuy({ symbol: code, buyLimits: limits }, undefined, undefined, undefined, now)
    assert.equal(readyBuy().status, 'disabled')
    for (const decision of ['X', undefined, 'prior'] as const) {
      const unapproved = { ...watch, readyBuy, rationaleAt: () => decision }
      assert.match(
        orderRuleViolation(DEFAULT_TRADING_SETTINGS, 'buy', code, unapproved, now)?.message ?? '',
        /오늘의 명분/,
      )
      assert.equal(
        orderRuleViolation(DEFAULT_TRADING_SETTINGS, 'sell', code, unapproved, now),
        undefined,
      )
    }
    assert.equal(
      orderRuleViolation(DEFAULT_TRADING_SETTINGS, 'buy', code, { ...watch, readyBuy }, now),
      undefined,
    )
    assert.equal(
      orderRuleViolation(
        { ...DEFAULT_TRADING_SETTINGS, buyWindow: { enabled: true, start: '10:00', end: '11:00' } },
        'buy',
        code,
        { ...watch, readyBuy },
        now,
      )?.code,
      'BUY_OUTSIDE_WINDOW',
    )
  }
  assert.equal(checkReadyBuy(stock, undefined, undefined, undefined, now).status, 'pending')
})
