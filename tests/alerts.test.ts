import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { AlertCenter, type AlertPorts } from '../src/main/alert-center.ts'
import {
  ChannelError,
  channelRequest,
  normalizeSecret,
  sendChannel,
  telegramChats,
} from '../src/main/alert-channels.ts'
import {
  type AlertItem,
  alertOutputs,
  defaultAlertSettings,
  mergeAlertSettings,
  parseAlertCommand,
  parseAlertSettings,
  pendingSticky,
} from '../src/shared/alerts.ts'

const SLACK = 'https://hooks.slack.com/services/T0001/B0002/abcdefSECRET1234'
const DISCORD =
  'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_SECRET'
const TOKEN = '123456789:AAEabcdefghijklmnopqrstuvwxyz_SECRET'
const NOW = Date.parse('2026-12-14T10:00:00+09:00')
const MESSAGE = {
  kind: 'signal',
  title: '에코프로 · 거래량 급증',
  subtitle: '112,300원 +4.21% · 10:20',
  body: '1분 거래량 직전 20분 평균의 8.0배 · 약 8억',
  tone: 'up',
  createdAt: new Date(NOW).toISOString(),
} as const
const connected = { enabled: true, configured: true }
const offline = { enabled: false, configured: false }
const NO_CHANNELS = { slack: offline, discord: offline, telegram: offline }

test('alert commands and settings are validated', () => {
  assert.deepEqual(parseAlertCommand({ type: 'ack', id: 'a-1', extra: true }), {
    type: 'ack',
    id: 'a-1',
  })
  assert.deepEqual(parseAlertCommand({ type: 'ack-all', sticky: true }), {
    type: 'ack-all',
    sticky: true,
  })
  assert.deepEqual(parseAlertCommand({ type: 'ack-all', sticky: 'yes' }), { type: 'ack-all' })
  assert.deepEqual(parseAlertCommand({ type: 'connect', channel: 'slack', secret: ` ${SLACK} ` }), {
    type: 'connect',
    channel: 'slack',
    secret: SLACK,
  })
  assert.deepEqual(
    parseAlertCommand({ type: 'channel', channel: 'telegram', chatId: ' -1001234567890 ' }),
    { type: 'channel', channel: 'telegram', chatId: '-1001234567890' },
  )
  assert.deepEqual(parseAlertCommand({ type: 'test', output: 'sticky' }), {
    type: 'test',
    output: 'sticky',
  })
  for (const bad of [
    null,
    { type: 'ack', id: '../x' },
    { type: 'connect', channel: 'email', secret: 'x' },
    { type: 'connect', channel: 'slack', secret: '  ' },
    { type: 'channel', channel: 'telegram', chatId: 'me; drop' },
    { type: 'channel', channel: 'slack', enabled: 'yes' },
    { type: 'test', output: 'sms' },
    { type: 'settings', settings: { renotifyMinutes: 2 } },
    { type: 'settings', settings: { routes: { signal: { fax: true } } } },
    { type: 'settings', settings: { routes: { test: { desktop: true } } } },
    { type: 'settings', settings: { sticky: { position: 'center' } } },
    { type: 'nope' },
  ])
    assert.throws(() => parseAlertCommand(bad), `${JSON.stringify(bad)}`)

  const merged = mergeAlertSettings(
    defaultAlertSettings(),
    parseAlertSettings({
      desktop: { sound: false },
      sticky: { position: 'bottom-left' },
      renotifyMinutes: 5,
      routes: { news: { sticky: true } },
    }),
  )
  assert.deepEqual(merged.desktop, { enabled: true, sound: false })
  assert.deepEqual(merged.sticky, { enabled: true, position: 'bottom-left' })
  assert.equal(merged.renotifyMinutes, 5)
  assert.equal(merged.routes.news.sticky, true)
  assert.equal(merged.routes.news.desktop, true)
  assert.equal(merged.routes.signal.sticky, true)
  // The defaults were not touched.
  assert.equal(defaultAlertSettings().routes.news.sticky, false)
})

