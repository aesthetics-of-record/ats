import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { installTradingTools } from '../src/main/broker/agent-tools.ts'
import { BrokerBridge } from '../src/main/broker/bridge.ts'
import { catalogStale, SymbolCatalog } from '../src/main/broker/catalog.ts'
import { KiwoomClient, tokenExpiry } from '../src/main/broker/kiwoom.ts'
import { BrokerService } from '../src/main/broker/service.ts'
import type { Cipher, Credentials } from '../src/main/broker/vault.ts'
import { BrokerError, parseBrokerCommand, parseBrokerQuery } from '../src/shared/broker.ts'
import type { TradingSettingsInput } from '../src/shared/trading-settings.ts'

const runFile = promisify(execFile)
const require = createRequire(import.meta.url)
const { parseArgs } = require('../resources/cli/ats.cjs') as {
  parseArgs: (args: string[]) => { query: unknown; json: boolean }
}
const resources = fileURLToPath(new URL('../resources', import.meta.url))
const NOW = Date.parse('2026-11-10T10:00:00+09:00')
const EXPIRY = '20261111100000'

function cipher(): Cipher {
  const key = randomBytes(32)
  return {
    available: async () => true,
    encrypt: async (value) => {
      const iv = randomBytes(12)
      const encryptor = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([
        iv,
        encryptor.update(value, 'utf8'),
        encryptor.final(),
        encryptor.getAuthTag(),
      ])
    },
    decrypt: async (value) => {
      const decryptor = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      decryptor.setAuthTag(value.subarray(-16))
      return Buffer.concat([decryptor.update(value.subarray(12, -16)), decryptor.final()]).toString(
        'utf8',
      )
    },
  }
}
function reply(data: Record<string, unknown>, headers?: Record<string, string>, status = 200) {
  return new Response(JSON.stringify({ return_code: 0, ...data }), { headers, status })
}
interface Call {
  url: string
  headers: Headers
  body: Record<string, string>
}
function brokerMock() {
  const calls: Call[] = []
  let tokenCount = 0
  let orderFailure = false
  let orderResponse: (() => Response) | undefined
  let remaining = '3'
  let invalidOrders = false
  let openSide = '+매수'
  let incomplete = false
  let expired = 0
  let repeatedExpiry = false
  const fetcher = (async (url, options) => {
    const call = {
      url: String(url),
      headers: new Headers(options?.headers),
      body: JSON.parse(String(options?.body)),
    }
    calls.push(call)
    if (String(url).endsWith('/oauth2/token'))
      return reply({ token: `private-token-${++tokenCount}`, expires_dt: EXPIRY })
    if (expired > 0 || repeatedExpiry) {
      expired--
      return reply({ return_code: 8005, return_msg: 'invalid token' })
    }
    const api = call.headers.get('api-id')
    if (['kt10000', 'kt10001', 'kt10002', 'kt10003'].includes(api ?? '')) {
      if (orderFailure) throw new Error('lost response')
      if (orderResponse) return orderResponse()
      return reply({ ord_no: '1234567', dmst_stex_tp: call.body.dmst_stex_tp })
    }
    if (api === 'ka10075') {
      if (invalidOrders) return reply({})
      if (!call.headers.get('next-key'))
        return reply(
          {
            oso: [
              {
                stk_cd: 'A005930',
                ord_no: '1234567',
                io_tp_nm: openSide,
                ord_pric: '71000',
                ord_qty: '5',
                oso_qty: remaining,
                sor_yn: 'Y',
                stex_tp: '1',
              },
            ],
          },
          { 'cont-yn': 'Y', 'next-key': 'open-next' },
        )
      return reply({ oso: [{ stk_cd: '000660', ord_no: '9999999', oso_qty: '2', stex_tp: '1' }] })
    }
    if (api === 'ka10076')
      return reply({
        cntr: [
          {
            stk_cd: '005930_AL',
            ord_no: '1234567',
            cntr_pric: '71000',
            cntr_qty: '2',
            io_tp_nm: '+매수',
          },
          { stk_cd: '000660', ord_no: '9999999' },
        ],
      })
    if (api === 'kt00018')
      return reply({
        acnt_evlt_remn_indv_tot: [
          {
            stk_cd: 'A005930',
            rmnd_qty: '10',
            trde_able_qty: '7',
            pur_pric: '70000',
            evltv_prft: '10000',
            prft_rt: '1.43',
            crd_tp_nm: '현금',
          },
          { stk_cd: '000660', rmnd_qty: '20' },
        ],
      })
    if (api === 'ka00198')
      return reply({ item_inq_rank: [{ stk_cd: '005930', stk_nm: '삼성전자', bigd_rank: '1' }] })
    if (api === 'ka10080')
      return reply({
        stk_min_pole_chart_qry: [
          { cntr_tm: '20261110090000', cur_prc: '100000', trde_qty: '50000' },
        ],
      })
    if (api === 'ka10001')
      return reply({
        stk_cd: call.body.stk_cd,
        stk_nm: '삼성전자',
        cur_prc: '+071000',
        lst_pric: '-49700',
        mac: '1000',
      })
    if (api === 'ka10004')
      return reply({ bid_req_base_tm: '100001', sel_fpr_bid: '+071100', buy_fpr_bid: '+071000' })
    if (api === 'ka01690') {
      if (!call.headers.get('next-key'))
        return reply(
          {
            dt: call.body.qry_dt,
            tot_prft_rt: '1.25',
            day_stk_asst: '10000000',
            day_bal_rt: [{ stk_cd: '005930', prft_rt: '2.00' }],
          },
          { 'cont-yn': 'Y', 'next-key': 'balance-2' },
        )
      return reply({ day_bal_rt: [{ stk_cd: '000660', prft_rt: '-1.50' }] })
    }
    if (api === 'ka10099') {
      if (incomplete && call.body.mrkt_tp === '10') return reply({ return_code: 1700 })
      if (call.body.mrkt_tp === '0' && !call.headers.get('next-key'))
        return reply(
          { list: [{ code: '005930', name: '삼성전자', nxtEnable: 'Y' }] },
          { 'cont-yn': 'Y', 'next-key': 'kospi-2' },
        )
      return reply({
        list: [
          {
            code:
              call.body.mrkt_tp === '0'
                ? '000660'
                : call.body.mrkt_tp === '10'
                  ? '035900'
                  : '069500',
            name:
              call.body.mrkt_tp === '0'
                ? 'SK하이닉스'
                : call.body.mrkt_tp === '10'
                  ? 'JYP Ent.'
                  : 'KODEX 200',
          },
        ],
      })
    }
    throw new Error(`Unexpected API ${api}`)
  }) as typeof fetch
  return {
    fetcher,
    calls,
    tokens: () => tokenCount,
    remaining: (value: string) => {
      remaining = value
    },
    openSide: (side: string) => {
      openSide = side
    },
    invalidOrders: () => {
      invalidOrders = true
    },
    failOrder: () => {
      orderFailure = true
    },
    respondOrder: (data: Record<string, unknown>, status: number) => {
      orderResponse = () => reply(data, undefined, status)
    },
    failCatalog: () => {
      incomplete = true
    },
    expire: (always = false) => {
      expired = 1
      repeatedExpiry = always
    },
  }
}
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-broker-'))
  const mock = brokerMock()
  const encryption = cipher()
  const services: BrokerService[] = []
  const create = async () => {
    const service = new BrokerService(
      directory,
      encryption,
      () => {},
      mock.fetcher,
      () => NOW,
      0,
    )
    await service.initialize(false)
    services.push(service)
    return service
  }
  t.after(async () => {
    for (const service of services) await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return { directory, mock, create, services, encryption }
}
const realKeys = {
  type: 'save',
  appKey: 'private-app-key',
  secretKey: 'private-secret-key',
} as const

test('saved credentials and token are encrypted, reused after restart, and absent from public state', async (t) => {
  const { create, mock, directory, services } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  assert.equal(mock.tokens(), 1)
  await service.query({ type: 'stock-info', symbol: '005930' })
  const state = JSON.stringify(service.snapshot())
  const disk = (await readFile(join(directory, 'credentials.enc'))).toString('utf8')
  for (const value of [realKeys.appKey, realKeys.secretKey, 'private-token-1']) {
    assert.ok(!state.includes(value))
    assert.ok(!disk.includes(value))
  }
  await service.dispose()
  services.splice(services.indexOf(service), 1)
  const restored = await create()
  await restored.query({ type: 'stock-orderbook', symbol: '005930' })
  assert.equal(mock.tokens(), 1)
  assert.equal(restored.snapshot().connection.configured, true)
})

test('concurrent token requests refresh once, use Korea expiry, and renew before expiry', async () => {
  const mock = brokerMock()
  let now = NOW
  let persisted = 0
  const client = new KiwoomClient(
    { appKey: 'key', secretKey: 'secret' },
    async () => {
      persisted++
    },
    mock.fetcher,
    () => now,
    0,
  )
  await Promise.all(Array.from({ length: 10 }, () => client.token()))
  assert.equal(mock.tokens(), 1)
  assert.equal(persisted, 1)
  assert.equal(tokenExpiry(EXPIRY), '2026-11-11T01:00:00.000Z')
  now = Date.parse(tokenExpiry(EXPIRY)) - 60_000
  await Promise.all([client.token(), client.token()])
  assert.equal(mock.tokens(), 2)
  client.dispose()
})

test('expired token retries once; permanent auth rejection does not loop or expose secrets', async () => {
  const mock = brokerMock()
  const credentials: Credentials = { appKey: 'key', secretKey: 'secret' }
  const client = new KiwoomClient(
    credentials,
    async () => {},
    mock.fetcher,
    () => NOW,
    0,
  )
  await client.token()
  mock.expire()
  await client.page('ka10001', '/api/dostk/stkinfo', { stk_cd: '005930' })
  assert.equal(mock.tokens(), 2)
  mock.expire(true)
  await assert.rejects(
    client.page('ka10001', '/api/dostk/stkinfo', { stk_cd: '005930' }),
    (error: unknown) => error instanceof BrokerError && error.code === '8005',
  )
  assert.equal(mock.tokens(), 3)
  client.dispose()
  const rejected = new KiwoomClient(
    credentials,
    async () => {},
    (async () => reply({ return_code: 8002, return_msg: 'secret key' })) as typeof fetch,
    () => NOW,
    0,
  )
  delete credentials.token
  await assert.rejects(rejected.token(), /앱키와 시크릿키/)
  rejected.dispose()
})

test('all callers share request pacing', async () => {
  const started: number[] = []
  const client = new KiwoomClient(
    {
      appKey: 'k',
      secretKey: 's',
      token: 't',
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    },
    async () => {},
    (async () => {
      started.push(Date.now())
      return reply({})
    }) as typeof fetch,
    Date.now,
    35,
  )
  await Promise.all(
    Array.from({ length: 4 }, () =>
      client.page('ka10001', '/api/dostk/stkinfo', { stk_cd: '005930' }),
    ),
  )
  assert.equal(started.length, 4)
  for (let i = 1; i < started.length; i++) assert.ok(started[i] - started[i - 1] >= 30)
  client.dispose()
})

test('catalog follows pagination, searches locally, and preserves complete data after failed refresh', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  await Promise.all([service.syncSymbols(), service.syncSymbols()])
  assert.equal(service.snapshot().symbols.count, 4)
  assert.equal(mock.calls.filter((call) => call.headers.get('api-id') === 'ka10099').length, 4)
  const before = mock.calls.length
  const found = await service.query({ type: 'symbols-search', query: '삼성', limit: 10 })
  assert.equal(found.cached, true)
  assert.equal(found.stale, false)
  assert.equal((found.data as { matches: { code: string }[] }).matches[0].code, '005930')
  assert.equal(mock.calls.length, before)
  mock.failCatalog()
  await assert.rejects(service.syncSymbols(), /한도/)
  assert.equal(service.snapshot().symbols.count, 4)
  assert.equal(service.snapshot().symbols.syncing, false)
  assert.ok(service.snapshot().symbols.error)
  assert.equal((await service.query({ type: 'symbols-search', query: '삼성' })).cached, true)
})

