import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  arrangeRows,
  CANDIDATE_FILTERS,
  CANDIDATE_SORTS,
  peakRange,
  readArrangement,
  shortWon,
  WATCH_FILTERS,
  WATCH_SORTS,
  type WatchRow,
} from '../src/renderer/src/lib/watch-sort.ts'

const row = (symbol: string, values: Partial<WatchRow>): WatchRow => ({
  symbol,
  name: symbol,
  ratio: null,
  tradeValue: null,
  peak: null,
  fromHigh: null,
  ...values,
})

test('watchlist rows sort by trade value, peak, change or name; missing values go last', () => {
  const rows = [
    row('A', { name: '나', addedAt: '1', tradeValue: 5e9, peak: 1e8, ratio: 1.5, fromHigh: -20 }),
    row('B', { name: '가', addedAt: '2', tradeValue: null, peak: 3e8, ratio: -2, fromHigh: -1 }),
    row('C', { name: '다', addedAt: '3', tradeValue: 9e9, peak: null, ratio: 0, fromHigh: null }),
  ]
  const order = (
    sort: Parameters<typeof arrangeRows>[1],
    filter: Parameters<typeof arrangeRows>[2] = 'all',
  ) =>
    arrangeRows(rows, sort, filter)
      .map((item) => item.symbol)
      .join('')
  assert.equal(order('default'), 'ABC')
  assert.equal(order('tradeValue'), 'CAB')
  assert.equal(order('peak'), 'BAC')
  assert.equal(order('ratioDesc'), 'ACB')
  assert.equal(order('ratioAsc'), 'BCA')
  assert.equal(order('fromHigh'), 'BAC')
  assert.equal(order('name'), 'BAC')
  assert.equal(order('default', 'up'), 'A')
  assert.equal(order('default', 'down'), 'B')
  // The input is not reordered in place.
  assert.deepEqual(
    rows.map((item) => item.symbol),
    ['A', 'B', 'C'],
  )
})

test('candidates default to the current rank and filter by rank or watchlist membership', () => {
  const rows = [
    row('A', { rank: undefined, bestRank: 1, hits: 9, firstSeenAt: '09:01', lastSeenAt: '09:30' }),
    row('B', {
      rank: 2,
      bestRank: 2,
      hits: 3,
      firstSeenAt: '09:20',
      lastSeenAt: '10:00',
      picked: true,
    }),
    row('C', { rank: 1, bestRank: 1, hits: 1, firstSeenAt: '09:50', lastSeenAt: '09:55' }),
  ]
  const order = (
    sort: Parameters<typeof arrangeRows>[1],
    filter: Parameters<typeof arrangeRows>[2] = 'all',
  ) =>
    arrangeRows(rows, sort, filter)
      .map((item) => item.symbol)
      .join('')
  assert.equal(order('default'), 'CBA')
  assert.equal(order('hits'), 'ABC')
  assert.equal(order('lastSeen'), 'BCA')
  assert.equal(order('firstSeen'), 'ABC')
  assert.equal(order('default', 'ranked'), 'CB')
  assert.equal(order('default', 'unpicked'), 'CA')
})

test('saved list arrangements fall back to defaults and numbers shorten for cells', () => {
  assert.deepEqual(readArrangement(null, WATCH_SORTS, WATCH_FILTERS), {
    sort: 'default',
    filter: 'all',
  })
  assert.deepEqual(readArrangement('{bad', WATCH_SORTS, WATCH_FILTERS), {
    sort: 'default',
    filter: 'all',
  })
  assert.deepEqual(
    readArrangement('{"sort":"hits","filter":"ranked"}', WATCH_SORTS, WATCH_FILTERS),
    { sort: 'default', filter: 'all' },
  )
  assert.deepEqual(
    readArrangement('{"sort":"hits","filter":"ranked"}', CANDIDATE_SORTS, CANDIDATE_FILTERS),
    { sort: 'hits', filter: 'ranked' },
  )
  assert.equal(shortWon(1_234_000_000_000), '1.23조')
  assert.equal(shortWon(12_345_678_901), '123억')
  assert.equal(shortWon(1_234_567_890), '12.3억')
  assert.equal(shortWon(45_600_000), '4,560만')
  assert.equal(shortWon(980), '980')
  assert.equal(shortWon(null), '—')
  assert.equal(peakRange('202611270903', 3), '09:03~09:06')
  assert.equal(peakRange('202611271557', 3), '15:57~16:00')
})
