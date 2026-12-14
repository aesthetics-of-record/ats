import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { type ReadyGate, WatchlistService } from '../src/main/watchlist-service.ts'
import { koreaDay, parseWatchCommand, rankingEntry, readySymbols } from '../src/shared/watchlist.ts'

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
    service.command({ type: 'move', symbol: '005930', tier: 'ready' }),
    /등록 조건 미충족/,
  )
  assert.equal(service.snapshot().stocks[0].tier, 'watch')
  await assert.rejects(
    service.command({ type: 'add', symbol: '035720', name: '카카오', tier: 'ready' }),
    /등록 조건 미충족/,
  )
  assert.equal(service.snapshot().stocks.length, 1)

  // Straight onto the ready list from the candidates or the search.
  await service.command({ type: 'add', symbol: '000660', name: 'SK하이닉스', tier: 'ready' })
  let state = service.snapshot()
  assert.deepEqual(readySymbols(state.stocks), ['000660'])
  assert.ok(state.stocks[1].readyAt)
  await assert.rejects(
    service.command({ type: 'add', symbol: '000660', name: 'SK하이닉스' }),
    /이미 준비된 종목에 있습니다/,
  )

  await service.command({ type: 'move', symbol: '005930', tier: 'ready', force: true })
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
    service.command({ type: 'move', symbol: '999999', tier: 'ready' }),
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
  assert.deepEqual(parseWatchCommand({ type: 'move', symbol: '005930', tier: 'ready' }), {
    type: 'move',
    symbol: '005930',
    tier: 'ready',
  })
  assert.deepEqual(
    parseWatchCommand({
      type: 'add',
      symbol: '005930',
      name: '삼성전자',
      tier: 'ready',
      force: true,
    }),
    { type: 'add', symbol: '005930', name: '삼성전자', tier: 'ready', force: true },
  )
  assert.deepEqual(parseWatchCommand({ type: 'reset-ready' }), { type: 'reset-ready' })
  assert.throws(() => parseWatchCommand({ type: 'move', symbol: '005930' }))
  assert.throws(() => parseWatchCommand({ type: 'move', symbol: '005930', tier: 'vip' }))
  assert.throws(() =>
    parseWatchCommand({ type: 'move', symbol: '005930', tier: 'ready', force: 'yes' }),
  )
})
