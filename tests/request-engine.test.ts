import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { getApiDefinition, listApis } from '../resources/cli/api.mjs'
import { KiwoomClient, retryAfter } from '../src/main/broker/kiwoom.ts'
import { RequestEngine, requestInterval } from '../src/main/broker/request-engine.ts'
import { BrokerError } from '../src/shared/broker.ts'

const NOW = Date.parse('2026-11-11T12:00:00+09:00')
const BODY = { stk_cd: '005930' }
function response(code = 0, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify({ return_code: code }), { status, headers })
}
function client(fetcher: typeof fetch, options = {}) {
  return new KiwoomClient(
    {
      appKey: 'private-key',
      secretKey: 'private-secret',
      token: 'private-token',
      expiresAt: new Date(NOW + 86400_000).toISOString(),
    },
    async () => {},
    fetcher,
    () => NOW,
    0,
    { retryBaseMs: 2, retryJitterMs: 0, ...options },
  )
}
const code = (expected: string) => (error: unknown) =>
  error instanceof BrokerError && error.code === expected

test('API IDs share per-TR pacing across symbols while four independent TRs run in parallel', async () => {
  const starts: { api: string; symbol: string; at: number }[] = []
  const c = new KiwoomClient(
    { appKey: 'k', secretKey: 's', token: 't', expiresAt: new Date(NOW + 86400_000).toISOString() },
    async () => {},
    (async (_url, options) => {
      const at = performance.now()
      starts.push({
        api: new Headers(options?.headers).get('api-id') ?? '',
        symbol: JSON.parse(String(options?.body)).stk_cd,
        at,
      })
      await delay(15)
      return response()
    }) as typeof fetch,
    () => NOW,
    35,
  )
  try {
    await Promise.all(
      ['005930', '000660', '009150'].flatMap((symbol) =>
        ['ka10001', 'ka10002', 'ka10003', 'ka10004'].map((api) =>
          c.page(api, '/api/dostk/stkinfo', { stk_cd: symbol }),
        ),
      ),
    )
    assert.equal(starts.length, 12)
    assert.equal(new Set(starts.slice(0, 4).map((x) => x.api)).size, 4)
    for (const api of ['ka10001', 'ka10002', 'ka10003', 'ka10004']) {
      const calls = starts.filter((x) => x.api === api)
      assert.deepEqual(
        calls.map((x) => x.symbol),
        ['005930', '000660', '009150'],
      )
      for (let n = 1; n < calls.length; n++) assert.ok(calls[n].at - calls[n - 1].at >= 33)
    }
  } finally {
    c.dispose()
  }
})

test('official account limits change at the KST effective time without reducing unrelated TRs', () => {
  const cutoff = Date.parse('2026-11-12T18:00:00+09:00')
  assert.equal(requestInterval('kt00018', cutoff - 1), 350)
  assert.equal(requestInterval('kt00001', cutoff - 1), 220)
  for (const api of ['kt00018', 'kt00001', 'kt50075'])
    assert.equal(requestInterval(api, cutoff), 1050)
  for (const api of ['ka10001', 'ka10080', 'ka01690', 'kt10000'])
    assert.equal(requestInterval(api, cutoff), 220)
})

test('read saturation leaves capacity for an order and queued cancellations never execute', async () => {
  const engine = new RequestEngine(Date.now, 0)
  const controller = new AbortController()
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = 0
  const reads = Array.from({ length: 6 }, (_, n) =>
    engine.schedule(`ka${n}`, 'read', controller.signal, async () => {
      started++
      await held
    }),
  )
  await delay(0)
  assert.equal(started, 6)
  const queued = engine.schedule('ka99', 'read', controller.signal, async () => {
    started++
  })
  const rejected = assert.rejects(queued, code('CANCELLED'))
  assert.equal(
    await engine.schedule('kt10000', 'order', controller.signal, async () => 'order'),
    'order',
  )
  assert.equal(started, 6)
  controller.abort(new BrokerError('CANCELLED', 'cancel'))
  release()
  await Promise.all([...reads, rejected])
  assert.equal(started, 6)
})

test('429 code 5, non-JSON 503, transport failure and Kiwoom rate codes retry only reads', async () => {
  const failures = [
    () => response(5, 429),
    () => response(5),
    ...[1700, 1701, 1702].map((value) => () => response(value)),
    () => new Response('temporarily unavailable', { status: 503 }),
    () => {
      throw new TypeError('private transport details')
    },
  ]
  for (const fail of failures) {
    const calls: { headers: Headers; body: string }[] = []
    const c = client((async (_url, options) => {
      calls.push({ headers: new Headers(options?.headers), body: String(options?.body) })
      return calls.length === 1 ? fail() : response()
    }) as typeof fetch)
    try {
      await c.page('ka10001', '/api/dostk/stkinfo', BODY, 'next-page')
      assert.equal(calls.length, 2)
      assert.equal(calls[0].body, calls[1].body)
      assert.equal(calls[1].headers.get('next-key'), 'next-page')
      assert.equal(calls[1].headers.get('cont-yn'), 'Y')
    } finally {
      c.dispose()
    }
  }
})

