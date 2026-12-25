import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { type ReadyGate, WatchlistService } from '../src/main/watchlist-service.ts'
import { defaultSignalConditions } from '../src/shared/ready.ts'
import {
  koreaDay,
  parseWatchCommand,
  rankingEntry,
  readySymbols,
  stocksInTier,
} from '../src/shared/watchlist.ts'

const signalConditions = defaultSignalConditions()
const buyLimits = { yearPercent: 50, peakEok: 30 }
const NOW = Date.parse('2026-11-11T10:00:00+09:00')
const DAY = '20261111'
function rank(symbol: string, position: number) {
  return {
    stk_cd: symbol,
    stk_nm: `종목${symbol}`,
    bigd_rank: String(position),
    dt: DAY,
    tm: '100000',
  }
}
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-watch-'))
  const file = join(directory, 'watchlist.json')
  let now = NOW
  let ranks: Record<string, unknown>[] = [rank('005930', 1)]
  let calls = 0
  let connection: { configured: boolean; error?: string } = { configured: true }
  const market = {
    snapshot: () => ({ connection }),
    watchRanking: async () => {
      calls++
      return ranks
    },
  }
  const services: WatchlistService[] = []
  async function start(gate?: ReadyGate) {
    const service = new WatchlistService(
      file,
      market,
      () => {},
      () => now,
      gate,
    )
    services.push(service)
    await service.initialize(false)
    return service
  }
  t.after(async () => {
    for (const service of services) await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    directory,
    file,
    start,
    ranks: (value: typeof ranks) => {
      ranks = value
    },
    advance: (value: number) => {
      now += value
    },
    connection: (value: typeof connection) => {
      connection = value
    },
    rankCalls: () => calls,
  }
}

test('ranking rows are normalized to unique top-five codes', () => {
  assert.deepEqual(rankingEntry({ stk_cd: 'A005930_AL', stk_nm: ' 삼성전자 ', bigd_rank: '2' }), {
    rank: 2,
    symbol: '005930',
    name: '삼성전자',
  })
  assert.equal(rankingEntry(rank('005930', 6)), undefined)
  assert.equal(rankingEntry({ stk_cd: '1234', stk_nm: 'x', bigd_rank: '1' }), undefined)
  assert.equal(rankingEntry({ stk_cd: '005930', bigd_rank: '1' }), undefined)
  assert.equal(koreaDay(Date.parse('2026-11-10T15:00:01Z')), DAY)
})

test('commands validate symbols, names and note length', () => {
  assert.deepEqual(parseWatchCommand({ type: 'add', symbol: '005930', name: '삼성전자' }), {
    type: 'add',
    symbol: '005930',
    name: '삼성전자',
  })
  assert.throws(() => parseWatchCommand({ type: 'add', symbol: '5930', name: '삼성전자' }))
  assert.throws(() => parseWatchCommand({ type: 'add', symbol: '005930', name: '' }))
  assert.throws(() => parseWatchCommand({ type: 'comment', symbol: '005930', text: 1 }))
  assert.throws(() =>
    parseWatchCommand({ type: 'comment', symbol: '005930', text: 'x'.repeat(5001) }),
  )
  assert.throws(() => parseWatchCommand({ type: 'principles', text: 'x'.repeat(20_001) }))
  assert.throws(() => parseWatchCommand({ type: 'analyze', symbol: '005930' }))
})