test('failed catalog refresh returns prior data with stale timestamp and warning', async (t) => {
  const { create, mock, directory } = await setup(t)
  const catalog = new SymbolCatalog(join(directory, 'symbols.sqlite'))
  catalog.replace(
    [{ code: '005930', name: '삼성전자', market: '0', marketName: '코스피', state: '', nxt: true }],
    '2026-11-09T00:00:00Z',
  )
  catalog.close()
  const service = await create()
  await service.command(realKeys)
  mock.failCatalog()
  const result = await service.query({ type: 'symbols-search', query: '삼성' })
  assert.equal(result.stale, true)
  assert.equal(result.dataAsOf, '2026-11-09T00:00:00Z')
  assert.ok(result.warning)
  assert.equal((result.data as { matches: unknown[] }).matches.length, 1)
})

test('local search escapes SQL wildcards, prioritizes exact names, and retains string codes', async (t) => {
  const { directory } = await setup(t)
  const catalog = new SymbolCatalog(join(directory, 'symbols.sqlite'))
  t.after(() => catalog.close())
  catalog.replace(
    [
      { code: '005930', name: '삼성전자', market: '0', marketName: '코스피', state: '', nxt: true },
      {
        code: '005935',
        name: '삼성전자우',
        market: '0',
        marketName: '코스피',
        state: '',
        nxt: false,
      },
    ],
    new Date(NOW).toISOString(),
  )
  assert.equal(catalog.search('삼성 전자')[0].code, '005930')
  assert.equal(catalog.search('%').length, 0)
})

