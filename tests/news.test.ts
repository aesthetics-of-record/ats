import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { type NewsAnalyzerPort, NewsService, newsNotice } from '../src/main/news-service.ts'
import { parseTelegramPage, TelegramChannel } from '../src/main/telegram-channel.ts'
import {
  extractJson,
  type NewsNotice,
  type NewsState,
  parseChannel,
  parseNewsCommand,
  parseNewsReply,
} from '../src/shared/news.ts'
import type { StockQuote } from '../src/shared/stock-cache.ts'

const NOW = Date.parse('2026-12-08T14:50:00+09:00')

function post(id: number, text: string, minutesAgo: number, extra = '') {
  const date = new Date(NOW - minutesAgo * 60_000).toISOString().replace('.000Z', '+00:00')
  return `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="FastStockNews/${id}">
    <div class="tgme_widget_message_text js-message_text" dir="auto">${text}</div>${extra}
    <div class="tgme_widget_message_footer"><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/FastStockNews/${id}"><time datetime="${date}" class="time">14:44</time></a></span></div>
  </div></div>`
}
function page(posts: string[]) {
  return `<html><body><div class="tgme_channel_info_header_title"><span>주식 급등일보</span></div>${posts.join('')}</body></html>`
}

test('parses posts from the t.me XHR fragment', async () => {
  const fragment = JSON.parse(
    await readFile(new URL('./fixtures/telegram-after.json', import.meta.url), 'utf8'),
  )
  const { posts } = parseTelegramPage(fragment, 'FastStockNews')
  assert.deepEqual(
    posts.map((item) => item.id),
    [129125, 129126],
  )
  assert.match(posts[0].text, /^✅ \[단독\] K메모리 주도권 승부수/)
  assert.match(posts[0].text, /\n이재용·최태원, 내달 광주서 입주협약\n/)
  assert.deepEqual(posts[1].links, ['https://n.news.naver.com/mnews/article/016/0002734288'])
  assert.equal(posts[0].date, '2026-12-08T09:38:43.000Z')
})

test('ignores replies, other channels and empty service posts', () => {
  const html = page([
    post(
      5,
      '본문 <br/>둘째 줄 <a href="https://example.com/a">링크</a>',
      1,
      '<span class="tgme_widget_message_meta">edited</span>',
    ),
    `<div class="tgme_widget_message" data-post="Other/9"><div class="js-message_text">x</div><time datetime="2026-12-08T05:00:00+00:00"></time></div>`,
    `<div class="tgme_widget_message service_message" data-post="FastStockNews/6"><div class="js-message_text">pinned</div></div>`,
  ])
  const { title, posts } = parseTelegramPage(html, 'faststocknews')
  assert.equal(title, '주식 급등일보')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].text, '본문\n둘째 줄 링크')
  assert.deepEqual(posts[0].links, ['https://example.com/a'])
  assert.equal(posts[0].edited, true)
})

test('polls new posts through the XHR endpoint', async () => {
  const calls: { url: string; method?: string }[] = []
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method })
    return new Response(JSON.stringify(''), { status: 200 })
  }) as typeof fetch
  const channel = new TelegramChannel('FastStockNews', fetcher)
  assert.deepEqual(await channel.after(42), [])
  assert.deepEqual(calls, [{ url: 'https://t.me/s/FastStockNews?after=42', method: 'POST' }])
})

test('validates channel names and commands', () => {
  for (const value of [
    'FastStockNews',
    '@FastStockNews',
    'https://t.me/FastStockNews',
    't.me/s/FastStockNews/',
  ])
    assert.equal(parseChannel(value), 'FastStockNews')
  assert.throws(() => parseChannel('https://example.com/x'))
  assert.throws(() => parseChannel('ab'))
  assert.deepEqual(parseNewsCommand({ type: 'analyze', id: 7 }), { type: 'analyze', id: 7 })
  assert.throws(() => parseNewsCommand({ type: 'analyze', id: -1 }))
  assert.throws(() => parseNewsCommand({ type: 'settings', settings: { prompt: '' } }))
  assert.deepEqual(parseNewsCommand({ type: 'settings', settings: { channel: '@abcd_e' } }), {
    type: 'settings',
    settings: { channel: 'abcd_e' },
  })
})

