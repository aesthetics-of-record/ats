import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WidgetService, type WidgetWindow } from '../src/main/widget-service.ts'
import {
  averageLevel,
  brokerNumber,
  krxTick,
  latestKrxVi,
  orderBookLevels,
  percentage,
  staticViPrices,
  viAuctionPrice,
  viReference,
} from '../src/renderer/src/lib/market-format.ts'
import {
  isWidgetKind,
  koreaToday,
  parseWidgetCommand,
  type WidgetKind,
} from '../src/shared/widgets.ts'

test('widget windows are unique per type and docking or closing restores their shared state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-widgets-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const windows = new Map<WidgetKind, { window: WidgetWindow; closed: () => void }>()
  let focuses = 0
  let created = 0
  let settings = 0
  const file = join(directory, 'widgets.json')
  const service = new WidgetService(
    file,
    () => {},
    (kind, closed) => {
      created++
      const window = {
        focus: () => {
          focuses++
        },
        close: closed,
      }
      windows.set(kind, { window, closed })
      return window
    },
    () => {
      settings++
    },
  )
  await service.initialize()
  assert.equal(service.snapshot().venue, 'SOR')
  await writeFile(file, JSON.stringify({ symbol: '005930', name: '삼성전자', venue: 'KRX' }))
  await service.initialize()
  assert.equal(service.snapshot().venue, 'SOR')
  await service.command({ type: 'detach', kind: 'orderbook' })
  await service.command({ type: 'detach', kind: 'orderbook' })
  await service.command({ type: 'detach', kind: 'account' })
  assert.equal(created, 2)
  assert.equal(focuses, 1)
  await service.command({ type: 'select', symbol: '000660', name: 'SK하이닉스', venue: 'NXT' })
  await service.command({ type: 'date', date: '20261109' })
  assert.equal(service.snapshot().symbol, '000660')
  assert.equal(service.snapshot().venue, 'NXT')
  assert.equal(service.snapshot().date, '20261109')
  await service.command({ type: 'dock', kind: 'orderbook' })
  assert.deepEqual(service.snapshot().detached, ['account'])
  const oldWindow = windows.get('orderbook')
  await service.command({ type: 'detach', kind: 'orderbook' })
  oldWindow?.closed()
  assert.ok(service.snapshot().detached.includes('orderbook'))
  await service.command({ type: 'dock', kind: 'orderbook' })
  windows.get('account')?.closed()
  assert.deepEqual(service.snapshot().detached, [])
  await service.command({ type: 'settings' })
  assert.equal(settings, 1)
  await service.flush()
  assert.equal(JSON.parse(await readFile(file, 'utf8')).symbol, '000660')
  const restored = new WidgetService(
    file,
    () => {},
    () => {
      throw new Error('must not restore windows')
    },
    () => {},
  )
  await restored.initialize()
  assert.equal(restored.snapshot().symbol, '000660')
  assert.equal(restored.snapshot().venue, 'NXT')
  assert.equal(restored.snapshot().date, koreaToday())
  assert.deepEqual(restored.snapshot().detached, [])
})

test('widget commands accept only known windows and validated stock/date selections', () => {
  assert.equal(isWidgetKind('constructor'), false)
  assert.throws(() => parseWidgetCommand({ type: 'detach', kind: '../account' }))
  assert.throws(() => parseWidgetCommand({ type: 'select', symbol: '005930;echo', venue: 'KRX' }))
  assert.throws(() => parseWidgetCommand({ type: 'date', date: '20260230' }))
  assert.deepEqual(parseWidgetCommand({ type: 'select', symbol: '005930', venue: 'KRX' }), {
    type: 'select',
    symbol: '005930',
    venue: 'KRX',
    name: '',
  })
})

test('financial formatting preserves large integers, missing values and percentage units', () => {
  assert.equal(brokerNumber('9007199254740993123'), '9,007,199,254,740,993,123')
  assert.equal(brokerNumber('-000071000', true), '71,000')
  assert.equal(brokerNumber('-000100.20'), '−100.20')
  assert.equal(brokerNumber(''), '—')
  assert.equal(brokerNumber(undefined), '—')
  assert.equal(percentage('1.25'), '1.25%')
  assert.equal(percentage('-1.50'), '−1.50%')
  assert.equal(percentage(null), '—')
})