test('daily refresh checks Korea date and the pre-market boundary', () => {
  assert.equal(catalogStale('2026-11-09T21:00:00Z', Date.parse('2026-11-10T07:59:00+09:00')), false)
  assert.equal(catalogStale('2026-11-09T23:30:00Z', Date.parse('2026-11-10T08:01:00+09:00')), false)
  assert.equal(catalogStale('2026-11-09T21:00:00Z', Date.parse('2026-11-10T08:01:00+09:00')), true)
  assert.equal(catalogStale('2026-11-08T23:30:00Z', NOW), true)
})

test('stock venue, broker strings, and account date pagination preserve API semantics', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const info = await service.query({ type: 'stock-info', symbol: '005930', venue: 'NXT' })
  assert.equal((info.data as Record<string, unknown>).cur_prc, '+071000')
  assert.equal(mock.calls.at(-1)?.body.stk_cd, '005930_NX')
  const orderbook = await service.query({ type: 'stock-orderbook', symbol: '005930', venue: 'SOR' })
  assert.equal(orderbook.dataAsOf, '100001')
  assert.equal(mock.calls.at(-1)?.body.stk_cd, '005930_AL')
  await service.query({ type: 'stock-orderbook', symbol: '000660' })
  assert.equal(mock.calls.at(-1)?.body.stk_cd, '000660_AL')
  const daily = await service.query({ type: 'daily-returns', date: '20261109' })
  assert.equal((daily.data as Record<string, unknown>).tot_prft_rt, '1.25')
  assert.equal((daily.data as { day_bal_rt: unknown[] }).day_bal_rt.length, 2)
  assert.ok(
    mock.calls
      .filter((call) => call.headers.get('api-id') === 'ka01690')
      .every((call) => call.body.qry_dt === '20261109'),
  )
})

test('all requests use the real API and deleting keys disconnects the single account', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  await service.query({ type: 'daily-returns', date: '20261110' })
  assert.ok(mock.calls.every((call) => call.url.startsWith('https://api.kiwoom.com/')))
  await service.command({ type: 'delete' })
  assert.equal(service.snapshot().connection.configured, false)
  await assert.rejects(service.query({ type: 'stock-info', symbol: '000660' }), /설정/)
})