test('an alert goes to the outputs its kind is routed to and that are available', () => {
  const settings = defaultAlertSettings()
  assert.deepEqual(alertOutputs(settings, NO_CHANNELS, { kind: 'signal' }), ['desktop', 'sticky'])
  assert.deepEqual(alertOutputs(settings, NO_CHANNELS, { kind: 'news' }), ['desktop'])
  const channels = {
    slack: connected,
    discord: { enabled: false, configured: true },
    telegram: connected,
  }
  // Telegram has a bot but no chat yet; Discord is switched off.
  assert.deepEqual(alertOutputs(settings, channels, { kind: 'signal' }), [
    'desktop',
    'sticky',
    'slack',
  ])
  assert.deepEqual(
    alertOutputs(
      settings,
      { ...channels, telegram: { ...connected, chatId: '42' } },
      { kind: 'forceSell' },
    ),
    ['desktop', 'sticky', 'slack', 'telegram'],
  )
  settings.desktop.enabled = false
  settings.sticky.enabled = false
  assert.deepEqual(alertOutputs(settings, NO_CHANNELS, { kind: 'signal' }), [])
  // A test goes exactly where it is pointed, whatever is switched on.
  assert.deepEqual(alertOutputs(settings, NO_CHANNELS, { kind: 'test', only: ['sticky'] }), [
    'sticky',
  ])
  assert.deepEqual(alertOutputs(settings, NO_CHANNELS, { kind: 'test' }), [])

  const item = (id: string, edit: Partial<AlertItem> = {}): AlertItem => ({
    id,
    kind: 'signal',
    title: id,
    body: '',
    createdAt: '',
    sticky: true,
    deliveries: {},
    ...edit,
  })
  const items = [
    item('a'),
    item('b', { ackAt: 'x' }),
    item('c', { sticky: false }),
    item('d', { kind: 'test' }),
  ]
  assert.deepEqual(
    pendingSticky(defaultAlertSettings(), items).map((entry) => entry.id),
    ['a', 'd'],
  )
  // With the stack switched off only a test of the stack itself still shows.
  assert.deepEqual(
    pendingSticky(settings, items).map((entry) => entry.id),
    ['d'],
  )
})

test('channel secrets must belong to their own service', () => {
  assert.equal(normalizeSecret('slack', `  ${SLACK}?x=1#frag `), SLACK)
  assert.equal(normalizeSecret('discord', DISCORD), DISCORD)
  assert.equal(
    normalizeSecret('discord', DISCORD.replace('discord.com/api', 'discordapp.com/api/v10')),
    DISCORD.replace('discord.com/api', 'discordapp.com/api/v10'),
  )
  assert.equal(normalizeSecret('telegram', ` ${TOKEN}\n`), TOKEN)
  for (const [channel, value] of [
    ['slack', SLACK.replace('https:', 'http:')],
    ['slack', SLACK.replace('hooks.slack.com', 'hooks.slack.com.evil.example')],
    ['slack', SLACK.replace('https://', 'https://user:pw@')],
    ['slack', SLACK.replace('hooks.slack.com', 'hooks.slack.com:8443')],
    ['slack', 'https://hooks.slack.com/workflows/T0001/B0002/abc'],
    ['slack', DISCORD],
    ['discord', SLACK],
    ['discord', 'https://discord.com/api/webhooks/123456789012345678/short'],
    ['discord', 'https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz'],
    ['telegram', 'https://api.telegram.org/bot123:abc'],
    ['telegram', '123456789:short'],
    ['telegram', `${TOKEN}/../../x`],
    ['slack', 'not a url'],
  ] as const)
    assert.throws(() => normalizeSecret(channel, value), ChannelError, `${channel} ${value}`)
})