test('orderbook maps first, second, third and tenth levels without inventing missing quotes', () => {
  const levels = orderBookLevels({
    sel_fpr_bid: '+71000',
    sel_fpr_req: '123',
    sel_2th_pre_bid: '+71100',
    sel_2th_pre_req: '124',
    sel_10th_pre_bid: '71900',
    buy_fpr_bid: '70900',
    buy_3th_pre_req: '456',
  })
  assert.equal(levels.length, 20)
  assert.equal(levels[0].price, '71900')
  assert.equal(levels[8].quantity, '124')
  assert.equal(levels[9].price, '+71000')
  assert.equal(levels[10].price, '70900')
  assert.equal(levels[12].quantity, '456')
  assert.equal(levels[19].price, undefined)
})

test('all twenty quotes use ka10004 field names, including 2th and 3th on both sides', () => {
  // Field names from Kiwoom's official ka10004 example:
  // https://github.com/Kiwoom-Securities/Kiwoom-REST-API/blob/main/examples/국내주식/시세/get_domestic_stock_quote.py
  const data = {
    sel_fpr_bid: '+197300',
    sel_fpr_req: '1565',
    sel_2th_pre_bid: '+197400',
    sel_2th_pre_req: '2002',
    sel_3th_pre_bid: '+197500',
    sel_3th_pre_req: '2003',
    sel_4th_pre_bid: '+197600',
    sel_4th_pre_req: '1218',
    sel_5th_pre_bid: '+197700',
    sel_5th_pre_req: '1957',
    sel_6th_pre_bid: '+197800',
    sel_6th_pre_req: '914',
    sel_7th_pre_bid: '+197900',
    sel_7th_pre_req: '1370',
    sel_8th_pre_bid: '+198000',
    sel_8th_pre_req: '5041',
    sel_9th_pre_bid: '+198100',
    sel_9th_pre_req: '1068',
    sel_10th_pre_bid: '+198200',
    sel_10th_pre_req: '403',
    buy_fpr_bid: '-197200',
    buy_fpr_req: '3038',
    buy_2th_pre_bid: '-197100',
    buy_2th_pre_req: '3002',
    buy_3th_pre_bid: '-197000',
    buy_3th_pre_req: '3003',
    buy_4th_pre_bid: '-196900',
    buy_4th_pre_req: '2938',
    buy_5th_pre_bid: '-196800',
    buy_5th_pre_req: '3575',
    buy_6th_pre_bid: '-196700',
    buy_6th_pre_req: '1737',
    buy_7th_pre_bid: '-196600',
    buy_7th_pre_req: '3320',
    buy_8th_pre_bid: '-196500',
    buy_8th_pre_req: '6222',
    buy_9th_pre_bid: '-196400',
    buy_9th_pre_req: '4765',
    buy_10th_pre_bid: '-196300',
    buy_10th_pre_req: '1662',
  }
  const rows = orderBookLevels(data)
  assert.deepEqual(
    rows.map((row) => brokerNumber(row.price, true)),
    [
      '198,200',
      '198,100',
      '198,000',
      '197,900',
      '197,800',
      '197,700',
      '197,600',
      '197,500',
      '197,400',
      '197,300',
      '197,200',
      '197,100',
      '197,000',
      '196,900',
      '196,800',
      '196,700',
      '196,600',
      '196,500',
      '196,400',
      '196,300',
    ],
  )
  assert.deepEqual(
    rows.map((row) => row.quantity),
    [
      '403',
      '1068',
      '5041',
      '1370',
      '914',
      '1957',
      '1218',
      '2003',
      '2002',
      '1565',
      '3038',
      '3002',
      '3003',
      '2938',
      '3575',
      '1737',
      '3320',
      '6222',
      '4765',
      '1662',
    ],
  )
})

test('the average cost dot goes on the nearest shown price, or points outside the book', () => {
  // 20 levels from 100,000 to 101,900 in 100-won ticks, as the order book lists them.
  const prices = Array.from({ length: 20 }, (_, i) => 101_900 - i * 100)
  assert.deepEqual(averageLevel(prices, 100_640), { price: 100_600, position: 'inside' })
  assert.deepEqual(averageLevel(prices, 100_660), { price: 100_700, position: 'inside' })
  // Within half a tick of the edges still marks the edge level.
  assert.deepEqual(averageLevel(prices, 99_960), { price: 100_000, position: 'inside' })
  assert.deepEqual(averageLevel(prices, 99_940), { price: undefined, position: 'below' })
  assert.deepEqual(averageLevel(prices, 102_000), { price: undefined, position: 'above' })
  // No holding, or an empty book: no dot.
  assert.deepEqual(averageLevel(prices, null), { price: undefined, position: undefined })
  assert.deepEqual(averageLevel([0, Number.NaN], 100_000), {
    price: undefined,
    position: undefined,
  })
})

