import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  type ApiBody,
  type ApiCall,
  type ApiOrder,
  getApiDefinition,
  isOrderApi,
  listApis,
  parseApiCall,
  parseApiOrder,
  validateApiBody,
} from '../resources/cli/api.mjs'
import { installTradingTools } from '../src/main/broker/agent-tools.ts'
import { BrokerBridge } from '../src/main/broker/bridge.ts'
import { BrokerService } from '../src/main/broker/service.ts'
import { BrokerError, type BrokerResult, parseBrokerQuery } from '../src/shared/broker.ts'

const require = createRequire(import.meta.url)
const { parseArgs, run } = require('../resources/cli/ats.cjs') as {
  parseArgs: (args: string[]) => {
    query?: ApiCall
    order?: ApiOrder
    local?: unknown
    help?: string
    json?: boolean
  }
  run: (
    args: string[],
    environment: Record<string, string>,
  ) => Promise<{ result: { ok: boolean; data: unknown }; exitCode: number; help?: string }>
}
const resources = fileURLToPath(new URL('../resources', import.meta.url))
const NOW = Date.parse('2026-11-11T12:00:00+09:00')
const exec = promisify(execFile)
const ACCOUNT = [
  'ka00001',
  'ka01690',
  'ka10072',
  'ka10073',
  'ka10074',
  'ka10075',
  'ka10076',
  'ka10077',
  'ka10085',
  'ka10088',
  'ka10170',
]
const INSTITUTION = ['ka10008', 'ka10131']
const RANK = [
  'ka00190',
  'ka00196',
  'ka04196',
  'ka10020',
  'ka10021',
  'ka10022',
  'ka10023',
  'ka10027',
  'ka10029',
  'ka10030',
  'ka10031',
  'ka10032',
  'ka10033',
  'ka10034',
  'ka10035',
  'ka10036',
  'ka10037',
  'ka10038',
  'ka10039',
  'ka10040',
  'ka10042',
  'ka10053',
  'ka10062',
  'ka10065',
  'ka11310',
  'ka11370',
  'ka90009',
]
function reply(data: Record<string, unknown>, headers?: Record<string, string>) {
  return new Response(JSON.stringify({ return_code: 0, ...data }), { headers })
}
async function harness(t: TestContext, handler?: (apiId: string, headers: Headers) => Response) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-api-'))
  const calls: { apiId: string; url: string; body: ApiBody; headers: Headers }[] = []
  const service = new BrokerService(
    directory,
    {
      available: async () => true,
      // Fake credentials only; this fixture does not test the production vault cipher.
      encrypt: async (value) => Buffer.from(value),
      decrypt: async (value) => value.toString(),
    },
    () => {},
    (async (url, options) => {
      if (String(url).endsWith('/oauth2/token'))
        return reply({ token: 'test-token', expires_dt: '20261112120000' })
      const headers = new Headers(options?.headers)
      const apiId = headers.get('api-id') ?? ''
      calls.push({ apiId, url: String(url), body: JSON.parse(String(options?.body)), headers })
      if (handler) return handler(apiId, headers)
      const definition = getApiDefinition(apiId)
      return reply(
        definition.responseExample ??
          (apiId === 'ka00001' ? { acctNo: '0123456789' } : { [definition.listKey ?? 'list']: [] }),
      )
    }) as typeof fetch,
    () => NOW,
    0,
  )
  await service.initialize(false)
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await service.command({ type: 'save', appKey: 'test-key', secretKey: 'test-secret' })
  calls.length = 0
  return { service, directory, calls }
}

