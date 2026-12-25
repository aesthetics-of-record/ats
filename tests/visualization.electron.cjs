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
    const limitsOnly = process.env.ATS_LIMITS_ONLY === '1'
    const backgroundReady =
      process.env.ATS_READY_ONLY === '1' && process.env.ATS_EMULATE_FOCUS === '1'
    const win = new BrowserWindow({
      width: 1440,
      height: 960,
      show: !limitsOnly && !backgroundReady,
      webPreferences: {
        // Other windows can cover this fixture during the alert tests. Keep CSS transitions
        // and frame callbacks running so a captured page matches the just-updated DOM.
        backgroundThrottling: false,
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
      if (emulatedFocus) return
      // Keep the fixture focused for the whole run when a foreground app can take focus back.
      if (process.env.ATS_EMULATE_FOCUS !== '1') {
        win.focus()
        if (win.isFocused()) return
      }
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
        enabled: true,
      })
      emulatedFocus = true
      console.log('Emulating page focus for the visualization fixture.')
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
    let extraHoldings = []
    const limitAssets = 9_200_000
    let orderAssets = limitAssets
    let orderDeposit = 7_190_000
    let holdingsAge = 0
    ipcMain.handle('account:snapshot', () => ({
      day: '20261111',
      summary: {
        assets: orderAssets,
        deposit: orderDeposit,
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
        ...extraHoldings,
      ],
      updated: { holdings: new Date(Date.now() - holdingsAge).toISOString() },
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
      buyLimit: {
        enabled: tradingSettings.pyramiding.enabled,
        percent: tradingSettings.pyramiding.maxBuyPercent,
        // The order cap and holdings refresh independently.
        assets: String(limitAssets),
        maxAmount: String(
          Math.floor((tradingSettings.pyramiding.maxBuyPercent * limitAssets) / 100),
        ),
      },
    }))
    let tradingSettings = {
      revision: 1,
      pyramiding: { enabled: true, maxBuyPercent: 12 },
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
    const rationaleLog = []
    ipcMain.handle('watch:rationale-history', (_event, symbol) =>
      rationaleLog.filter((row) => row.symbol === symbol),
    )
    ipcMain.handle('watch:state', () => watchState)
    ipcMain.handle('watch:command', (event, command) => {
      if (command.type === 'reorder')
        modules.reorderWatchStocks(watchState.stocks, modules.parseWatchCommand(command))
      if (command.type === 'buy-limits' || command.tier === 'ready')
        modules.parseWatchCommand(command)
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
            ...(tier === 'ready'
              ? {
                  readyAt: stamp,
                  buyLimits: command.buyLimits,
                  signalConditions: command.signalConditions,
                }
              : {}),
          },
        ]
      if (command.type === 'move')
        watchState.stocks = watchState.stocks.map((item) =>
          item.symbol === command.symbol
            ? {
                ...item,
                tier,
                listPosition: undefined,
                readyAt: tier === 'ready' ? stamp : undefined,
                buyLimits: command.buyLimits,
                signalConditions: command.signalConditions,
              }
            : item,
        )
      if (command.type === 'rationale') {
        const rationale = {
          ...modules.parseWatchCommand(command),
          id: rationaleLog.length + 1,
          savedAt: new Date().toISOString(),
        }
        rationaleLog.unshift(rationale)
        watchState.stocks = watchState.stocks.map((item) =>
          item.symbol === command.symbol ? { ...item, rationale } : item,
        )
      }
      if (command.type === 'signal-conditions')
        watchState.stocks = watchState.stocks.map((item) =>
          item.symbol === command.symbol ? { ...item, signalConditions: command.conditions } : item,
        )
      if (command.type === 'buy-limits')
        watchState.stocks = watchState.stocks.map((item) =>
          command.limits[item.symbol] ? { ...item, buyLimits: command.limits[item.symbol] } : item,
        )
      if (command.type === 'reset-ready') {
        watchState.stocks = watchState.stocks.map((item) => ({
          ...item,
          tier: 'watch',
          readyAt: undefined,
          buyLimits: undefined,
          signalConditions: undefined,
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
        '086520': {
          value: 7_800_000_000,
          time: readyDay + samplePeakTime,
          size: 3,
          checkedAt: now,
        },
        196170: { value: 2_500_000_000, time: readyDay + samplePeakTime, size: 3, checkedAt: now },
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
        ...Object.fromEntries(
          ['086520', '196170', '000660'].map((code) => [
            code,
            {
              code,
              computedAt: new Date().toISOString(),
              state: 'ready',
              includesToday: true,
              maxVolume3y: { volume: 1_000_000, date: kstDay(Date.now() - 760 * 86400_000) },
              allTimeHigh: { price: 200000, date: '20210111' },
            },
          ]),
        ),
        '005930': {
          code: '005930',
          computedAt: new Date().toISOString(),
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
        price: code === '005930' ? 101000 : 100000 + index * 1000,
        change: code === '005930' ? 2000 : 1000,
        ratio: code === '005930' ? 2.02 : index % 2 ? -1.25 : 2.5,
        marketCap: code === '005930' ? 351_230_000_000_000 : undefined,
        fundamentals: code === '005930' ? { per: 12.34, pbr: 1.2 } : undefined,
        quoteAt: new Date().toISOString(),
        collectedAt: new Date().toISOString(),
        volume:
          code === '086520'
            ? 520_000
            : code === '196170'
              ? 260_000
              : code === '005930'
                ? 20357055
                : 12000,
        volumeBasis: 'KRX_NXT',
        tradeValue:
          code === '086520'
            ? 130_000_000_000
            : code === '196170'
              ? 65_000_000_000
              : code === '005930'
                ? 9_000_000_000
                : 1_200_000_000,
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
    const samplePeakTime = new Date(Date.now() + 9 * 3600_000).getUTCHours() >= 10 ? '0915' : '0000'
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
    // Slack Web API calls of the chart bot (auth, upload tickets, uploads, shares).
    const slackApi = []
    // The real chart pipeline: fixture daily and minute bars, drawn by the offscreen renderer.
    const chartRenderer = new modules.ChartRenderer()
    const fixtureDays = (() => {
      const bars = []
      let close = 80_000
      for (let index = 0; index < 900; index++) {
        const date = new Date(Date.UTC(2023, 0, 2) + index * 86_400_000 * 1.4)
        const next = Math.max(20_000, Math.round(close * (1 + Math.sin(index / 9) * 0.02 + 0.002)))
        bars.push({
          code: '086520',
          date: date.toISOString().slice(0, 10).replaceAll('-', ''),
          open: close,
          high: Math.max(close, next) + 500,
          low: Math.min(close, next) - 500,
          close: next,
          volume: 200_000 + ((index * 7919) % 900_000),
          tradeValue: null,
          series: 'KRX_NXT',
        })
        close = next
      }
      return bars
    })()
    const snapshots = new modules.StockSnapshots({
      daily: {
        query: async (query) => ({ data: query.kind === 'history' ? fixtureDays : [] }),
      },
      quote: () => undefined,
      minutes: (_code, day) =>
        Array.from({ length: 120 }, (_, index) => {
          const minutes = 9 * 60 + index
          const price = 100_000 + Math.round(Math.sin(index / 7) * 1500)
          return {
            time: `${day}${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}00`,
            open: price - 100,
            high: price + 200,
            low: price - 200,
            close: price,
            volume: 1000 + ((index * 389) % 9000),
            complete: true,
          }
        }),
      render: (svg) => chartRenderer.render(svg),
    })
    const slackAnswer = (url) => {
      if (url.endsWith('/auth.test'))
        return Response.json(
          { ok: true, user: 'ats', team: '내 워크스페이스' },
          { headers: { 'x-oauth-scopes': 'files:write' } },
        )
      if (url.endsWith('/files.getUploadURLExternal'))
        return Response.json({
          ok: true,
          upload_url: `https://files.slack.com/upload/v1/ticket${slackApi.length}`,
          file_id: `F${slackApi.length}`,
        })
      if (url.endsWith('/files.completeUploadExternal')) return Response.json({ ok: true })
      return new Response('OK')
    }
    const alertWindow = new modules.AlertWindow({
      preload: join(root, 'out/preload/index.cjs'),
      load: (window) => {
        // Isolate fixture acknowledgements from real clicks while running behind the user's app.
        if (backgroundReady) window.setIgnoreMouseEvents(true)
        void window.loadFile(join(root, 'out/renderer/index.html'), { hash: 'alerts' })
      },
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
        const address = String(url)
        if (
          address.startsWith('https://slack.com/api/') ||
          address.startsWith('https://files.slack.com/')
        ) {
          slackApi.push({
            url: address,
            params: init?.body instanceof URLSearchParams ? init.body : undefined,
            file: init?.body instanceof FormData ? init.body.get('file') : undefined,
          })
          return slackAnswer(address)
        }
        alertRequests.push({
          url: address,
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        })
        return new Response('ok')
      },
      snapshot: (symbol, name) => snapshots.take(symbol, name),
      sample: () => ({ symbol: '086520', name: '에코프로' }),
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
          await js(
            'new Promise(resolve => {requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));setTimeout(() => resolve(false), 500)})',
          )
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
        forceSell: { enabled: true },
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
      const limits = { yearPercent: 50, peakEok: 30 }
      const fillLimits = async (name) => {
        const submit = '[role="dialog"] button[type="submit"]'
        await until(() => has(submit), 'daily buy thresholds dialog')
        assert.equal(await js(`document.querySelector('${submit}').disabled`), true)
        if (name === '알테오젠') {
          const toggle = '[role="switch"][aria-label="알테오젠 당일 매수 조건 사용"]'
          await click(toggle)
          await until(
            () => js(`!document.querySelector('${submit}').disabled`),
            'registration can explicitly opt out without thresholds',
          )
          await click(submit)
          await until(() => has('.signal-editor'), 'opt-out still requires signal settings')
          assert.ok((await text('[role="dialog"]')).includes('당일 매수 조건이 꺼져'))
          await clickText('[role="dialog"] button', '이전')
          await until(() => has(toggle), 'back to opt-out')
          await click(toggle)
          await until(
            () => js(`document.querySelector('${submit}').disabled`),
            'enabling again requires both fields',
          )
        }
        await fill(`input[aria-label="${name} 3년 최고 거래량 대비 최소값(%)"]`, '50')
        assert.equal(await js(`document.querySelector('${submit}').disabled`), true)
        await fill(`input[aria-label="${name} 3분봉 최고 최소값(억 원)"]`, '30')
        await until(() => js(`!document.querySelector('${submit}').disabled`), 'both limits set')
        if (name === '알테오젠') await shot('ready-register')
        const before = watchCommands.length
        await click(submit)
        const multiple = 'input[aria-label="거래량 배수"]'
        await until(() => has(multiple), 'confirmation of per-stock signal conditions')
        assert.equal(watchCommands.length, before)
        if (name === '알테오젠') {
          assert.deepEqual(
            await js(
              `[...document.querySelectorAll('.signal-editor input[type=number]')].map(e=>e.valueAsNumber)`,
            ),
            [20, 4, 20, 3, 50, 1, 4, 10, 12],
          )
          assert.equal(
            await js(
              `document.querySelectorAll('.signal-editor [role="switch"][aria-checked="true"]').length`,
            ),
            4,
          )
          await shot('ready-register-signals')
          await js(`document.documentElement.classList.add('dark')`)
          await shot('ready-register-signals-dark')
          await js(`document.documentElement.classList.remove('dark')`)
          await fill(multiple, '')
          await until(
            () => has('[role="dialog"] footer [role="alert"]'),
            'missing signal threshold',
          )
          assert.equal(
            await js(
              `[...document.querySelectorAll('[role="dialog"] button')].find(e=>e.textContent.includes('확인 후 등록')).disabled`,
            ),
            true,
          )
          await fill(multiple, '6')
          await clickText('[role="dialog"] button', '이전')
          await until(() => has(submit), 'back to the daily thresholds')
          assert.equal(await js(`document.querySelector('${submit}').disabled`), false)
          await click(submit)
          await until(() => has(multiple), 'return to signal conditions')
          assert.equal(await js(`document.querySelector('${multiple}').value`), '6')
          await clickText('[role="dialog"] button', '기본값')
          assert.equal(watchCommands.length, before)
        }
        await clickText('[role="dialog"] button', '확인 후 등록')
        await until(async () => !(await has(multiple)), 'registration done')
      }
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

      if (backgroundReady) await focusWindow()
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
      for (const part of ['설정 필요', '매수 충족', '모든 종목'])
        assert.ok(status.includes(part), status)
      const panel = await text('main[aria-label="관심종목"]')
      assert.ok(!panel.includes('최근 1년 상한가 1회 이상'))
      assert.ok(panel.includes('오늘의 특이점'))
      assert.ok(panel.includes('3분 동안 +3.40% 급등'))
      assert.equal(
        await js(`document.querySelector('details[aria-label="오늘의 특이점"]').open`),
        false,
      )
      await until(
        async () => (await text(readyTable)).includes('(52%)'),
        'ready daily volume ratio',
      )
      assert.ok(!(await text(readyTable)).includes('AI 판단'))
      const readyRow = await text(`${readyTable} tbody tr`)
      assert.ok(!readyRow.includes('매수 관심'))
      for (const part of ['에코프로', '1,300억', '(52%)', '거래량 급증', '10:20'])
        assert.ok(readyRow.includes(part), `ready row: ${part} / ${readyRow}`)
      const rule =
        '명분이 없는 종목은, 연속적인 파동이 나오지 않는다.\n그것은 매매할 대상이 아니다.'
      const ruleNote = '[role="note"][aria-label="꼭 지켜야 할 매매 원칙"]'
      const ruleText = (scope) => js(`document.querySelector('${scope} ${ruleNote}')?.innerText`)
      assert.equal(await ruleText('main[aria-label="관심종목"]'), rule)
      // Outside the scrolling panel, so a long list never hides it.
      assert.equal(await has(`[role="tabpanel"] ${ruleNote}`), false)
      await shot('ready-tab')
      async function selectByCell(table, symbol, column) {
        const before = widgetCommands.length
        await js(
          `document.querySelector('${table} tbody tr[data-symbol="${symbol}"]').cells[${column}].click()`,
        )
        await until(() => has('[aria-label="시장 위젯 닫기"]'), 'row opens sidebar')
        assert.equal(widgetCommands.length, before + 1)
        assert.equal(widgetCommands.at(-1).symbol, symbol)
        assert.equal(widgetCommands.at(-1).type, 'select')
        await until(
          () =>
            has(`[aria-label="관심종목 요약"] tr[data-symbol="${symbol}"][aria-selected="true"]`),
          'sidebar selects the clicked symbol',
        )
        await shot(`selected-by-cell-${symbol}`)
        await click('[aria-label="시장 위젯 닫기"]')
        await until(async () => !(await has('[aria-label="시장 위젯 닫기"]')), 'sidebar closed')
      }
      await selectByCell(readyTable, '086520', 3)
      const rationaleButton = '[aria-label="에코프로 오늘의 명분"]'
      const note = '오늘 신규 공급계약 공시로 추가 매출이 발생할 수 있음'
      const writeRationale = (value) =>
        js(
          `(()=>{const e=document.querySelector('#ready-rationale');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
        )
      const cannotSave = () =>
        js(
          `[...document.querySelectorAll('[role=dialog] button')].find(e=>e.textContent==='명분 저장').disabled`,
        )
      const beforeRationale = widgetCommands.length
      await click(rationaleButton)
      await until(() => has('#ready-rationale'), 'rationale opens')
      await writeRationale(note)
      assert.ok(await cannotSave())
      await clickText('[role=dialog] button', 'O · 명분 있음')
      await writeRationale(`${'가'.repeat(14)}   `)
      assert.ok(await cannotSave())
      await writeRationale(note)
      assert.ok(!(await cannotSave()))
      assert.equal(await ruleText('[role="dialog"]'), rule)
      await shot('rationale-entry')
      await clickText('[role=dialog] button', '명분 저장')
      await until(async () => (await text(rationaleButton)) === 'O', 'approved rationale')
      await click(rationaleButton)
      await clickText('[role=dialog] button', 'X · 명분 없음')
      await writeRationale('공시를 다시 보니 지난 계약의 금액 정정으로 확인')
      await clickText('[role=dialog] button', '명분 저장')
      await until(async () => (await text(rationaleButton)) === 'X', 'declined rationale')
      await click(rationaleButton)
      await click('[role=dialog] details summary')
      await until(
        async () => (await text('[role=dialog] details')).includes(note),
        'previous rationale retained',
      )
      await shot('rationale-history')
      await click('[role=dialog] button[aria-label="닫기"]')
      assert.equal(widgetCommands.length, beforeRationale)
      assert.equal(rationaleLog.length, 2)
      const beforeSignalButton = widgetCommands.length

      // Merely inspecting the presets, including from a stock detail, never activates them.
      const commandsBeforeView = watchCommands.length
      await js(
        `[...document.querySelectorAll('[aria-label="에코프로 특이점 감지 설정"]')].find(b=>b.getClientRects().length).click()`,
      )
      await until(() => has('.signal-editor'), 'quick signal setup')
      assert.equal(widgetCommands.length, beforeSignalButton)
      await fill('input[aria-label="거래량 배수"]', '11')
      await click('[aria-label="특이점 감지 닫기"]')
      await until(async () => !(await has('.signal-editor')), 'dismiss unsaved profile')
      assert.equal(watchCommands.length, commandsBeforeView)

      // One click makes the ready list the only thing that can be bought, after a confirmation.
      await click('[aria-label="준비된 종목만 매수하도록 변경"]')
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
        async () => !(await has('[aria-label="준비된 종목만 매수하도록 변경"]')),
        'scope shortcut hidden after switch',
      )
      assert.equal(
        (await text('[aria-label="준비된 종목 상태"]')).includes('준비된 종목만 매수하도록 변경'),
        false,
      )

      // Analysing all ready stocks now.
      await clickText('[aria-label="준비된 종목 상태"] button', '전체 분석')
      await until(() => has('[aria-label="분석 취소"]'), 'analysis running')
      assert.ok((await text('[aria-label="준비된 종목 상태"]')).includes('분석 취소'))
      await until(async () => !(await has('[aria-label="분석 취소"]')), 'analysis done')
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
      const beforeDetailsEdit = watchCommands.length
      await js(
        `[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent.includes('특이점 감지')).click()`,
      )
      await until(() => has('.signal-editor'), 'open signals from stock details')
      assert.equal(await js(`document.querySelector('[aria-label="거래량 배수"]').value`), '4')
      assert.ok(
        await js(
          `(()=>{const button=document.querySelector('[aria-label="특이점 감지 닫기"]'); const rect=button.getBoundingClientRect(); return button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))})()`,
        ),
      )
      await click('[aria-label="특이점 감지 닫기"]')
      await until(
        () => has('[role="dialog"] section[aria-label="AI 분석"]'),
        'underlying detail remains open',
      )
      assert.equal(watchCommands.length, beforeDetailsEdit)
      await click('[role="dialog"] [aria-label="닫기"]')
      await until(async () => !(await has('[role="dialog"]')), 'ready details closed')

      // ---- 관찰종목: rules shown per stock; the gate blocks a stock that does not qualify ----
      await tab('관찰종목')
      const watchList = 'table[aria-label="관찰종목 목록"]'
      await until(async () => (await text(watchList)).includes('알테오젠'), 'watch tab')
      await until(async () => (await text(watchList)).includes('(26%)'), 'observed volume ratio')
      await selectByCell(watchList, '196170', 0)
      const beforeDrag = widgetCommands.length
      await dragRow(watchList, 0, 1)
      assert.equal(widgetCommands.length, beforeDrag)
      await until(
        () => js(`document.querySelector('${watchList} tbody tr').dataset.symbol==='196170'`),
        'watch drag',
      )
      await choose('관찰종목 정렬', 'name')
      await until(
        () => js(`!document.querySelector('${watchList} tbody tr').draggable`),
        'sorted rows cannot be moved',
      )
      await choose('관찰종목 정렬', 'default')
      await until(
        () =>
          js(
            `document.querySelector('${watchList} tbody tr').dataset.symbol==='196170' && document.querySelector('${watchList} tbody tr').draggable`,
          ),
        'manual order survives automatic sorting',
      )
      await shot('watch-tab-compact')
      const marks = await js(
        `Object.fromEntries([...document.querySelectorAll('${watchList} tbody tr')].map(r=>[r.querySelector('td button span').textContent,r.querySelector('[aria-label^="등록 조건"]')?.getAttribute('aria-label')]))`,
      )
      assert.deepEqual(marks, { 삼성전자: '등록 조건 미충족', 알테오젠: '등록 조건 충족' })
      assert.equal(await has('[aria-label="삼성전자 준비된 종목으로 올리기"]'), true)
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
      await fillLimits('알테오젠')
      await until(
        async () => (await tabCounts()).startsWith('준비된 종목 2|관찰종목 1'),
        'promoted',
      )
      assert.deepEqual(watchCommands.at(-1), {
        type: 'move',
        symbol: '196170',
        tier: 'ready',
        buyLimits: limits,
        signalConditions: modules.defaultSignalConditions(),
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
      await fillLimits('삼성전자')
      await until(async () => (await tabCounts()).startsWith('준비된 종목 3|관찰종목 0'), 'forced')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'move',
        symbol: '005930',
        tier: 'ready',
        buyLimits: limits,
        signalConditions: modules.defaultSignalConditions(),
        force: true,
      })
      assert.deepEqual(watchState.stocks.find((item) => item.symbol === '005930').buyLimits, limits)

      // ---- 후보군: straight to either list ----
      await tab('후보군')
      await until(() => has('[aria-label="SK하이닉스 관찰종목에 추가"]'), 'candidate tiers')
      assert.equal(
        await js(`document.querySelector('[aria-label="삼성전자 준비된 종목에 있음"]').disabled`),
        true,
      )
      assert.equal(await has('[aria-label="삼성전자 관찰종목으로 내리기"]'), true)
      await shot('candidates-tiers')
      const candidateTable = 'table[aria-label="후보군 목록"]'
      const beforeCandidateSelect = watchCommands.length
      const beforeWidgets = widgetCommands.length
      // A candidate need not be on the watchlist to open in the sidebar.
      for (const [symbol, cell] of [
        ['000660', 'td:nth-child(2)'],
        ['042700', 'td:nth-child(4) span span'],
        ['005930', 'td:first-child button span'],
      ]) {
        await click(`${candidateTable} tr[data-symbol="${symbol}"] ${cell}`)
        await until(
          async () =>
            (await text('[aria-label="시장 위젯 사이드바"] [aria-label="종목 선택"]')).includes(
              symbol,
            ),
          'candidate selects sidebar stock',
        )
        assert.equal(widgetCommands.at(-1).symbol, symbol)
      }
      assert.equal(widgetCommands.length, beforeWidgets + 3)
      assert.equal(watchCommands.length, beforeCandidateSelect)
      await click('[aria-label="시장 위젯 닫기"]')
      await click('[aria-label="한미반도체 관찰종목에 추가"]')
      await until(() => has('[aria-label="한미반도체 관찰종목에 있음"]'), 'candidate observed')
      await click('[aria-label="SK하이닉스 준비된 종목에 추가"]')
      await fillLimits('SK하이닉스')
      await until(() => has('[aria-label="SK하이닉스 준비된 종목에 있음"]'), 'candidate made ready')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'add',
        symbol: '000660',
        name: 'SK하이닉스',
        tier: 'ready',
        buyLimits: limits,
        signalConditions: modules.defaultSignalConditions(),
        force: false,
      })
      assert.equal(
        widgetCommands.length,
        beforeWidgets + 3,
        'changing candidate tiers leaves the chart alone',
      )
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

      await click('[aria-label="준비된 종목 설정 항목"] [title="설정이 필요한 종목 1개"]')
      const limitsPanel = 'section[aria-label="종목별 당일 매수 조건"]'
      await until(async () => (await text(limitsPanel)).includes('현재 52%'), 'daily ratio shown')
      assert.ok((await text(limitsPanel)).includes('해당 체결분을 자동 매도'))
      await shot('ready-settings-buy')
      const inputSearch = 'input[aria-label="당일 매수 조건 종목 검색"]'
      await fill(inputSearch, '086520')
      await until(async () => !(await text(limitsPanel)).includes('삼성전자'), 'search by symbol')
      assert.ok((await text(limitsPanel)).includes('에코프로'))
      await fill(inputSearch, '')
      await fill('input[aria-label="에코프로 3년 최고 거래량 대비 최소값(%)"]', '50')
      await until(() => has('.settings-savebar button:disabled'), 'incomplete pair disables save')
      await fill('input[aria-label="에코프로 3분봉 최고 최소값(억 원)"]', '30')
      await fill('input[aria-label="알테오젠 3분봉 최고 최소값(억 원)"]', '25.5')
      await shot('ready-settings-buy-draft')
      await clickText('.settings-savebar button', '조건 저장')
      await until(async () => !(await has('.settings-savebar')), 'buy limits saved')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'buy-limits',
        limits: { '086520': limits, 196170: { ...limits, peakEok: 25.5 } },
      })
      const switchBuy = '[role="switch"][aria-label="알테오젠 당일 매수 조건 사용"]'
      await click(switchBuy)
      await until(
        () => has('input[aria-label="알테오젠 3분봉 최고 최소값(억 원)"]:disabled'),
        'disable only one row',
      )
      assert.ok(
        !(await has('input[aria-label="에코프로 3년 최고 거래량 대비 최소값(%)"]:disabled')),
      )
      await clickText('.settings-savebar button', '조건 저장')
      await until(async () => !(await has('.settings-savebar')), 'opt out saved')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'buy-limits',
        limits: { 196170: { enabled: false, yearPercent: 50, peakEok: 25.5 } },
      })
      await shot('ready-buy-toggle')
      await click(switchBuy)
      await clickText('.settings-savebar button', '조건 저장')
      await until(async () => !(await has('.settings-savebar')), 'opt in saved')
      assert.deepEqual(watchCommands.at(-1), {
        type: 'buy-limits',
        limits: { 196170: { yearPercent: 50, peakEok: 25.5 } },
      })
      await shot('ready-settings-buy-saved')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('ready-settings-buy-dark')
      await js(`document.documentElement.classList.remove('dark')`)
      await js(
        `document.querySelector('section[aria-label="종목별 당일 매수 조건"] button[aria-pressed]:last-child').click()`,
      )
      await until(
        async () => !(await text(limitsPanel)).includes('알테오젠'),
        'only eligible stocks',
      )
      assert.ok((await text(limitsPanel)).includes('에코프로'))
      async function checkQuickLimits() {
        await js(
          `[...document.querySelectorAll('button[aria-label="에코프로 당일 매수 조건 설정"]')].find(e=>e.offsetWidth>0).click()`,
        )
        const editYear = 'input[aria-label="에코프로 3년 최고 거래량 대비 최소값(%)"]'
        await until(
          () => js(`document.activeElement?.matches('${editYear}')`),
          'initial focus on the first threshold',
        )
        assert.equal(await js(`document.querySelector('${editYear}').value`), '50')
        const toggleBuy =
          '[role="dialog"]:has([aria-label="당일 매수 조건 닫기"]) [role="switch"][aria-label="에코프로 당일 매수 조건 사용"]'
        await click(toggleBuy)
        await until(() => has(`${editYear}:disabled`), 'quick disable')
        await shot('ready-quick-off')
        await click('[role=dialog] button[type=submit]')
        await until(async () => !(await has(editYear)), 'quick disable saved')
        assert.deepEqual(watchCommands.at(-1), {
          type: 'buy-limits',
          limits: { '086520': { ...limits, enabled: false } },
        })
        assert.ok((await text('[aria-label="준비된 종목 상태"]')).includes('조건 꺼짐 1'))
        await shot('ready-list-off')
        await click('[aria-label="에코프로 당일 매수 조건 설정"]')
        await until(() => has(toggleBuy), 'reopen off row')
        await click(toggleBuy)
        await until(() => has(`${editYear}:enabled`), 're-enable stored pair')
        assert.equal(await js(`document.querySelector('${editYear}').value`), '50')
        await fill(editYear, '0')
        assert.ok(await has('[role=dialog] button[type=submit]:disabled'))
        await fill(editYear, '52')
        await shot('ready-quick-edit')
        await click('[role=dialog] button[type=submit]')
        await until(
          async () => !(await has('[role=dialog] button[type=submit]')),
          'quick edit saved',
        )
        assert.deepEqual(watchCommands.at(-1), {
          type: 'buy-limits',
          limits: { '086520': { ...limits, yearPercent: 52 } },
        })
      }
      if (limitsOnly) {
        await click('[aria-label="설정 닫기"]')
        await until(
          async () => (await has(readyTable)) && !(await has(limitsPanel)),
          'return to ready table',
        )
        await focusWindow()
        await checkQuickLimits()
        alertWindow.dispose()
        chartRenderer.dispose()
        console.log(
          'PASS: registration, per-stock opt-out, saved settings, re-enabling and quick editing.',
        )
        return
      }
      // Existing ready stocks never inherit an active global template.
      await click('[aria-label="준비된 종목 설정 항목"] [title="감지 설정이 필요한 종목 1개"]')
      await until(() => has('#ready-signals-enabled'), 'signal settings')
      const signals = await text('.settings-content')
      for (const part of [
        '거래량 급증',
        '거래대금 집중',
        '급등락',
        '당일 고가 돌파',
        '감지 설정 필요',
        '공통 설정',
      ])
        assert.ok(signals.includes(part), `signal settings: ${part}`)
      await shot('ready-settings-signals')
      const signalList = 'section[aria-label="종목별 특이점 감지 조건"]'
      const openStock = async (name) => {
        await click(`[aria-label="${name} 특이점 감지 조건 편집"]`)
        await until(() => has('input[aria-label="거래량 배수"]'), 'stock signal editor')
      }
      await js(`document.querySelector('${signalList} button[aria-pressed]:last-child').click()`)
      await until(
        async () => !(await text(signalList)).includes('삼성전자'),
        'only unconfigured signals',
      )
      await openStock('에코프로')
      assert.ok(
        await js(
          `document.querySelector('.signal-editor').closest('[role="dialog"]').textContent.includes('3년 최고 거래량 대비 50% · 3분봉 최고 30억 원')`,
        ),
      )
      const candle = (name) => text(`[aria-label="${name} 봉 방향"] [aria-checked="true"]`)
      assert.equal(await candle('거래량 급증'), '양봉만')
      assert.equal(await candle('거래대금 집중'), '양봉만')
      assert.equal(await candle('당일 고가 돌파'), '모든 봉')
      assert.equal(await text('[aria-label="등락 방향"] [aria-checked="true"]'), '상승')
      await fill('input[aria-label="거래량 배수"]', '7')
      await clickText('[aria-label="거래대금 집중 봉 방향"] button', '모든 봉')
      await until(async () => (await candle('거래대금 집중')) === '모든 봉', 'any candle shown')
      assert.equal(await candle('거래량 급증'), '양봉만')
      await fill('input[aria-label="당일 고가 최소 등락률(%)"]', '8.5')
      await shot('ready-settings-signals-candle')
      await js(`document.documentElement.classList.add('dark')`)
      await shot('ready-settings-signals-dark')
      await js(`document.documentElement.classList.remove('dark')`)
      await clickText('[role="dialog"] button', '감지 조건 저장')
      await until(
        () => Promise.resolve(watchCommands.at(-1)?.type === 'signal-conditions'),
        'stock signal profile saved',
      )
      const savedSignals = watchCommands.at(-1)
      const expected = modules.defaultSignalConditions()
      expected.volumeSpike.multiple = 7
      expected.valueBurst.bullishOnly = false
      expected.dayHigh.minRatio = 8.5
      assert.deepEqual(savedSignals, {
        type: 'signal-conditions',
        symbol: '086520',
        conditions: expected,
      })
      assert.deepEqual(
        watchState.stocks.find((s) => s.symbol === '196170').signalConditions,
        modules.defaultSignalConditions(),
      )
      await until(
        async () => (await text(signalList)).includes('삼성전자'),
        'all stocks after final missing settings',
      )
      await shot('ready-settings-signals-saved')
      await openStock('에코프로')
      assert.equal(await js(`document.querySelector('[aria-label="거래량 배수"]').value`), '7')
      await click('[aria-label="특이점 감지 닫기"]')
      // Rehydrate two old entries to check the sequential setup flow.
      watchState = {
        ...watchState,
        revision: watchState.revision + 1,
        stocks: watchState.stocks.map((item) =>
          ['005930', '000660'].includes(item.symbol)
            ? { ...item, signalConditions: undefined }
            : item,
        ),
      }
      win.webContents.send('watch:changed', watchState)
      await until(() => has('[title="감지 설정이 필요한 종목 2개"]'), 'two unconfirmed stocks')
      await openStock('삼성전자')
      await fill('input[aria-label="거래대금 기준(억원)"]', '85')
      await click('[aria-label="거래량 급증 감지"]')
      await clickText('[role="dialog"] button', '저장 후 다음')
      const firstSaved = watchState.stocks.find((s) => s.symbol === '005930')
      assert.equal(firstSaved.signalConditions.valueBurst.amount, 85)
      assert.equal(firstSaved.signalConditions.volumeSpike.enabled, false)
      assert.equal(watchState.stocks.find((s) => s.symbol === '000660').signalConditions, undefined)
      await until(
        () =>
          js(
            `document.querySelector('.signal-editor')?.closest('[role="dialog"]')?.textContent.includes('SK하이닉스')`,
          ),
        'next missing stock opened',
      )
      assert.equal(
        await js(`document.querySelector('[aria-label="거래대금 기준(억원)"]').value`),
        '50',
      )
      assert.equal(
        await js(
          `document.querySelector('[aria-label="거래량 급증 감지"]').getAttribute('aria-checked')`,
        ),
        'true',
      )
      for (const kind of ['거래량 급증', '거래대금 집중', '급등락', '당일 고가 돌파'])
        await click(`[aria-label="${kind} 감지"]`)
      assert.ok((await text('[role="dialog"] footer')).includes('알림이 울리지 않습니다'))
      await clickText('[role="dialog"] button', '감지 조건 저장')
      assert.equal(
        Object.values(watchState.stocks.find((s) => s.symbol === '000660').signalConditions).some(
          (rule) => rule.enabled,
        ),
        false,
      )
      await fill('input[aria-label="특이점 감지 종목 검색"]', '005930')
      await until(
        async () => !(await text(signalList)).includes('에코프로'),
        'signal search by stock code',
      )
      assert.ok((await text(signalList)).includes('85억'))
      await fill('input[aria-label="특이점 감지 종목 검색"]', '')
      await click('#ready-signals-enabled')
      await until(
        () => Promise.resolve(readyCommands.at(-1)?.signals?.enabled === false),
        'global monitor paused',
      )
      assert.equal('volumeSpike' in readyCommands.at(-1).signals, false)
      await click('#ready-signals-enabled')
      await until(
        () => Promise.resolve(readyCommands.at(-1)?.signals?.enabled === true),
        'global monitor resumed',
      )
      assert.deepEqual(
        watchState.stocks.find((s) => s.symbol === '086520').signalConditions,
        expected,
      )
      await shot('ready-settings-signals-custom')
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
        assert.equal(
          alertCenter.snapshot().unacked,
          1,
          'test alert is pending until explicitly confirmed',
        )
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
      const slackInput = 'input[aria-label="Slack Webhook URL"]'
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

      // Charts go with stock alerts; a Slack webhook cannot carry them, so a bot uploads them.
      assert.equal(
        await js(
          `[...document.querySelectorAll('.settings-row')].find(e=>e.textContent.includes('종목 알림에 차트·거래대금 첨부')).querySelector('[role="switch"]').getAttribute('aria-checked')`,
        ),
        'true',
      )
      assert.ok(
        (await text('.settings-content')).includes(
          'Webhook은 이미지를 보낼 수 없어 봇 토큰을 연결하면 차트를 올립니다',
        ),
      )
      const typeInto = (selector, value) =>
        js(
          `(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
        )
      assert.equal(
        await js(`document.querySelector('[aria-label="Slack 봇 토큰"]').type`),
        'password',
      )
      await typeInto('[aria-label="Slack 봇 토큰"]', 'xoxb-fake-for-tests-only-SECRETbot')
      await typeInto('[aria-label="Slack 채널 ID"]', 'c0123456789')
      await js(`document.querySelector('[aria-label="Slack 채널 ID"]').form.requestSubmit()`)
      await until(
        async () => (await text('.settings-content')).includes('채널 C0123456789'),
        'slack bot connected',
      )
      // Connecting posted the sample stock's three charts, drawn for real.
      const uploads = slackApi.filter((call) => call.url.startsWith('https://files.slack.com/'))
      assert.equal(uploads.length, 3)
      for (const upload of uploads) {
        const bytes = Buffer.from(await upload.file.arrayBuffer())
        assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
        writeFileSync(join(directory, `chart-${upload.file.name}`), bytes)
      }
      assert.deepEqual(
        uploads.map((upload) => upload.file.name),
        ['086520-daily.png', '086520-monthly.png', '086520-3min.png'],
      )
      const shared = slackApi.find((call) => call.url.endsWith('/files.completeUploadExternal'))
      assert.equal(shared.params.get('channel_id'), 'C0123456789')
      assert.match(shared.params.get('initial_comment'), /차트 첨부가 연결되었습니다/)
      // The charts carry the sample stock's name, not just its code.
      const titles = JSON.parse(shared.params.get('files')).map((file) => file.title)
      assert.deepEqual(titles.slice(0, 2), ['에코프로 일봉 150개', '에코프로 월봉 42개'])
      assert.match(titles[2], /^에코프로 3분봉 \d\d\.\d\d \(40개\)$/)
      assert.ok((await text('.settings-content')).includes('@ats · 내 워크스페이스'))
      assert.equal((await text('.settings-content')).includes('SECRET'), false)
      assert.equal(JSON.stringify(alertCenter.snapshot()).includes('SECRET'), false)
      await js(
        `document.querySelector('[aria-label="Slack로 알림 보내기"]').scrollIntoView({block:'start'})`,
      )
      await shot('alert-settings-slack-bot')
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
      // The chat channel got each of them, with the text escaped: the stock alerts with their
      // charts through the bot, the forced sell (no stock chart) through the webhook.
      const shares = () =>
        slackApi.filter((call) => call.url.endsWith('/files.completeUploadExternal')).slice(1)
      await until(
        () => Promise.resolve(alertRequests.length === 1 && shares().length === 2),
        'alerts sent to slack',
      )
      assert.ok(alertRequests[0].body.text.startsWith('*강제 매도 · 한미반도체*'))
      const comments = shares().map((call) => call.params.get('initial_comment'))
      const signalComment = comments.find((comment) =>
        comment.startsWith('*에코프로 · 거래량 급증 · 급등락*'),
      )
      assert.ok(signalComment, 'signal shared with charts')
      assert.match(
        signalComment,
        /\n\n거래대금 .+ · 1년 최고 대비 .+%\n1년 최고 거래대금 .+\n3분봉 최고 거래대금 /,
      )
      assert.ok(comments.some((comment) => comment.startsWith('*알테오젠 · 매수 관심 91점*')))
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
      const rowSymbols = () =>
        js(`[...document.querySelectorAll('${readyTable} tbody tr')].map(row=>row.dataset.symbol)`)
      const startOrder = await rowSymbols()
      assert.equal(startOrder.length, 4)
      await dragRow(readyTable, 0, 1)
      await until(async () => (await rowSymbols())[0] === startOrder[1], 'ready drag')
      await until(
        async () =>
          (await js(
            `document.querySelector('[aria-label="관심종목 요약"] tbody tr').dataset.symbol`,
          )) === startOrder[1],
        'sidebar reflects ready order',
      )
      await dragRow(readyTable, 1, 0)
      await until(async () => (await rowSymbols())[0] === startOrder[0], 'restore ready order')
      assert.deepEqual(await rowSymbols(), startOrder)
      const moveWithKeyboard = (symbol, key) =>
        js(
          `document.querySelector('${readyTable} tr[data-symbol="${symbol}"] button').dispatchEvent(new KeyboardEvent('keydown',{altKey:true,bubbles:true,key:'${key}'}))`,
        )
      await moveWithKeyboard(startOrder[0], 'ArrowDown')
      await until(async () => (await rowSymbols())[0] === startOrder[1], 'keyboard down')
      await moveWithKeyboard(startOrder[0], 'ArrowUp')
      await until(async () => (await rowSymbols())[0] === startOrder[0], 'keyboard up')
      await choose('준비된 종목 정렬', 'tradeValue')
      await until(
        () => js(`!document.querySelector('${readyTable} tbody tr').draggable`),
        'disable drag on trade value sort',
      )
      await choose('준비된 종목 정렬', 'default')
      await until(
        async () => (await rowSymbols()).join() === startOrder.join(),
        'ready custom order restored',
      )
      for (const width of [960, 1150, 1280]) {
        win.setSize(width, 900)
        await sleep(200)
        await shot(width === 1280 ? 'ready-tab-narrow' : `ready-tab-${width}`)
        assert.ok(
          await js(
            `(()=>{const t=document.querySelector('${readyTable}');return t.offsetWidth<=t.parentElement.clientWidth && [...t.tBodies[0].rows].every(r=>r.offsetHeight<=32 && r.cells[0].offsetWidth>30)})()`,
          ),
          `one line per ready stock at ${width}`,
        )
      }
      await checkQuickLimits()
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
        async () => (await text('section[aria-label="준비된 종목 상태"]')).includes('대기'),
        'idle monitor on an empty ready list',
      )
      assert.match(await text('main[aria-label="관심종목"]'), /아직 준비된 종목이 없습니다/)
      await shot('ready-tab-empty')
      alertWindow.dispose()
      chartRenderer.dispose()
      console.log(
        'PASS: ready list tiers and gate, buy scope, analysis, ready settings, alert settings, sticky alert window, channel delivery and alert navigation',
      )
    }
    await win.loadFile(join(root, 'out/renderer/index.html'))
    await js(
      `localStorage.setItem('ats:market-open','false');localStorage.setItem('ats:sidebar-open','false');localStorage.setItem('ats:room','fixture');location.reload()`,
    )
    const choose = (label, value) =>
      js(
        `(()=>{const s=document.querySelector('[aria-label="${label}"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'${value}');s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
      )
    const dragRow = (selector, from, to) =>
      js(`(()=>{
      const rows=document.querySelectorAll('${selector} tbody tr'), source=rows[${from}], target=rows[${to}]
      const rect=target.getBoundingClientRect()
      const dataTransfer=new DataTransfer()
      const emit=(el,type)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,clientY:rect.top+rect.height/2}))
      if(!source.draggable)throw Error('drag disabled')
      emit(source,'dragstart')
      emit(target,'dragover')
      emit(target,'drop')
      emit(source,'dragend')
    })()`)
    if (limitsOnly || process.env.ATS_READY_ONLY === '1') {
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
      if (emulatedFocus) {
        // Native key events are dropped when macOS can't focus the fixture window. Send
        // the same Tab keystroke to the emulated page to set keyboard focus visibility.
        for (const type of ['keyDown', 'keyUp'])
          await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
            type,
            key: 'Tab',
            code: 'Tab',
            windowsVirtualKeyCode: 9,
            nativeVirtualKeyCode: 48,
          })
      } else {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
      }
      await js(`document.querySelector('[aria-label="추정PER 설명"]').focus()`)
      assert.equal(
        await js(`document.activeElement.matches('[aria-label="추정PER 설명"]:focus-visible')`),
        true,
        'metric help button receives keyboard focus',
      )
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
    await until(
      () =>
        js(
          `${watchTable}.textContent.includes('(11%)') && ${watchTable}.textContent.includes('-73.4%')`,
        ),
      'watchlist volume ratio and drawdown from the all-time high',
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
    const hoursPanel = 'section[aria-label="매수 가능 시간 설정"]'
    const timeAction = (label) =>
      js(
        `[...document.querySelectorAll('${hoursPanel} button')].find(b=>b.textContent.trim()==='${label}').click()`,
      )
    const setTime = (index, field, time) =>
      js(
        `(()=>{const el=document.querySelector('input[aria-label="매수 가능 ${index}구간 ${field} 시각"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'${time}');el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
      )
    await timeAction('시간 추가')
    await until(
      () => js(`document.querySelectorAll('${hoursPanel} input[type=time]').length===4`),
      'new buy period',
    )
    await setTime(2, '시작', '15:00')
    await setTime(2, '끝', '15:30')
    await until(
      () => js(`document.querySelector('${hoursPanel}').textContent.includes('겹칩니다')`),
      'overlap warning',
    )
    assert.equal(tradingSettings.buyWindow.additional, undefined)
    assert.ok(
      await js(
        `[...document.querySelectorAll('${hoursPanel} button')].find(b=>b.textContent.trim()==='시간 저장').disabled`,
      ),
    )
    await setTime(1, '끝', '10:30')
    await timeAction('시간 저장')
    await until(
      () => Promise.resolve(tradingSettings.buyWindow.additional?.length === 1),
      'two windows saved',
    )
    assert.deepEqual(tradingSettings.buyWindow, {
      enabled: true,
      start: '09:00',
      end: '10:30',
      additional: [{ start: '15:00', end: '15:30' }],
    })
    await js(`document.querySelector('${hoursPanel}').scrollIntoView({block:'center'})`)
    await shot('buy-periods')
    await click('#rule-buy-window')
    assert.equal(tradingSettings.buyWindow.enabled, false)
    assert.equal(tradingSettings.buyWindow.additional.length, 1)
    await click('#rule-buy-window')
    await click('[aria-label="매수 가능 1구간 삭제"]')
    await timeAction('취소')
    await until(
      () => js(`document.querySelectorAll('${hoursPanel} input[type=time]').length===4`),
      'cancel deletion',
    )
    await click('[aria-label="매수 가능 1구간 삭제"]')
    await timeAction('시간 저장')
    await until(
      () => Promise.resolve(tradingSettings.buyWindow.start === '15:00'),
      'first interval removed',
    )
    assert.deepEqual(tradingSettings.buyWindow, { enabled: true, start: '15:00', end: '15:30' })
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
      'holdings beside the order book',
    )
    const metrics = () => js(`document.querySelector('[aria-label="종목 주요 지표"]').textContent`)
    await until(
      async () => (await metrics()) === '시가총액351.23조PER12.34배PBR1.20배거래대금90억',
      'inline market cap, PER, PBR and turnover',
    )
    const sidebarGeometry = () =>
      js(`(()=>{
      const node = label => document.querySelector('[aria-label="'+label+'"]')
      const rect = label => node(label).getBoundingClientRect()
      const book=rect('호가'),chart=rect('차트'),held=rect('보유종목'),watch=rect('관심종목 요약')
      const svg=node('차트').querySelector('svg[role="img"]')?.getBoundingClientRect()
      return {
        columns: book.right<=held.left && chart.right<=watch.left && chart.left===book.left && held.left===watch.left,
        rows:book.top===held.top && book.bottom<=chart.top && held.bottom<=watch.top,
        fit:!!svg&&svg.bottom<=chart.bottom+1&&svg.bottom<=rect('시장 위젯 사이드바').bottom+1&&svg.right<=chart.right+1,
        compact:rect('시장 위젯 사이드바').width<=720 && rect('10단 호가').height<=380,
        overflow:['호가','보유종목','차트','관심종목 요약','종목 주요 지표'].filter(k=>node(k).scrollWidth>node(k).clientWidth+1)
      }
    })()`)
    const verifySidebar = async () => {
      await until(async () => (await sidebarGeometry()).fit, 'compact plot fitted')
      assert.deepEqual(await sidebarGeometry(), {
        columns: true,
        rows: true,
        fit: true,
        compact: true,
        overflow: [],
      })
    }
    await verifySidebar()
    await until(
      () =>
        js(
          `(()=>{const t=document.querySelector('[aria-label="관심종목 요약"]').textContent;return t.includes('(11%)') && t.includes('-73.4%')})()`,
        ),
      'sidebar daily volume and drawdown',
    )
    await shot('sidebar')
    await js(`document.documentElement.classList.add('dark')`)
    await shot('sidebar-dark')
    win.setSize(960, 720)
    await sleep(300)
    await verifySidebar()
    assert.deepEqual(await js(overflowing), [])
    await shot('sidebar-short')

    // Smallest supported frame: the left column may scroll, and both lists get separate scroll areas.
    win.setSize(960, 640)
    const plainList = watchState
    const sampleNames = [
      '한빛소재',
      '동해정밀',
      '동진바이오',
      '미래기술',
      '에이치케이반도체장비',
      '강남화학',
      '서광모터스',
      '세운산업',
      '대영금속',
      '하늘항공',
      '에코조선',
      '서림전기',
      '동양건설',
      '신세계산업',
      '한솔물산',
      '해성전자',
      '이노바이오',
      '다원케미칼',
      '지안해운',
      '대정기계',
      '태영제약',
      '태원산업',
      '가온건설',
      '서경증권',
      '한진통신',
      '신화로봇',
      '진성엔지니어링',
      '가람테크',
      '태백전력',
      '금성스틸',
    ]
    const sampleStocks = sampleNames.map((name, i) => ({
      name,
      symbol: String(880000 + i),
      tier: [1, 3, 5].includes(i) ? 'ready' : 'watch',
      addedAt: now,
      comment: '',
    }))
    extraHoldings = sampleStocks.slice(0, 21).map(({ name, symbol }, i) => {
      const price = 102_000 + i * 1000
      const quantity = i === 3 ? 1234567 : 3 + ((i * 23) % 98)
      const average = price + (((i * 11) % 17) - 6) * 500
      return { name, symbol, quantity, price, average, returnRate: (price / average - 1) * 100 }
    })
    watchState = {
      ...plainList,
      stocks: [...plainList.stocks, ...sampleStocks],
      revision: plainList.revision + 1,
    }
    win.webContents.send('watch:changed', watchState)
    await until(
      () =>
        js(
          `document.querySelectorAll('[aria-label="보유종목"] tbody tr').length===23&&document.querySelectorAll('[aria-label="관심종목 요약"] tbody tr').length===32`,
        ),
      'long sidebar lists',
    )
    await sleep(200)
    const scrollLists = () =>
      js(`(()=>{
      const held=document.querySelector('[aria-label="보유종목"] table').parentElement
      const watch=document.querySelector('[aria-label="관심종목 요약"] table').parentElement
      const book=document.querySelector('[aria-label="호가"]').parentElement
      book.scrollTop=book.scrollHeight
      const chart=document.querySelector('[aria-label="차트"] svg[role=img]').getBoundingClientRect()
      held.scrollTop=45
      const independent=held.scrollTop>0 && watch.scrollTop===0
      watch.scrollTop=37
      const watchHeader=watch.querySelector('thead').getBoundingClientRect()
      const result={independent:independent&&held.scrollTop!==watch.scrollTop&&watch.scrollTop>0,
        header:Math.abs(watchHeader.top-watch.getBoundingClientRect().top)<1,
        reachable:chart.bottom<=book.getBoundingClientRect().bottom+1,
        overflow:[held,watch,book].some(node=>node.scrollWidth>node.clientWidth+1)}
      held.scrollTop=watch.scrollTop=book.scrollTop=0
      return result
    })()`)
    assert.deepEqual(await scrollLists(), {
      independent: true,
      header: true,
      reachable: true,
      overflow: false,
    })
    win.setSize(1440, 920)
    await sleep(300)
    await verifySidebar()
    const sidebarTable = '[aria-label="관심종목 요약"] table'
    const sidebarCodes = () =>
      js(
        `[...document.querySelectorAll('${sidebarTable} tbody tr')].slice(0,4).map(r=>r.dataset.symbol)`,
      )
    assert.deepEqual(await sidebarCodes(), ['880001', '880003', '880005', '005930'])
    const beforeDrag = watchCommands.length
    await dragRow(sidebarTable, 0, 3)
    assert.equal(watchCommands.length, beforeDrag)
    await dragRow(sidebarTable, 0, 1)
    await until(async () => (await sidebarCodes())[0] === '880003', 'reorder ready in sidebar')
    const rowColor = () =>
      js(`getComputedStyle(document.querySelector('${sidebarTable} tbody tr button')).color`)
    const color = await rowColor()
    await js(`document.querySelector('${sidebarTable} tbody tr button').click()`)
    await until(
      () => js(`document.querySelector('${sidebarTable} tbody tr').ariaSelected==='true'`),
      'ready row selected',
    )
    assert.equal(await rowColor(), color)
    assert.notEqual(
      await rowColor(),
      await js(
        `getComputedStyle(document.querySelector('${sidebarTable} tbody tr[data-tier=watch] button')).color`,
      ),
    )
    await js(
      `document.querySelector('${sidebarTable} tbody tr[data-symbol="005930"] button').click()`,
    )
    await until(
      () =>
        js(
          `document.querySelector('${sidebarTable} tbody tr[data-symbol="005930"]').ariaSelected==='true'`,
        ),
      'selection restored',
    )
    await shot('sidebar-lists-dark')
    await js(`document.documentElement.classList.remove('dark')`)
    await shot('sidebar-lists')
    extraHoldings = []
    watchState = { ...plainList, revision: watchState.revision + 1 }
    win.webContents.send('watch:changed', watchState)
    await until(
      () => js(`document.querySelectorAll('[aria-label="보유종목"] tbody tr').length===2`),
      'original sidebar restored',
    )
    win.setSize(1600, 1000)
    await sleep(300)
    await verifySidebar()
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
      assert.equal((await metrics()).includes('시가총액—PER—PBR—'), name === 'SK하이닉스')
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
    const quantity = () => js(`document.querySelector('[aria-label="주문 수량"]').value`)
    const chooseMode = (mode) =>
      js(
        `[...document.querySelectorAll('[aria-label="수량 입력 방식"] button')].find(e=>e.textContent==='${mode}').click()`,
      )
    const tradeAt = (id, price) =>
      win.webContents.send('market:changed', {
        key: '005930_AL',
        status: 'connected',
        book: bookData,
        bookReceivedAt: new Date().toISOString(),
        trades: [{ id, time: '100010', price, quantity: '10', direction: 'buy' }],
        gap: false,
      })
    await until(
      async () => (await quantity()) === '10',
      '12% strategy allocates 11% of total assets including holdings',
    )
    assert.ok(await js(`document.querySelector('[aria-label="주문 수량"]').readOnly`))
    await js(`document.querySelector('[aria-label="101,900원 매수 (더블클릭)"]').click()`)
    await until(async () => (await quantity()) === '9', 'clicked level changes quantity')
    tradeAt(2, '100900')
    await until(async () => (await quantity()) === '10', 'next tick restores current price')
    tradeAt(3, '101900')
    await until(async () => (await quantity()) === '9', 'auto follows live trades')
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
      { symbol: '005930', side: 'buy', venue: 'SOR', price: '100900', quantity: '10' },
    )
    await js(`document.querySelector('[aria-label="주문 확인창 닫기"]')?.click()`)
    await sleep(200)
    const setStrategy = (enabled, maxBuyPercent) =>
      js(
        `window.desktop.setTradingSettings({pyramiding:{enabled:${enabled},maxBuyPercent:${maxBuyPercent}},confirmOrders:true})`,
      )
    await setStrategy(true, 1)
    await until(async () => (await quantity()) === '0', 'no one-share fallback at 1%')
    await dbl('100,900원 매수 (더블클릭)')
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="클릭 호가 주문"] [role=alert]')?.textContent.includes('0주')`,
        ),
      'zero blocked',
    )
    await setStrategy(false, 12)
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="수량 입력 방식"] button').disabled && !document.querySelector('[aria-label="주문 수량"]').readOnly`,
        ),
      'manual only while strategy disabled',
    )
    await setStrategy(true, 12)
    tradeAt(4, '100900')
    await until(async () => (await quantity()) === '10', 'auto restored when enabled')
    await dbl('100,900원 매수 (더블클릭)')
    await until(
      () => js(`!!document.querySelector('[aria-label="주문 확인창 닫기"]')`),
      'pending buy',
    )
    orderAssets = 4_600_000
    await until(async () => (await quantity()) === '5', 'total assets refresh')
    await js(
      `[...document.querySelectorAll('button')].find(e=>e.textContent==='매수 주문'&&!e.disabled).click()`,
    )
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="클릭 호가 주문"] [role=alert]')?.textContent.includes('자동 수량이 변경')`,
        ),
      'recheck reduced budget before confirmation',
    )
    holdingsAge = 31_000
    await until(async () => (await quantity()) === '', 'stale assets clear auto quantity')
    await dbl('100,900원 매수 (더블클릭)')
    await until(
      () =>
        js(
          `document.querySelector('[aria-label="클릭 호가 주문"] [role=alert]')?.textContent.includes('최신 추정자산')`,
        ),
      'stale snapshot blocked',
    )
    assert.equal(brokerOrders.length, 1)
    holdingsAge = 0
    orderAssets = limitAssets
    orderDeposit = 500_000
    await until(
      async () => (await quantity()) === '10',
      'same total assets restore the same quantity even with less cash than the order value',
    )
    orderAssets = null
    await until(async () => (await quantity()) === '', 'missing assets never fall back to cash')
    orderAssets = limitAssets
    await until(async () => (await quantity()) === '10', 'fresh assets recovered')
    await chooseMode('수동')
    await until(
      () => js(`!document.querySelector('[aria-label="주문 수량"]').readOnly`),
      'editable quantity',
    )
    // The manual quantity still has to pass the per-order buy cap.
    await js(
      `(()=>{const el=document.querySelector('[id^="click-quantity-"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'30');el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    tradeAt(5, '101000')
    await until(
      () => js(`document.querySelector('.market-quote').textContent.includes('101,000')`),
      'manual tick',
    )
    assert.equal(await quantity(), '30')
    await shot('sidebar-manual')
    await chooseMode('자동')
    await until(async () => (await quantity()) === '10', 'switch back to auto')
    await chooseMode('수동')
    await until(async () => (await quantity()) === '30', 'preserve manual input')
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
    assert.equal(
      await js(
        `/확인창 끔|더블클릭 주문|통합 지정가/.test(document.querySelector('[aria-label="클릭 호가 주문"]').textContent)`,
      ),
      false,
    )
    await dbl('101,000원 매도 (더블클릭)')
    await until(() => Promise.resolve(brokerOrders.length === 2), 'immediate sell')
    assert.equal(brokerOrders[1].side, 'sell')
    assert.equal(await js(`!!document.querySelector('[aria-label="주문 확인창 닫기"]')`), false)
    // Focusing or hovering the picker must leave the order book unobstructed.
    await focusWindow()
    await js(
      `document.querySelector('[aria-label="시장 위젯 사이드바"] header [aria-label="종목 선택"]').focus()`,
    )
    const pickerPoint = await js(
      `(()=>{const b=document.querySelector('[aria-label="시장 위젯 사이드바"] header [aria-label="종목 선택"]').getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()`,
    )
    win.webContents.sendInputEvent({ type: 'mouseMove', ...pickerPoint })
    await sleep(460)
    assert.equal(await js(`!!document.querySelector('[aria-label="종목정보"]')`), false)
    assert.equal(await metrics(), '시가총액351.23조PER12.34배PBR1.20배거래대금90억')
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