test('upgrade retains real keys and catalog while dropping old investment profiles', async (t) => {
  const { directory, encryption, create, mock } = await setup(t)
  const legacy = {
    mode: 'demo',
    profiles: {
      real: {
        appKey: realKeys.appKey,
        secretKey: realKeys.secretKey,
        token: 'prior-token',
        expiresAt: tokenExpiry(EXPIRY),
      },
      demo: { appKey: 'old-paper-key', secretKey: 'old-paper-secret' },
    },
  }
  await writeFile(
    join(directory, 'credentials.enc'),
    await encryption.encrypt(JSON.stringify(legacy)),
  )
  const db = new DatabaseSync(join(directory, 'symbols.sqlite'))
  db.exec(`CREATE TABLE symbols (mode TEXT, market TEXT, code TEXT, name TEXT, search_name TEXT, market_name TEXT, state TEXT, nxt INTEGER, PRIMARY KEY(mode, market, code));
    CREATE INDEX symbol_code ON symbols(mode, code);
    CREATE TABLE catalog_meta (mode TEXT PRIMARY KEY, updated_at TEXT);
    INSERT INTO symbols VALUES ('real', '0', '005930', '삼성전자', '삼성전자', '코스피', '', 1);
    INSERT INTO symbols VALUES ('demo', '0', '999999', '이전 테스트 종목', '이전테스트종목', '코스피', '', 0);`)
  db.prepare('INSERT INTO catalog_meta VALUES (?, ?)').run('real', new Date(NOW).toISOString())
  db.close()
  const service = await create()
  assert.equal(service.snapshot().connection.configured, true)
  assert.equal(service.snapshot().symbols.count, 1)
  const result = await service.query({ type: 'symbols-search', query: '005930' })
  assert.equal((result.data as { matches: { code: string }[] }).matches[0].code, '005930')
  assert.equal(mock.calls.length, 0)
  const saved = JSON.parse(
    await encryption.decrypt(await readFile(join(directory, 'credentials.enc'))),
  )
  assert.equal(saved.version, 2)
  assert.equal(saved.credentials.appKey, realKeys.appKey)
  assert.equal(saved.profiles, undefined)
  assert.ok(!JSON.stringify(saved).includes('old-paper'))
})

test('widgets and CLI share pending reads and short cache without sharing credentials', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const query = { type: 'stock-orderbook', symbol: '005930', venue: 'KRX' } as const
  const before = mock.calls.length
  const results = await Promise.all(Array.from({ length: 5 }, () => service.query(query)))
  assert.equal(mock.calls.length - before, 1)
  assert.ok(results.every((result) => result.apiId === 'ka10004'))
  assert.equal((await service.query(query)).cached, true)
  assert.equal(mock.calls.length - before, 1)
  await service.command({ type: 'delete' })
  await assert.rejects(service.query(query), /설정/)
})

test('watchlist candidate ranking uses the official TR parameters and the existing broker client', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  await service.watchRanking()
  const rank = mock.calls.find((call) => call.headers.get('api-id') === 'ka00198')
  assert.ok(rank)
  assert.equal(rank.url, 'https://api.kiwoom.com/api/dostk/stkinfo')
  assert.deepEqual(rank.body, { qry_tp: '5' })
})

test('missing secure storage prevents saving or sending keys', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-broker-unavailable-'))
  const mock = brokerMock()
  const service = new BrokerService(
    directory,
    { ...cipher(), available: async () => false },
    () => {},
    mock.fetcher,
  )
  await service.initialize(false)
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await assert.rejects(service.command(realKeys), /안전한 키 저장소/)
  assert.equal(mock.calls.length, 0)
  assert.equal(service.snapshot().connection.configured, false)
  await assert.rejects(readFile(join(directory, 'credentials.enc')))
})