test('all requested TRs are discoverable by category and have usable 1:1 CLI contracts', () => {
  assert.equal(listApis().length, 145)
  assert.equal(listApis().filter((api) => api.readOnly).length, 133)
  assert.equal(listApis().filter((api) => !api.readOnly).length, 12)
  for (const id of [...ACCOUNT, ...INSTITUTION, ...RANK])
    assert.ok(listApis().some((api) => api.apiId === id))
  for (const [category, count] of [
    ['market', 24],
    ['sector', 6],
    ['stock', 32],
    ['chart', 27],
    ['theme', 4],
    ['order', 8],
    ['credit-order', 4],
  ] as const)
    assert.equal(listApis('', category).length, count)
  for (const [category, ids] of [
    ['account', ACCOUNT],
    ['institution', INSTITUTION],
    ['rank', RANK],
  ] as const)
    assert.deepEqual(
      listApis('', category).map((api) => api.apiId),
      ids,
    )
  assert.equal(listApis('대량 체결')[0].apiId, 'ka00190')
  assert.equal(listApis('KA11370')[0].apiId, 'ka11370')
  for (const { apiId } of listApis()) {
    const api = getApiDefinition(apiId)
    const command = api.readOnly ? 'call' : 'order'
    const viaJson = parseArgs([
      'api',
      command,
      apiId,
      '--body',
      JSON.stringify(api.example),
      '--json',
    ])
    const viaFlags = parseArgs([
      'api',
      command,
      apiId,
      ...Object.entries(api.example).flatMap(([key, value]) => [
        `--${key.replaceAll('_', '-')}`,
        typeof value === 'string' ? value : JSON.stringify(value),
      ]),
      '--json',
    ])
    if (api.readOnly) {
      assert.deepEqual(viaFlags.query, viaJson.query)
      assert.deepEqual(parseBrokerQuery(viaJson.query), viaJson.query)
    } else {
      const preview = viaJson.local as { body: ApiBody; confirmed: boolean }
      assert.deepEqual((viaFlags.local as { body: ApiBody }).body, preview.body)
      assert.equal(preview.confirmed, false)
      assert.equal(viaJson.order, undefined)
    }
  }
})

test('local API discovery and per-TR help never connect to the running application', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('metadata must be local')
  })
  for (const args of [
    ['api', 'list'],
    ['api', 'search', '미체결'],
    ['api', 'describe', 'ka00196'],
    ['api', 'call', 'ka11310', '--help'],
  ]) {
    const result = await run([...args, '--json'], {})
    assert.equal(result.result.ok, true)
    assert.equal(result.exitCode, 0)
  }
  assert.ok((await run(['api', '--help'], {})).help?.includes('--next-key'))
})

test('server and CLI reject unregistered APIs, injected transport fields and malformed inputs', () => {
  const rejected = [
    { apiId: 'kt10000', body: {} },
    { apiId: 'au10001', body: {} },
    { apiId: 'ka10032', body: {}, path: '/api/dostk/ordr' },
    { apiId: 'ka00001', body: { appkey: 'key' } },
    { apiId: 'ka00001', body: null },
    { apiId: 'ka01690', body: { qry_dt: '20260230' } },
    { apiId: 'ka01690', body: { qry_dt: 20261110 } },
    { apiId: 'ka10075', body: { all_stk_tp: '1', trde_tp: '0', stex_tp: '0' } },
    { apiId: 'ka10032', body: { mrkt_tp: '000', mang_stk_incls: '0', stex_tp: '0' } },
    { apiId: 'ka00001', all: true },
    { apiId: 'ka00196', all: true, nextKey: 'key' },
    { apiId: 'ka00196', nextKey: '\r\ninjected' },
    { apiId: 'ka11370', body: { dt: '20260230' } },
  ]
  for (const value of rejected)
    assert.throws(
      () => parseBrokerQuery({ type: 'api-call', ...value }),
      (error) => error instanceof BrokerError && error.code === 'INVALID_INPUT',
    )
  for (const args of [
    ['call', 'ka00001', '--url', 'https://example.com'],
    ['call', 'ka00001', '--body', '[]'],
    ['call', 'ka00196', '--body', '{}', '--stk-cd', '005930'],
    ['call', 'ka00001', '--json', '--json'],
    ['describe', 'ka00001', '--all'],
  ])
    assert.throws(() => parseArgs(['api', ...args]))
})