test('candidates accumulate unique top-five entrants every 30 seconds and survive restart', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  env.ranks(
    ['005930', '000660', '035420', '035720', '009150', '051910'].map((symbol, index) =>
      rank(symbol, index + 1),
    ),
  )
  await service.tick()
  assert.equal(service.snapshot().candidates.length, 5)
  await service.tick()
  assert.equal(env.rankCalls(), 1)
  env.advance(30_000)
  env.ranks([rank('051910', 1), rank('005930', 3), rank('005930', 4)])
  await service.tick()
  const state = service.snapshot()
  assert.equal(env.rankCalls(), 2)
  assert.equal(state.candidates.length, 6)
  const samsung = state.candidates.find((item) => item.symbol === '005930')
  assert.deepEqual([samsung?.rank, samsung?.bestRank, samsung?.hits], [3, 1, 2])
  assert.equal(state.candidates.find((item) => item.symbol === '000660')?.rank, undefined)
  assert.equal(state.stocks.length, 0, 'candidates never become watch stocks automatically')
  await service.dispose()
  const restarted = await env.start()
  assert.equal(restarted.snapshot().candidates.length, 6)
  assert.ok(restarted.snapshot().candidates.every((item) => item.rank === undefined))
})

test('a new Korean day starts an empty candidate list but keeps the watchlist and notes', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  await service.command({ type: 'add', symbol: '000660', name: 'SK하이닉스' })
  await service.command({ type: 'market-note', text: '금리 인하 기대' })
  await service.tick()
  assert.equal(service.snapshot().candidates.length, 1)
  env.advance(24 * 3600_000)
  env.ranks([])
  await service.tick()
  const state = service.snapshot()
  assert.equal(state.candidateDay, '20261112')
  assert.equal(state.candidates.length, 0)
  assert.equal(state.stocks.length, 1)
  assert.equal(state.marketNote.text, '금리 인하 기대')
})

test('manual watch stocks support add, comment and remove with persistence', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  await service.command({ type: 'add', symbol: '005930', name: '삼성전자' })
  await assert.rejects(service.command({ type: 'add', symbol: '005930', name: '삼성전자' }), /이미/)
  await service.command({ type: 'comment', symbol: '005930', text: '60일선 지지 확인' })
  await service.command({ type: 'principles', text: '손절 -3%' })
  await assert.rejects(service.command({ type: 'comment', symbol: '000660', text: 'x' }))
  let state = service.snapshot()
  assert.equal(state.stocks[0].comment, '60일선 지지 확인')
  assert.ok(state.stocks[0].commentUpdatedAt)
  assert.equal(state.principles.text, '손절 -3%')
  await service.dispose()
  const restarted = await env.start()
  state = restarted.snapshot()
  assert.equal(state.stocks[0].comment, '60일선 지지 확인')
  assert.equal(state.principles.text, '손절 -3%')
  await restarted.command({ type: 'remove', symbol: '005930' })
  assert.equal(restarted.snapshot().stocks.length, 0)
  assert.equal(JSON.parse(await readFile(env.file, 'utf8')).stocks.length, 0)
})

test('paused collection or a missing broker makes no ranking requests', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  await service.command({ type: 'collect', enabled: false })
  await service.tick()
  assert.equal(env.rankCalls(), 0)
  await service.command({ type: 'collect', enabled: true })
  env.connection({ configured: false })
  await service.tick()
  assert.equal(env.rankCalls(), 0)
  assert.match(service.snapshot().error ?? '', /키움/)
  env.connection({ configured: true })
  await service.tick()
  assert.equal(env.rankCalls(), 1)
  assert.equal(service.snapshot().error, undefined)
})

test('legacy auto-collected files are set aside instead of becoming manual picks', async (t) => {
  const env = await setup(t)
  await writeFile(
    env.file,
    JSON.stringify({
      version: 2,
      settings: {},
      stocks: [{ symbol: '005930', name: '삼성전자', addedAt: '', lastSeenAt: '', bestRank: 1 }],
    }),
  )
  const service = await env.start()
  assert.equal(service.snapshot().stocks.length, 0)
  assert.equal(service.snapshot().error, undefined)
  assert.ok((await readdir(env.directory)).some((name) => name.startsWith('watchlist.json.v2-')))
})

