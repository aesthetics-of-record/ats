import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { TradingSettingsService } from '../src/main/trading-settings.ts'
import {
  automaticOrderQuantity,
  buildBuyWindow,
  buyLimitAmount,
  buyPeriods,
  DEFAULT_TRADING_SETTINGS,
  orderRuleViolation,
  parseTradingSettings,
  tradingRuleLines,
} from '../src/shared/trading-settings.ts'

test('auto quantity uses total assets at one percentage point below the strategy rate, floors by price and respects the asset cap', () => {
  const shares = automaticOrderQuantity
  assert.equal(shares(10_000_000, 12, 1_200_000n, '10000'), '110')
  assert.equal(shares(9_200_000, 12, 1_200_000n, '100900'), '10')
  assert.equal(shares(9_200_000, 12, 1_200_000n, '101900'), '9')
  assert.equal(shares(1_000_000, 12.1, 200_000n, '1000'), '111')
  assert.equal(shares(10_000_000, 12, 99_999n, '10000'), '9')
  assert.equal(shares(1_000, 12, 120n, '111'), '0')
  for (const percent of [0.1, 1]) assert.equal(shares(1_000_000, percent, 10_000n, '10'), '0')
  for (const totalAssets of [-200, 0]) assert.equal(shares(totalAssets, 12, 100n, '10'), '0')
  for (const totalAssets of [undefined, null, Number.NaN])
    assert.equal(shares(totalAssets, 12, 100n, '10'), '')
  assert.equal(shares(1_000_000, 12, undefined, '10'), '')
  assert.equal(shares(1_000_000, 12, 120_000n, '0'), '')
})

test('strategy settings validate the pyramiding ratio and order confirmation', () => {
  assert.deepEqual(parseTradingSettings(DEFAULT_TRADING_SETTINGS), DEFAULT_TRADING_SETTINGS)
  for (const maxBuyPercent of [0, 0.05, 100.1, 12.34, Number.NaN])
    assert.throws(() =>
      parseTradingSettings({
        ...DEFAULT_TRADING_SETTINGS,
        pyramiding: { enabled: true, maxBuyPercent },
      }),
    )
  assert.throws(() => parseTradingSettings({ pyramiding: { enabled: true, maxBuyPercent: 10 } }))
  assert.equal(buyLimitAmount(10_000_000n, 25), 2_500_000n)
  assert.equal(buyLimitAmount(10_000_001n, 12.5), 1_250_000n)
  assert.equal(buyLimitAmount(999n, 0.1), 0n)
})

test('strategy settings persist, and a damaged file falls back to safe defaults', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-strategy-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'trading-settings.json')
  const changes: number[] = []
  const service = new TradingSettingsService(file, (state) => changes.push(state.revision))
  await service.initialize()
  assert.equal(service.snapshot().pyramiding.enabled, false)
  assert.equal(service.snapshot().confirmOrders, true)
  await service.update({ pyramiding: { enabled: true, maxBuyPercent: 30 }, confirmOrders: false })
  assert.deepEqual(changes, [1])
  const restored = new TradingSettingsService(file)
  await restored.initialize()
  assert.deepEqual(restored.snapshot().pyramiding, { enabled: true, maxBuyPercent: 30 })
  assert.equal(restored.snapshot().confirmOrders, false)
  await assert.rejects(restored.update({ pyramiding: { enabled: true, maxBuyPercent: 0 } }))
  await writeFile(file, '{broken')
  const damaged = new TradingSettingsService(file)
  await damaged.initialize()
  assert.deepEqual(damaged.snapshot().pyramiding, DEFAULT_TRADING_SETTINGS.pyramiding)
  assert.ok((await readdir(directory)).some((name) => name.includes('.damaged-')))
})