test('TR-specific enum widths, exchange symbols and dates retain exact broker semantics', () => {
  const account = parseApiCall({
    apiId: 'ka10075',
    body: { all_stk_tp: '0', trde_tp: '0', stex_tp: '0' },
  })
  assert.equal(account.body.stex_tp, '0')
  const rank = getApiDefinition('ka10030')
  assert.equal(validateApiBody(rank, { ...rank.example, trde_qty_tp: '1000' }).trde_qty_tp, '1000')
  const brokers = getApiDefinition('ka10038')
  assert.equal(
    validateApiBody(brokers, { ...brokers.example, stk_cd: '005930_AL', dt: '119' }).stk_cd,
    '005930_AL',
  )
  assert.equal(
    validateApiBody(getApiDefinition('ka10034'), getApiDefinition('ka10034').example).dt,
    '0',
  )
  assert.throws(() =>
    parseApiCall({ apiId: 'ka10131', body: { ...getApiDefinition('ka10131').example, dt: '0' } }),
  )
  assert.throws(() =>
    parseApiCall({ apiId: 'ka10073', body: { strt_dt: '20261111', end_dt: '20261110' } }),
  )
  assert.throws(() =>
    parseApiCall({
      apiId: 'ka10031',
      body: { ...getApiDefinition('ka10031').example, rank_strt: '99', rank_end: '10' },
    }),
  )
})

test('all 133 read calls use fixed official endpoints, shared auth and untouched response values', async (t) => {
  const { service, calls } = await harness(t)
  const paths = {
    account: '/api/dostk/acnt',
    institution: '/api/dostk/frgnistt',
    rank: '/api/dostk/rkinfo',
    market: '/api/dostk/mrkcond',
    sector: '/api/dostk/sect',
    stock: '/api/dostk/stkinfo',
    chart: '/api/dostk/chart',
    theme: '/api/dostk/thme',
  }
  for (const { apiId } of listApis().filter((api) => api.readOnly)) {
    const definition = getApiDefinition(apiId)
    const result = await service.query(parseApiCall({ apiId, body: definition.example }))
    assert.equal(result.apiId, apiId)
    assert.equal(result.source, 'kiwoom')
    assert.equal(result.cached, false)
    assert.equal(result.mode, 'real')
    assert.deepEqual(result.pagination, { hasMore: false, complete: true })
    const call = calls.at(-1)
    assert.ok(call)
    const path = paths[definition.category as keyof typeof paths]
    assert.equal(call.url, `https://api.kiwoom.com${path}`)
    assert.equal(call.apiId, apiId)
    assert.deepEqual(call.body, definition.example)
    assert.equal(call.headers.get('authorization'), 'Bearer test-token')
    if (definition.responseExample)
      assert.deepEqual(result.data, { return_code: 0, ...definition.responseExample })
    assert.equal(JSON.stringify(result).includes('test-token'), false)
  }
  assert.equal(calls.length, 133)
})

test('theme discovery retains leading-zero codes and enforces lookup filters and 1–99 day periods', async (t) => {
  const { service, calls } = await harness(t, (apiId) => {
    if (apiId === 'ka10106') return reply({ list: [{ code: '008', name: '테스트 테마' }] })
    if (apiId === 'ka10107') return reply({ list: [{ stk_cd: '0011A0' }] })
    return reply({ result_list: [] })
  })
  assert.deepEqual(listApis('', 'theme'), listApis('', '테마'))
  const themes = await service.query(parseApiCall({ apiId: 'ka10106' }))
  const themeCode = (themes.data as { list: { code: string }[] }).list[0].code
  const members = await service.query(parseApiCall({ apiId: 'ka10107', body: { code: themeCode } }))
  assert.ok(getApiDefinition('ka10107').response.some((field) => field.path === 'list[].stk_cd'))
  assert.equal(calls.at(-1)?.body.code, '008')
  assert.deepEqual(members.data, { return_code: 0, list: [{ stk_cd: '0011A0' }] })
  await service.query(
    parseApiCall({
      apiId: 'ka06550',
      body: { thema_grp_cd: themeCode, date_tp: '99', stex_tp: '3' },
    }),
  )
  assert.equal(calls.at(-1)?.body.date_tp, '99')
  for (const value of ['0', '100', '-1', '20261111'])
    assert.throws(() =>
      parseApiCall({
        apiId: 'ka06550',
        body: { thema_grp_cd: themeCode, date_tp: value, stex_tp: '3' },
      }),
    )
  assert.throws(() =>
    parseApiCall({
      apiId: 'ka90001',
      body: { qry_tp: '2', date_tp: '10', flu_pl_amt_tp: '1', stex_tp: '3' },
    }),
  )
  const byStock = parseApiCall({
    apiId: 'ka90001',
    body: { qry_tp: '2', stk_cd: '005930', date_tp: '10', flu_pl_amt_tp: '1', stex_tp: '3' },
  })
  assert.equal(byStock.body.stk_cd, '005930')
  assert.equal(calls.length, 3)
})