test('a damaged file is preserved and does not partially restore state', async (t) => {
  const env = await setup(t)
  await writeFile(
    env.file,
    JSON.stringify({
      version: 3,
      collecting: true,
      stocks: [{ symbol: '005930', name: '삼성전자', addedAt: '', comment: '' }],
      candidateDay: DAY,
      candidates: [],
      marketNote: { text: 1 },
      principles: { text: '' },
    }),
  )
  const service = await env.start()
  assert.equal(service.snapshot().stocks.length, 0)
  assert.match(service.snapshot().error ?? '', /읽지 못했습니다/)
  assert.ok(
    (await readdir(env.directory)).some((name) => name.startsWith('watchlist.json.damaged-')),
  )
})

test('stocks move between the watch list and the ready list through the registration gate', async (t) => {
  const env = await setup(t)
  const asked: [string, boolean][] = []
  // Only 000660 meets the rules; a forced registration is let through, as in warn mode.
  const gate: ReadyGate = async (stock, force) => {
    asked.push([stock.symbol, force])
    return stock.symbol === '000660' || force
      ? undefined
      : '준비된 종목 등록 조건 미충족: 상한가 없음'
  }
  const service = await env.start(gate)
  await service.command({ type: 'add', symbol: '005930', name: '삼성전자' })
  // The watch list has no conditions.
  assert.deepEqual(asked, [])
  assert.equal(service.snapshot().stocks[0].tier, 'watch')

  await assert.rejects(
    service.command({ type: 'move', symbol: '005930', tier: 'ready', signalConditions, buyLimits }),
    /등록 조건 미충족/,
  )
  assert.equal(service.snapshot().stocks[0].tier, 'watch')
  await assert.rejects(
    service.command({
      type: 'add',
      symbol: '035720',
      name: '카카오',
      tier: 'ready',
      signalConditions,
      buyLimits,
    }),
    /등록 조건 미충족/,
  )
  assert.equal(service.snapshot().stocks.length, 1)

  // Straight onto the ready list from the candidates or the search.
  await service.command({
    type: 'add',
    symbol: '000660',
    name: 'SK하이닉스',
    tier: 'ready',
    buyLimits,
    signalConditions,
  })
  let state = service.snapshot()
  assert.deepEqual(readySymbols(state.stocks), ['000660'])
  assert.ok(state.stocks[1].readyAt)
  await assert.rejects(
    service.command({ type: 'add', symbol: '000660', name: 'SK하이닉스' }),
    /이미 준비된 종목에 있습니다/,
  )

  await service.command({
    type: 'move',
    symbol: '005930',
    tier: 'ready',
    signalConditions,
    buyLimits,
    force: true,
  })
  assert.deepEqual(asked.at(-1), ['005930', true])
  assert.deepEqual(readySymbols(service.snapshot().stocks), ['005930', '000660'])

  // Moving down needs no check and clears the registration time; the comment stays.
  await service.command({ type: 'comment', symbol: '000660', text: '전고점 돌파 대기' })
  const calls = asked.length
  await service.command({ type: 'move', symbol: '000660', tier: 'watch' })
  assert.equal(asked.length, calls)
  state = service.snapshot()
  assert.equal(state.stocks[1].tier, 'watch')
  assert.equal(state.stocks[1].readyAt, undefined)
  assert.equal(state.stocks[1].comment, '전고점 돌파 대기')
  await assert.rejects(
    service.command({ type: 'move', symbol: '999999', tier: 'ready', signalConditions, buyLimits }),
    /찾지 못했습니다/,
  )

  // Tiers survive a restart.
  await service.dispose()
  const restarted = await env.start(gate)
  assert.deepEqual(readySymbols(restarted.snapshot().stocks), ['005930'])
  await restarted.command({ type: 'reset-ready' })
  assert.deepEqual(readySymbols(restarted.snapshot().stocks), [])
  assert.equal(restarted.snapshot().stocks.length, 2)
  assert.ok(restarted.snapshot().stocks.every((stock) => stock.readyAt === undefined))
})