test('multiple KST buy periods keep gaps closed, sort by time and survive reload', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-hours-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'trading-settings.json')
  const morning = { start: '09:00', end: '10:30' }
  const afternoon = { start: '15:00', end: '15:20' }
  const late = { start: '15:20', end: '15:25' }
  const service = new TradingSettingsService(file)
  await service.initialize()
  const buyWindow = { enabled: true, ...afternoon, additional: [late, morning] }
  await service.update({ ...DEFAULT_TRADING_SETTINGS, buyWindow })
  const restored = new TradingSettingsService(file)
  await restored.initialize()
  const settings = restored.snapshot()
  assert.deepEqual(buyPeriods(settings.buyWindow), [morning, afternoon, late])
  const reason = (clock: string, side: 'buy' | 'sell' = 'buy') =>
    orderRuleViolation(settings, side, '005930', undefined, Date.parse(`2026-12-21T${clock}+09:00`))
  for (const clock of ['09:00:00', '10:29:59', '15:00:00', '15:19:59', '15:20:00', '15:24:59'])
    assert.equal(reason(clock), undefined, clock)
  for (const clock of ['08:59:59', '10:30:00', '14:59:59', '15:25:00']) {
    assert.equal(reason(clock)?.code, 'BUY_OUTSIDE_WINDOW', clock)
    assert.equal(reason(clock, 'sell'), undefined, clock)
    assert.match(reason(clock)?.message ?? '', /09:00~10:30, 15:00~15:20, 15:20~15:25/)
  }
  assert.match(tradingRuleLines(settings).join(' '), /09:00~10:30, 15:00~15:20, 15:20~15:25/)
  for (const additional of [
    null,
    'bad',
    {},
    [null],
    [{ start: '', end: '15:00' }],
    [{ start: '12:00', end: '11:59' }],
    [{ start: '15:10', end: '16:00' }],
    [afternoon],
  ]) {
    await assert.rejects(restored.update({ ...settings, buyWindow: { ...buyWindow, additional } }))
    assert.deepEqual(restored.snapshot(), settings)
  }
  assert.throws(() => buildBuyWindow(true, []))
  assert.deepEqual(buildBuyWindow(true, [afternoon]), { enabled: true, ...afternoon })
  settings.buyWindow.enabled = false
  assert.equal(reason('14:59:59'), undefined)
})

test('order rules: older files get defaults, scopes and buy windows are validated', () => {
  // A file saved before the symbol and time rules existed keeps working.
  assert.deepEqual(
    parseTradingSettings({
      pyramiding: { enabled: true, maxBuyPercent: 30 },
      confirmOrders: false,
    }),
    {
      ...DEFAULT_TRADING_SETTINGS,
      pyramiding: { enabled: true, maxBuyPercent: 30 },
      confirmOrders: false,
    },
  )
  for (const symbols of [{ buy: 'all', sell: 'any' }, { buy: 'any' }, 'watchlist'])
    assert.throws(() => parseTradingSettings({ ...DEFAULT_TRADING_SETTINGS, symbols }))
  for (const buyWindow of [
    { enabled: true, start: '9:00', end: '09:10' },
    { enabled: true, start: '09:10', end: '09:00' },
    { enabled: true, start: '09:00', end: '09:00' },
    { enabled: 'yes', start: '09:00', end: '09:10' },
    { enabled: true, start: '24:00', end: '24:10' },
  ])
    assert.throws(() => parseTradingSettings({ ...DEFAULT_TRADING_SETTINGS, buyWindow }))
  for (const forceSell of [{ enabled: 'on' }, true, 'yes'])
    assert.throws(() => parseTradingSettings({ ...DEFAULT_TRADING_SETTINGS, forceSell }))
})

test('the old buy blackout becomes the equivalent buy window when one exists', () => {
  const { buyWindow: _window, forceSell: _force, ...old } = DEFAULT_TRADING_SETTINGS
  const migrate = (buyBlackout: unknown) => parseTradingSettings({ ...old, buyBlackout }).buyWindow
  // Blocked from late morning to the evening: buys are allowed in the morning only.
  assert.deepEqual(migrate({ enabled: true, start: '11:30', end: '23:30' }), {
    enabled: true,
    start: '00:00',
    end: '11:30',
  })
  // Blocked until after the open: buys are allowed for the rest of the day.
  assert.deepEqual(migrate({ enabled: true, start: '00:00', end: '09:10' }), {
    enabled: true,
    start: '09:10',
    end: '23:59',
  })
  // A mid-session blackout (or a disabled one) has no single-window equivalent.
  assert.deepEqual(
    migrate({ enabled: true, start: '09:00', end: '09:10' }),
    DEFAULT_TRADING_SETTINGS.buyWindow,
  )
  assert.deepEqual(
    migrate({ enabled: false, start: '11:30', end: '23:30' }),
    DEFAULT_TRADING_SETTINGS.buyWindow,
  )
  assert.equal(parseTradingSettings({ ...old, buyBlackout: {} }).forceSell.enabled, false)
})

