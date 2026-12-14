const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron')
const assert = require('node:assert/strict')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { join } = require('node:path')
const root = process.env.ATS_VISUAL_ROOT
const directory = process.env.ATS_VISUAL_TEST
if (!root || !directory) throw new Error('Run scripts/check-visualizations.mjs')
mkdirSync(join(directory, 'profile'), { recursive: true })
app.setPath('userData', join(directory, 'profile'))
protocol.registerSchemesAsPrivileged([
  { scheme: 'ats-artifact', privileges: { standard: true, secure: true, corsEnabled: true } },
])
const { ArtifactDocuments, ChatBrowser } = require(join(directory, 'module/preview.cjs'))
// The real alert center, its always-on-top window and the ready-list rules.
const modules = require(join(directory, 'module/modules.cjs'))
const docs = new ArtifactDocuments()
const now = new Date().toISOString()
const base = {
  version: 1,
  type: 'bar',
  title: '테마별 거래대금',
  description: '렌더링 검증용 예시 데이터',
  xKey: 'name',
  series: [
    { key: 'today', label: '오늘', color: '#3b82f6' },
    { key: 'yesterday', label: '전일', color: '#14b8a6' },
  ],
  data: [
    { name: '반도체', today: 82, yesterday: 45 },
    { name: '로봇', today: 58, yesterday: 38 },
    { name: '전력', today: 42, yesterday: 51 },
    { name: '바이오', today: 26, yesterday: 30 },
  ],
  unit: '억원',
}
const types = ['bar', 'line', 'area', 'pie', 'radar', 'radial']
let port
const html = `<style>body{background:light-dark(#fff,#171717);color:light-dark(#171717,#f5f5f5)}button{padding:10px 18px;border-radius:12px;border:0;background:#3b82f6;color:white}</style><h2>수량별 예상 금액</h2><p>독립된 HTML 시각화입니다.</p><button id="increment">수량 추가</button><p><output id="count">0</output>주</p><script>let n=0;document.querySelector('#increment').onclick=()=>document.querySelector('#count').textContent=++n;</script>`
const chartMessage = (spec, id) => ({
  id,
  role: 'assistant',
  status: 'complete',
  text: `\`\`\`ats-chart\n${JSON.stringify(spec)}\n\`\`\``,
  createdAt: now,
})
const room = {
  id: 'fixture',
  title: '시장 흐름 시각화',
  agentId: 'codex',
  updatedAt: now,
  messages: types.map((type, index) =>
    chartMessage(
      {
        ...base,
        type,
        title: `${base.title} · ${type}`,
        ...(type === 'pie' || type === 'radial'
          ? { series: base.series.slice(0, 1), donut: true }
          : {}),
      },
      `chart-${index}`,
    ),
  ),
}
room.messages.push({
  id: 'html',
  role: 'assistant',
  status: 'complete',
  text: `\`\`\`ats-html\n${html}\n\`\`\``,
  createdAt: now,
})
const skill = readFileSync(join(root, 'resources/skills/ats-visualize/SKILL.md'), 'utf8')
for (const kind of ['ui', 'react']) {
  const source = skill.match(new RegExp(`\`\`\`ats-${kind}\\n([\\s\\S]*?)\\n\`\`\``))[1]
  room.messages.push({
    id: kind,
    role: 'assistant',
    status: 'complete',
    text: `\`\`\`ats-${kind}\n${source}\n\`\`\``,
    createdAt: now,
  })
}
const chat = {
  approvalMode: 'manual',
  agentId: 'codex',
  revision: 1,
  connection: 'ready',
  cancelling: false,
  preparedRoomId: room.id,
  rooms: [room],
}
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('X-Frame-Options', 'DENY') // A native view works even when iframe embedding is denied.
  if (req.url === '/two') res.end('<title>두 번째 페이지</title><h1>두 번째 페이지</h1>')
  else
    res.end(
      '<title>시장 뉴스 · 테스트</title><style>body{font:16px system-ui;padding:32px}h1{font-size:25px}a{color:#3b82f6}</style><h1>시장 뉴스</h1><p>외부 브라우저 없이 앱 안에서 읽습니다.</p><a id="next" href="/two" target="_blank">다음 기사</a>',
    )
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, label) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await sleep(50)
  }
  throw new Error(`Timed out: ${label}`)
}
app
  .whenReady()
  .then(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    const reactMessage = room.messages.find((message) => message.id === 'react')
    reactMessage.text = reactMessage.text.replace(
      '</CardContent>',
      `<SourceList items={[{title:'테스트 뉴스',url:'http://127.0.0.1:${port}/one'}]} /></CardContent>`,
    )
    room.messages[0].text = `[뉴스 원문](http://127.0.0.1:${port}/one)\n\n삼성전자 시세입니다.\n\n${room.messages[0].text}`
    docs.attach(protocol, join(root, 'out/artifact'))
    const win = new BrowserWindow({
      width: 1440,
      height: 960,
      show: true,
      webPreferences: {
        preload: join(root, 'out/preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    // A locked screen or another app in front keeps macOS from giving this window focus, and an
    // unfocused page fires no focus events. Emulated focus keeps the keyboard-focus steps running.
    let emulatedFocus = false
    async function focusWindow() {
      win.focus()
      if (win.isFocused() || emulatedFocus) return
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
        enabled: true,
      })
      emulatedFocus = true
      console.log('The window could not take focus (locked screen?); emulating page focus.')
    }
    const browser = new ChatBrowser(win)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !event.url.startsWith('ats-artifact://preview/'))
        event.preventDefault()
    })
    const trusted = (event) =>
      assert(event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
    ipcMain.handle('preview:artifact', (event, source, options) => {
      trusted(event)
      return docs.register(source, options)
    })
    ipcMain.handle('preview:release', (event, url) => {
      trusted(event)
      docs.release(url)
    })
    ipcMain.handle('preview:browser', (event, command) => {
      trusted(event)
      return browser.command(command)
    })
    ipcMain.handle('chat:state', () => chat)
    const chatCommands = []
    ipcMain.handle('chat:command', (event, command) => {
      chatCommands.push(command)
      if (command.type === 'new-room') {
        const empty = chat.rooms.find((item) => !item.messages.length)
        const draft = empty ?? {
          id: 'draft',
          title: '새 대화',
          agentId: 'codex',
          updatedAt: now,
          messages: [],
        }
        chat.rooms = [draft, ...chat.rooms.filter((item) => item.id !== draft.id)]
      }
      if (command.type === 'select-room')
        chat.rooms = chat.rooms.filter(
          (item) =>
            item.id === command.roomId || item.messages.length || item.id === chat.busyRoomId,
        )
      if (command.type === 'select-agent') chat.agentId = command.agentId
      if (command.type === 'prepare-room') chat.preparedRoomId = command.roomId
      chat.revision++
      event.sender.send('chat:changed', chat)
    })
    ipcMain.handle('agents:state', () => ({ revision: 1, scanning: false, agents: [] }))
    const stockIntervals = []
    let stockCacheState = {
      revision: 1,
      indexRevision: 1,
      enabled: false,
      intervalMinutes: 5,
      intervalSeconds: 300,
      refreshing: false,
      count: 0,
      symbols: [],
    }
    let dailyStatus = {
      enabled: true,
      syncing: false,
      total: 4329,
      ready: 4329,
      failed: 0,
      rows: 10000000,
      series: {
        KRX: { ready: 4329, rows: 4800000 },
        NXT: { ready: 4329, rows: 400000 },
        KRX_NXT: { ready: 4329, rows: 4800000 },
      },
    }
    let chartReady = true
    let liveClose = 0
    // Today's bar inside the mocked order book range (sidebar steps): open/high/low marks.
    let todayOverride
    const universeComplete = false
    const prepares = []
    const sampleBars = Array.from({ length: 220 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10).replaceAll('-', '')
      const open = Math.round(60000 + i * 120 + Math.sin(i * 0.3) * 2200)
      const close = open + Math.round(Math.sin(i * 0.7) * 1500)
      return {
        code: '005930',
        date,
        open,
        close,
        high: Math.max(open, close) + 800,
        low: Math.min(open, close) - 700,
        volume: Math.round(1000000 + (1 + Math.sin(i * 0.4)) * 3000000),
        tradeValue: null,
        quality: 'normal',
        synthetic: true,
        series: 'KRX_NXT',
        closeMethod: 'nxt-preferred',
        adjustment: 'unverified',
        provisional: false,
        collectedAt: now,
        quoteAt: null,
      }
    }).filter((row) => {
      const d = new Date(
        `${row.date.slice(0, 4)}-${row.date.slice(4, 6)}-${row.date.slice(6)}T00:00:00Z`,
      ).getUTCDay()
      return d !== 0 && d !== 6
    })
    let loadDelay = 0
    ipcMain.handle('stocks:daily-bars', async (_event, query) => {
      if (query.kind === 'prepare') prepares.push(query.code)
      if ((query.kind === 'history' || query.kind === 'today') && loadDelay) await sleep(loadDelay)
      if (query.kind === 'universe')
        return {
          status: dailyStatus,
          universe: {
            total: 3,
            ready: universeComplete ? 3 : 1,
            checked: universeComplete ? 3 : 1,
            empty: 0,
            pending: universeComplete ? 0 : 2,
            complete: universeComplete,
            analysisReady: universeComplete || !!query.allowPartial,
            through: '20261111',
            readyCodes: ['005930'],
            pendingCodes: universeComplete ? [] : ['000660', '035420'],
            emptyCodes: [],
          },
          data: universeComplete || query.allowPartial ? [sampleBars.at(-1)] : [],
        }
      return {
        status: dailyStatus,
        readiness: { state: chartReady ? 'ready' : 'queued' },
        coverage: chartReady
          ? { checkedThrough: '20261111', firstDate: '20260105', lastDate: sampleBars.at(-1).date }
          : undefined,
        data:
          query.kind === 'today' && (liveClose || todayOverride)
            ? (query.series ? [query.series] : ['KRX', 'NXT', 'KRX_NXT']).map((series) => ({
                ...sampleBars.at(-1),
                code: query.code,
                series,
                date: '20260813',
                open: 120000,
                high: 130000,
                low: 110000,
                close: liveClose,
                volume: 543210,
                provisional: true,
                ...todayOverride,
              }))
            : query.kind === 'history' && chartReady
              ? sampleBars.map((row) => ({ ...row, code: query.code, series: query.series }))
              : [],
      }
    })
    ipcMain.handle('stocks:collection-status', () => ({
      quotes: { enabled: true, count: 4330, updatedAt: now },
      fundamentals: {
        enabled: true,
        syncing: true,
        total: 4330,
        saved: 3200,
        ready: 2500,
        failed: 3,
        pending: 1827,
        updatedAt: now,
        retryAt: now,
        error: '일부 종목 응답 지연',
      },
    }))
    ipcMain.handle('stocks:cache-state', () => stockCacheState)
    let quoteReads = 0
    let stockQuote = {
      code: '005930',
      name: '삼성전자',
      market: '코스피',
      price: 999000,
      change: 1000,
      ratio: 0.1,
      volume: 100000,
      tradeValue: 999000000,
      marketCap: 100000000000,
      volumeBasis: 'KRX_NXT',
      tradeValueBasis: 'KRX_NXT',
      quoteAt: now,
      collectedAt: now,
      afterHours: { price: 999000, ratio: 0.1, quoteAt: now },
    }
    ipcMain.handle('stocks:quote', async (event, code) => {
      trusted(event)
      assert.equal(code, '005930')
      quoteReads++
      const quote = { ...stockQuote }
      await sleep(45)
      return {
        quote,
        enabled: true,
        refreshing: stockCacheState.refreshing,
        updatedAt: stockCacheState.updatedAt,
      }
    })
    ipcMain.handle('stocks:cache-interval-seconds', (event, seconds) => {
      trusted(event)
      stockIntervals.push(seconds)
      stockCacheState = {
        ...stockCacheState,
        revision: stockCacheState.revision + 1,
        intervalSeconds: seconds,
        intervalMinutes: seconds / 60,
      }
      event.sender.send('stocks:cache-changed', stockCacheState)
      return stockCacheState
    })
    let brokerConfigured = false
    ipcMain.handle('broker:state', () => ({
      busy: false,
      secureStorage: true,
      connection: { configured: brokerConfigured, connected: brokerConfigured },
      symbols: { count: 0, syncing: false, markets: [] },
    }))
    // Ten ask levels from 101,000 up and ten bid levels from 100,900 down (100-won ticks).
    const bookData = { tot_sel_req: '55000', tot_buy_req: '61000', bid_req_base_tm: '100000' }
    for (let level = 1; level <= 10; level++) {
      const field = (side) => (level === 1 ? `${side}_fpr` : `${side}_${level}th_pre`)
      bookData[`${field('sel')}_bid`] = String(101000 + (level - 1) * 100)
      bookData[`${field('sel')}_req`] = String(1000 * level)
      bookData[`${field('buy')}_bid`] = String(100900 - (level - 1) * 100)
      bookData[`${field('buy')}_req`] = String(1200 * level)
    }
    if (process.env.ATS_STOCK_ONLY !== '1')
      ipcMain.handle('broker:query', (_event, query) => ({
        source: 'kiwoom',
        mode: 'real',
        apiId: query?.apiId ?? 'ka10004',
        cached: false,
        stale: false,
        // No VI today for the mock stock.
        data: query?.apiId === 'ka10054' ? { motn_stk: [] } : bookData,
        fetchedAt: new Date().toISOString(),
      }))
    ipcMain.handle('account:snapshot', () => ({
      day: '20261111',
      summary: {
        assets: 10_000_000,
        deposit: 2_000_000,
        purchase: 2_000_000,
        evaluation: 2_010_000,
        profit: 10_000,
        returnRate: 0.5,
      },
      holdings: [
        {
          symbol: '005930',
          name: '삼성전자',
          quantity: 10,
          average: 100_640,
          price: 101_000,
          value: 1_010_000,
          profit: 3_600,
          returnRate: 0.36,
          weight: 50,
        },
        {
          symbol: '000660',
          name: 'SK하이닉스',
          quantity: 3,
          average: 105_000,
          price: 100_000,
          value: 300_000,
          profit: -15_000,
          returnRate: -4.76,
          weight: 15,
        },
      ],
      updated: { holdings: new Date().toISOString() },
      errors: {},
    }))
    ipcMain.handle('broker:trading', (_event, symbol) => ({
      symbol,
      fetchedAt: new Date().toISOString(),
      open: [
        {
          number: '1234567',
          symbol,
          side: '+매수',
          price: '100500',
          quantity: '5',
          remaining: '5',
          status: '접수',
          time: '',
          venue: 'SOR',
        },
      ],
      errors: {},
      buyLimit: { enabled: true, percent: 25, assets: '10000000', maxAmount: '2500000' },
    }))
    let tradingSettings = {
      revision: 1,
      pyramiding: { enabled: true, maxBuyPercent: 25 },
      confirmOrders: true,
      symbols: { buy: 'any', sell: 'any' },
      buyWindow: { enabled: false, start: '09:00', end: '15:20' },
      forceSell: { enabled: false },
    }
    ipcMain.handle('trading:settings', () => tradingSettings)
    ipcMain.handle('trading:force-sell', () => ({
      day: '20261127',
      checks: {
        1234570: {
          orderNumber: '1234570',
          symbol: '000660',
          name: 'SK하이닉스',
          time: '113512',
          source: 'external',
          enforced: true,
          violation: { code: 'BUY_OUTSIDE_WINDOW', message: '' },
        },
        1234580: {
          orderNumber: '1234580',
          symbol: '005930',
          name: '삼성전자',
          time: '093044',
          source: 'external',
          enforced: true,
          cap: 2500000,
          excess: 5,
        },
        1234590: {
          orderNumber: '1234590',
          symbol: '005930',
          name: '삼성전자',
          time: '140000',
          source: 'app',
          enforced: false,
        },
      },
      sells: [
        {
          at: '2026-11-27T02:35:22.000Z',
          symbol: '000660',
          name: 'SK하이닉스',
          quantity: 3,
          status: 'accepted',
          orderNumber: '1234571',
          message: '주문이 접수되었습니다.',
        },
      ],
    }))
    ipcMain.handle('trading:settings-set', (event, value) => {
      tradingSettings = { ...value, revision: tradingSettings.revision + 1 }
      event.sender.send('trading:settings-changed', tradingSettings)
      return tradingSettings
    })
    const brokerOrders = []
    ipcMain.handle('broker:order', (_event, order) => {
      brokerOrders.push(order)
      return { status: 'accepted', orderNumber: '7654321', message: '주문이 접수되었습니다.' }
    })
    let watchState = {
      revision: 1,
      collecting: true,
      stocks: [
        {
          symbol: '005930',
          name: '삼성전자',
          addedAt: '2026-11-11T00:10:00.000Z',
          comment: '60일선 지지 확인 후 분할 매수',
          commentUpdatedAt: '2026-11-11T00:12:00.000Z',
          tier: 'watch',
        },
      ],
      candidateDay: '20261111',
      candidates: [
        {
          symbol: '000660',
          name: 'SK하이닉스',
          firstSeenAt: '2026-11-11T00:01:00.000Z',
          lastSeenAt: '2026-11-11T01:00:00.000Z',
          rank: 1,
          bestRank: 1,
          hits: 42,
        },
        {
          symbol: '005930',
          name: '삼성전자',
          firstSeenAt: '2026-11-11T00:05:00.000Z',
          lastSeenAt: '2026-11-11T00:40:00.000Z',
          bestRank: 2,
          hits: 9,
        },
      ],
      marketNote: {
        text: '지수 박스권, 반도체 수급 확인 중',
        updatedAt: '2026-11-11T00:30:00.000Z',
      },
      principles: { text: '1. 손절 -3%', updatedAt: '2026-11-10T12:00:00.000Z' },
      context: {
        include: {
          principles: true,
          marketNote: true,
          comments: true,
          quotes: true,
          dailyStats: true,
          minutes: 'summary',
          minuteSize: 1,
          candidates: true,
          globalMarket: true,
          holdings: true,
          trades: true,
          ranking: true,
        },
        attach: { watchlistOnMention: true, principles: true, globalMarket: true },
      },
      rankingCheckedAt: '2026-11-11T01:00:00.000Z',
      rankingSourceAt: '20261111100000',
    }
    const watchCommands = []
    // Two days of 09:00-11:59 one-minute bars for watchlist stocks only.
    ipcMain.handle('watch:minutes', (_event, code, series) => {
      const available = watchState.stocks.some((stock) => stock.symbol === code)
      const bars = []
      if (available)
        for (const day of ['20261110', '20261111'])
          for (let i = 0; i < 180; i++) {
            const minutes = 540 + i
            const time = `${day}${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}00`
            const base = 100000 + Math.round(Math.sin(i / 9) * 800) + (day === '20261111' ? 500 : 0)
            bars.push({
              time,
              open: base,
              high: base + 150,
              low: base - 150,
              close: base + 50,
              volume: 1000 + i * 7,
              complete: true,
            })
          }
      return { code, series, available, bars }
    })
    ipcMain.handle('watch:state', () => watchState)
    ipcMain.handle('watch:command', (event, command) => {
      watchCommands.push(command)
      const stamp = '2026-11-11T01:01:00.000Z'
      const tier = command.tier ?? 'watch'
      if ((command.type === 'add' || command.type === 'move') && tier === 'ready') {
        // The registration gate: block mode refuses, warn mode needs `force`.
        const check = readyCheck(command.symbol)
        readyState.checks = { ...readyState.checks, [command.symbol]: check }
        publishReady()
        if (!check.passed && !(readyState.settings.rules.mode === 'warn' && command.force))
          throw new Error(
            `준비된 종목 등록 조건 미충족: ${check.results
              .filter((item) => !item.passed)
              .map((item) => item.text)
              .join(' / ')}`,
          )
      }
      if (command.type === 'add')
        watchState.stocks = [
          ...watchState.stocks,
          {
            symbol: command.symbol,
            name: command.name,
            addedAt: stamp,
            comment: '',
            tier,
            ...(tier === 'ready' ? { readyAt: stamp } : {}),
          },
        ]
      if (command.type === 'move')
        watchState.stocks = watchState.stocks.map((item) =>
          item.symbol === command.symbol
            ? { ...item, tier, readyAt: tier === 'ready' ? stamp : undefined }
            : item,
        )
      if (command.type === 'reset-ready') {
        watchState.stocks = watchState.stocks.map((item) => ({
          ...item,
          tier: 'watch',
          readyAt: undefined,
        }))
        // Like the service: nothing on the ready list means nothing is being watched.
        readyState = { ...readyState, monitor: { ...readyState.monitor, watching: false } }
        publishReady()
      }
      if (command.type === 'remove')
        watchState.stocks = watchState.stocks.filter((item) => item.symbol !== command.symbol)
      if (command.type === 'comment')
        watchState.stocks = watchState.stocks.map((item) =>
          item.symbol === command.symbol
            ? { ...item, comment: command.text, commentUpdatedAt: stamp }
            : item,
        )
      if (command.type === 'context') watchState.context = command.settings
      if (command.type === 'market-note' || command.type === 'principles')
        watchState[command.type === 'market-note' ? 'marketNote' : 'principles'] = {
          text: command.text,
          updatedAt: stamp,
        }
      watchState = { ...watchState, revision: watchState.revision + 1 }
      event.sender.send('watch:changed', watchState)
    })
    ipcMain.handle('watch:market-state', () => ({
      revision: 1,
      peaks: {
        '005930': { value: 1_234_000_000, time: '202611110903', size: 3, checkedAt: '' },
        '000660': { value: 56_000_000_000, time: '202611111057', size: 3, checkedAt: '' },
      },
      minutes: {
        '005930': {
          code: '005930',
          day: '20261111',
          bars: 412,
          lastTime: '20261111154900',
          nxt: 'yes',
          checkedAt: '2026-11-11T06:49:10.000Z',
        },
      },
      stats: {
        '005930': {
          code: '005930',
          computedAt: '2026-11-11T06:49:00.000Z',
          state: 'ready',
          includesToday: true,
          allTimeHigh: { price: 380000, date: '20260619' },
          maxVolume3y: { volume: 184765871, date: '20260304' },
          maxGain3y: { ratio: 21.31, date: '20260731', close: 259000, previousClose: 213500 },
          today: { close: 101000, volume: 20357055, ratio: 2.82 },
        },
      },
    }))
    const globalItem = (id, name, region, kind, price, ratio, status, delayMinutes = 0) => ({
      id,
      name,
      region,
      kind,
      price,
      change: null,
      ratio,
      status,
      tradedAt: '2026-11-11T06:30:00.000Z',
      delayMinutes,
      collectedAt: '2026-11-11T06:49:00.000Z',
    })
    ipcMain.handle('market:global-state', () => ({
      revision: 1,
      intervalMs: 5000,
      updatedAt: '2026-11-11T06:49:00.000Z',
      items: [
        globalItem('KOSPI', '코스피', 'korea', 'index', 4711.21, 0.29, 'closed'),
        globalItem('FUT', '코스피200 선물', 'korea', 'futures', 726.25, 0.21, 'open', 20),
        globalItem('.INX', 'S&P 500', 'us', 'index', 7182.78, -0.25, 'closed'),
        globalItem('EScv1', 'S&P 500 선물', 'us', 'futures', 7221.5, 0.36, 'open', 10),
        globalItem('.N225', '니케이 225', 'asia', 'index', 57499.16, 0.86, 'closed', 15),
        globalItem('.GDAXI', '독일 DAX', 'europe', 'index', 24702.13, -1.26, 'closed', 15),
        globalItem('FX_USDKRW', '원/달러', 'macro', 'fx', 1343, -0.19, 'open'),
      ],
    }))
    const previews = []
    ipcMain.handle('watch:context-preview', (_event, mode) => {
      previews.push(mode)
      const text = `<ats-context mode="${mode}">\n## 매매원칙 (최우선 판단 기준)\n1. 손절 -3%\n</ats-context>`
      return {
        mode,
        text,
        labels: ['매매원칙', '세계 시장'],
        chars: text.length,
        generatedAt: '2026-11-11T06:49:00.000Z',
      }
    })
    ipcMain.handle('stocks:quotes', (_event, symbols) => ({
      data: symbols.map((code, index) => ({
        code,
        name: code,
        market: 'KOSPI',
        price: 100000 + index * 1000,
        change: 1000,
        ratio: index % 2 ? -1.25 : 2.5,
        tradeValue: index % 2 ? 9_000_000_000 : 1_200_000_000,
      })),
      missing: [],
      ambiguous: [],
    }))
    let widgetState = {
      revision: 1,
      symbol: '005930',
      name: '삼성전자',
      venue: 'SOR',
      date: '20261111',
      detached: [],
    }
    ipcMain.handle('widgets:state', () => widgetState)
    const widgetCommands = []
    ipcMain.handle('widgets:command', (event, command) => {
      widgetCommands.push(command)
      if (command.type === 'select')
        widgetState = { ...widgetState, ...command, revision: widgetState.revision + 1 }
      if (command.type === 'detach')
        widgetState = {
          ...widgetState,
          detached: [command.kind],
          revision: widgetState.revision + 1,
        }
      if (command.type === 'dock')
        widgetState = {
          ...widgetState,
          detached: widgetState.detached.filter((kind) => kind !== command.kind),
          revision: widgetState.revision + 1,
        }
      event.sender.send('widgets:changed', widgetState)
    })
    ipcMain.handle('app:get-info', () => ({
      name: 'ATS test',
      version: '0',
      platform: process.platform,
    }))
    ipcMain.handle('market:subscribe', async (_event, selection) => {
      if (!selection || !brokerConfigured) return undefined
      if (loadDelay) await sleep(loadDelay)
      return {
        key:
          selection.symbol +
          (selection.venue === 'SOR' ? '_AL' : selection.venue === 'NXT' ? '_NX' : ''),
        status: 'connected',
        book: bookData,
        bookReceivedAt: new Date().toISOString(),
        trades: [{ id: 1, time: '100000', price: '100900', quantity: '10', direction: 'buy' }],
        gap: false,
      }
    })
    let externalOpens = 0
    ipcMain.handle('app:open-external', () => {
      externalOpens++
    })
    // ---- Ready list (mocked service over the real rules) ----
    const kstDay = (time = Date.now()) =>
      new Date(time + 9 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '')
    const readyDay = kstDay()
    /** Stocks whose history has a limit-up day on 1,150억, about six weeks ago. */
    const readyHot = new Set(['086520', '196170', '000660'])
    const readyHistory = (code) => {
      const bars = []
      const cursor = new Date(Date.now() + 9 * 3600_000 - 86400_000)
      while (bars.length < 250) {
        const day = cursor.getUTCDay()
        if (day !== 0 && day !== 6)
          bars.unshift({
            date: cursor.toISOString().slice(0, 10).replaceAll('-', ''),
            open: 10000,
            high: 10100,
            low: 9900,
            close: 10000,
            volume: 100000,
          })
        cursor.setUTCDate(cursor.getUTCDate() - 1)
      }
      if (readyHot.has(code))
        Object.assign(bars.at(-30), { high: 13000, low: 10000, close: 13000, volume: 10_000_000 })
      return bars
    }
    let readyState = {
      revision: 1,
      settings: modules.defaultReadySettings(),
      checks: {},
      analyses: {},
      signals: [],
      monitor: { watching: false, checked: 0 },
      analyzer: { status: 'idle', queued: 0, running: 0 },
      models: {},
    }
    function readyCheck(symbol, rules = readyState.settings.rules) {
      return modules.evaluateReadyRules(rules, {
        symbol,
        bars: readyHistory(symbol),
        today: readyDay,
        state: 'ready',
        price: 100000,
        marketCap: 3e12,
        now: Date.now(),
      })
    }
    const readyListed = () => [
      ...new Set([...watchState.stocks, ...watchState.candidates].map((item) => item.symbol)),
    ]
    function publishReady() {
      readyState = { ...readyState, revision: readyState.revision + 1 }
      if (!win.isDestroyed()) win.webContents.send('ready:changed', readyState)
    }
    const readyResult = {
      stance: '매수 관심',
      score: 88,
      headline: '거래대금 동반한 전고점 돌파 시도',
      summary:
        '10시 20분 1분 거래량이 직전 평균의 8배로 늘며 전고점 112,000원을 넘었습니다. 거래대금이 유지되는지 확인이 필요합니다.',
      points: ['1분 거래량 8배 급증', '전고점 112,000원 돌파', '3분 거래대금 당일 최고'],
      plan: {
        entry: '112,000원 위에서 눌림 지지 확인 후',
        stop: '110,500원 이탈',
        target: '116,000원',
      },
      risks: ['거래대금이 줄면 되밀릴 수 있음'],
      urgent: true,
    }
    const readyCommands = []
    ipcMain.handle('ready:state', () => readyState)
    ipcMain.handle('ready:check', (_event, symbol) => readyCheck(symbol))
    ipcMain.handle('ready:evaluate', (_event, rules) => {
      const parsed = modules.parseReadyCommand({ type: 'rules', rules }).rules
      return Object.fromEntries(readyListed().map((symbol) => [symbol, readyCheck(symbol, parsed)]))
    })
    ipcMain.handle('ready:preview', (_event, symbol) => {
      const stock = watchState.stocks.find((item) =>
        symbol ? item.symbol === symbol : item.tier === 'ready',
      )
      if (!stock) throw new Error('준비된 종목을 먼저 등록해 주세요.')
      const text = `${readyState.settings.ai.prompt}\n\n[종목] ${stock.name} (${stock.symbol})\n[현재 시세] 112,300원 +4.21%\n\n[출력 형식]\nJSON 한 개`
      return {
        symbol: stock.symbol,
        name: stock.name,
        text,
        chars: text.length,
        generatedAt: new Date().toISOString(),
      }
    })
    ipcMain.handle('ready:models', (_event, agentId) => {
      const options = [
        {
          id: 'model',
          name: '모델',
          category: 'model',
          currentValue: 'model-a',
          options: [
            { value: 'model-a', name: 'Model A' },
            { value: 'model-b', name: 'Model B' },
          ],
        },
      ]
      readyState.models = {
        ...readyState.models,
        [agentId]: { options, checkedAt: new Date().toISOString() },
      }
      publishReady()
      return options
    })
    ipcMain.handle('ready:command', (_event, value) => {
      const command = modules.parseReadyCommand(value)
      readyCommands.push(command)
      const stamp = new Date().toISOString()
      if (command.type === 'rules') {
        readyState.settings = { ...readyState.settings, rules: command.rules }
        readyState.checks = Object.fromEntries(
          readyListed().map((symbol) => [symbol, readyCheck(symbol)]),
        )
      }
      if (command.type === 'signals')
        readyState.settings = { ...readyState.settings, signals: command.signals }
      if (command.type === 'ai')
        readyState.settings = {
          ...readyState.settings,
          ai: { ...readyState.settings.ai, ...command.ai },
        }
      if (command.type === 'clear-signals') readyState.signals = []
      if (command.type === 'analyze') {
        const targets = watchState.stocks.filter(
          (item) => item.tier === 'ready' && (!command.symbol || item.symbol === command.symbol),
        )
        if (!targets.length) throw new Error('준비된 종목이 없습니다.')
        const analyses = { ...readyState.analyses }
        for (const stock of targets)
          analyses[stock.symbol] = {
            ...analyses[stock.symbol],
            status: 'running',
            trigger: 'manual',
            requestedAt: stamp,
            startedAt: stamp,
            agentId: readyState.settings.ai.agentId,
          }
        readyState.analyses = analyses
        readyState.analyzer = { status: 'ready', queued: 0, running: targets.length }
        setTimeout(() => {
          const done = { ...readyState.analyses }
          for (const stock of targets)
            done[stock.symbol] = {
              ...done[stock.symbol],
              status: 'done',
              finishedAt: new Date().toISOString(),
              model: 'model-a',
              price: 112300,
              ratio: 4.21,
              result: readyResult,
            }
          readyState.analyses = done
          readyState.analyzer = { status: 'ready', queued: 0, running: 0 }
          publishReady()
        }, 500)
      }
      publishReady()
    })

    // ---- Alerts: the real center and stack window; system notifications and the network are fakes ----
    const alertShows = []
    const alertRequests = []
    const alertWindow = new modules.AlertWindow({
      preload: join(root, 'out/preload/index.cjs'),
      load: (window) =>
        void window.loadFile(join(root, 'out/renderer/index.html'), { hash: 'alerts' }),
      anchor: () => win,
    })
    const alertCenter = new modules.AlertCenter({
      file: join(directory, 'profile/alerts.json'),
      secretsFile: join(directory, 'profile/alert-channels.enc'),
      cipher: {
        available: async () => true,
        encrypt: async (value) => Buffer.from(Buffer.from(value).toString('base64')),
        decrypt: async (value) => Buffer.from(value.toString(), 'base64').toString(),
      },
      desktop: {
        supported: () => true,
        platform: 'darwin',
        packaged: true,
        show: (item, _options, done) => {
          alertShows.push(item.id)
          done({ ok: true })
        },
        remove: () => {},
        openSettings: async () => {},
      },
      sticky: (count, position) => alertWindow.sync(count, position),
      open: (item) => {
        if (!win.isDestroyed())
          win.webContents.send('alerts:open', item.target ?? { type: 'alerts' })
      },
      fetcher: async (url, init) => {
        alertRequests.push({
          url: String(url),
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        })
        return new Response('ok')
      },
      changed: (state) => {
        if (!win.isDestroyed()) win.webContents.send('alerts:changed', state)
        alertWindow.send('alerts:changed', state)
      },
    })
    await alertCenter.initialize()
    ipcMain.handle('alerts:state', () => alertCenter.snapshot())
    ipcMain.handle('alerts:command', (_event, value) =>
      alertCenter.command(modules.parseAlertCommand(value)),
    )
    ipcMain.handle('alerts:telegram-chats', () => alertCenter.chats())
    ipcMain.on('alerts:resize', (event, height) => {
      if (
        typeof height === 'number' &&
        alertWindow.owns(BrowserWindow.fromWebContents(event.sender))
      )
        alertWindow.resize(height)
    })

    const errors = []
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message)
    })
    const js = (code) =>
      win.webContents.executeJavaScript(code).catch((error) => {
        console.error('Renderer evaluation failed:', code)
        throw error
      })
    const click = async (selector) => {
      await js(`document.querySelector(${JSON.stringify(selector)}).click()`)
      await sleep(120)
    }
    const shot = async (name) => {
      for (let attempt = 0; ; attempt++) {
        await sleep(100 + attempt * 200)
        try {
          writeFileSync(
            join(directory, `${name}.png`),
            (await win.webContents.capturePage()).toPNG(),
          )
          return
        } catch (error) {
          // Compositor capture can fail transiently (UnknownVizError) right after a resize.
          if (attempt >= 3) throw error
        }
      }
    }

    /**
     * 준비된 종목 and alerts: the three lists and the registration gate, the ready settings, the
     * alert settings with a channel connection, and the real always-on-top stack window.
     */
    async function readyAndAlerts() {
      const stamp = new Date().toISOString()
      const seen = (symbol, name, rank, hits) => ({
        symbol,
        name,
        firstSeenAt: stamp,
        lastSeenAt: stamp,
        ...(rank ? { rank } : {}),
        bestRank: rank ?? 2,
        hits,
      })
      watchState = {
        ...watchState,
        revision: watchState.revision + 1,
        stocks: [
          {
            symbol: '086520',
            name: '에코프로',
            addedAt: stamp,
            comment: '전고점 돌파 대기',
            commentUpdatedAt: stamp,
            tier: 'ready',
            readyAt: stamp,
          },
          { symbol: '005930', name: '삼성전자', addedAt: stamp, comment: '', tier: 'watch' },
          { symbol: '196170', name: '알테오젠', addedAt: stamp, comment: '', tier: 'watch' },
        ],
        candidateDay: readyDay,
        candidates: [
          seen('000660', 'SK하이닉스', 1, 42),
          seen('005930', '삼성전자', undefined, 9),
          seen('042700', '한미반도체', 3, 5),
        ],
      }
      const signal = (id, kind, clock, text, value) => ({
        id,
        symbol: '086520',
        name: '에코프로',
        kind,
        time: `${readyDay}${clock}00`,
        price: 112300,
        value,
        text,
        at: stamp,
        ratio: 4.21,
      })
      readyState = {
        ...readyState,
        revision: readyState.revision + 1,
        settings: modules.defaultReadySettings(),
        checks: Object.fromEntries(readyListed().map((symbol) => [symbol, readyCheck(symbol)])),
        analyses: {
          '086520': {
            status: 'done',
            trigger: 'schedule',
            requestedAt: stamp,
            startedAt: stamp,
            finishedAt: stamp,
            agentId: 'codex',
            model: 'model-a',
            price: 112300,
            ratio: 4.21,
            result: readyResult,
          },
        },
        signals: [
          signal('s1', 'volumeSpike', '1020', '1분 거래량 직전 20분 평균의 8.0배 · 약 8억', 8),
          signal('s2', 'priceMove', '1005', '3분 동안 +3.40% 급등', 3.4),
        ],
        monitor: { watching: true, lastCheckAt: stamp, checked: 1 },
        analyzer: { status: 'ready', queued: 0, running: 0 },
      }
      // A complete state like the app's own, whatever the earlier sections saved through the mock.
      tradingSettings = {
        revision: tradingSettings.revision + 1,
        pyramiding: { enabled: true, maxBuyPercent: 25 },
        confirmOrders: true,
        symbols: { buy: 'any', sell: 'any' },
        buyWindow: { enabled: false, start: '09:00', end: '15:20' },
        forceSell: { enabled: false },
      }
      watchCommands.length = 0
      const text = (selector) =>
        js(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`)
      const has = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
      const clickText = async (scope, label) => {
        const found = await js(
          `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(scope)})].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!e)return false;e.click();return true})()`,
        )
        assert.ok(found, `"${label}" in ${scope}`)
        await sleep(150)
      }
      const tab = (label) =>
        js(
          `[...document.querySelectorAll('main[aria-label="관심종목"] [role="tab"]')].find(e=>e.textContent.includes(${JSON.stringify(label)})).click()`,
        )
      const tabCounts = () =>
        js(
          `[...document.querySelectorAll('main[aria-label="관심종목"] [role="tab"]')].map(e=>e.textContent.replace(/\\s+/g,' ').trim()).join('|')`,
        )
      /** Types into a number field and commits it the way leaving the field does. */
      const fill = (selector, value) =>
        js(
          `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`,
        )
      const stack = () =>
        BrowserWindow.getAllWindows().find(
          (window) => alertWindow.owns(window) && window.isVisible(),
        )
      const stackJs = (code) => stack().webContents.executeJavaScript(code)
      const stackShot = async (name) => {
        await sleep(350)
        writeFileSync(
          join(directory, `${name}.png`),
          (await stack().webContents.capturePage()).toPNG(),
        )
      }

      win.setSize(1280, 900)
      await win.loadFile(join(root, 'out/renderer/index.html'))
      // The app writes its layout to storage after it mounts; set ours once that has happened.
      await until(() => has('[aria-label="관심종목"]'), 'app mounted')
      await sleep(300)
      await js(
        `localStorage.removeItem('ats:watch-tab');localStorage.setItem('ats:market-open','false');localStorage.setItem('ats:sidebar-open','false');localStorage.setItem('ats:theme','light')`,
      )
      await win.loadFile(join(root, 'out/renderer/index.html'))
      await until(() => has('[aria-label="관심종목"]'), 'main window for the ready list')
      assert.equal(await has('[aria-label="시장 위젯 사이드바"]'), false)

      // ---- The ready tab: what is traded, how it is watched, what the AI thinks ----
      await click('[aria-label="관심종목"]')
      const readyTable = 'table[aria-label="준비된 종목 목록"]'
      await until(async () => (await text(readyTable)).includes('에코프로'), 'ready tab by default')
      assert.equal(await tabCounts(), '준비된 종목 1|관찰종목 2|후보군 3|세계 시장')
      const status = await text('[aria-label="준비된 종목 상태"]')
      for (const part of [
        '감시 중',
        '10초마다 · 1종목',
        '주기 분석 꺼짐',
        '준비된 종목만 매수하도록 변경',
      ])
        assert.ok(status.includes(part), `ready status: ${part} / ${status}`)
      const panel = await text('main[aria-label="관심종목"]')
      for (const part of [
        '최근 1년 상한가 1회 이상',
        '최근 1년 일 거래대금 1,000억 이상 1회 이상',
        '오늘의 특이점',
        '3분 동안 +3.40% 급등',
      ])
        assert.ok(panel.includes(part), `ready tab: ${part}`)
      const readyRow = await text(`${readyTable} tbody tr`)
      for (const part of ['에코프로', '매수 관심', '88', '거래량 급증', '10:20'])
        assert.ok(readyRow.includes(part), `ready row: ${part} / ${readyRow}`)
      await shot('ready-tab')

      // One click makes the ready list the only thing that can be bought, after a confirmation.
      await clickText('[aria-label="준비된 종목 상태"] button', '준비된 종목만 매수하도록 변경')
      await until(
        async () =>
          (await text('[role="alertdialog"]')).includes('준비된 종목만 매수하도록 바꿀까요?'),
        'buy scope confirmation',
      )
      assert.equal(tradingSettings.symbols.buy, 'any')
      await shot('ready-scope-confirm')
      await clickText('[role="alertdialog"] button', '변경')
      await until(() => Promise.resolve(tradingSettings.symbols.buy === 'ready'), 'buy scope saved')
      assert.equal(tradingSettings.symbols.sell, 'any')
      await until(
        async () => (await text('[aria-label="준비된 종목 상태"]')).includes('준비된 종목만'),
        'buy scope tile',
      )
      assert.equal(
        (await text('[aria-label="준비된 종목 상태"]')).includes('준비된 종목만 매수하도록 변경'),
        false,
      )

      // Analysing all ready stocks now.
      await clickText('[aria-label="준비된 종목 상태"] button', '전체 분석')
      await until(() => has(`${readyTable} [aria-label="분석 중"]`), 'analysis running')
      assert.ok((await text('[aria-label="준비된 종목 상태"]')).includes('분석 취소'))
      await until(async () => !(await has(`${readyTable} [aria-label="분석 중"]`)), 'analysis done')
      assert.deepEqual(readyCommands.at(-1), { type: 'analyze' })

      // The details dialog shows the analysis, today's anomalies and how the rules were met.
      await click('[aria-label="에코프로 자세히"]')
      await until(() => has('[role="dialog"] section[aria-label="AI 분석"]'), 'ready stock details')
      const detail = await text('[role="dialog"]')
      for (const part of [
        '준비된 종목',
        '거래대금 동반한 전고점 돌파 시도',
        '112,000원 위에서 눌림 지지 확인 후',
        '110,500원 이탈',
        '거래대금이 줄면 되밀릴 수 있음',
        '1분 거래량 직전 20분 평균의 8.0배',
        '최근 1년 상한가 1회 이상',
        '관찰종목으로 내리기',
      ])
        assert.ok(detail.includes(part), `ready details: ${part}`)
      await shot('ready-detail')
      await click('[role="dialog"] [aria-label="닫기"]')
      await until(async () => !(await has('[role="dialog"]')), 'ready details closed')

      // ---- 관찰종목: rules shown per stock; the gate blocks a stock that does not qualify ----
      await tab('관찰종목')
      const watchList = 'table[aria-label="관찰종목 목록"]'
      await until(async () => (await text(watchList)).includes('알테오젠'), 'watch tab')
      const marks = await js(
        `Object.fromEntries([...document.querySelectorAll('${watchList} tbody tr')].map(r=>[r.querySelector('td button span').textContent,r.querySelector('[aria-label^="등록 조건"]')?.getAttribute('aria-label')]))`,
      )
      assert.deepEqual(marks, { 삼성전자: '등록 조건 미충족', 알테오젠: '등록 조건 충족' })
      assert.equal(
        await js(`document.querySelector('[aria-label="삼성전자 관찰종목에 있음"]').disabled`),
        true,
      )
      await click('[aria-label="삼성전자 준비된 종목으로 올리기"]')
      await until(
        async () =>
          (await text('main[aria-label="관심종목"] [role="alert"]')).includes('등록 조건 미충족'),
        'blocked registration is explained',
      )
      const blocked = await text('main[aria-label="관심종목"] [role="alert"]')
      assert.ok(blocked.includes('상한가 없음'), blocked)
      assert.equal(blocked.includes('Error invoking'), false, blocked)
      assert.equal(watchState.stocks.find((item) => item.symbol === '005930').tier, 'watch')
      await shot('watch-tab-blocked')
      await click('main[aria-label="관심종목"] [aria-label="알림 닫기"]')
      await click('[aria-label="알테오젠 준비된 종목으로 올리기"]')
      await until(
        async () => (await tabCounts()).startsWith('준비된 종목 2|관찰종목 1'),
        'promoted',
      )
      assert.deepEqual(watchCommands.at(-1), {
        type: 'move',
        symbol: '196170',
        tier: 'ready',
        force: false,
      })

      // In warn mode the same stock can be registered after seeing why it fails.
      readyState.settings = {
        ...readyState.settings,
        rules: { ...readyState.settings.rules, mode: 'warn' },
      }
      publishReady()
      await sleep(200)
      await click('[aria-label="삼성전자 준비된 종목으로 올리기"]')
      await until(
        async () => (await text('[role="alertdialog"]')).includes('삼성전자 — 등록 조건 미충족'),
        'warn-mode confirmation',
      )
      const warned = await text('[role="alertdialog"]')
      assert.ok(
        warned.includes('최근 1년 상한가 1회 이상') && warned.includes('그래도 등록'),
        warned,
      )
      await shot('ready-warn-confirm')
      await clickText('[role="alertdialog"] button', '그래도 등록')
      await until(async () => (await tabCounts()).startsWith('준비된 종목 3|관찰종목 0'), 'forced')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'move',
        symbol: '005930',
        tier: 'ready',
        force: true,
      })
      assert.ok((await text('main[aria-label="관심종목"]')).includes('후보군에서'))

      // ---- 후보군: straight to either list ----
      await tab('후보군')
      await until(() => has('[aria-label="SK하이닉스 관찰종목에 추가"]'), 'candidate tiers')
      assert.equal(
        await js(`document.querySelector('[aria-label="삼성전자 준비된 종목에 있음"]').disabled`),
        true,
      )
      assert.equal(await has('[aria-label="삼성전자 관찰종목으로 내리기"]'), true)
      await shot('candidates-tiers')
      await click('[aria-label="한미반도체 관찰종목에 추가"]')
      await until(() => has('[aria-label="한미반도체 관찰종목에 있음"]'), 'candidate observed')
      await click('[aria-label="SK하이닉스 준비된 종목에 추가"]')
      await until(() => has('[aria-label="SK하이닉스 준비된 종목에 있음"]'), 'candidate made ready')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'add',
        symbol: '000660',
        name: 'SK하이닉스',
        tier: 'ready',
        force: false,
      })
      assert.equal(await tabCounts(), '준비된 종목 4|관찰종목 1|후보군 3|세계 시장')

      // ---- Settings › 준비된 종목 ----
      await tab('준비된 종목')
      await until(() => has('[aria-label="준비된 종목 설정"]'), 'ready tab again')
      await click('[aria-label="준비된 종목 설정"]')
      await until(
        async () => (await text('.settings-content')).includes('지금 이 조건이면'),
        'ready settings',
      )
      const preview = 'section[aria-label="조건 미리보기"]'
      await until(async () => (await text(preview)).includes('종목 통과'), 'rule preview judged')
      const previewRows = () =>
        js(
          `Object.fromEntries([...document.querySelectorAll('${preview} tbody tr')].map(r=>[r.querySelector('td span').textContent,r.lastElementChild.textContent.trim()]))`,
        )
      assert.deepEqual(await previewRows(), {
        에코프로: '등록 가능',
        삼성전자: '경고',
        알테오젠: '등록 가능',
        SK하이닉스: '등록 가능',
        한미반도체: '경고',
      })
      assert.ok((await text(preview)).includes('5종목 중 3종목 통과'))
      await shot('ready-settings-rules')
      // Raising the trade-value bar past every stock is judged at once, before saving.
      await fill('input[aria-label="거래대금(억원)"]', '5000')
      await until(
        async () => (await text(preview)).includes('5종목 중 0종목 통과'),
        'draft rules judged',
      )
      assert.ok((await text('.settings-savebar')).includes('저장하지 않은 조건 변경이 있습니다.'))
      assert.ok((await text(preview)).includes('이 조건에 맞지 않지만 목록에는 그대로 남습니다'))
      assert.equal(
        readyCommands.some((command) => command.type === 'rules'),
        false,
      )
      await js(`document.querySelector('.settings-content').scrollTop = 10000`)
      await shot('ready-settings-rules-draft')
      await clickText('.settings-savebar button', '되돌리기')
      await until(
        async () => (await text(preview)).includes('5종목 중 3종목 통과'),
        'draft reverted',
      )
      assert.equal(await has('.settings-savebar'), false)
      // Blocking again and saving.
      await clickText('[role="radiogroup"][aria-label="미충족 종목 처리"] button', '등록 차단')
      await until(() => has('.settings-savebar'), 'mode change is a draft')
      await clickText('.settings-savebar button', '저장')
      await until(() => Promise.resolve(readyCommands.at(-1)?.type === 'rules'), 'rules saved')
      assert.equal(readyCommands.at(-1).rules.mode, 'block')
      assert.equal(readyCommands.at(-1).rules.conditions.length, 2)
      await until(async () => !(await has('.settings-savebar')), 'save bar gone')

      await clickText('[aria-label="준비된 종목 설정 항목"] button', '특이점 감지')
      await until(() => has('#ready-signals-enabled'), 'signal settings')
      const signals = await text('.settings-content')
      for (const part of [
        '거래량 급증',
        '거래대금 집중',
        '급등락',
        '당일 고가 돌파',
        '동시호가 봉 제외',
      ])
        assert.ok(signals.includes(part), `signal settings: ${part}`)
      await shot('ready-settings-signals')
      await fill('input[aria-label="거래량 배수"]', '7')
      await until(
        () => Promise.resolve(readyCommands.at(-1)?.type === 'signals'),
        'signal settings saved',
      )
      assert.equal(readyCommands.at(-1).signals.volumeSpike.multiple, 7)
      assert.equal(readyCommands.at(-1).signals.valueBurst.amount, 30)

      await clickText('[aria-label="준비된 종목 설정 항목"] button', 'AI 분석')
      await until(() => has('#ready-ai-enabled'), 'analysis settings')
      await shot('ready-settings-ai')
      await click('#ready-ai-enabled')
      await until(
        () => Promise.resolve(readyCommands.at(-1)?.type === 'ai'),
        'analysis switched on',
      )
      assert.deepEqual(readyCommands.at(-1).ai, { enabled: true })
      await js(`document.querySelector('.settings-content').scrollTop = 10000`)
      await clickText('.settings-content button', '미리보기')
      await until(
        async () => (await text('.settings-content')).includes('[종목] 에코프로 (086520)'),
        'prompt preview',
      )
      await shot('ready-settings-ai-prompt')

      // ---- Settings › 알림 ----
      await clickText('nav[aria-label="설정 항목"] button', '알림')
      await until(
        async () => (await text('.settings-content')).includes('알림 종류별 경로'),
        'alert settings',
      )
      // A section opens at its top, wherever the previous one was scrolled to.
      assert.equal(await js(`document.querySelector('.settings-content').scrollTop`), 0)
      const alertPage = await text('.settings-content')
      for (const part of [
        '확인할 때까지 화면에 고정',
        '시스템 알림',
        '알림 권한 · 스타일',
        '준비된 종목 특이점',
        'Slack',
        'Discord',
        'Telegram',
        '원격 명령',
        '준비 중',
      ])
        assert.ok(alertPage.includes(part), `alert settings: ${part}`)
      await shot('alert-settings')

      // The system notification test reports what the system answered.
      await js(
        `[...document.querySelectorAll('.settings-row')].find(e=>e.textContent.includes('알림 테스트')).querySelector('button').click()`,
      )
      await until(
        async () => (await text('.settings-content')).includes('시스템이 알림을 받았습니다'),
        'system notification test result',
      )
      assert.equal(alertShows.length, 1)
      // It is a test: once confirmed it leaves no trace.
      await alertCenter.command({ type: 'ack-all' })

      // The sticky test opens the real always-on-top window and it stays until confirmed.
      assert.equal(stack(), undefined)
      await js(
        `[...document.querySelectorAll('.settings-row')].find(e=>e.textContent.includes('고정 알림 확인')).querySelector('button').click()`,
      )
      await until(() => Promise.resolve(Boolean(stack())), 'sticky alert window')
      await until(
        async () => (await stackJs(`document.body.innerText`)).includes('ATS 알림 테스트'),
        'sticky alert content',
      )
      {
        const window = stack()
        const area = screen.getDisplayMatching(win.getBounds()).workArea
        const bounds = window.getBounds()
        assert.equal(window.isAlwaysOnTop(), true)
        assert.equal(window.isFocused(), false)
        assert.equal(bounds.width, 392)
        // Top right of the display the main window is on, sized to its content.
        assert.equal(bounds.x, area.x + area.width - 392 - 12)
        assert.equal(bounds.y, area.y + 12)
        await until(
          () => Promise.resolve(stack().getBounds().height < 260),
          'stack sized to content',
        )
        assert.equal(
          await stackJs(`document.documentElement.classList.contains('alert-window')`),
          true,
        )
        assert.equal(
          await stackJs(`getComputedStyle(document.body).backgroundColor`),
          'rgba(0, 0, 0, 0)',
        )
        await sleep(2500)
        assert.ok(stack(), 'the sticky alert is still there seconds later')
        await stackShot('sticky-test')
        await stackJs(
          `[...document.querySelectorAll('.sticky-alert-button')].find(e=>e.textContent==='확인').click()`,
        )
        await until(() => Promise.resolve(!stack()), 'sticky window hides once confirmed')
        assert.equal(alertCenter.snapshot().items.length, 0)
      }

      // Routes: one checkbox per kind and output.
      await click('[aria-label="급등일보 → 고정 알림"]')
      await until(
        () => Promise.resolve(alertCenter.snapshot().settings.routes.news.sticky === true),
        'route saved',
      )

      // Connecting Slack: a wrong URL is refused in plain words, a real one is proven by a greeting.
      const slackInput = 'input[aria-label^="Slack "]'
      const typeSecret = (value) =>
        js(
          `(()=>{const e=document.querySelector(${JSON.stringify(slackInput)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
        )
      assert.equal(
        await js(`document.querySelector(${JSON.stringify(slackInput)}).type`),
        'password',
      )
      await typeSecret('https://example.com/hook')
      await js(`document.querySelector(${JSON.stringify(slackInput)}).form.requestSubmit()`)
      await until(
        async () =>
          (await text('.settings-content')).includes('Slack Incoming Webhook URL이 아닙니다'),
        'invalid webhook refused',
      )
      assert.equal(alertRequests.length, 0)
      const webhook = 'https://hooks.slack.com/services/T0001/B0002/abcdefSECRET1234'
      await typeSecret(webhook)
      await js(`document.querySelector(${JSON.stringify(slackInput)}).form.requestSubmit()`)
      await until(() => Promise.resolve(alertRequests.length === 1), 'slack greeting sent')
      assert.equal(alertRequests[0].url, webhook)
      await until(
        async () => (await text('.settings-content')).includes('…1234'),
        'slack connected',
      )
      assert.equal(await has(slackInput), false)
      assert.equal((await text('.settings-content')).includes('SECRET'), false)
      assert.equal(JSON.stringify(alertCenter.snapshot()).includes('SECRET'), false)
      await js(
        `document.querySelector('[aria-label="Slack로 알림 보내기"]').scrollIntoView({block:'center'})`,
      )
      await shot('alert-settings-channels')
      await js(`document.querySelector('.settings-content').scrollTop = 10000`)
      await shot('alert-settings-bottom')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('alert-settings-bottom-dark')
      await js(`document.querySelector('.settings-content').scrollTop = 0`)
      await shot('alert-settings-dark')
      await js(`document.documentElement.classList.remove('dark')`)
      await click('[aria-label="설정 닫기"]')
      await until(async () => !(await has('.settings-content')), 'settings closed')

      // ---- Alerts arrive: the stack, the bell, the chat channel, and opening one ----
      await click('[aria-label="관심종목"]')
      await until(async () => !(await has('main[aria-label="관심종목"]')), 'back to the chat')
      alertRequests.length = 0
      alertCenter.push({
        kind: 'signal',
        title: '에코프로 · 거래량 급증 · 급등락',
        subtitle: '112,300원 +4.21% · 10:20',
        body: '1분 거래량 직전 20분 평균의 8.0배 · 약 8억\n3분 동안 +3.40% 급등',
        tone: 'up',
        symbol: '086520',
        target: { type: 'stock', symbol: '086520', name: '에코프로' },
      })
      alertCenter.push({
        kind: 'analysis',
        title: '알테오젠 · 매수 관심 91점',
        subtitle: '402,500원 +2.80% · AI 분석 · 즉시 확인',
        body: '거래대금 동반한 전고점 돌파 시도\n진입: 400,000원 지지 확인 후',
        tone: 'up',
        symbol: '196170',
        target: { type: 'ready', symbol: '196170' },
      })
      alertCenter.push({
        kind: 'forceSell',
        title: '강제 매도 · 한미반도체',
        subtitle: '시장가 매도 10주',
        body: '매매원칙 위반: 준비된 종목만 매수할 수 있습니다.',
        tone: 'warn',
        target: { type: 'settings', section: 'principles' },
      })
      await until(() => has('[aria-label="알림 · 미확인 3건"]'), 'bell badge')
      assert.equal(await text('[aria-label="알림 · 미확인 3건"]'), '3')
      await until(() => Promise.resolve(Boolean(stack())), 'stack shows again')
      await until(
        async () => (await stackJs(`document.querySelectorAll('.sticky-alert').length`)) === 3,
        'three alerts stacked',
      )
      const stacked = await stackJs(`document.body.innerText`)
      for (const part of [
        '확인하지 않은 알림 3건',
        '모두 확인',
        '강제 매도 · 한미반도체',
        '알테오젠 · 매수 관심 91점',
        '3분 동안 +3.40% 급등',
      ])
        assert.ok(stacked.includes(part), `sticky stack: ${part}`)
      // Newest on top; the window grew to fit all three without scrolling.
      assert.equal(
        await stackJs(`document.querySelector('.sticky-alert').getAttribute('aria-label')`),
        '강제 매도 · 한미반도체',
      )
      await until(
        async () =>
          (await stackJs(
            `document.documentElement.scrollHeight <= window.innerHeight + 1 && window.innerHeight > 380`,
          )) === true,
        'stack window fits its content',
      )
      await stackShot('sticky-stack')
      // The chat channel got each of them, with the text escaped.
      await until(() => Promise.resolve(alertRequests.length === 3), 'alerts sent to slack')
      assert.ok(alertRequests[0].body.text.startsWith('*에코프로 · 거래량 급증 · 급등락*'))
      assert.equal(alertShows.length, 4)

      // "열기" confirms the alert and shows the stock on the ready tab.
      const selects = () => widgetCommands.filter((command) => command.type === 'select').length
      const before = selects()
      await stackJs(
        `[...document.querySelectorAll('.sticky-alert')].find(e=>e.textContent.includes('에코프로')).querySelector('.sticky-alert-button').click()`,
      )
      await until(
        async () => (await text(readyTable)).includes('에코프로'),
        'opened alert shows the ready tab',
      )
      await until(() => Promise.resolve(selects() === before + 1), 'opened alert selects the stock')
      assert.equal(widgetCommands.at(-1).symbol, '086520')
      await until(() => has('[aria-label="알림 · 미확인 2건"]'), 'opened alert is confirmed')
      // The order book and chart opened beside the list: the ready tab must hold up when narrow.
      await until(() => has('[aria-label="시장 위젯 사이드바"]'), 'market sidebar beside the list')
      assert.equal(
        await js(
          `(()=>{const s=document.querySelector('[aria-label="준비된 종목 상태"]');return [...s.querySelectorAll('p')].every(p=>p.getBoundingClientRect().width>=60)})()`,
        ),
        true,
      )
      // Secondary columns step aside instead of pushing the row's actions out of view.
      assert.deepEqual(
        await js(
          `(()=>{const c=document.querySelector('main[aria-label="관심종목"] [role="tabpanel"]:not([hidden])');const more=document.querySelector('[aria-label="에코프로 자세히"]').getBoundingClientRect();return {overflow:c.scrollWidth-c.clientWidth,inside:more.right<=c.getBoundingClientRect().right}})()`,
        ),
        { overflow: 0, inside: true },
      )
      await shot('ready-tab-narrow')
      await until(
        async () => (await stackJs(`document.querySelectorAll('.sticky-alert').length`)) === 2,
        'stack shrinks',
      )
      await js(`localStorage.setItem('ats:market-open','false')`)

      // An AI analysis alert opens that stock's details.
      await stackJs(
        `[...document.querySelectorAll('.sticky-alert')].find(e=>e.textContent.includes('알테오젠')).querySelector('.sticky-alert-button').click()`,
      )
      await until(
        async () => (await text('[role="dialog"]')).includes('알테오젠'),
        'analysis alert opens the stock details',
      )
      await click('[role="dialog"] [aria-label="닫기"]')

      // The bell opens the history; confirming everything closes the stack.
      await click('[aria-label="알림 · 미확인 1건"]')
      await until(() => has('main[aria-label="알림"]'), 'alerts panel')
      const history = await text('main[aria-label="알림"]')
      for (const part of [
        '강제 매도 · 한미반도체',
        '에코프로 · 거래량 급증 · 급등락',
        '미확인 1',
        'Slack',
      ])
        assert.ok(history.includes(part), `alerts panel: ${part}`)
      await shot('alerts-panel')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('alerts-panel-dark')
      await js(`document.documentElement.classList.remove('dark')`)
      await clickText('main[aria-label="알림"] header button', '모두 확인')
      await until(() => has('[aria-label="알림"][aria-pressed="true"]'), 'bell badge cleared')
      await until(() => Promise.resolve(!stack()), 'stack hides when nothing is waiting')
      assert.equal(alertCenter.snapshot().unacked, 0)
      await clickText('main[aria-label="알림"] header button', '확인한 알림 지우기')
      await until(
        async () => (await text('main[aria-label="알림"]')).includes('알림이 없습니다'),
        'history cleared',
      )

      // A forced-sell alert opens the trading principles.
      alertCenter.push({
        kind: 'forceSell',
        title: '강제 매도 · 한미반도체',
        body: '매매원칙 위반',
        tone: 'warn',
        target: { type: 'settings', section: 'principles' },
      })
      await until(() => Promise.resolve(Boolean(stack())), 'stack for the forced sell')
      await until(
        async () => (await stackJs(`document.querySelectorAll('.sticky-alert').length`)) === 1,
        'single alert, no summary bar',
      )
      assert.equal(await stackJs(`!!document.querySelector('.sticky-alert-bar')`), false)
      await stackJs(`document.documentElement.classList.add('dark')`)
      await stackShot('sticky-single-dark')
      await stackJs(`document.querySelector('.sticky-alert-button').click()`)
      await until(() => has('#trading-principles'), 'forced-sell alert opens the principles')
      assert.ok((await text('.settings-content')).includes('준비된 종목만'))
      await shot('principles-ready-scope')
      await click('[aria-label="설정 닫기"]')
      await until(async () => !(await has('.settings-content')), 'principles closed')
      await until(() => Promise.resolve(!stack()), 'stack hidden at the end')

      // ---- Dark theme and the empty ready list ----
      await click('[aria-label="관심종목"]')
      await until(() => has(readyTable), 'ready tab for the dark capture')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('ready-tab-dark')
      await js(`document.documentElement.classList.remove('dark')`)
      await clickText('main[aria-label="관심종목"] button', '모두 관찰종목으로 내리기')
      await until(
        async () =>
          (await text('[role="alertdialog"]')).includes('준비된 종목 4개를 관찰종목으로 내립니다'),
        'reset confirmation',
      )
      await clickText('[role="alertdialog"] button', '모두 내리기')
      await until(
        async () => (await tabCounts()).startsWith('준비된 종목 0|관찰종목 5'),
        'all moved down',
      )
      assert.deepEqual(watchCommands.at(-1), { type: 'reset-ready' })
      await until(
        async () =>
          (await text('section[aria-label="준비된 종목 상태"]')).includes(
            '준비된 종목을 등록하면 시작합니다',
          ),
        'idle monitor on an empty ready list',
      )
      assert.match(await text('main[aria-label="관심종목"]'), /아직 준비된 종목이 없습니다/)
      await shot('ready-tab-empty')
      alertWindow.dispose()
      console.log(
        'PASS: ready list tiers and gate, buy scope, analysis, ready settings, alert settings, sticky alert window, channel delivery and alert navigation',
      )
    }
    await win.loadFile(join(root, 'out/renderer/index.html'))
    await js(
      `localStorage.setItem('ats:market-open','false');localStorage.setItem('ats:sidebar-open','false');localStorage.setItem('ats:room','fixture');location.reload()`,
    )
    if (process.env.ATS_READY_ONLY === '1') {
      await readyAndAlerts()
      assert.deepEqual(
        errors.filter(
          (error) =>
            !error.includes('Content Security Policy') && !error.includes('Refused to connect'),
        ),
        [],
      )
      browser.close()
      win.destroy()
      server.close()
      app.quit()
      return
    }
    if (process.env.ATS_STOCK_ONLY === '1') {
      let brokerCalls = 0
      ipcMain.handle('broker:query', () => {
        brokerCalls++
        throw new Error('No broker queries allowed')
      })
      stockQuote.fundamentals = {
        collectedAt: now,
        fields: {
          per: { label: 'PER', value: '12.34배', basis: '2026.06.' },
          cnsPer: { label: '추정PER', value: '10배' },
          pbr: { label: 'PBR', value: '1.2배' },
          eps: { label: 'EPS', value: '2,000원', basis: '2026.06.' },
          foreignRate: { label: '외인소진율', value: '46.06%' },
        },
      }
      await win.loadFile(join(root, 'out/renderer/index.html'), { hash: 'widget=stock' })
      await new Promise((resolve) => {
        win.webContents.once('did-finish-load', resolve)
        win.webContents.reload()
      })
      await until(
        () =>
          js(
            `document.querySelector('[aria-label="네이버 종목 정보"]')?.textContent.includes('12.34배')`,
          ),
        'cached stock fundamentals without broker',
      )
      assert.equal(await js(`document.body.textContent.includes('2026.06. 기준')`), true)
      assert.equal(await js(`!!document.querySelector('[aria-label="조회 거래소"]')`), false)
      await focusWindow()
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
      await js(`document.querySelector('[aria-label="추정PER 설명"]').focus()`)
      await sleep(400)
      await until(
        () =>
          js(
            `document.querySelector('[data-slot="tooltip-content"]')?.textContent.includes('예상 주당순이익')`,
          ),
        'forward PER help on keyboard focus',
      )
      await js(`document.querySelector('[aria-label="PBR 설명"]').focus()`)
      await until(
        () =>
          js(
            `document.querySelector('[data-slot="tooltip-content"]')?.textContent.includes('주당순자산')`,
          ),
        'PBR help on keyboard focus',
      )
      await shot('stock-metric-help')
      await js(`document.activeElement.blur()`)
      await shot('cached-stock-light')
      stockQuote = { ...stockQuote, price: 1000000 }
      await until(
        () =>
          js(
            `document.querySelector('[aria-label="네이버 종목 정보"]')?.textContent.includes('1,000,000')`,
          ),
        'cached stock live refresh',
      )
      await click('[aria-label="자동 갱신 중지"]')
      await sleep(200)
      const reads = quoteReads
      await sleep(1100)
      assert.equal(quoteReads, reads)
      await click('[aria-label="위젯 새로고침"]')
      await until(() => quoteReads > reads, 'manual refresh while paused')
      assert.equal(brokerCalls, 0)
      await js(`document.documentElement.classList.add('dark')`)
      await shot('cached-stock-dark')
      console.log(
        'PASS: detached stock info uses cached fundamentals without broker, refresh and pause',
      )
      browser.close()
      win.destroy()
      server.close()
      app.quit()
      return
    }
    if (process.env.ATS_DATA_ONLY === '1') {
      await until(
        () =>
          js(
            `!!document.querySelector('[aria-label="설정 열기"]') || !!document.querySelector('[data-slot="chart"]')`,
          ),
        'app loaded',
      )
      await js(
        `window.dispatchEvent(new KeyboardEvent('keydown',{key:',',metaKey:true,bubbles:true}))`,
      )
      await until(() => js(`!!document.querySelector('#stock-mentions-enabled')`), 'settings open')
      await js(
        `[...document.querySelectorAll('nav[aria-label="설정 항목"] button')].find(e=>e.textContent.includes('데이터')).click()`,
      )
      await until(
        () =>
          js(
            `document.querySelector('[aria-label="데이터 설정"]')?.textContent.includes('3,200종목')`,
          ),
        'data status rendered',
      )
      assert.equal(
        await js(
          `document.querySelector('[aria-label="재무 정보 오늘 갱신률"]').getAttribute('aria-valuenow')`,
        ),
        '58',
      )
      await shot('data-settings-light')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('data-settings-dark')
      await js(`document.querySelector('.settings-content').scrollTop = 10000`)
      await shot('data-settings-details-dark')
      console.log('PASS: data settings navigation, stored/fresh counts, progress and retry status')
      browser.close()
      win.destroy()
      server.close()
      app.quit()
      return
    }
    const chartOnly = process.env.ATS_CHART_ONLY === '1'
    let hoverStats
    if (!chartOnly) {
      await until(
        () =>
          js(`document.querySelectorAll('[data-slot="chart"] svg.recharts-surface').length===6`),
        'six chart families',
      )
      const publishStock = () => {
        stockCacheState.revision++
        win.webContents.send('stocks:cache-changed', stockCacheState)
      }
      stockCacheState = {
        ...stockCacheState,
        enabled: true,
        intervalSeconds: 1,
        intervalMinutes: 1 / 60,
        count: 4329,
        updatedAt: now,
        symbols: [
          { code: '005930', name: '삼성전자', market: '코스피' },
          ...Array.from({ length: 4328 }, (_, i) => ({
            code: String(700000 + i),
            name: `가상종목${i}`,
            market: '코스피',
          })),
        ],
      }
      publishStock()
      await until(() => js(`!!document.querySelector('.stock-mention')`), 'stock mention')
      await focusWindow()
      await js(
        `(()=>{const anchor=document.querySelector('.stock-mention');anchor.scrollIntoView({block:'center'});anchor.focus()})()`,
      )
      await until(
        () => js(`document.querySelector('#stock-quote-tooltip')?.textContent.includes('999,000')`),
        'initial hover quote',
      )
      await sleep(100)
      await js(
        `(()=>{const root=document.querySelector('#stock-quote-tooltip');window.__hoverRoot=root;window.__watchHover=true;window.__hoverStats={frames:0,detached:0,replaced:0,loading:0,hidden:0,minX:Infinity,maxX:-Infinity,minY:Infinity,maxY:-Infinity,minHeight:Infinity,maxHeight:-Infinity};function sample(){if(!window.__watchHover)return;const s=window.__hoverStats;s.frames++;if(!root.isConnected)s.detached++;if(document.querySelector('#stock-quote-tooltip')!==root)s.replaced++;if(root.textContent.includes('불러오는 중'))s.loading++;if(getComputedStyle(root).visibility!=='visible')s.hidden++;const r=root.getBoundingClientRect();s.minX=Math.min(s.minX,r.x);s.maxX=Math.max(s.maxX,r.x);s.minY=Math.min(s.minY,r.y);s.maxY=Math.max(s.maxY,r.y);s.minHeight=Math.min(s.minHeight,r.height);s.maxHeight=Math.max(s.maxHeight,r.height);requestAnimationFrame(sample)}sample()})()`,
      )
      for (let i = 1; i <= 3; i++) {
        const start = Date.now(),
          before = quoteReads
        stockCacheState.refreshing = true
        publishStock()
        await sleep(180)
        assert.equal(
          quoteReads,
          before,
          'refresh start should retain the previous quote without another read',
        )
        const price = i % 2 ? 1000100 : 995000
        const collectedAt = new Date().toISOString()
        stockQuote = {
          ...stockQuote,
          price,
          volume: 100000 + i,
          quoteAt: collectedAt,
          collectedAt,
          afterHours: i % 2 ? undefined : { price, ratio: 0.1, quoteAt: collectedAt },
        }
        stockCacheState.refreshing = false
        stockCacheState.updatedAt = collectedAt
        stockCacheState.error = i === 2 ? '표본 갱신 지연' : undefined
        publishStock()
        await until(
          () =>
            js(
              `document.querySelector('#stock-quote-tooltip')?.textContent.includes(${JSON.stringify(price.toLocaleString('ko-KR'))})`,
            ),
          'hover updates after collection',
        ).catch(async (error) => {
          await shot('hover-failure')
          console.error(
            await js(
              `JSON.stringify({hover:document.querySelector('#stock-quote-tooltip')?.textContent,focus:document.activeElement?.outerHTML,stats:window.__hoverStats})`,
            ),
          )
          throw error
        })
        await sleep(Math.max(0, 1000 - (Date.now() - start)))
      }
      await js('window.__watchHover=false')
      hoverStats = await js('window.__hoverStats')
      assert.equal(hoverStats.detached, 0)
      assert.equal(hoverStats.replaced, 0)
      assert.equal(hoverStats.loading, 0)
      assert.equal(hoverStats.hidden, 0)
      assert(hoverStats.frames > 30)
      assert(hoverStats.maxX - hoverStats.minX <= 0.5)
      assert(hoverStats.maxY - hoverStats.minY <= 0.5)
      assert(hoverStats.maxHeight - hoverStats.minHeight <= 0.5)
      await shot('stock-hover-stable')
      stockCacheState = {
        ...stockCacheState,
        enabled: false,
        intervalSeconds: 300,
        intervalMinutes: 5,
        error: undefined,
      }
      publishStock()
      await until(
        () => js(`!document.querySelector('#stock-quote-tooltip')`),
        'hover closes when cache disabled',
      )
      await until(
        () =>
          win.webContents.mainFrame.frames.some((frame) => frame.url.startsWith('ats-artifact:')),
        'HTML iframe',
      )
      const artifactFrame = win.webContents.mainFrame.frames.find((frame) =>
        frame.url.startsWith('ats-artifact:'),
      )
      await until(
        () => artifactFrame.executeJavaScript(`!!document.querySelector('#increment')`),
        'HTML ready',
      )
      assert.deepEqual(
        await artifactFrame.executeJavaScript(
          `[typeof window.desktop,typeof require,typeof process]`,
        ),
        ['undefined', 'undefined', 'undefined'],
      )
      assert.equal(
        await artifactFrame.executeJavaScript(
          `(()=>{try{return parent.document.title}catch{return 'blocked'}})()`,
        ),
        'blocked',
      )
      assert.equal(
        await artifactFrame.executeJavaScript(
          `fetch('http://127.0.0.1:${port}/one').then(()=>false,()=>true)`,
        ),
        true,
      )
      await artifactFrame.executeJavaScript(`document.querySelector('#increment').click()`)
      assert.equal(
        await artifactFrame.executeJavaScript(`document.querySelector('#count').textContent`),
        '1',
      )
      await until(
        () => js(`document.querySelectorAll('.artifact-ui [data-slot="card"]').length===2`),
        'structured metrics',
      )
      await until(() => win.webContents.mainFrame.frames.length === 2, 'React iframe')
      const reactFrame = win.webContents.mainFrame.frames.find(
        (frame) => frame.url !== artifactFrame.url,
      )
      await until(
        () => reactFrame.executeJavaScript(`!!document.querySelector('input[type="range"]')`),
        'shared React controls',
      ).catch(async (error) => {
        console.error(errors, await reactFrame.executeJavaScript('document.body.innerHTML'))
        throw error
      })
      await reactFrame.executeJavaScript(`document.fonts.ready.then(() => true)`)
      assert(
        await reactFrame.executeJavaScript(`document.fonts.check('14px "Pretendard Variable"')`),
      )
      assert.match(
        await reactFrame.executeJavaScript(`getComputedStyle(document.body).fontFamily`),
        /Pretendard/,
      )
      assert.equal(
        await reactFrame.executeJavaScript(
          `getComputedStyle(document.querySelector('[data-slot="slider-track"]')).height`,
        ),
        '4px',
      )
      assert.equal(
        await reactFrame.executeJavaScript(
          `getComputedStyle(document.querySelector('#quantity-label')).marginBottom`,
        ),
        '16px',
      )
      assert.deepEqual(
        await reactFrame.executeJavaScript(`[typeof window.desktop,typeof require,typeof process]`),
        ['undefined', 'undefined', 'undefined'],
      )
      await js(`document.querySelectorAll('.chat-artifact')[8].scrollIntoView({block:'center'})`)
      await reactFrame.executeJavaScript(
        `(()=>{const input=document.querySelector('input[type="range"]');input.focus();input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true}))})()`,
      )
      await until(
        () =>
          reactFrame.executeJavaScript(
            `document.querySelector('#quantity-label').textContent.includes('11')`,
          ),
        'slider changes calculated value',
      )
      assert(await reactFrame.executeJavaScript(`document.body.textContent.includes('1,100,000')`))
      const lightColor = await reactFrame.executeJavaScript(
        `getComputedStyle(document.body).backgroundColor`,
      )
      await js(`document.documentElement.classList.add('dark')`)
      await until(
        () => reactFrame.executeJavaScript(`document.documentElement.classList.contains('dark')`),
        'react theme sync',
      )
      assert.notEqual(
        await reactFrame.executeJavaScript(`getComputedStyle(document.body).backgroundColor`),
        lightColor,
      )
      assert(await reactFrame.executeJavaScript(`document.body.textContent.includes('1,100,000')`))
      await js(`document.querySelectorAll('.chat-artifact')[8].scrollIntoView({block:'center'})`)
      await shot('react-dark')
      await reactFrame.executeJavaScript(`document.querySelector('button').click()`)
      await until(
        () =>
          reactFrame.executeJavaScript(
            `document.querySelector('#quantity-label').textContent.includes('10')`,
          ),
        'reset button',
      )
      await js(`document.documentElement.classList.remove('dark')`)
      await until(
        () => reactFrame.executeJavaScript(`!document.documentElement.classList.contains('dark')`),
        'react light sync',
      )
      await shot('react-light')
      // Trusted pointer event opens links through the host, without granting frame navigation/IPC.
      await reactFrame.executeJavaScript(
        `document.querySelector('a').scrollIntoView({block:'center'})`,
      )
      const frameBounds = await js(
        `(()=>{const r=document.querySelectorAll('.artifact-frame')[1].getBoundingClientRect();return {x:r.x,y:r.y}})()`,
      )
      const linkBounds = await reactFrame.executeJavaScript(
        `(()=>{const r=document.querySelector('a').getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2}})()`,
      )
      const pointer = {
        x: Math.round(frameBounds.x + linkBounds.x),
        y: Math.round(frameBounds.y + linkBounds.y),
        button: 'left',
        clickCount: 1,
      }
      await focusWindow()
      await sleep(200)
      const attached = win.webContents.debugger.isAttached()
      if (!attached) win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...pointer,
      })
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...pointer,
      })
      if (!attached) win.webContents.debugger.detach()
      await until(
        () => browser.snapshot().title === '시장 뉴스 · 테스트',
        'React source opens right browser',
      )
      await click('[aria-label="미리보기 닫기"]')
      await js(`document.querySelector('.artifact-ui').scrollIntoView({block:'center'})`)
      await shot('structured-ui')
      await js(`document.querySelectorAll('.artifact-ui [role="tab"]')[1].click()`)
      await until(
        () => js(`document.querySelector('.artifact-ui').textContent.includes('거래대금만으로')`),
        'structured tabs',
      )
      await js(`document.querySelector('.artifact-ui [role="tab"]').click()`)
      await js(
        `(()=>{const e=document.querySelector('.artifact-ui input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'종목 A');e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
      )
      await until(
        () => js(`document.querySelectorAll('.artifact-ui tbody tr').length===1`),
        'structured table search',
      )
      // Select the first chart for a readable screenshot and exercise toggles/table.
      await js(`document.querySelector('.chat-artifact').scrollIntoView({block:'center'})`)
      await shot('charts-light')
      await js(
        `[...document.querySelector('.artifact-chart').querySelectorAll('button')].find(e=>e.textContent==='데이터 보기').click()`,
      )
      assert.equal(await js(`document.querySelector('.artifact-chart tbody').children.length`), 4)
      await js(
        `[...document.querySelector('.artifact-chart').querySelectorAll('button')].find(e=>e.textContent==='전일').click()`,
      )
      assert.equal(
        await js(
          `[...document.querySelector('.artifact-chart').querySelectorAll('button')].find(e=>e.textContent==='전일').getAttribute('aria-pressed')`,
        ),
        'false',
      )
      await click('[aria-label="시각화 확대"]')
      await until(
        () => js(`!!document.querySelector('.preview-panel [data-slot="chart"]')`),
        'chart expansion',
      )
      await shot('chart-expanded')
      await click('[aria-label="미리보기 닫기"]')
      await click('.chat-markdown a')
      await until(
        () =>
          browser.snapshot().title === '시장 뉴스 · 테스트' &&
          win.contentView.children[0]?.getVisible(),
        'native page',
      )
      assert.equal(externalOpens, 0)
      const view = win.contentView.children[0]
      const pageContents = view.webContents
      assert.deepEqual(
        await view.webContents.executeJavaScript(`[typeof window.desktop,typeof require]`),
        ['undefined', 'undefined'],
      )
      await shot('browser-light')
      // A locked screen leaves the embedded page without a surface to capture. The picture is
      // only an artifact; the page itself is checked through its DOM.
      await pageContents
        .capturePage()
        .then((image) => writeFileSync(join(directory, 'native-page.png'), image.toPNG()))
        .catch((error) => console.log(`native-page.png skipped: ${error.message}`))
      await view.webContents.executeJavaScript(`document.querySelector('#next').click()`)
      await until(
        () => browser.snapshot().title === '두 번째 페이지',
        'target blank stays in panel',
      )
      assert.equal(BrowserWindow.getAllWindows().length, 1)
      await click('[aria-label="이전 페이지"]')
      await until(() => browser.snapshot().title === '시장 뉴스 · 테스트', 'browser back')
      await click('[aria-label="다음 페이지"]')
      await until(() => browser.snapshot().title === '두 번째 페이지', 'browser forward')
      await js(
        `window.dispatchEvent(new KeyboardEvent('keydown',{key:',',metaKey:true,bubbles:true}))`,
      )
      await until(() => !view.getVisible(), 'native view hidden for modal')
      await until(
        () => js(`!!document.querySelector('#stock-mentions-enabled')`),
        'stock collection settings',
      )
      assert.equal(await js(`document.querySelector('#stock-cache-interval') === null`), true)
      assert.deepEqual(stockIntervals, [])
      await shot('browser-settings-overlay')
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`)
      await until(() => view.getVisible(), 'native view restored after modal')
      await js(
        `document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark'`,
      )
      await shot('browser-dark')
      win.setSize(960, 720)
      await sleep(200)
      assert(
        await js(
          `document.querySelector('.preview-panel').getBoundingClientRect().right<=innerWidth`,
        ),
      )
      const bounds = view.getBounds()
      assert(
        bounds.x >= 0 && bounds.width >= 300 && bounds.x + bounds.width <= win.getContentSize()[0],
      )
      await shot('browser-small')
      const retryServer = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end('<title>복구 완료</title><h1>복구 완료</h1>')
      })
      await new Promise((resolve) => retryServer.listen(0, '127.0.0.1', resolve))
      const retryPort = retryServer.address().port
      await new Promise((resolve) => retryServer.close(resolve))
      browser.command({ type: 'open', url: `http://127.0.0.1:${retryPort}/retry` })
      await until(() => Boolean(browser.snapshot().error), 'failed navigation displayed')
      await until(() => !view.getVisible(), 'error surface visible')
      assert(
        await js(
          `document.querySelector('.preview-panel [role="alert"]').textContent.includes('다시 시도')`,
        ),
      )
      await new Promise((resolve) => retryServer.listen(retryPort, '127.0.0.1', resolve))
      await click('[aria-label="페이지 새로고침"]')
      await until(
        () => browser.snapshot().title === '복구 완료' && view.getVisible(),
        'failed URL retry',
      )
      await new Promise((resolve) => retryServer.close(resolve))
      await click('[aria-label="미리보기 닫기"]')
      await until(() => win.contentView.children.length === 0, 'browser disposed')
      assert.equal(pageContents.isDestroyed(), true)
      // Unclosed artifact never executes; existing artifacts survive streamed text updates.
      room.messages.push({
        id: 'pending',
        role: 'assistant',
        status: 'streaming',
        text: '```ats-html\n<script>throw new Error("must not run")</script>',
        createdAt: now,
      })
      chat.revision++
      win.webContents.send('chat:changed', chat)
      await until(
        () => js(`!!document.querySelector('.artifact-skeleton[aria-busy="true"]')`),
        'partial artifact placeholder',
      )
      await js(`document.querySelector('.artifact-skeleton').scrollIntoView({block:'center'})`)
      await shot('skeleton-dark')
      await js(
        `document.documentElement.classList.remove('dark');document.documentElement.style.colorScheme='light'`,
      )
      await shot('skeleton-light')
      assert.equal(await js(`document.querySelectorAll('.artifact-frame').length`), 2)
      chat.rooms.push({
        id: 'history',
        agentId: 'claude',
        title: '이전 Claude 대화',
        updatedAt: now,
        messages: [
          {
            id: 'old-answer',
            role: 'assistant',
            status: 'complete',
            text: '이전 대화 내용입니다.',
            createdAt: now,
          },
        ],
      })
      chat.busyRoomId = room.id
      chat.revision++
      win.webContents.send('chat:changed', chat)
      await sleep(100)
      if (await js(`!!document.querySelector('[aria-label="사이드바 펼치기"]')`))
        await click('[aria-label="사이드바 펼치기"]')
      await js(
        `[...document.querySelectorAll('nav[aria-label="저장된 대화"] button')].find(e=>e.textContent==='이전 Claude 대화').click()`,
      )
      await until(
        () =>
          js(`document.querySelector('.chat-markdown')?.textContent.includes('이전 대화 내용')`),
        'browse other agent history while working',
      )
      assert.equal(
        chatCommands.some((command) => command.type === 'select-agent'),
        false,
      )
      assert.equal(await js(`!!document.querySelector('[aria-label="응답 중단"]')`), false)
      assert(await js(`!!document.querySelector('[aria-label="진행 중인 대화로 이동"]')`))
      await click('[aria-label="새 채팅"]')
      await until(
        () => js(`document.querySelector('h1')?.textContent==='새 채팅'`),
        'new draft during background response',
      )
      await until(
        () =>
          js(
            `document.querySelector('[aria-label="시장 데이터"]')?.textContent.includes('준비 완료')`,
          ),
        'daily bootstrap ready',
      )
      dailyStatus = { ...dailyStatus, syncing: true, ready: 1732 }
      await until(
        () =>
          js(
            `document.querySelector('[role="progressbar"][aria-label="일봉 다운로드"]')?.getAttribute('aria-valuenow')==='40'`,
          ),
        'daily bootstrap progress',
      )
      assert(
        await js(
          `(()=>{const card=document.querySelector('[aria-label="시장 데이터"]');const viewport=card.parentElement.parentElement;viewport.scrollTop=0;return viewport.querySelector('h2').getBoundingClientRect().top>=viewport.getBoundingClientRect().top})()`,
        ),
      )
      await click('[aria-label="시장 위젯 닫기"]')
      await sleep(150)
      assert(
        await js(
          `(()=>{const card=document.querySelector('[aria-label="시장 데이터"]');const viewport=card.parentElement.parentElement;return card.getBoundingClientRect().bottom<=viewport.getBoundingClientRect().bottom})()`,
        ),
      )
      await shot('daily-bootstrap-light')
      await js(
        `document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark'`,
      )
      await shot('daily-bootstrap-dark')
      await js(
        `document.documentElement.classList.remove('dark');document.documentElement.style.colorScheme='light'`,
      )
      await js(`document.querySelector('[aria-label="시장 데이터"] summary').click()`)
      assert(
        await js(
          `document.querySelector('[aria-label="시장 데이터"]')?.textContent.includes('NXT를 우선')`,
        ),
      )
      dailyStatus = { ...dailyStatus, syncing: false, ready: 4329 }

      await js(
        `(()=>{const e=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'다음 대화 초안');e.dispatchEvent(new Event('input',{bubbles:true}));e.focus()})()`,
      )
      await click('[aria-label="진행 중인 대화로 이동"]')
      await until(
        () => js(`!!document.querySelector('[aria-label="응답 중단"]')`),
        'return to running conversation',
      )
      assert.equal(
        chat.rooms.some((item) => !item.messages.length),
        false,
      )
      await click('[aria-label="새 채팅"]')
      await until(
        () =>
          js(
            `document.querySelector('h1')?.textContent==='새 채팅' && document.querySelector('textarea').value===''`,
          ),
        'discard unsent draft while browsing',
      )
      assert.equal(
        await js(
          `document.querySelector('nav[aria-label="저장된 대화"]').textContent.includes('새 대화')`,
        ),
        false,
      )
      assert.equal(chat.rooms.filter((item) => !item.messages.length).length, 1)
      assert.equal(
        chatCommands.some((command) => command.type === 'cancel'),
        false,
      )
      room.messages.at(-1).text = '백그라운드 응답 완료'
      room.messages.at(-1).status = 'complete'
      chat.busyRoomId = undefined
      chat.revision++
      win.webContents.send('chat:changed', chat)
      await until(
        () => js(`!document.querySelector('[aria-label="진행 중인 대화로 이동"]')`),
        'background completion while draft is empty',
      )
      assert.equal(await js(`document.querySelector('textarea').value`), '')
      await shot('background-draft')
    }
    stockCacheState.symbols = [{ code: '005930', name: '삼성전자', market: '코스피' }]
    win.setSize(1440, 960)
    chartReady = false
    await click('[aria-label="일봉 차트"]')
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="저장된 일봉 차트"]')?.textContent.includes('차트 준비 중')`,
        ),
      'selected symbol prepares without broker',
    )
    assert(prepares.includes('005930'))
    chartReady = true
    await until(
      () => js(`document.querySelectorAll('[data-candle]').length>20`),
      'prepared chart automatically appears',
    )
    liveClose = 123456
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="저장된 일봉 차트"]').textContent.includes('123,456')`,
        ),
      'today candle appears',
    )
    const liveCount = await js(`document.querySelectorAll('[data-candle]').length`)
    liveClose = 124567
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="저장된 일봉 차트"]').textContent.includes('124,567')`,
        ),
      'today candle updates without history reload',
    )
    assert.equal(await js(`document.querySelectorAll('[data-candle]').length`), liveCount)
    const count = await js(`document.querySelectorAll('[data-candle]').length`)
    await js(
      `[...document.querySelectorAll('[aria-label="차트 기간"] button')].find(e=>e.textContent==='1년').click()`,
    )
    assert(await js(`document.querySelectorAll('[data-candle]').length>${count}`))
    await js(
      `(()=>{const e=document.querySelector('[role="slider"]');e.focus();e.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))})()`,
    )
    assert(
      await js(
        `Number(document.querySelector('[role="slider"]').getAttribute('aria-valuenow'))<Number(document.querySelector('[role="slider"]').getAttribute('aria-valuemax'))`,
      ),
    )
    const allDaily = await js(`document.querySelectorAll('[data-candle]').length`)
    const wheel = (delta) =>
      js(
        `(()=>{const e=document.querySelector('[role="slider"]');const b=e.getBoundingClientRect();return e.dispatchEvent(new WheelEvent('wheel',{deltaY:${delta},clientX:b.left+b.width*0.4,clientY:b.top+100,bubbles:true,cancelable:true}))})()`,
      )
    assert.equal(await wheel(-150), false)
    await until(
      () => js(`document.querySelectorAll('[data-candle]').length<${allDaily}`),
      'wheel zoom in',
    )
    const zoomed = await js(`document.querySelectorAll('[data-candle]').length`)
    const firstDate = await js(
      `document.querySelector('[data-candle]').getAttribute('data-candle')`,
    )
    const point = await js(
      `(()=>{const b=document.querySelector('[role="slider"]').getBoundingClientRect();return {x:Math.round(b.left+b.width*0.45),y:Math.round(b.top+120)}})()`,
    )
    win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({
      type: 'mouseMove',
      x: point.x + 80,
      y: point.y,
      button: 'left',
    })
    win.webContents.sendInputEvent({
      type: 'mouseUp',
      x: point.x + 80,
      y: point.y,
      button: 'left',
      clickCount: 1,
    })
    await until(
      () =>
        js(`document.querySelector('[data-candle]').getAttribute('data-candle')<'${firstDate}'`),
      'drag pans towards older candles',
    )
    assert.equal(await js(`document.querySelectorAll('[data-candle]').length`), zoomed)
    await wheel(150)
    await until(
      () => js(`document.querySelectorAll('[data-candle]').length>${zoomed}`),
      'wheel zoom out',
    )
    let previousCount = allDaily
    for (const label of ['주', '월', '년']) {
      await js(
        `[...document.querySelectorAll('[aria-label="봉 주기"] button')].find(e=>e.textContent==='${label}').click()`,
      )
      await until(
        () =>
          js(
            `document.querySelector('[aria-label="봉 주기"] [aria-pressed="true"]').textContent==='${label}'`,
          ),
        `candle interval ${label}`,
      )
      const nextCount = await js(`document.querySelectorAll('[data-candle]').length`)
      assert(nextCount > 0 && nextCount < previousCount)
      previousCount = nextCount
    }
    await js(
      `[...document.querySelectorAll('[aria-label="봉 주기"] button')].find(e=>e.textContent==='일').click()`,
    )
    await until(
      () => js(`document.querySelectorAll('[data-candle]').length>20`),
      'restore daily candles',
    )
    await shot('daily-chart-light')
    await js(
      `document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark'`,
    )
    await shot('daily-chart-dark')
    await js(
      `document.documentElement.classList.remove('dark');document.documentElement.style.colorScheme='light'`,
    )
    assert.equal(await js(`!!document.querySelector('[aria-label="전 종목 일봉 분석"]')`), false)
    assert.equal(
      await js(`document.body.textContent.includes('로컬 일봉 · 키움 API 사용 없음')`),
      false,
    )
    assert.equal(
      await js(
        `/개 봉|키움 API|네이버 저장|휠 확대/.test(document.querySelector('[aria-label="저장된 일봉 차트"]').textContent)`,
      ),
      false,
    )
    await click('[aria-label="차트 새 창으로 열기"]')
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="시장 위젯 사이드바"]').textContent.includes('별도 창에서 보고 있습니다')`,
        ),
      'chart detach action',
    )

    win.setSize(1000, 780)
    await win.loadFile(join(root, 'out/renderer/index.html'), { hash: 'widget=chart' })
    // Same-file hash changes can be same-document navigations in this reused test window.
    await new Promise((resolve) => {
      win.webContents.once('did-finish-load', resolve)
      win.webContents.reload()
    })
    await until(
      () => js(`document.querySelectorAll('[data-candle]').length>20`),
      'detached chart',
    ).catch(async (error) => {
      await shot('detached-failure')
      console.error(
        await js(`JSON.stringify({url:location.href,text:document.body.innerText})`),
        errors,
      )
      throw error
    })
    assert.equal(await js(`!!document.querySelector('h2')`), false)
    assert.equal(await js(`document.querySelectorAll('[aria-label="종목 선택"]').length`), 1)
    assert(
      await js(
        `document.querySelector('[aria-label="저장된 일봉 차트"]').contains(document.querySelector('[aria-label="차트 종목 선택"]'))`,
      ),
    )
    assert(
      await js(
        `document.querySelector('[aria-label="종목 선택"]').getBoundingClientRect().height<=32`,
      ),
    )
    await click('[aria-label="종목 선택"]')
    await js(
      `(()=>{const e=document.querySelector('[aria-label="종목명 또는 코드 검색"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'삼성전자');e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await until(
      () => js(`document.querySelector('[aria-label="종목 검색"]').textContent.includes('005930')`),
      'compact symbol search',
    )
    await js(
      `[...document.querySelectorAll('[aria-label="종목 검색"] button')].find(e=>e.textContent.includes('005930')).click()`,
    )
    await until(
      () => js(`!document.querySelector('[aria-label="종목 검색"]')`),
      'compact symbol selection',
    )
    win.show()
    await focusWindow()
    await sleep(500)
    console.log('Detached chart controls and symbol selection verified; capturing layout.')
    await shot('detached-chart-compact')
    await click('[aria-label="사이드바로 가져오기"]')
    assert(widgetCommands.some((command) => command.type === 'dock' && command.kind === 'chart'))

    win.setSize(1280, 860)
    await win.loadFile(join(root, 'out/renderer/index.html'))
    await new Promise((resolve) => {
      win.webContents.once('did-finish-load', resolve)
      win.webContents.reload()
    })
    await until(() => js(`!!document.querySelector('[aria-label="관심종목"]')`), 'main window')
    await click('[aria-label="관심종목"]')
    // The panel opens on the ready list; this section checks the watch list.
    await until(
      () => js(`!!document.querySelector('main[aria-label="관심종목"] [role="tab"]')`),
      'watchlist tabs',
    )
    await js(
      `[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent.includes('관찰종목')).click()`,
    )
    const watchTable = `document.querySelector('table[aria-label="관찰종목 목록"]')`
    await until(() => js(`!!${watchTable}?.textContent.includes('삼성전자')`), 'watchlist opened')
    // Compact list: summary columns only, no editors; the market note shows as one line.
    assert.equal(
      await js(`document.querySelectorAll('main[aria-label="관심종목"] textarea').length`),
      0,
    )
    assert.ok(
      await js(
        `document.querySelector('main[aria-label="관심종목"]').textContent.includes('지수 박스권, 반도체 수급 확인 중')`,
      ),
    )
    await until(
      () =>
        js(
          `(()=>{const t=${watchTable}.textContent;return t.includes('12.3억')&&t.includes('09:03~09:06')&&t.includes('90억')})()`,
        ),
      'trade value and 3-minute peak columns',
    )
    await shot('watchlist')
    const closeDialog = async (selector) => {
      await click('[role="dialog"] [aria-label="닫기"]')
      await until(() => js(`!document.querySelector(${JSON.stringify(selector)})`), 'dialog closed')
    }
    // The market note is written in its own dialog.
    await js(
      `[...document.querySelectorAll('main[aria-label="관심종목"] header button')].find(e=>e.textContent==='시장 메모').click()`,
    )
    await until(
      () =>
        js(`document.querySelector('#market-note')?.value==='지수 박스권, 반도체 수급 확인 중'`),
      'market note dialog',
    )
    await closeDialog('#market-note')
    // Details, records and the comment live behind the ⋯ button.
    await click('[aria-label="삼성전자 자세히"]')
    await until(
      () =>
        js(
          `document.querySelector('#watch-comment-005930')?.value==='60일선 지지 확인 후 분할 매수'`,
        ),
      'stock details dialog',
    )
    await js(
      `(()=>{const el=document.querySelector('#watch-comment-005930');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;el.focus();set.call(el,'목표가 11만원');el.dispatchEvent(new Event('input',{bubbles:true}));el.blur()})()`,
    )
    await until(
      () =>
        Promise.resolve(
          watchCommands.some((item) => item.type === 'comment' && item.text === '목표가 11만원'),
        ),
      'stock comment saved',
    )
    await until(
      () =>
        js(
          `(()=>{const t=document.querySelector('[role="dialog"]').textContent;return t.includes('380,000')&&t.includes('1분봉 412개')&&t.includes('12.3억')&&t.includes('09:03~09:06')})()`,
        ),
      'daily records and peak in the dialog',
    )
    await shot('watchlist-detail')
    await closeDialog('#watch-comment-005930')
    await js(
      `[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent.includes('후보군')).click()`,
    )
    await until(
      () => js(`!!document.querySelector('[aria-label="SK하이닉스 관찰종목에 추가"]')`),
      'candidates shown',
    )
    assert.equal(
      await js(`document.querySelector('[aria-label="삼성전자 관찰종목에 있음"]').disabled`),
      true,
    )
    // Sorting and filtering: rank first by default, trade value puts 삼성전자 first, and
    // "관심종목 제외" hides it; the choice is kept.
    const candidateNames = () =>
      js(
        `[...document.querySelectorAll('table[aria-label="후보군 목록"] tbody tr')].map(e=>e.querySelector('td button span').textContent).join(',')`,
      )
    const choose = (label, value) =>
      js(
        `(()=>{const s=document.querySelector('[aria-label="${label}"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'${value}');s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
      )
    assert.equal(await candidateNames(), 'SK하이닉스,삼성전자')
    await choose('후보군 정렬', 'tradeValue')
    await until(
      async () => (await candidateNames()) === '삼성전자,SK하이닉스',
      'sort by trade value',
    )
    await choose('후보군 필터', 'unpicked')
    await until(async () => (await candidateNames()) === 'SK하이닉스', 'hide watchlist stocks')
    assert.deepEqual(await js(`JSON.parse(localStorage.getItem('ats:watch-arrange:candidates'))`), {
      sort: 'tradeValue',
      filter: 'unpicked',
    })
    await choose('후보군 필터', 'all')
    await choose('후보군 정렬', 'default')
    await click('[aria-label="SK하이닉스 관찰종목에 추가"]')
    await until(
      () =>
        Promise.resolve(
          watchCommands.some((item) => item.type === 'add' && item.symbol === '000660'),
        ),
      'candidate added',
    )
    await shot('watchlist-candidates')
    await js(
      `[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent.includes('세계 시장')).click()`,
    )
    await until(() => js(`!!document.querySelector('section[aria-label="미국"]')`), 'world markets')
    await shot('watchlist-global')
    await js(
      `[...document.querySelectorAll('main[aria-label="관심종목"] button')].find(e=>e.textContent.includes('매매원칙')).click()`,
    )
    await until(
      () => js(`document.querySelector('#trading-principles')?.value === '1. 손절 -3%'`),
      'principles settings',
    )
    // Pyramiding and the order rules moved here; the separate strategy page is gone.
    assert.equal(
      await js(
        `[...document.querySelectorAll('nav[aria-label="설정 항목"] button')].some(e=>e.textContent.includes('전략'))`,
      ),
      false,
    )
    assert.ok(
      await js(
        `!!document.querySelector('#strategy-pyramiding')&&!!document.querySelector('#strategy-confirm')`,
      ),
    )
    await js(
      `(()=>{const s=document.querySelector('#rule-buy-symbols');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'watchlist');s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    await until(
      () => Promise.resolve(tradingSettings.symbols.buy === 'watchlist'),
      'buy scope saved',
    )
    await click('#rule-buy-window')
    await until(
      () => Promise.resolve(tradingSettings.buyWindow.enabled === true),
      'buy window saved',
    )
    await click('#rule-force-sell')
    await until(
      () => Promise.resolve(tradingSettings.forceSell.enabled === true),
      'forced sell saved',
    )
    assert.ok(await js(`document.body.textContent.includes('오늘 강제 매도 주문')`))
    await shot('trading-principles')
    await js(`document.querySelector('.settings-content').scrollTop = 10000`)
    await shot('trading-rules')
    await js(
      `[...document.querySelectorAll('nav[aria-label="설정 항목"] button')].find(e=>e.textContent.includes('AI 컨텍스트')).click()`,
    )
    await until(() => js(`!!document.querySelector('#context-dailyStats')`), 'context settings')
    // Bar size applies only when bars are listed; 15-minute bars keep the flow in fewer rows.
    const pick = (selector, value) =>
      js(
        `(()=>{const s=document.querySelector('${selector}');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'${value}');s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
      )
    assert.ok(await js(`document.querySelector('[aria-label="나열할 분봉 단위"]').disabled`))
    await pick('#context-minutes', 'all')
    await until(
      () => js(`!document.querySelector('[aria-label="나열할 분봉 단위"]').disabled`),
      'bar size enabled when listing bars',
    )
    await pick('[aria-label="나열할 분봉 단위"]', '15')
    await until(
      () =>
        Promise.resolve(
          watchCommands.some(
            (item) =>
              item.type === 'context' &&
              item.settings.include.minutes === 'all' &&
              item.settings.include.minuteSize === 15,
          ),
        ),
      'fifteen-minute bars saved',
    )
    await js(`document.querySelector('#context-minutes').scrollIntoView({block:'center'})`)
    await sleep(600)
    await shot('context-minutes')
    await js(`document.querySelector('#attach-global').click()`)
    await until(
      () =>
        Promise.resolve(
          watchCommands.some(
            (item) => item.type === 'context' && item.settings.attach.globalMarket === false,
          ),
        ),
      'context setting saved',
    )
    await js(
      `[...document.querySelectorAll('.settings-content button')].find(e=>e.textContent==='관심종목 질문').click()`,
    )
    await until(
      () => js(`!!document.querySelector('[data-testid="context-preview"]')`),
      'context preview',
    )
    assert.deepEqual(previews, ['watchlist'])
    // Let the dialog's opacity transition finish before capturing.
    await sleep(600)
    await shot('context-settings')
    await js(`document.querySelector('[aria-label="설정 닫기"]').click()`)
    await sleep(200)

    // Combined sidebar: click-trading order book, chart and watchlist summary on one screen.
    brokerConfigured = true
    todayOverride = { open: 100500, high: 101900, low: 100000, close: 101000 }
    win.setSize(1600, 1000)
    await win.loadFile(join(root, 'out/renderer/index.html'))
    await new Promise((resolve) => {
      win.webContents.once('did-finish-load', resolve)
      win.webContents.reload()
    })
    await until(
      () => js(`!!document.querySelector('[aria-label="일봉 차트"]')`),
      'main window again',
    )
    if (!(await js(`!!document.querySelector('[aria-label="시장 위젯 사이드바"]')`)))
      await click('[aria-label="일봉 차트"]')
    await until(
      () => js(`document.querySelectorAll('[aria-label="10단 호가"] > div').length === 20`),
      'ten-level click order book',
    )
    assert.equal(await js(`!!document.querySelector('[aria-label="위젯 선택"]')`), false)
    await until(
      () => js(`!!document.querySelector('[aria-label="100,500원 매수 미체결 취소"]')`),
      'open order in its price cell',
    )
    assert.ok(
      await js(
        `document.querySelector('[aria-label="관심종목 요약"]').textContent.includes('삼성전자')`,
      ),
    )
    // Today's open/high/low boxed on their prices, my average cost as a dot, holdings below.
    await until(
      () =>
        js(
          `JSON.stringify([...document.querySelectorAll('[aria-label="10단 호가"] [data-marks]')].map(e=>[e.textContent.replace(/\\D/g,''),e.dataset.marks]))==='[["101900","high"],["100500","open"],["100000","low"]]'`,
        ),
      'open, high and low marks',
    )
    await until(
      () =>
        js(
          `document.querySelector('[data-average-dot]')?.closest('button')?.textContent==='100,600'`,
        ),
      'average cost dot on the nearest price',
    )
    // Top-right beside the asks: open/high/low, previous close, static VI prices and my cost.
    await until(
      () =>
        js(
          `JSON.stringify([...document.querySelectorAll('[aria-label="10단 호가"] [data-info]')].map(e=>e.textContent))==='["시100,500","고101,900","저100,000","전일99,000","VI↑110,600","VI↓90,400","평단100,640"]'`,
        ),
      'quote info beside the asks',
    )
    // Bottom-left beside the bids: the latest trade size, red for a buy.
    assert.equal(
      await js(
        `(()=>{const e=document.querySelector('[aria-label="10단 호가"] > div:nth-child(11) [data-trade]');return e?.dataset.trade+':'+e?.lastElementChild.textContent+':'+e?.lastElementChild.classList.contains('text-red-600')})()`,
      ),
      'buy:10:true',
    )
    // Every info and trade cell stays on one line inside its column, 7-digit prices included.
    const overflowing = `[...document.querySelectorAll('[aria-label="10단 호가"] :is([data-info],[data-trade]), [aria-label="10단 호가"] :is([data-info],[data-trade]) > span')].filter(e=>e.scrollWidth>e.clientWidth+0.5).map(e=>e.textContent)`
    assert.deepEqual(await js(overflowing), [])
    const sixDigits = { ...todayOverride }
    todayOverride = { open: 1234000, high: 1299000, low: 1200000, close: 1250000 }
    await until(
      () =>
        js(
          `document.querySelector('[data-info="vi-down"]')?.textContent==='VI↓1,110,000'&&document.querySelector('[data-info="vi-up"]')?.textContent==='VI↑1,358,000'`,
        ),
      'seven-digit VI prices',
    )
    assert.deepEqual(await js(overflowing), [])
    todayOverride = sixDigits
    await until(
      () => js(`document.querySelector('[data-info="open"]')?.textContent==='시100,500'`),
      'six-digit info restored',
    )
    await until(
      () =>
        js(
          `(()=>{const t=document.querySelector('section[aria-label="보유종목"]')?.textContent??'';return t.includes('삼성전자')&&t.includes('+0.36%')&&t.includes('-4.76%')})()`,
        ),
      'holdings under the order book',
    )
    await shot('sidebar')
    // Switching stocks keeps every block in place while the new data loads. Layout is read
    // synchronously (forced layout), so throttled timers in a background window cannot hide it.
    const layoutNow = () =>
      js(
        `(()=>{const q=(s)=>document.querySelector(s);const r=(s)=>q(s).getBoundingClientRect();return {top:Math.round(r('[aria-label="관심종목 요약"]').top),left:Math.round(r('[aria-label="관심종목 요약"]').left),chart:Math.round(r('section[aria-label="차트"]').height),book:Math.round(r('[aria-label="10단 호가"]').height),width:q('[aria-label="시장 위젯 사이드바"] > .grid').clientWidth,loading:document.querySelectorAll('section[aria-label="차트"] [data-candle]').length<5}})()`,
      )
    const before = await layoutNow()
    loadDelay = 2500
    for (const name of ['SK하이닉스', '삼성전자']) {
      await js(
        `[...document.querySelectorAll('[aria-label="관심종목 요약"] tbody tr')].find(e=>e.textContent.includes('${name}')).click()`,
      )
      await sleep(300)
      const loading = await layoutNow()
      assert.equal(loading.loading, true, 'chart history is still loading during the measurement')
      await until(
        () => js(`document.querySelectorAll('section[aria-label="차트"] [data-candle]').length>20`),
        `${name} chart`,
      )
      const loaded = await layoutNow()
      for (const key of ['top', 'left', 'chart', 'book', 'width'])
        for (const [phase, value] of [
          ['loading', loading],
          ['loaded', loaded],
        ])
          assert.equal(value[key], before[key], `${key} moved while ${phase} ${name}`)
    }
    loadDelay = 0
    assert.ok(
      await js(
        `(()=>{const c=document.querySelector('section[aria-label="차트"]');return c.scrollHeight<=c.clientHeight+1})()`,
      ),
      'chart fits its fixed block',
    )
    await until(
      () =>
        js(
          `document.querySelectorAll('[aria-label="10단 호가"] button[aria-label="100,900원 매수 (더블클릭)"]').length === 1`,
        ),
      'order book back after switching',
    )
    // Minute candles for watchlist stocks: 2 days x 180 minutes / 5 = 72 five-minute bars.
    await js(
      `(()=>{const s=document.querySelector('[aria-label="분봉 주기"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'m5');s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    await until(
      () =>
        js(`document.querySelectorAll('section[aria-label="차트"] [data-candle]').length === 72`),
      'five-minute candles',
    )
    // Thin moving averages on the minute chart: 72 bars fill the 5/20/60 windows, not 120.
    assert.deepEqual(
      await js(
        `[...document.querySelectorAll('section[aria-label="차트"] path[data-ma]')].filter(e=>e.getAttribute('d').length>10).map(e=>e.dataset.ma)`,
      ),
      ['5', '20', '60'],
    )
    assert.equal(
      await js(`document.querySelectorAll('section[aria-label="차트"] [data-ma-legend]').length`),
      3,
    )
    assert.ok(
      await js(
        `getComputedStyle(document.querySelector('section[aria-label="차트"] path[data-ma="5"]')).strokeWidth==='1px'`,
      ),
      'moving averages are thin',
    )
    assert.ok(
      await js(
        `document.querySelector('section[aria-label="차트"]').textContent.includes('11.11 11:55')`,
      ),
    )
    // Live minutes from the 1-second price: snapshots after the last stored minute (11:59)
    // form a 12:00 candle whose volume is the growth of the cumulative volume.
    const ohlc = { ...todayOverride }
    todayOverride = { ...ohlc, quoteAt: '2026-11-11T12:00:30+09:00', close: 101300, volume: 543210 }
    await until(
      () =>
        js(
          `document.querySelector('section[aria-label="차트"]').querySelectorAll('[data-candle]').length===73`,
        ),
      'live minute appears',
    )
    todayOverride = { ...ohlc, quoteAt: '2026-11-11T12:00:45+09:00', close: 101400, volume: 543710 }
    await until(
      () =>
        js(
          `(()=>{const c=document.querySelector('section[aria-label="차트"]');return c.querySelectorAll('[data-candle]').length===73&&c.textContent.includes('101,400')&&c.textContent.includes('거래량500주')})()`,
        ),
      'live minute candle from 1-second prices',
    )
    await shot('sidebar-minutes')
    todayOverride = ohlc
    await js(
      `[...document.querySelectorAll('[aria-label="관심종목 요약"] tbody tr')].find(e=>e.textContent.includes('SK하이닉스')).click()`,
    )
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="분봉 주기"]').value==='m5' && document.querySelectorAll('section[aria-label="차트"] [data-candle]').length === 72`,
        ),
      'minute interval kept across stocks',
    )
    // The zoom is kept too: 72 → 58 candles here, and the next stock opens at 58.
    await click('section[aria-label="차트"] [aria-label="차트 확대"]')
    await until(
      () =>
        js(`document.querySelectorAll('section[aria-label="차트"] [data-candle]').length === 58`),
      'minute chart zoomed in',
    )
    await js(
      `[...document.querySelectorAll('[aria-label="관심종목 요약"] tbody tr')].find(e=>e.textContent.includes('삼성전자')).click()`,
    )
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="분봉 주기"]').value==='m5' && document.querySelectorAll('section[aria-label="차트"] [data-candle]').length === 58`,
        ),
      'minute zoom kept across stocks',
    )
    assert.deepEqual(
      await js(
        `(({interval,zooms})=>({interval,m5:zooms.m5}))(JSON.parse(localStorage.getItem('ats:chart-view:sidebar')))`,
      ),
      { interval: 'm5', m5: { count: 58 } },
      'interval and zoom saved for the next launch',
    )
    await js(
      `[...document.querySelectorAll('[aria-label="봉 주기"] button')].find(e=>e.textContent==='일').click()`,
    )
    await until(
      () => js(`document.querySelectorAll('section[aria-label="차트"] [data-candle]').length > 20`),
      'back to daily candles',
    )
    await until(
      () =>
        js(
          `document.querySelector('section[aria-label="차트"] path[data-ma="20"]')?.getAttribute('d').length>10`,
        ),
      'daily moving averages',
    )
    const dbl = (label) =>
      js(
        `document.querySelector('[aria-label="${label}"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
      )
    await dbl('100,900원 매수 (더블클릭)')
    await until(
      () => js(`!!document.querySelector('[aria-label="주문 확인창 닫기"]')`),
      'order confirm',
    )
    await shot('order-confirm')
    await js(
      `[...document.querySelectorAll('button')].find(e=>e.textContent==='매수 주문' && !e.disabled).click()`,
    )
    await until(() => Promise.resolve(brokerOrders.length === 1), 'confirmed buy order')
    assert.deepEqual(
      (({ symbol, side, venue, price, quantity }) => ({ symbol, side, venue, price, quantity }))(
        brokerOrders[0],
      ),
      { symbol: '005930', side: 'buy', venue: 'SOR', price: '100900', quantity: '1' },
    )
    await js(`document.querySelector('[aria-label="주문 확인창 닫기"]')?.click()`)
    await sleep(200)
    // 30 x 100,900 = 3,027,000 exceeds the 2,500,000 pyramiding cap: blocked before sending.
    await js(
      `(()=>{const el=document.querySelector('[id^="click-quantity-"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'30');el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await dbl('100,900원 매수 (더블클릭)')
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="클릭 호가 주문"]').textContent.includes('피라미딩 한도 초과')`,
        ),
      'pyramiding limit',
    )
    assert.equal(brokerOrders.length, 1)
    // With confirmation off, a double-click sends immediately; sells are not capped.
    await js(
      `window.desktop.setTradingSettings({pyramiding:{enabled:true,maxBuyPercent:25},confirmOrders:false})`,
    )
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="클릭 호가 주문"]').textContent.includes('확인창 끔')`,
        ),
      'confirmation off',
    )
    await dbl('101,000원 매도 (더블클릭)')
    await until(() => Promise.resolve(brokerOrders.length === 2), 'immediate sell')
    assert.equal(brokerOrders[1].side, 'sell')
    assert.equal(await js(`!!document.querySelector('[aria-label="주문 확인창 닫기"]')`), false)
    // The stock name opens the stock information card on hover or keyboard focus.
    await focusWindow()
    await js(
      `document.querySelector('[aria-label="시장 위젯 사이드바"] header [aria-label="종목 선택"]').focus()`,
    )
    await until(() => js(`!!document.querySelector('[aria-label="종목정보"]')`), 'stock info card')
    await shot('sidebar-stock-info')
    await js(`document.activeElement?.blur()`)
    if (!chartOnly) await readyAndAlerts()

    assert.deepEqual(
      errors.filter(
        (error) =>
          !error.includes('Content Security Policy') && !error.includes('Refused to connect'),
      ),
      [],
    )
    writeFileSync(
      join(directory, 'results.json'),
      JSON.stringify(
        {
          mode: chartOnly ? 'chart-only' : 'full',
          chartFamilies: chartOnly ? undefined : types,
          htmlInteraction: !chartOnly,
          structuredComponents: !chartOnly,
          reactControlsAndTheme: !chartOnly,
          sharedFont: !chartOnly,
          isolatedHTML: !chartOnly,
          nativeNavigation: !chartOnly,
          modalLayering: !chartOnly,
          partialBlocks: !chartOnly,
          backgroundChatNavigation: !chartOnly,
          unsentDraftDiscarded: !chartOnly,
          secondIntervalSettings: !chartOnly,
          stableHoverUpdates: hoverStats,
          externalOpens,
          errors,
        },
        null,
        2,
      ),
    )
    console.log(
      chartOnly
        ? 'PASS: chart intervals, wheel zoom, drag pan, compact detached layout, symbol search and docking.'
        : 'PASS: charts, structured UI, React controls/theme/font, isolated HTML, native links, background chats and streaming.',
    )
    browser.close()
    win.destroy()
    server.close()
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    server.close()
    app.exit(1)
  })
setTimeout(() => app.exit(2), 150000).unref()