test('watchlists saved before the ready list existed become watch stocks', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  await service.command({ type: 'add', symbol: '005930', name: '삼성전자' })
  await service.dispose()
  const saved = JSON.parse(await readFile(env.file, 'utf8'))
  for (const stock of saved.stocks) delete stock.tier
  await writeFile(env.file, JSON.stringify(saved))
  const restarted = await env.start()
  assert.equal(restarted.snapshot().stocks[0].tier, 'watch')
  assert.deepEqual(readySymbols(restarted.snapshot().stocks), [])
})

test('tier commands are validated', () => {
  assert.deepEqual(
    parseWatchCommand({
      type: 'move',
      symbol: '005930',
      tier: 'ready',
      signalConditions,
      buyLimits,
    }),
    {
      type: 'move',
      symbol: '005930',
      tier: 'ready',
      buyLimits,
      signalConditions,
    },
  )
  assert.deepEqual(
    parseWatchCommand({
      type: 'add',
      symbol: '005930',
      name: '삼성전자',
      tier: 'ready',
      buyLimits,
      signalConditions,
      force: true,
    }),
    {
      type: 'add',
      symbol: '005930',
      name: '삼성전자',
      tier: 'ready',
      signalConditions,
      buyLimits,
      force: true,
    },
  )
  assert.deepEqual(parseWatchCommand({ type: 'reset-ready' }), { type: 'reset-ready' })
  assert.throws(() => parseWatchCommand({ type: 'move', symbol: '005930' }))
  assert.throws(() => parseWatchCommand({ type: 'move', symbol: '005930', tier: 'vip' }))
  assert.throws(() =>
    parseWatchCommand({
      type: 'move',
      symbol: '005930',
      tier: 'ready',
      signalConditions,
      buyLimits,
      force: 'yes',
    }),
  )
})

test('registration always requires both limits even after confirming a warning, and demotion forgets them', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const add = {
    type: 'add' as const,
    symbol: '005930',
    name: '삼성전자',
    tier: 'ready' as const,
    force: true,
  }
  const move = { type: 'move' as const, symbol: '005930', tier: 'ready' as const, force: true }
  for (const command of [add, move]) {
    assert.throws(() => parseWatchCommand(command), /당일 매수/)
    assert.throws(
      () => parseWatchCommand({ ...command, buyLimits: { yearPercent: 10 } }),
      /당일 매수/,
    )
    assert.throws(
      () => parseWatchCommand({ ...command, buyLimits: { ...buyLimits, peakEok: 0 } }),
      /당일 매수/,
    )
  }
  await assert.rejects(service.command(add), /당일 매수/)
  assert.deepEqual(service.snapshot().stocks, [])
  await service.command({ ...add, buyLimits, signalConditions })
  assert.deepEqual(service.snapshot().stocks[0].buyLimits, buyLimits)
  await service.command({ ...move, tier: 'watch' })
  const item = service.snapshot().stocks[0]
  assert.equal(item.buyLimits, undefined)
  assert.equal(item.buyLimitsSetAt, undefined)
  await assert.rejects(service.command(move), /당일 매수/)
  assert.equal(service.snapshot().stocks[0].tier, 'watch')
  await service.command({ ...move, buyLimits, signalConditions })
  await service.command({ type: 'reset-ready' })
  assert.equal(service.snapshot().stocks[0].buyLimits, undefined)
})