test('static VI prices are 10% from the last auction price, rounded to valid ticks', () => {
  assert.deepEqual(
    [1_999, 2_000, 4_999, 5_000, 19_999, 20_000, 49_950, 50_000, 199_900, 200_000, 500_000].map(
      krxTick,
    ),
    [1, 5, 5, 10, 10, 50, 50, 100, 100, 500, 1_000],
  )
  // Exactly 10% stays on the price; otherwise up rounds up and down rounds down.
  assert.deepEqual(staticViPrices(100_000), { up: 110_000, down: 90_000 })
  assert.deepEqual(staticViPrices(100_500), { up: 110_600, down: 90_400 })
  assert.deepEqual(staticViPrices(1_234), { up: 1_358, down: 1_110 })
  // The tick of the trigger price, not the reference, decides (crossing 50,000 and 5,000).
  assert.deepEqual(staticViPrices(45_455), { up: 50_100, down: 40_900 })
  assert.deepEqual(staticViPrices(5_500), { up: 6_050, down: 4_950 })
  assert.equal(staticViPrices(0), undefined)
  assert.equal(staticViPrices(null), undefined)

  const response = {
    motn_stk: [
      {
        stk_cd: '005930',
        stex_tp: 'NXT',
        trde_cntr_proc_time: '101500',
        virelis_time: '101700',
        motn_pric: '99000',
      },
      {
        stk_cd: '005930',
        stex_tp: 'KRX',
        trde_cntr_proc_time: '093000',
        virelis_time: '093215',
        motn_pric: '+110600',
        viaplc_tp: '정적',
      },
      {
        stk_cd: '005930',
        stex_tp: 'KRX',
        trde_cntr_proc_time: '091000',
        virelis_time: '091210',
        motn_pric: '104000',
      },
      {
        stk_cd: '000660',
        stex_tp: 'KRX',
        trde_cntr_proc_time: '100000',
        virelis_time: '',
        motn_pric: '200000',
      },
    ],
  }
  const vi = latestKrxVi(response, '005930')
  assert.deepEqual(vi, { time: '093000', release: '093215', price: 110_600, kind: '정적' })
  assert.equal(latestKrxVi(response, '000660')?.release, null)
  assert.equal(latestKrxVi({}, '005930'), undefined)

  // The auction is the first bar with volume at or after the release minute.
  const chart = {
    stk_min_pole_chart_qry: [
      { cntr_tm: '20261127093300', open_pric: '+111200', trde_qty: '900' },
      { cntr_tm: '20261127093200', open_pric: '+111000', trde_qty: '5000' },
      { cntr_tm: '20261127093100', open_pric: '+110600', trde_qty: '0' },
      { cntr_tm: '20261127092900', open_pric: '+110500', trde_qty: '700' },
      { cntr_tm: '20261126093200', open_pric: '+90000', trde_qty: '700' },
    ],
  }
  assert.equal(viAuctionPrice(chart, '20261127', '093215'), 111_000)
  assert.equal(viAuctionPrice(chart, '20261127', '094000'), undefined)

  // Reference: VI auction > KRX open > previous close; none while a VI is in force.
  const base = { previousClose: 100_000, krxOpen: 100_500 }
  assert.deepEqual(viReference({ ...base, now: '085000', krxOpen: undefined }), {
    state: 'ready',
    price: 100_000,
    basis: 'close',
  })
  assert.deepEqual(viReference({ ...base, now: '092000' }), {
    state: 'ready',
    price: 100_500,
    basis: 'open',
  })
  assert.deepEqual(viReference({ ...base, vi, now: '093100' }), { state: 'active' })
  assert.deepEqual(viReference({ ...base, vi, now: '093300' }), { state: 'pending' })
  assert.deepEqual(viReference({ ...base, vi, auction: 111_000, now: '093300' }), {
    state: 'ready',
    price: 111_000,
    basis: 'auction',
  })
  // Yesterday's VI (later than now) is ignored before today's VIs exist.
  assert.deepEqual(viReference({ ...base, vi, now: '085000', krxOpen: undefined }).state, 'ready')
  assert.deepEqual(viReference({ now: '090000' }), { state: 'unknown' })
})