test('manual continuation and --all preserve page headers, summaries and large string numbers', async (t) => {
  const { service, calls } = await harness(t, (_api, headers) => {
    if (!headers.get('next-key'))
      return reply(
        {
          summary: '90071992547409931234',
          result_list: [{ stk_cd: '005930', trde_prica: '12345678901234567890' }],
        },
        { 'cont-yn': 'Y', 'next-key': 'page-two' },
      )
    return reply({ result_list: [{ stk_cd: '000660', trde_prica: '22' }] })
  })
  const first = await service.query(
    parseApiCall({ apiId: 'ka00196', body: { stk_cd: '005930_AL' } }),
  )
  assert.deepEqual(first.pagination, { hasMore: true, complete: false, nextKey: 'page-two' })
  await service.query(
    parseApiCall({ apiId: 'ka00196', body: { stk_cd: '005930_AL' }, nextKey: 'page-two' }),
  )
  assert.equal(calls.at(-1)?.headers.get('cont-yn'), 'Y')
  assert.equal(calls.at(-1)?.headers.get('next-key'), 'page-two')
  const all = await service.query(
    parseApiCall({ apiId: 'ka00196', body: { stk_cd: '005930_AL' }, all: true }),
  )
  assert.deepEqual(all.pagination, { hasMore: false, complete: true })
  assert.deepEqual(all.data, {
    return_code: 0,
    summary: '90071992547409931234',
    result_list: [
      { stk_cd: '005930', trde_prica: '12345678901234567890' },
      { stk_cd: '000660', trde_prica: '22' },
    ],
  })
})

test('failed or incomplete continuation never reports a partial list as complete', async (t) => {
  for (const failure of ['missing-key', 'failed-page']) {
    const { service } = await harness(t, (_api, headers) => {
      if (headers.get('next-key')) return reply({ return_code: 1901 })
      return reply(
        { result_list: [{ stk_cd: '005930' }] },
        { 'cont-yn': 'Y', ...(failure === 'failed-page' ? { 'next-key': 'second' } : {}) },
      )
    })
    await assert.rejects(service.query(parseApiCall({ apiId: 'ka00196', body: {}, all: true })))
  }
})

test('the inline skill index covers the complete executable API catalog without duplicate or stale entries', async () => {
  const skill = await readFile(join(resources, 'skills/ats-kiwoom/SKILL.md'), 'utf8')
  const index = skill
    .split('<!-- ats-api-index:start -->')[1]
    ?.split('<!-- ats-api-index:end -->')[0]
  assert.ok(index)
  const entries = [...index.matchAll(/^((?:ka|kt)\d{5}) (.+)$/gm)].map((match) => [
    match[1],
    match[2],
  ])
  const expected = listApis().map((api) => [api.apiId, api.name])
  assert.equal(new Set(entries.map(([id]) => id)).size, expected.length)
  assert.deepEqual(
    entries.sort(([a], [b]) => a.localeCompare(b)),
    expected.sort(([a], [b]) => a.localeCompare(b)),
  )
})