test('reads the JSON object from a model reply and clamps fields', () => {
  assert.deepEqual(extractJson('설명 {"a": "}{", "b": {"c": 1}} 끝'), { a: '}{', b: { c: 1 } })
  const reply = parseNewsReply(
    '```json\n{"headline":"보안주 강세","summary":"해킹","strength":140,"trend":"55","sentiment":"좋음","stocks":[{"name":"한싹","role":"직접"},{"name":"","code":""}],"themes":[{"name":"정보보안","stocks":["한싹","",3]}]}\n```',
  )
  assert.equal(reply.strength, 100)
  assert.equal(reply.trend, 55)
  assert.equal(reply.sentiment, '중립')
  assert.equal(reply.stocks.length, 1)
  assert.deepEqual(reply.themes[0].stocks, ['한싹'])
  assert.throws(() => parseNewsReply('분석할 수 없습니다.'))
})

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function quote(code: string, name: string, ratio: number): StockQuote {
  return {
    code,
    name,
    market: '코스닥',
    price: 1000,
    change: 10,
    ratio,
    volume: 1,
    tradeValue: 5e9,
    volumeBasis: 'KRX',
    tradeValueBasis: 'KRX',
    marketCap: 1e11,
    quoteAt: null,
    collectedAt: new Date(NOW).toISOString(),
  }
}

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-news-'))
  const symbols = [
    { code: '010170', name: '대한광통신', market: '코스닥' },
    { code: '430690', name: '한싹', market: '코스닥' },
    { code: '053800', name: '안랩', market: '코스닥' },
    { code: '263860', name: '지니언스', market: '코스닥' },
    { code: '035420', name: 'NAVER', market: '코스피' },
  ]
  const names = new Map(symbols.map((row) => [row.code, row.name]))
  const ratios: Record<string, number> = { '010170': 12.3, '430690': 8, '053800': 3, '263860': 21 }
  let latest = page([
    post(100, '오래된 공지', 120),
    post(
      101,
      '✅ [특징주] 대한광통신, 레이저용 특수광섬유 상용화<br/><a href="https://n.news.naver.com/a/1">https://n.news.naver.com/a/1</a>',
      2,
    ),
  ])
  let fresh: string[] = []
  const fetcher = (async (url: string) => {
    if (url.includes('?after=')) {
      const body = JSON.stringify(fresh.join(''))
      fresh = []
      return new Response(body)
    }
    return new Response(latest)
  }) as typeof fetch
  const prompts: string[] = []
  const states: NewsState[] = []
  const notices: NewsNotice[] = []
  let reply = JSON.stringify({
    headline: '대한광통신 특수광섬유 상용화',
    summary: '레이저용 특수광섬유 납품이 시작된다.',
    strength: 72,
    trend: 60,
    sentiment: '호재',
    stocks: [
      { name: '대한광통신', code: '010170', role: '직접', reason: '당사자' },
      { name: '없는종목', code: '', role: '테마', reason: '' },
    ],
    themes: [{ name: '정보보안', code: '', reason: '연관', stocks: ['한싹', '없는종목'] }],
  })
  let hold = false
  const analyzer: NewsAnalyzerPort = {
    run: async (_id, _config, prompt, signal) => {
      prompts.push(prompt)
      if (hold)
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('분석을 취소했습니다.'))),
        )
      return { text: reply, model: 'gpt-test', effort: '높음' }
    },
    models: async () => [],
    setReady: () => {},
    reset: () => {},
    dispose: () => {},
  }
  const service = new NewsService({
    file: join(directory, 'news.sqlite'),
    symbols: () => symbols,
    quotes: (codes) =>
      codes.flatMap((code) =>
        names.has(code) ? [quote(code, String(names.get(code)), ratios[code])] : [],
      ),
    kiwoom: {
      available: () => true,
      call: async (apiId) => {
        if (apiId === 'ka10106') return { list: [{ code: '201', name: '정보보안' }] }
        if (apiId === 'ka90001')
          return { thema_grp: [{ thema_grp_cd: '301', thema_nm: '광통신', flu_rt: '+3.10' }] }
        if (apiId === 'ka10107')
          return { list: [{ stk_cd: '053800' }, { stk_cd: '263860_AL' }, { stk_cd: '999999' }] }
        throw new Error(apiId)
      },
    },
    analyzer: () => analyzer,
    changed: (state) => states.push(state),
    notify: (notice) => {
      notices.push(notice)
      return true
    },
    fetcher,
    now: () => NOW,
    pollMs: 5,
  })
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    service,
    prompts,
    states,
    notices,
    push: (html: string) => fresh.push(html),
    setLatest: (html: string) => {
      latest = html
    },
    setReply: (text: string) => {
      reply = text
    },
    hold: (value: boolean) => {
      hold = value
    },
  }
}