test('multiple daily limits are committed together, survive concurrent saves and never activate after a failed write', async (t) => {
  const { start, file, advance } = await setup(t)
  const service = await start()
  for (const symbol of ['005930', '000660', '123456']) {
    await service.command({
      type: 'add',
      symbol,
      name: symbol,
      tier: symbol === '123456' ? 'watch' : 'ready',
      buyLimits,
      signalConditions,
    })
  }
  const one = { yearPercent: 15, peakEok: 5.5 }
  const two = { yearPercent: 70.5, peakEok: 120 }
  const batch = { type: 'buy-limits' as const, limits: { '005930': one, '000660': two } }
  assert.deepEqual(parseWatchCommand(batch), batch)
  for (const limits of [
    {},
    [],
    { BAD: one },
    { '000660': { yearPercent: 10 } },
    { '005930': one, '000660': { ...two, peakEok: 0 } },
  ]) {
    assert.throws(() => parseWatchCommand({ ...batch, limits }))
  }
  await assert.rejects(
    service.command({ ...batch, limits: { '005930': one, '123456': two } }),
    /준비된 종목/,
  )
  assert.deepEqual(service.snapshot().stocks[0].buyLimits, buyLimits)
  await mkdir(`${file}.tmp`)
  await assert.rejects(service.command(batch))
  assert.deepEqual(
    service.snapshot().stocks.map((s) => s.buyLimits),
    [buyLimits, buyLimits, undefined],
  )
  await rm(`${file}.tmp`, { recursive: true })
  advance(5000)
  await Promise.all([
    service.command(batch),
    service.command({ type: 'comment', symbol: '005930', text: '유지' }),
    service.tick(),
  ])
  const restored = (await start()).snapshot()
  assert.deepEqual(
    restored.stocks.map((s) => s.buyLimits),
    [one, two, undefined],
  )
  assert.equal(restored.stocks[0].buyLimitsSetAt, new Date(NOW + 5000).toISOString())
  assert.equal(restored.stocks[0].comment, '유지')
  assert.equal(restored.candidates[0].symbol, '005930')
})

test('legacy and malformed daily thresholds keep the list and comments, with no implicit passing default', async (t) => {
  const { start, file } = await setup(t)
  const service = await start()
  for (const symbol of ['005930', '000660', '035420'])
    await service.command({
      type: 'add',
      symbol,
      name: symbol,
      tier: 'ready',
      signalConditions,
      buyLimits,
    })
  await service.command({ type: 'comment', symbol: '005930', text: '기존 메모' })
  const data = JSON.parse(await readFile(file, 'utf8'))
  delete data.stocks[0].buyLimits
  delete data.stocks[0].buyLimitsSetAt
  data.stocks[1].buyLimits = { yearPercent: 5 }
  await writeFile(file, JSON.stringify(data))
  const restarted = await start()
  const items = restarted.snapshot().stocks
  assert.deepEqual(
    items.map((s) => s.buyLimits),
    [undefined, undefined, buyLimits],
  )
  assert.deepEqual(
    items.map((s) => s.tier),
    ['ready', 'ready', 'ready'],
  )
  assert.equal(items[0].comment, '기존 메모')
  await restarted.command({ type: 'buy-limits', limits: { '005930': buyLimits } })
  assert.deepEqual(
    restarted.snapshot().stocks.map((s) => s.buyLimits),
    [buyLimits, undefined, buyLimits],
  )
})

test('a ready stock must explicitly save all anomaly rules even with registration forced; edits do not touch buy limits', async (t) => {
  const { start, advance, file } = await setup(t)
  const service = await start()
  const symbol = '005930'
  const add = {
    type: 'add' as const,
    name: '삼성전자',
    symbol,
    tier: 'ready' as const,
    buyLimits,
    force: true,
  }
  assert.throws(() => parseWatchCommand(add), /특이점/)
  await assert.rejects(service.command(add), /특이점/)
  await service.command({ ...add, tier: 'watch' })
  const move = { type: 'move' as const, symbol, tier: 'ready' as const, buyLimits, force: true }
  await assert.rejects(service.command(move), /특이점/)
  const set = { type: 'signal-conditions' as const, symbol, conditions: defaultSignalConditions() }
  assert.throws(() =>
    parseWatchCommand({ ...set, conditions: { priceMove: set.conditions.priceMove } }),
  )
  await assert.rejects(service.command(set), /준비된 종목/)
  await service.command({ ...move, signalConditions })
  await service.command({ ...add, signalConditions, symbol: '000660', name: 'SK하이닉스' })
  const before = service.snapshot().stocks[0]
  advance(20_000)
  set.conditions.priceMove.direction = 'both'
  set.conditions.volumeSpike.multiple = 12
  set.conditions.valueBurst.enabled = false
  await service.command(parseWatchCommand(set))
  const [a, b] = (await start()).snapshot().stocks
  assert.deepEqual(a.signalConditions, set.conditions)
  assert.deepEqual(b.signalConditions, defaultSignalConditions())
  assert.deepEqual(a.buyLimits, before.buyLimits)
  assert.equal(a.buyLimitsSetAt, before.buyLimitsSetAt)
  await service.command({
    type: 'buy-limits',
    limits: { [symbol]: { yearPercent: 60, peakEok: 40 } },
  })
  assert.deepEqual(service.snapshot().stocks[0].signalConditions, set.conditions)
  const data = JSON.parse(await readFile(file, 'utf8'))
  delete data.stocks[0].signalConditions
  data.stocks[1].signalConditions.volumeSpike.window = -1
  await writeFile(file, JSON.stringify(data))
  const restored = await start()
  assert.deepEqual(
    restored.snapshot().stocks.map((s) => s.signalConditions),
    [undefined, undefined],
  )
  assert.equal(restored.snapshot().stocks[0].buyLimits?.yearPercent, 60)
  await restored.command(set)
  await restored.command({ ...move, tier: 'watch' })
  assert.equal(restored.snapshot().stocks[0].signalConditions, undefined)
  await restored.command({ ...move, signalConditions })
  await restored.command({ type: 'reset-ready' })
  assert.equal(restored.snapshot().stocks[0].signalConditions, undefined)
})