test('installed CLI and full skill references work from paths with spaces through the bridge', async (t) => {
  const { service, directory } = await harness(t)
  const bridge = new BrokerBridge(service)
  await bridge.start()
  t.after(() => bridge.close())
  const workspace = join(directory, 'workspace with spaces')
  await installTradingTools(resources, workspace, process.execPath, bridge)
  const installed = join(workspace, '.ats/bin/ats.cjs')
  const local = await exec(process.execPath, [installed, 'api', 'search', '괴리율', '--json'])
  assert.equal(JSON.parse(local.stdout).data[0].apiId, 'ka11370')
  const query = await exec(process.execPath, [installed, 'api', 'call', 'ka00001', '--json'])
  const result = JSON.parse(query.stdout) as BrokerResult & { ok: boolean }
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, { return_code: 0, acctNo: '0123456789' })
  const skill = await readFile(join(resources, 'skills/ats-kiwoom/SKILL.md'), 'utf8')
  for (const base of ['.agents', '.claude']) {
    assert.equal(
      await readFile(join(workspace, base, 'skills/ats-visualize/SKILL.md'), 'utf8'),
      await readFile(join(resources, 'skills/ats-visualize/SKILL.md'), 'utf8'),
    )
    assert.equal(await readFile(join(workspace, base, 'skills/ats-kiwoom/SKILL.md'), 'utf8'), skill)
    assert.equal(
      await readFile(join(workspace, base, 'skills/ats-market-data/SKILL.md'), 'utf8'),
      await readFile(join(resources, 'skills/ats-market-data/SKILL.md'), 'utf8'),
    )
    assert.equal(
      await readFile(join(workspace, base, 'skills/ats-watchlist/SKILL.md'), 'utf8'),
      await readFile(join(resources, 'skills/ats-watchlist/SKILL.md'), 'utf8'),
    )
    for (const api of listApis()) {
      const reference = await readFile(
        join(workspace, base, 'skills/ats-kiwoom/references', `${api.apiId}.md`),
        'utf8',
      )
      assert.ok(reference.includes(api.apiId))
    }
  }
  assert.match(
    await readFile(join(workspace, 'AGENTS.md'), 'utf8'),
    /\.agents\/skills\/ats-watchlist/,
  )
  assert.match(
    await readFile(join(workspace, 'CLAUDE.md'), 'utf8'),
    /\.claude\/skills\/ats-watchlist/,
  )
  const forbidden = await fetch(`${bridge.url}/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bridge.token}` },
    body: JSON.stringify({ type: 'api-call', apiId: 'kt10000', body: {} }),
  })
  assert.equal(forbidden.status, 400)
  assert.equal(
    ((await forbidden.json()) as { error: { code: string } }).error.code,
    'INVALID_INPUT',
  )
})

const ORDER_IDS = [
  'kt10000',
  'kt10001',
  'kt10002',
  'kt10003',
  'kt10006',
  'kt10007',
  'kt10008',
  'kt10009',
  'kt50000',
  'kt50001',
  'kt50002',
  'kt50003',
]
function orderQuery(apiId: string, suffix: number): ApiOrder {
  const definition = getApiDefinition(apiId)
  const body = { ...definition.example }
  if (body.orig_ord_no) body.orig_ord_no = '1234567'
  return parseApiOrder({
    apiId,
    body,
    requestId: `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`,
    confirmed: true,
  })
}
function orderReply(apiId: string) {
  if (apiId === 'ka10075')
    return reply({ oso: [{ stk_cd: '005930', ord_no: '1234567', oso_qty: '10', stex_tp: '1' }] })
  if (apiId === 'kt50075')
    return reply({
      acnt_ord_oso_prst: [
        { stk_cd: 'M04020000', ord_no: '1234567', ord_remnq: '+0000000010', dmst_stex_tp: 'KRX' },
      ],
    })
  return reply({ ord_no: '1234568', broker_field: '0000123' })
}