test('mirrors the channel and analyses only fresh posts with verified stocks', async (t) => {
  const { service, prompts } = await setup(t)
  service.start()
  service.startAnalyzer()
  await until(
    () => service.snapshot().messages.some((item) => item.analysis?.status === 'done'),
    'analysis',
  )
  const state = service.snapshot()
  assert.equal(state.feed.status, 'live')
  assert.equal(state.feed.title, '주식 급등일보')
  assert.deepEqual(
    state.messages.map((item) => item.id),
    [100, 101],
  )
  assert.equal(state.messages[0].analysis, undefined, 'a two-hour-old post is not analysed')
  const analysis = state.messages[1].analysis
  assert.equal(analysis?.model, 'gpt-test')
  const result = analysis?.result
  assert.ok(result)
  assert.deepEqual(
    result.stocks.map((item) => [item.code, item.role]),
    [['010170', '직접']],
  )
  assert.equal(result.stocks[0].at?.ratio, 12.3)
  assert.equal(result.themes[0].kiwoom?.code, '201')
  assert.deepEqual(
    result.themes[0].stocks.map((item) => [item.code, item.pick]),
    [
      ['430690', true],
      ['053800', false],
      ['263860', false],
    ],
  )
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /\[키움 테마 목록 · 코드:이름\]\n201:정보보안/)
  assert.match(prompts[0], /대한광통신\(010170, 코스닥\) 현재가 1,000원 · 등락률 \+12\.30%/)
  assert.match(prompts[0], /대한광통신: 광통신\(301\) \+3\.10%/)
  assert.match(prompts[0], /정규장 진행 중/)
})

test('adds live posts, keeps edits and restores a cancelled re-analysis', async (t) => {
  const { service, push, setLatest, setReply, prompts, hold } = await setup(t)
  service.start()
  service.startAnalyzer()
  await until(() => service.snapshot().messages[1]?.analysis?.status === 'done', 'first')
  setReply('{"headline":"보안주","summary":"해킹 여파","stocks":[{"name":"안랩","role":"수혜"}]}')
  push(post(102, '산업은행 해킹 소식에 보안주 집단상승 중', 0))
  await until(
    () => service.snapshot().messages.find((item) => item.id === 102)?.analysis?.status === 'done',
    'live post',
  )
  const live = service.snapshot().messages.at(-1)
  assert.equal(live?.id, 102)
  assert.deepEqual(
    live?.analysis?.result?.stocks.map((item) => item.name),
    ['안랩'],
  )
  assert.equal(prompts.length, 2)

  setLatest(
    page([
      post(101, '✅ 대한광통신 수정본', 2, '<span class="tgme_widget_message_meta">edited</span>'),
      post(102, '산업은행 해킹 소식에 보안주 집단상승 중', 0),
    ]),
  )
  await service.command({ type: 'refresh' })
  await until(() => service.snapshot().messages[1]?.edited === true, 'edit')
  assert.equal(service.snapshot().messages[1].text, '✅ 대한광통신 수정본')
  assert.equal(
    service.snapshot().messages[1].analysis?.status,
    'done',
    'an edit keeps the analysis',
  )

  await service.command({ type: 'analyze', id: 100 })
  await until(() => service.snapshot().messages[0]?.analysis?.status === 'done', 'manual')
  assert.equal(prompts.length, 3)
  await assert.rejects(service.command({ type: 'analyze', id: 999 }), /찾을 수 없습니다/)

  hold(true)
  await service.command({ type: 'analyze', id: 102 })
  await until(
    () =>
      service.snapshot().messages.find((item) => item.id === 102)?.analysis?.status === 'running',
    'running',
  )
  assert.deepEqual(
    service
      .snapshot()
      .messages.find((item) => item.id === 102)
      ?.analysis?.result?.stocks.map((item) => item.name),
    ['안랩'],
    'the previous result stays visible while re-analysing',
  )
  await service.command({ type: 'cancel', id: 102 })
  await until(
    () => service.snapshot().messages.find((item) => item.id === 102)?.analysis?.status === 'done',
    'restored',
  )
  assert.equal(service.snapshot().analyzer.running, 0)
})