test('manual order persists within each tier without changing membership, registration or conditions', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  for (const symbol of ['000001', '000002', '000003', '000004', '000005']) {
    await service.command({ type: 'add', name: symbol, symbol })
    env.advance(1000)
  }
  for (const symbol of ['000004', '000002']) {
    await service.command({ type: 'move', tier: 'ready', symbol, buyLimits, signalConditions })
    env.advance(1000)
  }
  const codes = (s: WatchlistService, tier: 'watch' | 'ready') =>
    stocksInTier(s.snapshot().stocks, tier).map((item) => item.symbol)
  assert.deepEqual(codes(service, 'ready'), ['000004', '000002'])
  const prior = service.snapshot().stocks
  const change = {
    type: 'reorder',
    tier: 'watch',
    symbol: '000005',
    target: '000001',
    edge: 'before',
  } as const
  for (const invalid of [
    { target: '000005' },
    { symbol: 'bad' },
    { edge: 'inside' },
    { tier: undefined },
    { target: 'wrong' },
  ]) {
    assert.throws(() => parseWatchCommand({ ...change, ...invalid }))
  }
  await assert.rejects(service.command({ ...change, target: '000004' }))
  await assert.rejects(service.command({ ...change, symbol: '999999' }))
  await service.command(parseWatchCommand(change))
  await service.command({
    type: 'reorder',
    tier: 'ready',
    symbol: '000004',
    target: '000002',
    edge: 'after',
  })
  const restarted = await env.start()
  assert.deepEqual(codes(restarted, 'watch'), ['000005', '000001', '000003'])
  assert.deepEqual(codes(restarted, 'ready'), ['000002', '000004'])
  assert.deepEqual(
    restarted.snapshot().stocks.map(({ listPosition: _, ...rest }) => rest),
    prior,
  )
  await restarted.command({
    type: 'move',
    symbol: '000005',
    tier: 'ready',
    buyLimits,
    signalConditions,
  })
  assert.deepEqual(codes(restarted, 'ready'), ['000002', '000004', '000005'])
  await restarted.command({ type: 'reset-ready' })
  assert.deepEqual(codes(restarted, 'watch').slice(0, 2), ['000001', '000003'])
})