test('Retry-After cools down the shared TR lane but does not block another API', async () => {
  const starts: { api: string; at: number }[] = []
  let limited!: () => void
  const hit = new Promise<void>((resolve) => {
    limited = resolve
  })
  const c = client((async (_url, options) => {
    const api = new Headers(options?.headers).get('api-id') ?? ''
    starts.push({ api, at: performance.now() })
    if (starts.length === 1) {
      limited()
      return response(5, 429, { 'Retry-After': '0.08' })
    }
    return response()
  }) as typeof fetch)
  try {
    const first = c.page('ka10001', '/api/dostk/stkinfo', BODY)
    await hit
    await delay(0)
    await Promise.all([
      first,
      c.page('ka10001', '/api/dostk/stkinfo', BODY),
      c.page('ka10004', '/api/dostk/mrkcond', BODY),
    ])
    const a = starts.filter((x) => x.api === 'ka10001')
    assert.equal(a.length, 3)
    assert.ok(a[1].at - a[0].at >= 75)
    const unrelated = starts.find((x) => x.api === 'ka10004')
    assert.ok(unrelated && unrelated.at < a[1].at)
    assert.equal(retryAfter('Wed, 11 Nov 2026 03:00:02 GMT', NOW), 2000)
    assert.equal(retryAfter('invalid', NOW), 0)
  } finally {
    c.dispose()
  }
})

test('transient failures stop at four attempts; invalid input, credentials and malformed success never retry', async () => {
  let calls = 0
  const c = client((async () => {
    calls++
    return response(5, 429)
  }) as typeof fetch)
  await assert.rejects(c.page('ka10001', '/api/dostk/stkinfo', BODY), code('5'))
  assert.equal(calls, 4)
  c.dispose()
  for (const reply of [
    () => response(8002),
    () => response(1901),
    () => new Response('null'),
    () => new Response('{}'),
  ]) {
    calls = 0
    const permanent = client((async () => {
      calls++
      return reply()
    }) as typeof fetch)
    await assert.rejects(permanent.page('ka10001', '/api/dostk/stkinfo', BODY))
    assert.equal(calls, 1)
    permanent.dispose()
  }
})

test('exponential backoff is bounded and every retry observes the TR pace', async () => {
  const starts: number[] = []
  const c = client(
    (async () => {
      starts.push(performance.now())
      return response(5, 429)
    }) as typeof fetch,
    { retryBaseMs: 15 },
  )
  await assert.rejects(c.page('ka10001', '/api/dostk/stkinfo', BODY))
  assert.equal(starts.length, 4)
  for (let n = 1; n < starts.length; n++)
    assert.ok(starts[n] - starts[n - 1] >= 15 * 2 ** (n - 1) - 2)
  c.dispose()
})

test('fetch and response-body stalls time out, and a queued request expires without being sent', async () => {
  for (const bodyStall of [false, true]) {
    let calls = 0
    const c = client(
      (async () => {
        calls++
        return bodyStall
          ? ({ text: () => new Promise(() => {}) } as Response)
          : await new Promise<Response>(() => {})
      }) as typeof fetch,
      { requestTimeoutMs: 12, operationTimeoutMs: 200, maxRetries: 1 },
    )
    await assert.rejects(c.page('ka10001', '/api/dostk/stkinfo', BODY), code('REQUEST_TIMEOUT'))
    assert.equal(calls, 2)
    c.dispose()
  }
  let calls = 0
  const c = client(
    (async () => {
      calls++
      return response(5, 429, { 'Retry-After': '120' })
    }) as typeof fetch,
    { requestTimeoutMs: 100, operationTimeoutMs: 35 },
  )
  await assert.rejects(c.page('ka10001', '/api/dostk/stkinfo', BODY), code('TIMEOUT'))
  assert.equal(calls, 1)
  c.dispose()
})

test('dispose interrupts in-flight requests and cooldown queues without subsequent requests', async () => {
  let calls = 0
  const c = client((async () => {
    calls++
    return response(5, 429, { 'Retry-After': '60' })
  }) as typeof fetch)
  const pending = c.page('ka10001', '/api/dostk/stkinfo', BODY)
  const rejected = assert.rejects(pending, code('CANCELLED'))
  await delay(10)
  c.dispose()
  await rejected
  assert.equal(calls, 1)
  const hanging = client((async () => await new Promise<Response>(() => {})) as typeof fetch)
  const active = assert.rejects(
    hanging.page('ka10004', '/api/dostk/mrkcond', BODY),
    code('CANCELLED'),
  )
  await delay(0)
  hanging.dispose()
  await active
})