test('order rules block symbols outside the chosen scope and buys outside the buy window', () => {
  const watch = {
    stocks: ['005930', '035720'],
    ready: ['035720'],
    rationaleAt: () => 'O' as const,
    candidates: ['000660'],
    readyBuy: () => ({ status: 'passed' as const, reason: '충족' }),
  }
  const at = (clock: string) => Date.parse(`2026-11-27T${clock}:00+09:00`)
  const rules = {
    symbols: { buy: 'watchlist', sell: 'watchlist-candidates' },
    buyWindow: { enabled: true, start: '09:10', end: '11:30' },
  } as const
  const check = (side: 'buy' | 'sell', symbol: string, clock = '10:00', scope = watch) =>
    orderRuleViolation(rules, side, symbol, scope, at(clock))?.code
  assert.equal(check('buy', '005930'), undefined)
  assert.equal(check('buy', '000660'), 'SYMBOL_NOT_ALLOWED')
  assert.match(
    orderRuleViolation(rules, 'buy', '000660', watch, at('10:00'))?.message ?? '',
    /관심종목만 매수할 수 있습니다/,
  )
  assert.equal(check('sell', '000660'), undefined)
  assert.equal(check('sell', '035420'), 'SYMBOL_NOT_ALLOWED')
  // Unknown watchlist data blocks scoped orders instead of letting them through.
  assert.equal(
    orderRuleViolation(rules, 'sell', '005930', undefined, at('10:00'))?.code,
    'SYMBOL_NOT_ALLOWED',
  )
  // Buy window: start inclusive, end exclusive; everything else is blocked. Sells are free.
  assert.equal(check('buy', '005930', '09:09'), 'BUY_OUTSIDE_WINDOW')
  assert.equal(check('buy', '005930', '09:10'), undefined)
  assert.equal(check('buy', '005930', '11:29'), undefined)
  assert.equal(check('buy', '005930', '11:30'), 'BUY_OUTSIDE_WINDOW')
  assert.equal(check('buy', '005930', '14:00'), 'BUY_OUTSIDE_WINDOW')
  assert.match(
    orderRuleViolation(rules, 'buy', '005930', watch, at('14:00'))?.message ?? '',
    /매수는 09:10~11:30에만 할 수 있습니다\(14:00\)/,
  )
  assert.equal(check('sell', '005930', '14:00'), undefined)
  assert.equal(
    orderRuleViolation(DEFAULT_TRADING_SETTINGS, 'buy', '999999', undefined, at('08:05')),
    undefined,
  )
  assert.deepEqual(tradingRuleLines(DEFAULT_TRADING_SETTINGS), [])
  // Forced selling is listed only when it has a buy rule to enforce.
  assert.deepEqual(
    tradingRuleLines({ ...DEFAULT_TRADING_SETTINGS, forceSell: { enabled: true } }),
    [],
  )
  const lines = tradingRuleLines({
    ...DEFAULT_TRADING_SETTINGS,
    ...rules,
    symbols: { ...rules.symbols },
    buyWindow: { ...rules.buyWindow },
    forceSell: { enabled: true },
  })
  assert.deepEqual(lines.slice(0, 3), [
    '매수 가능 종목: 관심종목만',
    '매도 가능 종목: 관심종목 + 오늘 후보군',
    '매수 가능 시간: 09:10~11:30 (그 외 시간 매수 금지)',
  ])
  assert.match(lines[3] ?? '', /^강제 매도: .*바로 매도/)
})

test('"ready only" lets orders through for the ready list alone', () => {
  const watch = {
    stocks: ['005930', '035720'],
    ready: ['035720'],
    rationaleAt: () => 'O' as const,
    candidates: ['000660'],
    readyBuy: () => ({ status: 'passed' as const, reason: '충족' }),
  }
  const at = Date.parse('2026-11-27T10:00:00+09:00')
  const rules = {
    symbols: { buy: 'ready', sell: 'watchlist' },
    buyWindow: { enabled: false, start: '09:00', end: '15:20' },
  } as const
  assert.equal(orderRuleViolation(rules, 'buy', '035720', watch, at), undefined)
  // On the watch list, but not cleared for trading.
  const blocked = orderRuleViolation(rules, 'buy', '005930', watch, at)
  assert.equal(blocked?.code, 'SYMBOL_NOT_ALLOWED')
  assert.match(
    blocked?.message ?? '',
    /준비된 종목만 매수할 수 있습니다\. 005930은\(는\) 준비된 종목에 없습니다/,
  )
  assert.equal(orderRuleViolation(rules, 'buy', '000660', watch, at)?.code, 'SYMBOL_NOT_ALLOWED')
  // A position in a stock moved back down can still be sold under a wider sell scope.
  assert.equal(orderRuleViolation(rules, 'sell', '005930', watch, at), undefined)
  // Unknown list data blocks the order.
  assert.equal(
    orderRuleViolation(rules, 'buy', '035720', undefined, at)?.code,
    'SYMBOL_NOT_ALLOWED',
  )
  assert.equal(
    parseTradingSettings({ ...DEFAULT_TRADING_SETTINGS, symbols: { buy: 'ready', sell: 'any' } })
      .symbols.buy,
    'ready',
  )
  assert.match(
    tradingRuleLines({ ...DEFAULT_TRADING_SETTINGS, symbols: { buy: 'ready', sell: 'any' } }).join(
      '\n',
    ),
    /준비된 종목/,
  )
})