test('channel requests escape alert text and never ping anyone', () => {
  const hostile = {
    ...MESSAGE,
    title: '<!channel> *급등* & <b>굵게</b>',
    body: '@everyone <@123> <a href="https://evil.example">link</a>',
  }
  const slack = channelRequest('slack', SLACK, undefined, hostile)
  assert.equal(slack.url, SLACK)
  assert.equal(
    slack.body.text,
    [
      '*&lt;!channel&gt; ∗급등∗ &amp; &lt;b&gt;굵게&lt;/b&gt;*',
      MESSAGE.subtitle,
      '@everyone &lt;@123&gt; &lt;a href="https://evil.example"&gt;link&lt;/a&gt;',
    ].join('\n'),
  )

  const discord = channelRequest('discord', DISCORD, undefined, hostile)
  assert.equal(discord.url, `${DISCORD}?wait=true`)
  assert.deepEqual(discord.body.allowed_mentions, { parse: [] })
  const [embed] = discord.body.embeds as Record<string, unknown>[]
  assert.equal(embed.title, hostile.title)
  assert.equal(embed.color, 0xe5484d)
  assert.equal(embed.timestamp, MESSAGE.createdAt)
  assert.deepEqual(embed.footer, { text: 'ATS · 준비된 종목 특이점' })

  const telegram = channelRequest('telegram', TOKEN, '-100123', hostile)
  assert.equal(telegram.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`)
  assert.equal(telegram.body.chat_id, '-100123')
  assert.equal(telegram.body.parse_mode, 'HTML')
  assert.match(
    String(telegram.body.text),
    /^<b>&lt;!channel&gt; \*급등\* &amp; &lt;b&gt;굵게&lt;\/b&gt;<\/b>\n/,
  )
  assert.doesNotMatch(String(telegram.body.text), /<a href/)
  assert.throws(() => channelRequest('telegram', TOKEN, undefined, MESSAGE), /채팅을 먼저 지정/)

  // Long AI output is cut to what each service accepts.
  const long = { ...MESSAGE, body: '가'.repeat(5000) }
  assert.ok(String(channelRequest('slack', SLACK, undefined, long).body.text).length <= 3000)
  assert.ok(String(channelRequest('telegram', TOKEN, '1', long).body.text).length <= 3500)
})

/** A fetch that answers from a queue and records what was asked. */
function fakeFetch(...answers: (Response | Error)[]) {
  const calls: { url: string; init?: RequestInit; body?: Record<string, unknown> }[] = []
  const fetcher = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({
      url: String(input),
      init,
      ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}),
    })
    const answer = answers.length > 1 ? answers.shift() : answers[0]
    if (!answer) throw new Error('no answer queued')
    if (answer instanceof Error) throw answer
    return answer.clone()
  }) as typeof fetch
  return { fetcher, calls }
}
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers })

test('sending reports failures in plain words without leaking the secret', async () => {
  const ok = fakeFetch(new Response('ok'))
  await sendChannel(ok.fetcher, 'slack', SLACK, undefined, MESSAGE)
  assert.equal(ok.calls.length, 1)
  assert.equal(ok.calls[0].init?.method, 'POST')
  // A redirect would carry the webhook path to another host.
  assert.equal(ok.calls[0].init?.redirect, 'error')

  const gone = fakeFetch(new Response('no_service', { status: 404 }))
  await assert.rejects(
    sendChannel(gone.fetcher, 'slack', SLACK, undefined, MESSAGE),
    /Slack 웹훅이 삭제되었거나/,
  )
  assert.equal(gone.calls.length, 1)

  // One retry after a short server hiccup.
  const flaky = fakeFetch(
    new Response('busy', { status: 503, headers: { 'retry-after': '0.01' } }),
    new Response('ok'),
  )
  await sendChannel(flaky.fetcher, 'discord', DISCORD, undefined, MESSAGE)
  assert.equal(flaky.calls.length, 2)
  // A long rate limit is reported instead of blocking.
  const limited = fakeFetch(json({ retry_after: 30 }, 429))
  await assert.rejects(
    sendChannel(limited.fetcher, 'discord', DISCORD, undefined, MESSAGE),
    /전송 한도를 넘었습니다/,
  )
  assert.equal(limited.calls.length, 1)

  const echo = fakeFetch(
    json({ ok: false, description: `Bad Request: token ${TOKEN} cannot do that` }, 400),
  )
  const error = await sendChannel(echo.fetcher, 'telegram', TOKEN, '42', MESSAGE).then(
    () => undefined,
    (cause: Error) => cause,
  )
  assert.ok(error instanceof ChannelError)
  assert.match(error.message, /Telegram 전송 실패 \(HTTP 400\)/)
  assert.doesNotMatch(error.message, /SECRET/)
  const missing = fakeFetch(json({ ok: false, description: 'Bad Request: chat not found' }, 400))
  await assert.rejects(
    sendChannel(missing.fetcher, 'telegram', TOKEN, '42', MESSAGE),
    /봇에게 먼저 아무 메시지나/,
  )
})

test('telegram chats are listed newest first without duplicates', async () => {
  const { fetcher, calls } = fakeFetch(
    json({
      ok: true,
      result: [
        {
          update_id: 1,
          message: { chat: { id: 42, type: 'private', first_name: '길동', last_name: '홍' } },
        },
        {
          update_id: 2,
          my_chat_member: { chat: { id: -100777, type: 'supergroup', title: '매매 알림방' } },
        },
        { update_id: 3, message: { chat: { id: 42, type: 'private', first_name: '길동' } } },
        {
          update_id: 4,
          channel_post: { chat: { id: -100888, type: 'channel', username: 'ats_feed' } },
        },
        { update_id: 5, poll: {} },
      ],
    }),
  )
  assert.deepEqual(await telegramChats(fetcher, TOKEN), [
    { id: '-100888', title: '@ats_feed', type: 'channel' },
    { id: '42', title: '길동', type: 'private' },
    { id: '-100777', title: '매매 알림방', type: 'supergroup' },
  ])
  // No offset: the updates stay unconfirmed, so a later bot command reader still sees them.
  assert.deepEqual(calls[0].body, { timeout: 0, limit: 100 })
})

// ---- Alert center ------------------------------------------------------------------------------

interface Harness {
  center: AlertCenter
  shown: { id: string; silent: boolean }[]
  removed: string[]
  sticky: number[]
  badges: number[]
  opened: AlertItem[]
  beeps: number
  attention: number
  calls: ReturnType<typeof fakeFetch>['calls']
  file: string
  secretsFile: string
  advance: (ms: number) => void
  /** Starts another center on the same files, as after an app restart. */
  restart: () => Promise<Harness>
}
async function harness(
  t: TestContext,
  options: {
    answers?: (Response | Error)[]
    desktop?: { ok: boolean; error?: string } | 'silent'
    secure?: boolean
    directory?: string
    /** Centers sharing the directory, disposed before it is removed. */
    centers?: AlertCenter[]
  } = {},
): Promise<Harness> {
  const directory = options.directory ?? (await mkdtemp(join(tmpdir(), 'ats-alerts-')))
  const centers = options.centers ?? []
  if (!options.centers)
    t.after(async () => {
      for (const center of centers) await center.dispose()
      await rm(directory, { recursive: true, force: true })
    })
  let now = NOW
  const network = fakeFetch(...(options.answers ?? [new Response('ok')]))
  const state: Omit<Harness, 'center' | 'restart' | 'advance'> = {
    shown: [],
    removed: [],
    sticky: [],
    badges: [],
    opened: [],
    beeps: 0,
    attention: 0,
    calls: network.calls,
    file: join(directory, 'alerts.json'),
    secretsFile: join(directory, 'alert-channels.enc'),
  }
  const ports: AlertPorts = {
    file: state.file,
    secretsFile: state.secretsFile,
    // Reversible, but nothing like the plain text.
    cipher: {
      available: async () => options.secure !== false,
      encrypt: async (value) => Buffer.from(Buffer.from(value).toString('base64')),
      decrypt: async (value) => Buffer.from(value.toString(), 'base64').toString(),
    },
    desktop: {
      supported: () => true,
      platform: 'darwin',
      packaged: true,
      show: (item, { silent }, done) => {
        state.shown.push({ id: item.id, silent })
        if (options.desktop !== 'silent') done(options.desktop ?? { ok: true })
      },
      remove: (id) => state.removed.push(id),
      openSettings: async () => {},
    },
    sticky: (count) => state.sticky.push(count),
    open: (item) => state.opened.push(item),
    badge: (count) => state.badges.push(count),
    beep: () => {
      state.beeps++
    },
    attention: () => {
      state.attention++
    },
    fetcher: network.fetcher,
    changed: () => {},
    now: () => now,
  }
  const center = new AlertCenter(ports)
  centers.push(center)
  await center.initialize()
  return Object.assign(state, {
    center,
    advance: (ms: number) => {
      now += ms
    },
    restart: async () => {
      await center.dispose()
      return harness(t, { ...options, directory, centers })
    },
  })
}
const SIGNAL = {
  kind: 'signal',
  title: '에코프로 · 거래량 급증',
  subtitle: '112,300원 +4.21% · 10:20',
  body: '1분 거래량 직전 20분 평균의 8.0배 · 약 8억',
  tone: 'up',
  symbol: '086520',
  target: { type: 'stock', symbol: '086520', name: '에코프로' },
} as const
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('an alert stays unconfirmed, on screen and across restarts, until it is confirmed', async (t) => {
  const env = await harness(t)
  const item = env.center.push(SIGNAL)
  assert.equal(item.sticky, true)
  assert.deepEqual(env.shown, [{ id: item.id, silent: false }])
  assert.equal(env.sticky.at(-1), 1)
  assert.equal(env.badges.at(-1), 1)
  assert.equal(env.attention, 1)
  let state = env.center.snapshot()
  assert.equal(state.unacked, 1)
  assert.equal(state.items[0].deliveries.desktop?.ok, true)
  assert.equal(state.items[0].deliveries.sticky?.ok, true)
  assert.equal(state.desktop.last?.ok, true)

  // Quitting and reopening the app brings the unconfirmed alert back up.
  const again = await env.restart()
  assert.equal(again.sticky.at(-1), 1)
  assert.equal(again.badges.at(-1), 1)
  assert.equal(again.center.snapshot().items[0].id, item.id)
  assert.equal(again.shown.length, 0)

  await again.center.command({ type: 'open', id: item.id })
  state = again.center.snapshot()
  assert.equal(state.unacked, 0)
  assert.ok(state.items[0].ackAt)
  assert.equal(again.sticky.at(-1), 0)
  assert.equal(again.badges.at(-1), 0)
  // The system notification is taken down with it.
  assert.deepEqual(again.removed, [item.id])
  assert.equal(again.opened[0].target?.type, 'stock')

  // Confirmed alerts stay in the history until they are cleared.
  await again.center.command({ type: 'clear' })
  assert.equal(again.center.snapshot().items.length, 0)
})

test('routes decide where each kind of alert shows up', async (t) => {
  const env = await harness(t)
  const news = env.center.push({ kind: 'news', title: '새 글', body: '본문' })
  assert.equal(news.sticky, false)
  assert.equal(env.sticky.at(-1), 0)
  assert.equal(env.shown.length, 1)
  assert.equal(env.center.routed('news'), true)

  await env.center.command({
    type: 'settings',
    settings: { desktop: { enabled: false }, routes: { signal: { sticky: false } } },
  })
  assert.equal(env.center.routed('news'), false)
  assert.equal(env.center.routed('signal'), false)
  // Nothing shows, but the alert is still kept in the list.
  const quiet = env.center.push(SIGNAL)
  assert.equal(quiet.sticky, false)
  assert.equal(env.shown.length, 1)
  assert.equal(env.center.snapshot().unacked, 2)

  // Without a system notification the stack makes the sound itself.
  await env.center.command({ type: 'settings', settings: { routes: { signal: { sticky: true } } } })
  env.center.push(SIGNAL)
  assert.equal(env.beeps, 1)
  env.center.push({ ...SIGNAL, silent: true })
  assert.equal(env.beeps, 1)

  // "모두 확인" in the stack leaves alerts the stack never showed.
  await env.center.command({ type: 'ack-all', sticky: true })
  assert.equal(env.center.snapshot().unacked, 2)
  await env.center.command({ type: 'ack-all' })
  assert.equal(env.center.snapshot().unacked, 0)
})

test('a test alert reports what the system did and disappears once seen', async (t) => {
  const env = await harness(t, { desktop: { ok: false, error: 'Notifications are not allowed' } })
  await env.center.command({ type: 'settings', settings: { sticky: { enabled: false } } })
  await env.center.command({ type: 'test', output: 'desktop' })
  let state = env.center.snapshot()
  assert.equal(state.items[0].kind, 'test')
  assert.equal(state.items[0].sticky, false)
  assert.deepEqual(state.desktop.last?.error, 'Notifications are not allowed')
  await env.center.command({ type: 'ack', id: state.items[0].id })

  // The stack can be tried even while it is switched off.
  await env.center.command({ type: 'test', output: 'sticky' })
  state = env.center.snapshot()
  assert.equal(state.items[0].sticky, true)
  assert.equal(env.sticky.at(-1), 1)
  assert.equal(env.shown.length, 1)
  await env.center.command({ type: 'ack-all', sticky: true })
  assert.equal(env.center.snapshot().items.length, 0)
  assert.equal(env.sticky.at(-1), 0)

  // Tests are never written to disk.
  await env.center.command({ type: 'test', output: 'sticky' })
  const again = await env.restart()
  assert.equal(again.center.snapshot().items.length, 0)
})

test('a system that never confirms a notification is reported as a failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const env = await harness(t, { desktop: 'silent' })
  env.center.push(SIGNAL)
  assert.equal(env.center.snapshot().desktop.last, undefined)
  t.mock.timers.tick(6000)
  const last = env.center.snapshot().desktop.last
  assert.equal(last?.ok, false)
  assert.match(last?.error ?? '', /알림 권한을 확인/)
  t.mock.timers.reset()
})

test('unconfirmed alerts are repeated when re-notify is on', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const env = await harness(t)
  const item = env.center.push(SIGNAL)
  t.mock.timers.tick(60_000)
  // Off by default.
  assert.equal(env.shown.length, 1)
  await env.center.command({ type: 'settings', settings: { renotifyMinutes: 1 } })
  env.advance(59_000)
  t.mock.timers.tick(15_000)
  assert.equal(env.shown.length, 1)
  env.advance(2_000)
  t.mock.timers.tick(15_000)
  // The same id replaces the earlier notification instead of stacking another.
  assert.deepEqual(env.shown.at(-1), { id: item.id, silent: false })
  assert.equal(env.shown.length, 2)
  assert.equal(env.attention, 2)
  await env.center.command({ type: 'ack', id: item.id })
  env.advance(120_000)
  t.mock.timers.tick(15_000)
  assert.equal(env.shown.length, 2)
  t.mock.timers.reset()
})

test('a chat channel is connected, used, and its secret kept out of plain files', async (t) => {
  const env = await harness(t)
  await assert.rejects(env.center.command({ type: 'test', output: 'slack' }), /먼저 연결/)
  await assert.rejects(
    env.center.command({ type: 'connect', channel: 'slack', secret: DISCORD }),
    /Slack Incoming Webhook URL이 아닙니다/,
  )
  assert.equal(env.calls.length, 0)

  await env.center.command({ type: 'connect', channel: 'slack', secret: SLACK })
  // Connecting proves the webhook by posting a greeting.
  assert.equal(env.calls.length, 1)
  assert.equal(env.calls[0].url, SLACK)
  let slack = env.center.snapshot().channels.slack
  assert.equal(slack.configured, true)
  assert.equal(slack.enabled, true)
  assert.equal(slack.hint, '…1234')
  assert.ok(slack.lastOkAt)
  assert.doesNotMatch(JSON.stringify(env.center.snapshot()), /SECRET/)

  const item = env.center.push(SIGNAL)
  await settle()
  assert.equal(env.calls.length, 2)
  assert.match(String(env.calls[1].body?.text), /에코프로 · 거래량 급증/)
  assert.equal(
    env.center.snapshot().items.find((entry) => entry.id === item.id)?.deliveries.slack?.ok,
    true,
  )

  // Switched off, it is skipped; the connection stays.
  await env.center.command({ type: 'channel', channel: 'slack', enabled: false })
  env.center.push(SIGNAL)
  await settle()
  assert.equal(env.calls.length, 2)

  const again = await env.restart()
  slack = again.center.snapshot().channels.slack
  assert.equal(slack.configured, true)
  assert.equal(slack.enabled, false)
  assert.doesNotMatch(await readFile(env.file, 'utf8'), /SECRET|hooks\.slack\.com/)
  assert.doesNotMatch(await readFile(env.secretsFile, 'utf8'), /SECRET|hooks\.slack\.com/)

  await again.center.command({ type: 'disconnect', channel: 'slack' })
  assert.equal(again.center.snapshot().channels.slack.configured, false)
  await assert.rejects(readFile(env.secretsFile), /ENOENT/)
})

test('a failed delivery is recorded and never breaks the alert', async (t) => {
  const env = await harness(t, {
    answers: [new Response('ok'), new Response('no_service', { status: 404 })],
  })
  await env.center.command({ type: 'connect', channel: 'slack', secret: SLACK })
  const item = env.center.push(SIGNAL)
  await settle()
  const state = env.center.snapshot()
  const delivery = state.items.find((entry) => entry.id === item.id)?.deliveries.slack
  assert.equal(delivery?.ok, false)
  assert.match(delivery?.error ?? '', /Slack 웹훅이 삭제되었거나/)
  assert.match(state.channels.slack.lastError ?? '', /Slack 웹훅이 삭제되었거나/)
  // The other outputs were not affected.
  assert.equal(state.items[0].deliveries.desktop?.ok, true)
  assert.equal(state.items[0].sticky, true)
  await assert.rejects(env.center.command({ type: 'test', output: 'slack' }), /삭제되었거나/)
})

test('telegram needs a bot and a chat before it receives alerts', async (t) => {
  const env = await harness(t, {
    answers: [
      json({ ok: true, result: { username: 'ats_alert_bot' } }),
      json({
        ok: true,
        result: [
          { update_id: 1, message: { chat: { id: 42, type: 'private', first_name: '길동' } } },
        ],
      }),
      json({ ok: true, result: {} }),
    ],
  })
  await assert.rejects(env.center.chats(), /봇을 먼저 연결/)
  await env.center.command({ type: 'connect', channel: 'telegram', secret: TOKEN })
  assert.match(env.calls[0].url, /\/getMe$/)
  let telegram = env.center.snapshot().channels.telegram
  assert.equal(telegram.label, '@ats_alert_bot')
  assert.equal(telegram.configured, true)
  assert.equal(telegram.chatId, undefined)
  // No chat yet: nothing is sent.
  env.center.push(SIGNAL)
  await settle()
  assert.equal(env.calls.length, 1)

  assert.deepEqual(await env.center.chats(), [{ id: '42', title: '길동', type: 'private' }])
  await env.center.command({
    type: 'channel',
    channel: 'telegram',
    chatId: '42',
    chatTitle: '길동',
  })
  // Choosing the chat greets it, which proves the bot may write there.
  assert.equal(env.calls.at(-1)?.body?.chat_id, '42')
  telegram = env.center.snapshot().channels.telegram
  assert.equal(telegram.chatId, '42')
  assert.equal(telegram.chatTitle, '길동')

  const sent = env.calls.length
  env.center.push(SIGNAL)
  await settle()
  assert.equal(env.calls.length, sent + 1)
  assert.match(String(env.calls.at(-1)?.body?.text), /<b>에코프로 · 거래량 급증<\/b>/)
})

test('without OS secure storage a channel cannot be connected', async (t) => {
  const env = await harness(t, { secure: false })
  assert.equal(env.center.snapshot().secureStorage, false)
  await assert.rejects(
    env.center.command({ type: 'connect', channel: 'slack', secret: SLACK }),
    /보안 저장소/,
  )
  assert.equal(env.calls.length, 0)
  assert.equal(env.center.snapshot().channels.slack.configured, false)
})

test('a damaged alert file is set aside and the app starts clean', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-alerts-'))
  const centers: AlertCenter[] = []
  t.after(async () => {
    for (const center of centers) await center.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(join(directory, 'alerts.json'), '{"version":1,"items":[')
  const env = await harness(t, { directory, centers })
  assert.equal(env.center.snapshot().items.length, 0)
  assert.deepEqual(env.center.snapshot().settings, defaultAlertSettings())
  env.center.push(SIGNAL)
  assert.equal(env.center.snapshot().unacked, 1)
})