test('bridge rejects unauthenticated/browser/configuration access; installed CLI works without system Node', async (t) => {
  const { create, directory } = await setup(t)
  const service = await create()
  const bridge = new BrokerBridge(service)
  await bridge.start()
  t.after(() => bridge.close())
  const headers = { authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' }
  assert.equal((await fetch(`${bridge.url}/query`, { method: 'POST', body: '{}' })).status, 403)
  assert.equal(
    (
      await fetch(`${bridge.url}/query`, {
        method: 'POST',
        headers: { ...headers, Origin: 'https://example.com' },
        body: '{}',
      })
    ).status,
    403,
  )
  const rejected = await fetch(`${bridge.url}/query`, {
    method: 'POST',
    headers,
    body: JSON.stringify(realKeys),
  })
  assert.equal(rejected.status, 400)
  const workspace = join(directory, 'workspace with spaces')
  await installTradingTools(resources, workspace, process.execPath, bridge)
  const executable = join(workspace, '.ats/bin', process.platform === 'win32' ? 'ats.cmd' : 'ats')
  const result =
    process.platform === 'win32'
      ? await runFile(process.env.ComSpec || 'cmd.exe', [
          '/d',
          '/c',
          executable,
          'connection',
          'status',
          '--json',
        ])
      : await runFile(executable, ['connection', 'status', '--json'], {
          env: { PATH: '/nonexistent' },
        })
  const data = JSON.parse(result.stdout)
  assert.equal(data.ok, true)
  assert.equal(data.data.connection.configured, false)
  assert.ok(!result.stdout.includes(bridge.token))
  await assert.rejects(
    runFile(process.execPath, [
      join(workspace, '.ats/bin/ats.cjs'),
      'stock',
      'info',
      '005930',
      '--json',
    ]),
    (error: unknown) => {
      const failure = error as { stdout: string; code: number }
      assert.equal(failure.code, 1)
      assert.equal(JSON.parse(failure.stdout).error.code, 'NOT_CONFIGURED')
      return true
    },
  )
  for (const base of ['.agents', '.claude'])
    assert.match(
      await readFile(join(workspace, base, 'skills/ats-kiwoom/SKILL.md'), 'utf8'),
      /name: ats-kiwoom/,
    )
  await service.command(realKeys)
  await service.syncSymbols()
  const body = Buffer.from(JSON.stringify({ type: 'symbols-search', query: '삼성전자' }))
  const split = body.indexOf(Buffer.from('삼')) + 1
  const text = await new Promise<string>((resolve, reject) => {
    const request = httpRequest(`${bridge.url}/query`, { method: 'POST', headers }, (response) => {
      response.setEncoding('utf8')
      let result = ''
      response.on('data', (chunk) => {
        result += chunk
      })
      response.on('end', () => resolve(result))
      response.on('error', reject)
    })
    request.on('error', reject)
    request.write(body.subarray(0, split))
    setTimeout(() => request.end(body.subarray(split)), 10)
  })
  assert.equal(JSON.parse(text).data.matches[0].name, '삼성전자')
})

test('input validation rejects credentials, arbitrary endpoints, invalid dates and CLI options', () => {
  assert.throws(() => parseBrokerQuery({ type: 'order', symbol: '005930' }))
  assert.throws(() => parseBrokerQuery({ type: 'daily-returns', date: '20260230' }))
  assert.throws(() => parseBrokerQuery({ type: 'stock-info', symbol: '005930;rm' }))
  assert.throws(() => parseBrokerCommand({ ...realKeys, secretKey: 'secret\nvalue' }))
  assert.throws(() => parseArgs(['stock', 'info', '005930', '--url', 'https://example.com']))
  assert.throws(() => parseArgs(['symbols', 'search', '삼성', '--limit', '-1']))
  assert.deepEqual(parseArgs(['stock', 'info', '005930', '--venue', 'NXT', '--json']).query, {
    type: 'stock-info',
    symbol: '005930',
    venue: 'NXT',
  })
})

test('manual limit orders persist idempotency across restart and stay out of query API', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const order = {
    requestId: '00000000-0000-4000-8000-000000000001',
    symbol: '005930',
    side: 'buy',
    venue: 'SOR',
    price: '71000',
    quantity: '1',
  }
  const result = await service.submitOrder(order)
  assert.equal(result.status, 'accepted')
  assert.equal(result.orderNumber, '1234567')
  const call = mock.calls.at(-1)
  assert.equal(call?.headers.get('api-id'), 'kt10000')
  assert.deepEqual(call?.body, {
    dmst_stex_tp: 'SOR',
    stk_cd: '005930',
    ord_qty: '1',
    ord_uv: '71000',
    trde_tp: '0',
    cond_uv: '',
  })
  const before = mock.calls.length
  assert.deepEqual(await service.submitOrder(order), result)
  const restored = await create()
  assert.deepEqual(await restored.submitOrder(order), result)
  assert.equal(mock.calls.length, before)
  await assert.rejects(restored.submitOrder({ ...order, quantity: '2' }))
  assert.throws(() => parseBrokerQuery({ ...order, type: 'order' }))
  await assert.rejects(service.submitOrder({ ...order, quantity: '0' }))
  await assert.rejects(service.submitOrder({ ...order, price: '-1' }))
  await service.submitOrder({
    ...order,
    requestId: '00000000-0000-4000-8000-000000000002',
    side: 'sell',
  })
  assert.equal(mock.calls.at(-1)?.headers.get('api-id'), 'kt10001')
})

test('pyramiding caps each stock buy at a share of estimated assets for manual and agent orders', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const settings = { pyramiding: { enabled: true, maxBuyPercent: 25 } }
  let quote: number | undefined = 71000
  service.setTradingRules({ settings: () => settings, price: () => quote })
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const buy = { symbol: '005930', side: 'buy', venue: 'SOR', price: '71000' }
  const orders = () => mock.calls.filter((call) => call.headers.get('api-id') === 'kt10000').length
  // 10,000,000 x 25% = 2,500,000: 35 shares (2,485,000) fit, 36 (2,556,000) do not.
  await assert.rejects(
    service.submitOrder({ ...buy, requestId: id(20), quantity: '36' }),
    (error: Error & { code?: string }) =>
      error.code === 'BUY_LIMIT_EXCEEDED' &&
      /2,500,000원/.test(error.message) &&
      /최대 35주/.test(error.message),
  )
  assert.equal(orders(), 0)
  assert.equal(
    (await service.submitOrder({ ...buy, requestId: id(21), quantity: '35' })).status,
    'accepted',
  )
  // Sells are never capped.
  assert.equal(
    (await service.submitOrder({ ...buy, side: 'sell', requestId: id(22), quantity: '1000' }))
      .status,
    'accepted',
  )
  assert.deepEqual(await service.buyLimit(), {
    enabled: true,
    percent: 25,
    assets: '10000000',
    maxAmount: '2500000',
  })
  assert.equal((await service.tradingState('005930')).buyLimit?.maxAmount, '2500000')
  // Agent CLI orders go through the same cap, including market orders valued at the cached quote.
  const agent = (n: number, body: Record<string, string>) => ({
    apiId: 'kt10000',
    requestId: id(n),
    confirmed: true,
    body: { dmst_stex_tp: 'KRX', stk_cd: '005930', trde_tp: '0', cond_uv: '', ...body },
  })
  await assert.rejects(
    service.submitApiOrder(agent(23, { ord_qty: '36', ord_uv: '71000' })),
    /피라미딩 전략 한도 초과/,
  )
  await assert.rejects(
    service.submitApiOrder(agent(24, { ord_qty: '36', ord_uv: '', trde_tp: '3' })),
    /피라미딩 전략 한도 초과/,
  )
  quote = undefined
  await assert.rejects(
    service.submitApiOrder(agent(25, { ord_qty: '1', ord_uv: '', trde_tp: '3' })),
    /지정가로 주문/,
  )
  assert.equal(orders(), 1)
  settings.pyramiding.enabled = false
  assert.deepEqual(await service.buyLimit(), { enabled: false, percent: 25 })
  assert.equal(
    (await service.submitOrder({ ...buy, requestId: id(26), quantity: '36' })).status,
    'accepted',
  )
})