test('gold symbols, pipe-separated symbol batches and structured memo inputs retain broker shape', async (t) => {
  const { service, calls } = await harness(t)
  const gold = getApiDefinition('ka50100')
  assert.equal(parseApiCall({ apiId: gold.apiId, body: gold.example }).body.stk_cd, 'M04020000')
  const batch = parseApiCall({ apiId: 'ka10095', body: { stk_cd: '005930_AL|000660_AL' } })
  await service.query(batch)
  assert.equal(calls.at(-1)?.body.stk_cd, '005930_AL|000660_AL')
  const memo = parseApiCall({
    apiId: 'ka10103',
    body: { input_list: [{ stk_cd: '005930' }, { stk_cd: '000660' }] },
  })
  await service.query(memo)
  assert.deepEqual(calls.at(-1)?.body.input_list, [{ stk_cd: '005930' }, { stk_cd: '000660' }])
  assert.throws(() =>
    parseApiCall({ apiId: 'ka10103', body: { input_list: [{ appkey: 'secret' }] } }),
  )
  assert.throws(() => parseApiCall({ apiId: 'ka10095', body: { stk_cd: '005930|invalid' } }))
})

test('order preview is local, confirmation requires a stable UUID, and queries cannot invoke orders', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('preview must never connect')
  })
  for (const apiId of ORDER_IDS) {
    const preview = await run(
      ['api', 'order', apiId, '--body', JSON.stringify(orderQuery(apiId, 1).body), '--json'],
      {},
    )
    const data = preview.result.data as { preview: boolean; confirmed: boolean; requestId: string }
    assert.equal(data.preview, true)
    assert.equal(data.confirmed, false)
    assert.match(data.requestId, /^[a-f0-9-]{36}$/)
    assert.throws(() =>
      parseArgs([
        'api',
        'order',
        apiId,
        '--body',
        JSON.stringify(orderQuery(apiId, 1).body),
        '--confirm',
      ]),
    )
    assert.throws(() =>
      parseBrokerQuery({ type: 'api-call', apiId, body: orderQuery(apiId, 1).body }),
    )
    assert.throws(() => parseApiOrder({ ...orderQuery(apiId, 1), confirmed: false }))
  }
  assert.throws(() =>
    parseApiOrder({
      ...orderQuery('kt10000', 1),
      body: { ...orderQuery('kt10000', 1).body, ord_qty: '0' },
    }),
  )
  assert.throws(() =>
    parseApiOrder({
      ...orderQuery('kt10006', 1),
      body: { ...orderQuery('kt10006', 1).body, trde_tp: '0', ord_uv: '' },
    }),
  )
  assert.throws(() =>
    parseApiOrder({
      ...orderQuery('kt10007', 1),
      body: { ...orderQuery('kt10007', 1).body, crd_deal_tp: '33' },
    }),
  )
})

test('all twelve order TRs use their official routes and share durable deduplication with UI orders', async (t) => {
  const { service, calls } = await harness(t, orderReply)
  for (const [index, apiId] of ORDER_IDS.entries()) {
    const order = orderQuery(apiId, 100 + index)
    const receipt = await service.submitApiOrder(order)
    assert.equal(receipt.status, 'accepted')
    assert.equal(receipt.apiId, apiId)
    assert.deepEqual(receipt.data, { return_code: 0, ord_no: '1234568', broker_field: '0000123' })
    const sent = calls.filter((call) => isOrderApi(call.apiId))
    assert.equal(sent.length, index + 1)
    assert.equal(
      sent.at(-1)?.url,
      'https://api.kiwoom.com' +
        (apiId.startsWith('kt1000') && Number(apiId.at(-1)) >= 6
          ? '/api/dostk/crdordr'
          : '/api/dostk/ordr'),
    )
    assert.deepEqual(sent.at(-1)?.body, order.body)
    const before = calls.length
    assert.deepEqual(await service.submitApiOrder(order), receipt)
    assert.equal(calls.length, before)
  }
  const id = '00000000-0000-4000-8000-000000000200'
  await service.submitOrder({
    requestId: id,
    symbol: '005930',
    side: 'buy',
    venue: 'KRX',
    price: '71000',
    quantity: '1',
  })
  const before = calls.length
  await assert.rejects(
    service.submitApiOrder({ ...orderQuery('kt10000', 200), requestId: id }),
    (error) => error instanceof BrokerError && error.code === 'REQUEST_ID_CONFLICT',
  )
  assert.equal(calls.length, before)
})