test('notifies once the automatic analysis of a new post finishes', async (t) => {
  const { service, push, setReply, notices, hold } = await setup(t)
  const status = (id: number) =>
    service.snapshot().messages.find((item) => item.id === id)?.analysis?.status
  service.start()
  service.startAnalyzer()
  await until(() => status(101) === 'done', 'first')
  assert.deepEqual(notices, [
    {
      channel: 'FastStockNews',
      id: 101,
      title: '▲ 강도 72 · 대한광통신 특수광섬유 상용화',
      subtitle: '급등일보 · 호재 · 기타',
      body: '대한광통신 +12.30%\n레이저용 특수광섬유 납품이 시작된다.',
      silent: false,
    },
  ])

  // A post analysed by hand (here the two-hour-old one) does not notify.
  await service.command({ type: 'analyze', id: 100 })
  await until(() => status(100) === 'done', 'manual')
  assert.equal(notices.length, 1)

  // Below the strength threshold: analysed, not notified.
  await service.command({
    type: 'settings',
    settings: { notifyMinStrength: 60, notifySound: false },
  })
  setReply(
    '{"headline":"보안주","summary":"해킹 여파","strength":45,"stocks":[{"name":"안랩","role":"수혜"}]}',
  )
  push(post(102, '산업은행 해킹 소식에 보안주 집단상승 중', 0))
  await until(() => status(102) === 'done', 'weak')
  assert.equal(notices.length, 1)

  // A failed analysis notifies with the original text only when every post is wanted.
  setReply('분석할 수 없습니다.')
  push(post(103, '[속보] 정부, 반도체 특별법 통과<br/>보조금 30조 투입', 0))
  await until(() => status(103) === 'error', 'failed strict')
  assert.equal(notices.length, 1)
  await service.command({ type: 'settings', settings: { notifyMinStrength: 0 } })
  push(post(104, '[속보] 정부, 반도체 특별법 통과<br/>보조금 30조 투입', 0))
  await until(() => status(104) === 'error', 'failed')
  assert.equal(notices.length, 2)
  assert.equal(notices[1].id, 104)
  assert.equal(notices[1].title, '[속보] 정부, 반도체 특별법 통과')
  assert.equal(notices[1].subtitle, '급등일보 · AI 분석 실패')
  assert.equal(notices[1].body, '보조금 30조 투입')
  assert.equal(notices[1].silent, true)

  // A cancelled analysis and a disabled notification stay quiet.
  hold(true)
  push(post(105, '로봇 테마 강세, 대장주 상한가', 0))
  await until(() => status(105) === 'running', 'running')
  await service.command({ type: 'cancel', id: 105 })
  await until(() => status(105) === undefined, 'cancelled')
  hold(false)
  setReply('{"headline":"로봇","strength":90}')
  await service.command({ type: 'settings', settings: { notify: false } })
  push(post(106, '로봇 테마 강세, 대장주 상한가 2', 0))
  await until(() => status(106) === 'done', 'disabled')
  assert.equal(notices.length, 2)

  await service.command({ type: 'test-notify' })
  assert.equal(notices.length, 3)
  assert.equal(notices[2].id, 106, 'the test uses the latest analysed post')
  assert.match(notices[2].subtitle, /^알림 테스트 · /)
})

test('orders notified stocks by role, then by change rate', () => {
  const at = (ratio: number | null) => ({ price: 1000, ratio, tradeValue: 1 })
  const notice = newsNotice(
    {
      id: 7,
      channel: 'FastStockNews',
      date: new Date(NOW).toISOString(),
      text: 'https://example.com/a\n본문',
      links: [],
      firstSeenAt: new Date(NOW).toISOString(),
    },
    {
      status: 'done',
      requestedAt: new Date(NOW).toISOString(),
      agentId: 'codex',
      result: {
        headline: '',
        summary: '',
        points: [],
        sentiment: '악재',
        category: '사고·리스크',
        freshness: '신규',
        strength: 55,
        trend: 20,
        rationale: '',
        checkpoints: [],
        themes: [],
        stocks: [
          { code: '000001', name: '가', role: '테마', reason: '', at: at(9) },
          { code: '000002', name: '나', role: '직접', reason: '', at: at(-3.5) },
          { code: '000003', name: '다', role: '테마', reason: '', at: at(20) },
          { code: '000004', name: '라', role: '테마', reason: '', at: at(null) },
        ],
      },
    },
    false,
  )
  assert.equal(notice.title, '▼ 강도 55 · 본문')
  assert.equal(notice.body, '나 -3.50% · 다 +20.00% · 가 +9.00%')
})

