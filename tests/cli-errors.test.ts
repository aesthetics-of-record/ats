import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { run } = require('../resources/cli/ats.cjs') as {
  run: (args: string[], environment: Record<string, string>) => Promise<unknown>
}
test('CLI distinguishes denied localhost access from a stopped app without exposing transport details', async (t) => {
  const environment = { ATS_BROKER_URL: 'http://127.0.0.1:12345', ATS_BROKER_TOKEN: 'a'.repeat(64) }
  for (const code of ['EPERM', 'EACCES', 'ECONNREFUSED']) {
    t.mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('private transport details'), { code }),
      })
    })
    await assert.rejects(run(['connection', 'status', '--json'], environment), (error: unknown) => {
      const failure = error as Error & { code: string }
      assert.equal(failure.code, code === 'ECONNREFUSED' ? 'APP_UNREACHABLE' : 'SANDBOX_BLOCKED')
      assert.equal(failure.message.includes('private transport details'), false)
      assert.equal(failure.message.includes(environment.ATS_BROKER_TOKEN), false)
      return true
    })
    t.mock.restoreAll()
  }
})

test('CLI reports response timeouts and malformed JSON without replaying the command', async (t) => {
  const environment = { ATS_BROKER_URL: 'http://127.0.0.1:12345', ATS_BROKER_TOKEN: 'a'.repeat(64) }
  for (const bodyTimeout of [false, true]) {
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls++
      const error = new DOMException('timeout', 'TimeoutError')
      if (!bodyTimeout) throw error
      return Object.assign(new Response(), {
        json: async () => {
          throw error
        },
      })
    })
    await assert.rejects(
      run(['stock', 'info', '005930'], environment),
      (error: unknown) => (error as { code: string }).code === 'CLI_TIMEOUT',
    )
    assert.equal(calls, 1)
    t.mock.restoreAll()
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('not JSON'))
  await assert.rejects(
    run(['stock', 'info', '005930'], environment),
    (error: unknown) => (error as { code: string }).code === 'INVALID_RESPONSE',
  )
})