test('credit and gold changes recheck original order and remaining quantity; zero retains native all-remaining meaning', async (t) => {
  let remaining = '2'
  const { service, calls } = await harness(t, (apiId) => {
    if (apiId === 'ka10075')
      return reply({
        oso: [{ stk_cd: '005930', ord_no: '1234567', oso_qty: remaining, stex_tp: '1' }],
      })
    if (apiId === 'kt50075')
      return reply({
        acnt_ord_oso_prst: [{ stk_cd: 'M04020000', ord_no: '1234567', ord_remnq: remaining }],
      })
    return orderReply(apiId)
  })
  for (const [index, apiId] of ['kt10008', 'kt50002'].entries()) {
    const bad = orderQuery(apiId, 300 + index)
    bad.body.mdfy_qty = '3'
    assert.equal((await service.submitApiOrder(bad)).errorCode, 'ORDER_CHANGED')
  }
  assert.equal(calls.filter((call) => isOrderApi(call.apiId)).length, 0)
  const cancel = orderQuery('kt50003', 310)
  cancel.body.cncl_qty = '0'
  assert.equal((await service.submitApiOrder(cancel)).status, 'accepted')
  assert.equal(calls.at(-1)?.body.cncl_qty, '0')
  remaining = '0'
  assert.equal(
    (await service.submitApiOrder(orderQuery('kt10009', 311))).errorCode,
    'ORDER_CHANGED',
  )
})

test('uncertain native credit/gold submissions persist across restart and never replay the request', async (t) => {
  const { service, directory, calls } = await harness(t, (apiId) => {
    if (isOrderApi(apiId)) throw new TypeError('lost response')
    return orderReply(apiId)
  })
  const order = orderQuery('kt50000', 400)
  assert.equal((await service.submitApiOrder(order)).status, 'unknown')
  const before = calls.length
  const restored = new BrokerService(
    directory,
    {
      available: async () => true,
      encrypt: async (value) => Buffer.from(value),
      decrypt: async (value) => value.toString(),
    },
    () => {},
    (async () => {
      throw new Error('must not call broker')
    }) as typeof fetch,
    () => NOW,
    0,
  )
  await restored.initialize(false)
  try {
    assert.equal((await restored.submitApiOrder(order)).status, 'unknown')
    assert.equal(calls.length, before)
  } finally {
    await restored.dispose()
  }
})

test('confirmed CLI orders use the dedicated bridge route; malformed or unconfirmed requests cannot submit', async (t) => {
  const { service, calls } = await harness(t, orderReply)
  const bridge = new BrokerBridge(service)
  await bridge.start()
  t.after(() => bridge.close())
  const order = orderQuery('kt10006', 500)
  const args = [
    'api',
    'order',
    order.apiId,
    '--body',
    JSON.stringify(order.body),
    '--request-id',
    order.requestId,
    '--confirm',
    '--json',
  ]
  const result = await run(args, bridge.environment())
  assert.equal(result.result.ok, true)
  assert.equal(result.exitCode, 0)
  const before = calls.length
  assert.equal((await run(args, bridge.environment())).result.ok, true)
  assert.equal(calls.length, before)
  for (const url of ['/query', '/orders']) {
    const response = await fetch(bridge.url + url, {
      method: 'POST',
      headers: { authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ ...order, confirmed: false }),
    })
    assert.equal(response.status, 400)
  }
  assert.equal(calls.length, before)
})