test('reports Telegram errors and backs off', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-news-'))
  let calls = 0
  const service = new NewsService({
    file: join(directory, 'news.sqlite'),
    symbols: () => [],
    quotes: () => [],
    analyzer: () => ({
      run: async () => ({ text: '' }),
      models: async () => [],
      setReady: () => {},
      reset: () => {},
      dispose: () => {},
    }),
    changed: () => {},
    fetcher: (async () => {
      calls++
      return new Response('slow down', { status: 429, headers: { 'retry-after': '30' } })
    }) as typeof fetch,
    now: () => NOW,
    pollMs: 5,
  })
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  service.start()
  await until(() => service.snapshot().feed.status === 'error', 'error')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(calls, 1, 'Retry-After is honoured')
  assert.match(service.snapshot().feed.error ?? '', /요청 한도/)
  await service.command({ type: 'settings', settings: { enabled: false } })
  assert.equal(service.snapshot().feed.status, 'off')
})

test('analyzer applies the model before the reasoning level and collects the reply', async () => {
  const { NewsAnalyzer } = await import('../src/main/news-analyzer.ts')
  const calls: string[] = []
  const statuses: string[] = []
  let permission: Promise<unknown> | undefined
  const options = (model: string, effort: string) => [
    {
      id: 'effort',
      name: 'Reasoning',
      category: 'thought_level' as const,
      currentValue: effort,
      options: [
        { value: 'low', name: '낮음' },
        { value: 'high', name: '높음' },
      ],
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model' as const,
      currentValue: model,
      options: [
        { value: 'a', name: 'Model A' },
        { value: 'b', name: 'Model B' },
      ],
    },
  ]
  let sessions = 0
  const analyzer = new NewsAnalyzer(
    async (callbacks) => {
      const config = new Map<string, { model: string; effort: string }>()
      return {
        initialize: async () => {},
        authStatus: async () => ({ type: 'authenticated' }),
        login: async () => {},
        logout: async () => {},
        newSession: async () => {
          const sessionId = `s${++sessions}`
          config.set(sessionId, { model: 'a', effort: 'low' })
          calls.push(`new ${sessionId}`)
          return { sessionId, modelOptions: options('a', 'low') }
        },
        loadSession: async () => {
          throw new Error('unused')
        },
        setSessionConfig: async (sessionId, configId, value) => {
          calls.push(`${sessionId} ${configId}=${value}`)
          const current = config.get(sessionId) ?? { model: 'a', effort: 'low' }
          if (configId === 'model') current.model = value
          else current.effort = value
          return { sessionId, modelOptions: options(current.model, current.effort) }
        },
        prompt: async (sessionId, text) => {
          calls.push(`prompt ${sessionId} ${text}`)
          permission = callbacks.permission(
            {
              sessionId,
              toolCall: { toolCallId: 't', title: 'ls' },
              options: [
                { optionId: 'yes', name: '허용', kind: 'allow_once' },
                { optionId: 'no', name: '거절', kind: 'reject_once' },
              ],
            },
            new AbortController().signal,
          )
          for (const part of ['{"headline":', '"ok"}'])
            callbacks.update({
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: part },
              },
            })
          return 'end_turn'
        },
        cancel: async () => {},
        dispose: () => calls.push('dispose'),
      }
    },
    (status) => statuses.push(status),
  )
  const reply = await analyzer.run(
    'codex',
    { effort: 'high', model: 'b' },
    '분석',
    new AbortController().signal,
  )
  assert.deepEqual(reply, { text: '{"headline":"ok"}', model: 'Model B', effort: '높음' })
  assert.deepEqual(calls.slice(0, 4), ['new s1', 's1 model=b', 's1 effort=high', 'prompt s1 분석'])
  assert.deepEqual(await permission, { outcome: { outcome: 'selected', optionId: 'no' } })
  assert.deepEqual(statuses, ['connecting', 'ready'])

  // A prepared session is reused when automatic analysis keeps the agent ready.
  analyzer.setReady({ id: 'codex', config: { model: 'b' } })
  await until(() => calls.includes('s2 model=b'), 'warm session')
  await analyzer.run('codex', { model: 'b' }, '두번째', new AbortController().signal)
  assert.ok(calls.includes('prompt s2 두번째'))
  analyzer.dispose()
  assert.ok(calls.includes('dispose'))
})