test('symbol and buy-time rules reject new manual and agent orders before they reach Kiwoom', async (t) => {
  const { create, mock, directory } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const settings: Pick<TradingSettingsInput, 'pyramiding' | 'symbols' | 'buyWindow'> = {
    pyramiding: { enabled: false, maxBuyPercent: 25 },
    symbols: { buy: 'watchlist', sell: 'watchlist' },
    buyWindow: { enabled: false, start: '09:00', end: '15:20' },
  }
  let watch: { stocks: string[]; ready: string[]; candidates: string[] } | undefined = {
    stocks: ['005930'],
    ready: [],
    candidates: [],
  }
  service.setTradingRules({ settings: () => settings, watch: () => watch })
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const sent = () =>
    mock.calls.filter((call) => /^kt1000[0-7]$/.test(call.headers.get('api-id') ?? '')).length
  const order = { symbol: '000660', side: 'buy', venue: 'SOR', price: '200000', quantity: '1' }
  await assert.rejects(
    service.submitOrder({ ...order, requestId: id(40) }),
    (error: Error & { code?: string }) =>
      error.code === 'SYMBOL_NOT_ALLOWED' && /관심종목만 매수/.test(error.message),
  )
  await assert.rejects(
    service.submitOrder({ ...order, side: 'sell', requestId: id(41) }),
    (error: Error & { code?: string }) => error.code === 'SYMBOL_NOT_ALLOWED',
  )
  // Agent CLI orders go through the same rules.
  await assert.rejects(
    service.submitApiOrder({
      apiId: 'kt10001',
      requestId: id(42),
      confirmed: true,
      body: {
        dmst_stex_tp: 'KRX',
        stk_cd: '000660',
        ord_qty: '1',
        ord_uv: '200000',
        trde_tp: '0',
        cond_uv: '',
      },
    }),
    (error: Error & { code?: string }) => error.code === 'SYMBOL_NOT_ALLOWED',
  )
  assert.equal(sent(), 0)
  // The order book learns which sides are blocked from the trading state.
  assert.deepEqual(Object.keys((await service.tradingState('000660')).blocked ?? {}), [
    'buy',
    'sell',
  ])
  assert.equal((await service.tradingState('005930')).blocked, undefined)
  watch = { stocks: ['005930', '000660'], ready: [], candidates: [] }
  assert.equal((await service.submitOrder({ ...order, requestId: id(43) })).status, 'accepted')
  // The test clock (10:00) is after the buy window; sells stay allowed at any time.
  settings.buyWindow = { enabled: true, start: '09:00', end: '10:00' }
  await assert.rejects(
    service.submitOrder({ ...order, requestId: id(44) }),
    (error: Error & { code?: string }) =>
      error.code === 'BUY_OUTSIDE_WINDOW' && /09:00~10:00에만/.test(error.message),
  )
  assert.equal(
    (await service.submitOrder({ ...order, side: 'sell', requestId: id(45) })).status,
    'accepted',
  )
  assert.equal(sent(), 2)
  // Re-pricing an open buy is a buy too; cancelling it is always allowed.
  const change = {
    requestId: id(46),
    symbol: '005930',
    venue: 'SOR',
    originalOrderNumber: '1234567',
    quantity: '1',
  }
  const modified = await service.submitOrder({ ...change, kind: 'modify', price: '72000' })
  assert.equal(modified.status, 'rejected')
  assert.equal(modified.errorCode, 'BUY_OUTSIDE_WINDOW')
  assert.equal(
    (await service.submitOrder({ ...change, kind: 'cancel', requestId: id(47) })).status,
    'accepted',
  )
  assert.equal(sent(), 3)
  // 10:00 is now the start of the second interval. Both a new buy and a correction can pass.
  settings.buyWindow = {
    enabled: true,
    start: '08:00',
    end: '09:00',
    additional: [{ start: '10:00', end: '10:15' }],
  }
  assert.equal((await service.tradingState('000660')).blocked?.buy, undefined)
  assert.equal((await service.submitOrder({ ...order, requestId: id(51) })).status, 'accepted')
  assert.equal(
    (await service.submitOrder({ ...change, kind: 'modify', price: '72000', requestId: id(52) }))
      .status,
    'accepted',
  )
  assert.equal(sent(), 5)
  // Forced sells skip the symbol scope (000660 is outside the sell scope) and go out at market.
  watch = { stocks: ['005930'], ready: [], candidates: [] }
  const forced = await service.forceSell('000660', 3, id(48))
  assert.equal(forced.status, 'accepted')
  const call = mock.calls.at(-1)
  assert.equal(call?.headers.get('api-id'), 'kt10001')
  assert.deepEqual(call?.body, {
    dmst_stex_tp: 'KRX',
    stk_cd: '000660',
    ord_qty: '3',
    trde_tp: '3',
  })
  // Outside the KRX session: NXT takes limits only, so the floor price (하한가) stands in for a
  // market order; KRX-only stocks use the after-hours closing-price trade.
  assert.equal((await service.forceSell('005930', 1, id(49), 'nxt-floor')).status, 'accepted')
  assert.deepEqual(mock.calls.at(-1)?.body, {
    dmst_stex_tp: 'NXT',
    stk_cd: '005930',
    ord_qty: '1',
    ord_uv: '49700',
    trde_tp: '0',
  })
  assert.equal((await service.forceSell('000660', 2, id(50), 'krx-after-close')).status, 'accepted')
  assert.deepEqual(mock.calls.at(-1)?.body, {
    dmst_stex_tp: 'KRX',
    stk_cd: '000660',
    ord_qty: '2',
    trde_tp: '81',
  })
  // Orders ATS sent are known by number (zero padding ignored) so the forced-sell check skips them.
  assert.equal(service.sentByApp('0001234567'), true)
  assert.equal(service.sentByApp('7654321'), false)
  assert.equal(service.sending(), false)
  // A restart restores today's numbers from the order journal; other days' entries are ignored.
  const journal = join(directory, 'orders')
  for (const name of await readdir(journal))
    await utimes(join(journal, name), NOW / 1000, NOW / 1000)
  assert.equal((await create()).sentByApp('1234567'), true)
  for (const name of await readdir(journal))
    await utimes(join(journal, name), (NOW - 86_400_000) / 1000, (NOW - 86_400_000) / 1000)
  assert.equal((await create()).sentByApp('1234567'), false)
})