test('all twelve order TRs never retry rate limits, network failures, expired tokens, server errors or timeouts', async () => {
  for (const { apiId } of listApis().filter((api) => !api.readOnly)) {
    for (const fail of [
      () => response(5, 429),
      () => response(8005),
      () => response(0, 503),
      () => {
        throw new Error('lost response')
      },
      () => new Promise<Response>(() => {}),
    ]) {
      let calls = 0
      const c = client(
        (async () => {
          calls++
          return fail()
        }) as typeof fetch,
        { requestTimeoutMs: 10 },
      )
      await assert.rejects(c.order(apiId, getApiDefinition(apiId).example))
      assert.equal(calls, 1)
      await assert.rejects(c.page(apiId, getApiDefinition(apiId).path, BODY), code('INVALID_INPUT'))
      assert.equal(calls, 1)
      c.dispose()
    }
  }
})

test('pagination retries the failed page without duplicating rows and has an overall deadline', async () => {
  const keys: (string | null)[] = []
  const c = client((async (_url, options) => {
    const key = new Headers(options?.headers).get('next-key')
    keys.push(key)
    if (keys.length === 2) return response(5, 429)
    return new Response(JSON.stringify({ return_code: 0, list: [key ? { id: 2 } : { id: 1 }] }), {
      headers: key ? {} : { 'cont-yn': 'Y', 'next-key': 'second' },
    })
  }) as typeof fetch)
  assert.deepEqual((await c.allPages('ka10099', '/api/dostk/stkinfo', {}, 'list')).list, [
    { id: 1 },
    { id: 2 },
  ])
  assert.deepEqual(keys, [null, 'second', 'second'])
  c.dispose()
  let calls = 0
  const slow = client(
    (async () => {
      await delay(10)
      return new Response(JSON.stringify({ return_code: 0, list: [] }), {
        headers: { 'cont-yn': 'Y', 'next-key': String(++calls) },
      })
    }) as typeof fetch,
    { paginationTimeoutMs: 28 },
  )
  await assert.rejects(slow.allPages('ka10099', '/api/dostk/stkinfo', {}, 'list'), code('TIMEOUT'))
  slow.dispose()
})

test('a failing shared token refresh has one retry budget across all waiting TRs', async () => {
  let calls = 0
  const c = client((async () => {
    calls++
    return response(5, 429)
  }) as typeof fetch)
  delete c.credentials.token
  const results = await Promise.allSettled(
    ['ka10001', 'ka10004', 'ka10080'].map((api) => c.page(api, '/api/dostk/stkinfo', BODY)),
  )
  assert.ok(results.every((r) => r.status === 'rejected'))
  assert.equal(calls, 4)
  c.dispose()
})

test('a delayed rejection of an old token does not invalidate a newly refreshed token', async () => {
  let tokens = 0
  const calls = new Map<string, number>()
  const c = client((async (url, options) => {
    if (String(url).endsWith('/oauth2/token')) {
      tokens++
      return new Response(
        JSON.stringify({ return_code: 0, token: 'new-token', expires_dt: '20261112120000' }),
      )
    }
    const headers = new Headers(options?.headers)
    const api = headers.get('api-id') ?? ''
    calls.set(api, (calls.get(api) ?? 0) + 1)
    if (headers.get('authorization') === 'Bearer private-token') {
      if (api === 'ka10004') await delay(20)
      return response(8005)
    }
    assert.equal(headers.get('authorization'), 'Bearer new-token')
    return response()
  }) as typeof fetch)
  try {
    await Promise.all(['ka10001', 'ka10004'].map((api) => c.page(api, '/api/dostk/stkinfo', BODY)))
    assert.equal(tokens, 1)
    assert.deepEqual([...calls.values()], [2, 2])
  } finally {
    c.dispose()
  }
})

test('bounded read queue rejects overflow and retains order capacity', async () => {
  const engine = new RequestEngine(Date.now, 0, 1, 0, 32)
  const controller = new AbortController()
  let sent = 0
  const reads = Array.from({ length: 30 }, (_, n) =>
    engine.schedule(`ka${n}`, 'read', controller.signal, async () => {
      sent++
    }),
  )
  const settled = Promise.allSettled(reads)
  await assert.rejects(
    engine.schedule('kaOverflow', 'read', controller.signal, async () => {}),
    code('BUSY'),
  )
  assert.equal(
    await engine.schedule('kt10000', 'order', controller.signal, async () => 'accepted'),
    'accepted',
  )
  controller.abort(new BrokerError('CANCELLED', 'cancel'))
  assert.ok((await settled).every((result) => result.status === 'rejected'))
  assert.equal(sent, 0)
})