test('opt-out keeps saved values across reload and does not change other stocks or registration requirements', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const base = {
    type: 'add',
    tier: 'ready',
    symbol: '005930',
    name: '삼성전자',
    buyLimits,
    signalConditions,
  } as const
  await service.command(base)
  await service.command({ ...base, symbol: '000660', name: 'SK하이닉스' })
  const change = { type: 'buy-limits', limits: { '005930': { enabled: false } } } as const
  await service.command(parseWatchCommand(change))
  const reload = await start()
  assert.deepEqual(
    reload.snapshot().stocks.map((s) => s.buyLimits),
    [{ ...buyLimits, enabled: false }, buyLimits],
  )
  await reload.command({ ...change, limits: { '005930': buyLimits } })
  assert.deepEqual(reload.snapshot().stocks[0].buyLimits, buyLimits)
  assert.throws(() =>
    parseWatchCommand({ ...base, buyLimits: { enabled: false }, signalConditions: undefined }),
  )
  await reload.command(
    parseWatchCommand({
      ...base,
      symbol: '086520',
      name: '에코프로',
      buyLimits: { enabled: false },
    }),
  )
  assert.deepEqual((await start()).snapshot().stocks[2].buyLimits, { enabled: false })
})

test('daily rationale is validated, dated on the server, kept across edits and reset at KST midnight', async (t) => {
  const env = await setup(t)
  const service = await env.start()
  const symbol = '005930'
  const entry = {
    type: 'rationale' as const,
    symbol,
    day: DAY,
    text: '가'.repeat(15),
    verdict: 'O' as const,
  }
  for (const change of [
    { text: `${'가'.repeat(14)}   ` },
    { text: '\u200b'.repeat(16) },
    { verdict: undefined },
    { verdict: true },
    { verdict: 'Y' },
    { day: '20260231' },
  ]) {
    assert.throws(() => parseWatchCommand({ ...entry, ...change }))
  }
  assert.deepEqual(parseWatchCommand(entry), entry)
  await service.command({ type: 'add', symbol, name: '삼성전자' })
  await assert.rejects(service.command(entry), /준비된 종목/)
  await service.command({
    type: 'move',
    tier: 'ready',
    symbol,
    signalConditions,
    buyLimits: { enabled: false },
  })
  assert.equal(service.rationaleAt(symbol), undefined)
  assert.equal(service.rationaleAt(symbol, `${DAY}095959`), 'prior')
  env.advance(1000)
  await service.command(entry)
  assert.equal(service.rationaleAt(symbol), 'O')
  assert.equal(service.rationaleAt('000660'), undefined)
  env.advance(2000)
  await service.command({
    ...entry,
    text: '오늘의 공시가 기존 계약의 단순한 정정임을 확인',
    verdict: 'X',
  })
  assert.equal(service.rationaleAt(symbol), 'X')
  assert.equal(service.rationaleAt(symbol, `${DAY}100000`), undefined)
  assert.equal(service.rationaleAt(symbol, `${DAY}100002`), 'O')
  assert.equal(service.rationaleAt(symbol, `${DAY}100003`), 'X')
  assert.equal(service.snapshot().stocks[0].comment, '')
  await service.dispose()
  const restored = await env.start()
  assert.equal(restored.snapshot().stocks[0].rationale?.verdict, 'X')
  assert.equal(restored.rationaleAt(symbol, `${DAY}100001`), 'O')
  assert.deepEqual(
    restored.rationaleHistory(symbol).map((e) => e.verdict),
    ['X', 'O'],
  )
  env.advance(14 * 3600_000 - 3001)
  await restored.command(entry)
  assert.equal(restored.rationaleAt(symbol), 'O')
  env.advance(1)
  assert.equal(restored.rationaleAt(symbol), undefined)
  assert.equal(restored.snapshot().stocks[0].rationale, undefined)
  await assert.rejects(restored.command(entry), /날짜가 바뀌었습니다/)
  await restored.command({ ...entry, day: '20261112' })
  env.advance(1000)
  await restored.command({ type: 'move', tier: 'watch', symbol })
  await restored.command({ type: 'move', tier: 'ready', symbol, buyLimits, signalConditions })
  assert.equal(restored.rationaleAt(symbol), undefined)
  assert.deepEqual(
    restored.rationaleHistory(symbol).map((e) => e.day),
    ['20261112', DAY, DAY, DAY],
  )
})