test('account snapshot reads account-wide balance, executions and open orders', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const before = mock.calls.length
  const parts = await service.accountParts()
  const calls = mock.calls.slice(before)
  const body = (api: string) => calls.find((call) => call.headers.get('api-id') === api)?.body
  assert.deepEqual(body('ka10076'), {
    qry_tp: '0',
    sell_tp: '0',
    stex_tp: '0',
    stk_cd: '',
    ord_no: '',
  })
  assert.deepEqual(body('ka10075'), { all_stk_tp: '0', trde_tp: '0', stex_tp: '0', stk_cd: '' })
  assert.match(body('ka01690')?.qry_dt ?? '', /^\d{8}$/)
  assert.equal(parts.summary?.assets, 10_000_000)
  assert.deepEqual(
    parts.trades?.map((trade) => [trade.symbol, trade.side, trade.filledQuantity]),
    [['005930', 'buy', 2]],
  )
  assert.ok(parts.openOrders?.length)
  assert.deepEqual(parts.errors, {})
})

test('ambiguous responses are retained and transport errors or expired tokens never retry orders', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const order = {
    requestId: '00000000-0000-4000-8000-000000000003',
    symbol: '005930',
    side: 'buy',
    venue: 'SOR',
    price: '71000',
    quantity: '1',
  }
  mock.failOrder()
  assert.equal((await service.submitOrder(order)).status, 'unknown')
  const before = mock.calls.length
  assert.equal((await service.submitOrder(order)).status, 'unknown')
  assert.equal(mock.calls.length, before)
  mock.expire()
  const expired = await service.submitOrder({
    ...order,
    requestId: '00000000-0000-4000-8000-000000000004',
  })
  assert.equal(expired.status, 'rejected')
  assert.equal(mock.calls.length, before + 1)
})

test('order HTTP timeouts and server errors remain unknown even when the broker code looks successful', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  for (const [status, suffix] of [
    [408, '20'],
    [503, '21'],
  ] as const) {
    mock.respondOrder({ return_code: 0 }, status)
    const order = {
      requestId: `00000000-0000-4000-8000-0000000000${suffix}`,
      symbol: '005930',
      side: 'buy',
      venue: 'SOR',
      price: '71000',
      quantity: '1',
    }
    const before = mock.calls.length
    assert.equal((await service.submitOrder(order)).status, 'unknown')
    assert.equal(mock.calls.length, before + 1)
    assert.equal((await service.submitOrder(order)).status, 'unknown')
    assert.equal(mock.calls.length, before + 1)
  }
})

test('trading workspace joins paginated open orders, fills and holdings for only the selected symbol', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const state = await service.tradingState('005930')
  assert.equal(state.open?.length, 1)
  assert.equal(state.open?.[0].remaining, '3')
  assert.equal(state.open?.[0].venue, 'SOR')
  assert.equal(state.fills?.length, 1)
  assert.equal(state.positions?.[0].available, '7')
  assert.deepEqual(state.errors, {})
  assert.ok(
    mock.calls
      .filter((call) => call.headers.get('api-id') === 'ka10075')
      .every((call) => call.body.stex_tp === '0' && call.body.stk_cd === '005930'),
  )
  mock.invalidOrders()
  const partial = await service.tradingState('005930')
  assert.ok(partial.errors.open)
  assert.equal(partial.open, undefined)
  assert.equal(partial.positions?.length, 1)
})

test('modify and cancel revalidate remaining quantity and original venue before sending, with durable deduplication', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const modify = {
    kind: 'modify',
    requestId: '00000000-0000-4000-8000-000000000010',
    symbol: '005930',
    venue: 'SOR',
    originalOrderNumber: '1234567',
    quantity: '2',
    price: '71100',
  }
  assert.equal((await service.submitOrder(modify)).status, 'accepted')
  assert.deepEqual(mock.calls.at(-1)?.body, {
    dmst_stex_tp: 'SOR',
    stk_cd: '005930',
    orig_ord_no: '1234567',
    mdfy_qty: '2',
    mdfy_uv: '71100',
    mdfy_cond_uv: '',
  })
  assert.equal(mock.calls.at(-1)?.headers.get('api-id'), 'kt10002')
  const before = mock.calls.length
  await service.submitOrder(modify)
  assert.equal(mock.calls.length, before)
  mock.remaining('1')
  const rejected = await service.submitOrder({
    ...modify,
    requestId: '00000000-0000-4000-8000-000000000011',
  })
  assert.equal(rejected.status, 'rejected')
  assert.equal(mock.calls.filter((call) => call.headers.get('api-id') === 'kt10002').length, 1)
  const cancel = {
    ...modify,
    kind: 'cancel',
    quantity: '1',
    requestId: '00000000-0000-4000-8000-000000000012',
  }
  assert.equal((await service.submitOrder(cancel)).status, 'accepted')
  assert.equal(mock.calls.at(-1)?.headers.get('api-id'), 'kt10003')
  assert.deepEqual(mock.calls.at(-1)?.body, {
    dmst_stex_tp: 'SOR',
    stk_cd: '005930',
    orig_ord_no: '1234567',
    cncl_qty: '1',
  })
  assert.equal(
    (
      await service.submitOrder({
        ...cancel,
        venue: 'KRX',
        requestId: '00000000-0000-4000-8000-000000000013',
      })
    ).status,
    'rejected',
  )
  await assert.rejects(service.submitOrder({ ...cancel, quantity: '0' }))
})

test('manual and API cash and credit orders recheck ready conditions before transmission, with exits and cancels allowed', async (t) => {
  const { create, mock } = await setup(t)
  const service = await create()
  await service.command(realKeys)
  const symbol = '005930'
  const settings = {
    pyramiding: { enabled: false, maxBuyPercent: 25 },
    symbols: { buy: 'any' as const, sell: 'any' as const },
    buyWindow: { enabled: false, start: '09:00', end: '15:20' },
  }
  let verdict: 'O' | 'X' | undefined
  let status: 'below' | 'passed' | 'pending' | 'unset' = 'below'
  let available = false
  let reads = 0
  const watch = {
    stocks: [symbol],
    ready: [symbol],
    rationaleAt: () => verdict,
    candidates: [],
    readyBuy: () => {
      reads++
      return { status, reason: '당일 거래대금 미달' }
    },
  }
  service.setTradingRules({
    settings: () => settings,
    watch: () => (available ? watch : undefined),
  })
  let sequence = 600
  const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`
  const orders = () =>
    mock.calls.filter((call) => /^kt1000/.test(call.headers.get('api-id') ?? '')).length
  const buy = { symbol, venue: 'SOR', side: 'buy', quantity: '1', price: '71000' }
  const change = { symbol, venue: 'SOR', originalOrderNumber: '1234567', quantity: '1' }
  const apiBuy = (apiId: string, stk_cd = symbol) =>
    service.submitApiOrder({
      apiId,
      confirmed: true,
      requestId: id(),
      body: { dmst_stex_tp: 'KRX', stk_cd, ord_qty: '1', ord_uv: '71000', trde_tp: '0' },
    })
  const error = (code: string) => (err: Error & { code?: string }) => err.code === code
  await assert.rejects(service.submitOrder({ ...buy, requestId: id() }), error('READY_BUY_PENDING'))
  available = true
  assert.deepEqual(Object.keys((await service.tradingState(symbol)).blocked ?? {}), ['buy'])
  status = 'passed'
  for (const decision of [undefined, 'X'] as const) {
    verdict = decision
    await assert.rejects(service.submitOrder({ ...buy, requestId: id() }), /오늘의 명분/)
    for (const apiId of ['kt10000', 'kt10006']) await assert.rejects(apiBuy(apiId), /오늘의 명분/)
    assert.equal(
      (await service.submitOrder({ ...change, kind: 'modify', price: '72000', requestId: id() }))
        .errorCode,
      'READY_BUY_REQUIRED',
    )
  }
  verdict = 'O'
  for (const outcome of ['unset', 'below', 'pending'] as const) {
    status = outcome
    const expected = outcome === 'pending' ? 'READY_BUY_PENDING' : 'READY_BUY_REQUIRED'
    await assert.rejects(service.submitOrder({ ...buy, requestId: id() }), error(expected))
    for (const apiId of ['kt10000', 'kt10006']) await assert.rejects(apiBuy(apiId), error(expected))
    const modify = await service.submitOrder({
      ...change,
      kind: 'modify',
      price: '72000',
      requestId: id(),
    })
    assert.equal(modify.errorCode, expected)
    for (const apiId of ['kt10002', 'kt10008']) {
      const modified = await service.submitApiOrder({
        apiId,
        confirmed: true,
        requestId: id(),
        body: {
          dmst_stex_tp: 'SOR',
          orig_ord_no: '1234567',
          stk_cd: symbol,
          mdfy_qty: '1',
          mdfy_uv: '72000',
        },
      })
      assert.equal(modified.errorCode, expected)
    }
  }
  mock.openSide('')
  assert.equal(
    (await service.submitOrder({ ...change, kind: 'modify', price: '72000', requestId: id() }))
      .errorCode,
    'ORDER_CHANGED',
  )
  mock.openSide('+매수')
  status = 'passed'
  reads = 0
  watch.readyBuy = () => ({ status: ++reads === 1 ? 'passed' : 'below', reason: '조건 변경' })
  assert.equal(
    (await service.submitOrder({ ...buy, requestId: id() })).errorCode,
    'READY_BUY_REQUIRED',
  )
  reads = 0
  assert.equal((await apiBuy('kt10000')).errorCode, 'READY_BUY_REQUIRED')
  assert.equal(orders(), 0)
  assert.equal(
    (await service.submitOrder({ ...change, kind: 'cancel', requestId: id() })).status,
    'accepted',
  )
  assert.equal(
    (await service.submitOrder({ ...buy, side: 'sell', requestId: id() })).status,
    'accepted',
  )
  watch.readyBuy = () => ({ status: 'passed', reason: '조건 충족' })
  assert.equal((await service.submitOrder({ ...buy, requestId: id() })).status, 'accepted')
  assert.equal((await apiBuy('kt10000')).status, 'accepted')
  assert.equal(orders(), 4)
})
