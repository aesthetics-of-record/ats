import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  powerSaveBlocker,
  protocol,
  safeStorage,
  shell,
} from 'electron'
import { type AgentId, type AgentSetupCommand, isAgentId } from '../shared/agents'
import { type AlertTarget, parseAlertCommand } from '../shared/alerts'
import { isApprovalMode } from '../shared/approvals'
import { parseBrokerCommand, parseBrokerQuery } from '../shared/broker'
import { type AppInfo, type ChatCommand, IPC_CHANNELS } from '../shared/desktop'
import type { ContextMode } from '../shared/market-context'
import { parseModelProbe, parseNewsCommand } from '../shared/news'
import { parseReadyCommand, parseReadyRules } from '../shared/ready'
import { checkReadyBuy } from '../shared/ready-buy'
import { parseLiveSelection } from '../shared/realtime'
import type { StockSymbol } from '../shared/stock-cache'
import { forceSellActive, kstClock } from '../shared/trading-settings'
import { koreaDay, parseWatchCommand, readySymbols, type WatchState } from '../shared/watchlist'
import { parseWidgetCommand, WIDGETS, type WidgetKind } from '../shared/widgets'
import { AccountMonitor } from './account-monitor'
import { AcpAgent, type AgentCallbacks, CodexAgent } from './acp'
import { AgentManager } from './agent-manager'
import { AiContext } from './ai-context'
import { AlertCenter } from './alert-center'
import { AlertWindow, createDesktopNotifier } from './alert-window'
import { installTradingTools } from './broker/agent-tools'
import { BrokerBridge } from './broker/bridge'
import { RealtimeMarket } from './broker/realtime'
import { BrokerService } from './broker/service'
import { ChartRenderer } from './chart-renderer'
import { ArtifactDocuments, ChatBrowser } from './chat-preview'
import { ChatService } from './chat-service'
import { ChatStore } from './chat-store'
import { DailyService } from './daily-service'
import { ForceSellGuard } from './force-sell'
import { GlobalMarketService } from './global-market'
import { NewsAnalyzer } from './news-analyzer'
import { NewsService } from './news-service'
import { ReadyService } from './ready-service'
import { StockCache } from './stock-cache'
import { StockSnapshots } from './stock-snapshot'
import { TradingSettingsService } from './trading-settings'
import { WatchMarketService } from './watch-market'
import { WatchlistService } from './watchlist-service'
import { WidgetService } from './widget-service'

const currentDirectory = dirname(fileURLToPath(import.meta.url))
const rendererFile = join(currentDirectory, '../renderer/index.html')
const developmentUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
let chatService: ChatService
let agentManager: AgentManager
let realtimeMarket: RealtimeMarket
let brokerService: BrokerService
let stockCache: StockCache | undefined
let dailyService: DailyService | undefined
let stockCatalogUpdatedAt: string | undefined
let brokerBridge: BrokerBridge
let widgetService: WidgetService
let watchlistService: WatchlistService | undefined
/** Today's candidate codes (the list is per Korean trading day). */
const todayCandidates = (state: WatchState) =>
  state.candidateDay === koreaDay() ? state.candidates.map((item) => item.symbol) : []
let globalMarket: GlobalMarketService | undefined
let watchMarket: WatchMarketService | undefined
let accountMonitor: AccountMonitor | undefined
let forceSellGuard: ForceSellGuard | undefined
let newsService: NewsService | undefined
let readyService: ReadyService | undefined
let alertCenter: AlertCenter | undefined
let alertWindow: AlertWindow | undefined
let chartRenderer: ChartRenderer | undefined
let mainWindow: BrowserWindow | undefined
let chatBrowser: ChatBrowser | undefined
const artifactDocuments = new ArtifactDocuments()
protocol.registerSchemesAsPrivileged([
  { scheme: 'ats-artifact', privileges: { standard: true, secure: true, corsEnabled: true } },
])
const widgetWindows = new Set<BrowserWindow>()
let quitting = false

if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => {
  if (app.isReady()) createWindow()
})

function assertTrusted(event: IpcMainInvokeEvent, allowWidgets = false, allowAlerts = false) {
  const expectedUrl = developmentUrl
    ? new URL(developmentUrl).href
    : pathToFileURL(rendererFile).href
  const sender = BrowserWindow.fromWebContents(event.sender)
  const actual = new URL(event.senderFrame?.url || 'about:blank')
  actual.hash = ''
  if (
    !event.senderFrame ||
    actual.href !== expectedUrl ||
    !sender ||
    (sender !== mainWindow &&
      !(allowWidgets && widgetWindows.has(sender)) &&
      !(allowAlerts && alertWindow?.owns(sender))) ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error('Untrusted IPC sender')
  }
}

function parseCommand(value: unknown): ChatCommand {
  if (!value || typeof value !== 'object') throw new Error('잘못된 요청입니다.')
  const command = value as ChatCommand
  if (command.type === 'approval-mode' && isApprovalMode(command.mode)) return command
  if (
    command.type === 'resolve-approval' &&
    typeof command.requestId === 'string' &&
    command.requestId.length <= 100 &&
    typeof command.optionId === 'string' &&
    command.optionId.length <= 1000
  )
    return command
  if (command.type === 'select-agent' && isAgentId(command.agentId)) return command
  if (
    command.type === 'set-session-config' &&
    typeof command.roomId === 'string' &&
    command.roomId.length < 100 &&
    typeof command.configId === 'string' &&
    command.configId.length <= 200 &&
    typeof command.value === 'string' &&
    command.value.length <= 1000
  )
    return command
  if (['connect', 'login', 'logout', 'cancel-login', 'new-room', 'cancel'].includes(command.type))
    return command
  if (
    (command.type === 'send' ||
      command.type === 'select-room' ||
      command.type === 'delete-room' ||
      command.type === 'prepare-room') &&
    typeof command.roomId === 'string' &&
    command.roomId.length < 100
  ) {
    if (
      command.type === 'delete-room' ||
      command.type === 'select-room' ||
      command.type === 'prepare-room' ||
      typeof command.text === 'string'
    )
      return command
  }
  throw new Error('잘못된 요청입니다.')
}

/**
 * Outside macOS the app quits with its last window; the hidden alert stack must not keep it
 * alive on its own.
 */
function releaseAlertWindow() {
  if (process.platform !== 'darwin' && !mainWindow && !widgetWindows.size) alertWindow?.dispose()
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  const window = new BrowserWindow({
    title: 'ATS',
    width: 1440,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#09090b',
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: {
      preload: join(currentDirectory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow = window
  chatBrowser = new ChatBrowser(window)
  window.on('closed', () => {
    chatBrowser = undefined
    artifactDocuments.clear()
    mainWindow = undefined
    releaseAlertWindow()
  })

  window.once('ready-to-show', () => window.show())
  // An alert may have flashed the taskbar button to draw attention.
  window.on('focus', () => window.flashFrame(false))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !event.url.startsWith('ats-artifact://preview/'))
      event.preventDefault()
  })
  window.webContents.on('did-start-navigation', (_event, _url, _inPlace, main) => {
    if (main) artifactDocuments.clear()
  })

  if (developmentUrl) {
    void window.loadURL(developmentUrl)
  } else {
    void window.loadFile(rendererFile)
  }
}

function createWidgetWindow(kind: WidgetKind, closed: () => void) {
  const window = new BrowserWindow({
    title: `${WIDGETS[kind]} · ATS`,
    width: kind === 'chart' ? 1000 : kind === 'orderbook' ? 840 : 420,
    height: 780,
    minWidth: 350,
    minHeight: 480,
    show: false,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(currentDirectory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  widgetWindows.add(window)
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    widgetWindows.delete(window)
    closed()
    releaseAlertWindow()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  if (developmentUrl) {
    const url = new URL(developmentUrl)
    url.hash = `widget=${kind}`
    void window.loadURL(url.href)
  } else void window.loadFile(rendererFile, { hash: `widget=${kind}` })
  return {
    focus: () => {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    },
    close: () => window.close(),
  }
}

app.whenReady().then(async () => {
  app.setAppUserModelId('io.ats.desktop')
  artifactDocuments.attach(protocol, join(currentDirectory, '../artifact'))
  ipcMain.handle(IPC_CHANNELS.browserCommand, (event, command: unknown) => {
    assertTrusted(event)
    if (!chatBrowser) throw new Error('미리보기 창이 준비되지 않았습니다.')
    return chatBrowser.command(command)
  })
  ipcMain.handle(IPC_CHANNELS.artifactRegister, (event, html: unknown, options: unknown) => {
    assertTrusted(event)
    return artifactDocuments.register(html, options)
  })
  ipcMain.handle(IPC_CHANNELS.artifactRelease, (event, url: unknown) => {
    assertTrusted(event)
    artifactDocuments.release(url)
  })

  ipcMain.handle(IPC_CHANNELS.getAppInfo, (event): AppInfo => {
    assertTrusted(event)

    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }
  })

  const dataDirectory = join(app.getPath('userData'), 'chat')
  ipcMain.handle(IPC_CHANNELS.openExternal, async (event, value: unknown) => {
    assertTrusted(event)
    if (typeof value !== 'string' || value.length > 8192) throw new Error('잘못된 링크입니다.')
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('웹 링크만 열 수 있습니다.')
    await shell.openExternal(url.href)
  })
  const codexHome = join(dataDirectory, 'codex')
  const workspace = join(dataDirectory, 'workspace')
  await Promise.all(
    [codexHome, workspace, join(dataDirectory, 'claude')].map((path) =>
      mkdir(path, { recursive: true, mode: 0o700 }),
    ),
  )
  const cipher = {
    available: async () =>
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (value: string) => safeStorage.encryptStringAsync(value),
    decrypt: async (value: Buffer) => (await safeStorage.decryptStringAsync(value)).result,
  }
  brokerService = new BrokerService(join(app.getPath('userData'), 'broker'), cipher, (state) => {
    if (stockCache && state.symbols.updatedAt !== stockCatalogUpdatedAt) {
      stockCatalogUpdatedAt = state.symbols.updatedAt
      stockCache.setSymbols(brokerService.stockSymbols())
    }
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.isDestroyed())
        window.webContents.send(IPC_CHANNELS.brokerChanged, state)
  })
  realtimeMarket = new RealtimeMarket(
    (renew) => brokerService.realtimeToken(renew),
    (owner, state) => {
      for (const window of BrowserWindow.getAllWindows())
        if (window.webContents.id === owner && !window.webContents.isDestroyed())
          window.webContents.send(IPC_CHANNELS.liveChanged, state)
    },
  )
  const liveOwners = new Set<number>()
  ipcMain.handle(IPC_CHANNELS.liveSubscribe, (event, value: unknown) => {
    assertTrusted(event, true)
    const owner = event.sender.id
    if (!liveOwners.has(owner)) {
      liveOwners.add(owner)
      event.sender.once('destroyed', () => {
        liveOwners.delete(owner)
        realtimeMarket.subscribe(owner, null)
      })
      event.sender.on('did-start-loading', () => realtimeMarket.subscribe(owner, null))
    }
    return realtimeMarket.subscribe(owner, parseLiveSelection(value))
  })
  await brokerService.initialize()
  dailyService = new DailyService(join(app.getPath('userData'), 'stock-cache'))
  stockCache = new StockCache(
    join(app.getPath('userData'), 'stock-cache'),
    (state) => {
      dailyService?.configure(
        state.symbols.map((row) => row.code),
        state.enabled,
      )
      if (mainWindow && !mainWindow.webContents.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.stockCacheChanged, state)
    },
    fetch,
    Date.now,
    { onQuotes: (quotes) => dailyService?.accept(quotes) },
  )
  await stockCache.initialize()
  stockCache.setSymbols(brokerService.stockSymbols())
  dailyService.configure(
    stockCache.snapshot().symbols.map((row) => row.code),
    stockCache.snapshot().enabled,
  )
  ipcMain.handle(IPC_CHANNELS.collectionStatus, (event) => {
    assertTrusted(event)
    return stockCache?.collectionStatus()
  })
  ipcMain.handle(IPC_CHANNELS.stockCacheState, (event) => {
    assertTrusted(event, true)
    return stockCache?.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.stockCacheEnabled, (event, enabled: unknown) => {
    assertTrusted(event)
    return stockCache?.setEnabled(enabled)
  })
  ipcMain.handle(IPC_CHANNELS.stockQuote, (event, code: unknown) => {
    assertTrusted(event)
    return stockCache?.quote(code)
  })
  ipcMain.handle(IPC_CHANNELS.stockCacheInterval, (event, minutes: unknown) => {
    assertTrusted(event)
    return stockCache?.setIntervalMinutes(minutes)
  })
  ipcMain.handle(IPC_CHANNELS.stockCacheIntervalSeconds, (event, seconds: unknown) => {
    assertTrusted(event)
    return stockCache?.setIntervalSeconds(seconds)
  })
  ipcMain.handle(IPC_CHANNELS.stockQuotes, (event, symbols: unknown) => {
    assertTrusted(event)
    return stockCache?.quotes(symbols)
  })
  ipcMain.handle(IPC_CHANNELS.dailyBars, (event, query: unknown) => {
    assertTrusted(event, true)
    return dailyService?.query(query)
  })
  const sendMain = (channel: string, state: unknown) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed())
      mainWindow.webContents.send(channel, state)
  }
  /** Brings the main window forward and tells it what to show. */
  const openMain = (channel: string, value: unknown) => {
    createWindow()
    // The alert stack is a non-activating panel, so a click in it does not bring ATS forward.
    if (process.platform === 'darwin') app.focus({ steal: true })
    const window = mainWindow
    if (!window) return
    const send = () => window.webContents.send(channel, value)
    if (window.webContents.isLoading()) window.webContents.once('did-finish-load', send)
    else send()
  }
  // Every alert (ready-stock anomalies, AI analyses, 급등일보, forced sells) goes through the
  // alert center, which keeps it until it is confirmed and sends it where it is routed.
  const stickyWindow = new AlertWindow({
    preload: join(currentDirectory, '../preload/index.cjs'),
    load: (window) => {
      if (developmentUrl) {
        const url = new URL(developmentUrl)
        url.hash = 'alerts'
        void window.loadURL(url.href)
      } else void window.loadFile(rendererFile, { hash: 'alerts' })
    },
    anchor: () => mainWindow,
  })
  alertWindow = stickyWindow
  // Charts attached to stock alerts in chat channels, drawn from the local caches only.
  const renderer = new ChartRenderer()
  chartRenderer = renderer
  const snapshots = new StockSnapshots({
    daily: {
      query: (input) =>
        dailyService ? dailyService.query(input) : Promise.reject(new Error('일봉 저장소 준비 중')),
    },
    quote: (code) => {
      try {
        return stockCache?.quotes([code]).data[0]
      } catch {
        return undefined
      }
    },
    minutes: (code, day) => watchMarket?.bars(code, 'KRX_NXT', day) ?? [],
    render: (svg) => renderer.render(svg),
  })
  const alerts: AlertCenter = new AlertCenter({
    file: join(app.getPath('userData'), 'alerts.json'),
    secretsFile: join(app.getPath('userData'), 'alert-channels.enc'),
    cipher,
    desktop: createDesktopNotifier((id) => {
      void alerts.command({ type: 'open', id }).catch(() => {})
    }),
    sticky: (count, position) => stickyWindow.sync(count, position),
    open: (item) =>
      openMain(IPC_CHANNELS.alertOpen, item.target ?? ({ type: 'alerts' } satisfies AlertTarget)),
    badge: (count) => {
      app.setBadgeCount(count)
    },
    beep: () => shell.beep(),
    attention: () => {
      if (process.platform === 'darwin') app.dock?.bounce('informational')
      else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused())
        mainWindow.flashFrame(true)
    },
    snapshot: (symbol, name) => snapshots.take(symbol, name),
    // A channel test shows the charts of a ready stock, else a watched one, else 삼성전자.
    sample: () => {
      const stocks = watchlistService?.snapshot()?.stocks ?? []
      const stock = stocks.find((item) => item.tier === 'ready') ?? stocks[0]
      return stock
        ? { symbol: stock.symbol, name: stock.name }
        : { symbol: '005930', name: '삼성전자' }
    },
    changed: (state) => {
      sendMain(IPC_CHANNELS.alertChanged, state)
      stickyWindow.send(IPC_CHANNELS.alertChanged, state)
    },
  })
  await alerts.initialize()
  alertCenter = alerts
  ipcMain.handle(IPC_CHANNELS.alertState, (event) => {
    assertTrusted(event, false, true)
    return alerts.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.alertCommand, (event, value: unknown) => {
    assertTrusted(event, false, true)
    const command = parseAlertCommand(value)
    // The stack window only confirms and opens alerts.
    if (
      stickyWindow.owns(BrowserWindow.fromWebContents(event.sender)) &&
      !['ack', 'ack-all', 'open'].includes(command.type)
    )
      throw new Error('Untrusted IPC sender')
    return alerts.command(command)
  })
  ipcMain.handle(IPC_CHANNELS.alertChats, (event) => {
    assertTrusted(event)
    return alerts.chats()
  })
  ipcMain.on(IPC_CHANNELS.alertResize, (event, height: unknown) => {
    if (
      typeof height === 'number' &&
      stickyWindow.owns(BrowserWindow.fromWebContents(event.sender))
    )
      stickyWindow.resize(height)
  })
  globalMarket = new GlobalMarketService((state) =>
    sendMain(IPC_CHANNELS.globalMarketChanged, state),
  )
  globalMarket.start()
  const daily = dailyService
  watchMarket = new WatchMarketService(
    join(app.getPath('userData'), 'stock-cache', 'watch-minutes.sqlite'),
    { query: (input) => daily.query(input) },
    (state) => sendMain(IPC_CHANNELS.watchMarketChanged, state),
  )
  watchMarket.start()
  // Holdings, today's executions and open orders for AI context, every 10 seconds.
  accountMonitor = new AccountMonitor(
    join(app.getPath('userData'), 'broker', 'account-snapshot.json'),
    brokerService,
    Date.now,
    undefined,
    () => stockCache?.tradedToday() ?? false,
  )
  await accountMonitor.initialize()
  const account = accountMonitor
  const quotes = stockCache
  const aiContext = new AiContext({
    account: () => account.snapshot(),
    watchlist: () => watchlistService?.snapshot(),
    quotes: (codes) => quotes.quotes(codes),
    stats: () => watchMarket?.snapshot().stats ?? {},
    minutes: (code) => watchMarket?.bars(code) ?? [],
    peaks: () => watchMarket?.snapshot().peaks ?? {},
    global: () => globalMarket?.snapshot(),
    tradingRules: () => tradingSettings.snapshot(),
  })
  ipcMain.handle(IPC_CHANNELS.watchMarketState, (event) => {
    assertTrusted(event)
    return watchMarket?.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.accountSnapshot, (event) => {
    assertTrusted(event, true)
    return account.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.watchMinutes, (event, code: unknown, series: unknown) => {
    assertTrusted(event, true)
    if (
      typeof code !== 'string' ||
      !/^[A-Z0-9]{6}$/.test(code) ||
      !['KRX', 'NXT', 'KRX_NXT'].includes(String(series))
    )
      throw new Error('분봉 조회 조건을 확인해 주세요.')
    const kind = series as 'KRX' | 'NXT' | 'KRX_NXT'
    const available = Boolean(watchMarket?.watching(code))
    return { code, series: kind, available, bars: available ? watchMarket?.range(code, kind) : [] }
  })
  ipcMain.handle(IPC_CHANNELS.globalMarketState, (event) => {
    assertTrusted(event)
    return globalMarket?.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.contextPreview, (event, mode: unknown) => {
    assertTrusted(event)
    if (mode !== 'watchlist' && mode !== 'general') throw new Error('잘못된 미리보기 요청입니다.')
    const { data: _data, ...preview } = aiContext.preview(mode as ContextMode)
    return preview
  })
  const tradingSettings = new TradingSettingsService(
    join(app.getPath('userData'), 'broker', 'trading-settings.json'),
    (state) => {
      for (const window of BrowserWindow.getAllWindows())
        if (!window.webContents.isDestroyed())
          window.webContents.send(IPC_CHANNELS.tradingSettingsChanged, state)
    },
  )
  await tradingSettings.initialize()
  const watchStartedAt = new Date().toISOString()
  let watchLoaded = false
  const watchScope = () => {
    if (!watchLoaded) return undefined
    const state = watchlistService?.snapshot()
    return (
      state && {
        stocks: state.stocks.map((stock) => stock.symbol),
        ready: readySymbols(state.stocks),
        readySince: Object.fromEntries(
          state.stocks.map((stock) => [
            stock.symbol,
            stock.buyLimitsSetAt ??
              (stock.buyLimits ? (stock.readyAt ?? stock.addedAt) : watchStartedAt),
          ]),
        ),
        rationaleAt: (symbol: string, placedAt?: string) =>
          watchlistService?.rationaleAt(symbol, placedAt),
        readyBuy: (symbol: string) => {
          const stock = state.stocks.find((item) => item.symbol === symbol)
          const market = watchMarket?.snapshot()
          return checkReadyBuy(
            stock ?? { symbol },
            quotes.quote(symbol).quote,
            market?.stats[symbol],
            market?.peaks[symbol],
            Date.now(),
          )
        },
        candidates: todayCandidates(state),
      }
    )
  }
  brokerService.setTradingRules({
    settings: () => tradingSettings.snapshot(),
    watch: watchScope,
    price: (code) => {
      try {
        return quotes.quote(code).quote?.price
      } catch {
        return undefined
      }
    },
  })
  ipcMain.handle(IPC_CHANNELS.tradingSettings, (event) => {
    assertTrusted(event, true)
    return tradingSettings.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.tradingSettingsSet, (event, value: unknown) => {
    assertTrusted(event)
    return tradingSettings.update(value)
  })
  // ATS orders are checked before sending. After each 10-second account refresh, buys placed
  // elsewhere (Kiwoom HTS/MTS on a phone) that broke the buy rules are market-sold.
  const guard = new ForceSellGuard(join(app.getPath('userData'), 'broker', 'force-sell.json'), {
    settings: () => tradingSettings.snapshot(),
    watch: watchScope,
    sell: (symbol, quantity, requestId, route) =>
      brokerService.forceSell(symbol, quantity, requestId, route),
    nxt: (symbol) => brokerService.nxtTradable(symbol),
    sentByApp: (orderNumber) => brokerService.sentByApp(orderNumber),
    tradedToday: () => quotes.tradedToday(),
    sending: () => brokerService.sending(),
    changed: (state) => sendMain(IPC_CHANNELS.forceSellChanged, state),
    // A forced market sell moves money without a click, so it always raises an alert.
    sent: (record) => {
      alerts.push({
        kind: 'forceSell',
        title: record.status === 'accepted' ? '매매원칙 강제 매도' : '매매원칙 강제 매도 확인 필요',
        subtitle: `${record.name}(${record.symbol}) ${record.quantity}주 시장가 매도`,
        body: record.message,
        tone: 'warn',
        symbol: record.symbol,
        target: { type: 'settings', section: 'principles' },
      })
    },
  })
  await guard.initialize()
  forceSellGuard = guard
  account.onRefresh((snapshot) => {
    guard.check(snapshot).catch((error) => {
      console.error('Forced sell check failed:', error instanceof Error ? error.message : error)
    })
  })
  ipcMain.handle(IPC_CHANNELS.forceSellState, (event) => {
    assertTrusted(event)
    return guard.snapshot()
  })
  // Phone buys are only caught while ATS runs: keep the Mac from idle sleep on weekdays from the
  // NXT pre-market (08:00) to the end of the NXT after-market (20:00) while forced selling is on.
  let awake: number | undefined
  const keepAwake = () => {
    const now = Date.now()
    const weekday = new Date(now + 9 * 3_600_000).getUTCDay()
    const clock = kstClock(now)
    const needed =
      forceSellActive(tradingSettings.snapshot(), Boolean(watchScope()?.ready.length)) &&
      weekday >= 1 &&
      weekday <= 5 &&
      clock >= '08:00' &&
      clock < '20:00'
    if (needed && awake === undefined) awake = powerSaveBlocker.start('prevent-app-suspension')
    else if (!needed && awake !== undefined) {
      powerSaveBlocker.stop(awake)
      awake = undefined
    }
  }
  keepAwake()
  setInterval(keepAwake, 60_000).unref()
  brokerBridge = new BrokerBridge(brokerService, stockCache, dailyService, {
    context: aiContext,
    global: globalMarket,
    minutes: watchMarket,
  })
  await brokerBridge.start()
  const toolEnvironment = await installTradingTools(
    app.isPackaged
      ? join(process.resourcesPath, 'trading')
      : join(currentDirectory, '../../resources'),
    workspace,
    process.execPath,
    brokerBridge,
  )
  ipcMain.handle(IPC_CHANNELS.brokerState, (event) => {
    assertTrusted(event, true)
    return brokerService.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.brokerQuery, (event, value: unknown) => {
    assertTrusted(event, true)
    return brokerService.query(parseBrokerQuery(value))
  })
  ipcMain.handle(IPC_CHANNELS.brokerTrading, (event, symbol: unknown) => {
    assertTrusted(event, true)
    return brokerService.tradingState(symbol)
  })
  ipcMain.handle(IPC_CHANNELS.brokerOrder, (event, value: unknown) => {
    assertTrusted(event, true)
    return brokerService.submitOrder(value)
  })
  ipcMain.handle(IPC_CHANNELS.brokerApiOrder, (event, value: unknown) => {
    assertTrusted(event, true)
    return brokerService.submitApiOrder(value)
  })
  widgetService = new WidgetService(
    join(app.getPath('userData'), 'broker', 'widgets.json'),
    (state) => {
      for (const window of BrowserWindow.getAllWindows())
        if (!window.webContents.isDestroyed())
          window.webContents.send(IPC_CHANNELS.widgetsChanged, state)
    },
    createWidgetWindow,
    () => {
      createWindow()
      const window = mainWindow
      if (!window) return
      if (window.webContents.isLoading())
        window.webContents.once('did-finish-load', () =>
          window.webContents.send(IPC_CHANNELS.openSettings),
        )
      else window.webContents.send(IPC_CHANNELS.openSettings)
    },
  )
  await widgetService.initialize()
  ipcMain.handle(IPC_CHANNELS.widgetState, (event) => {
    assertTrusted(event, true)
    return widgetService.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.widgetCommand, (event, value: unknown) => {
    assertTrusted(event, true)
    const command = parseWidgetCommand(value)
    if (command.type === 'dock') {
      createWindow()
      const window = mainWindow
      if (window?.webContents.isLoading())
        window.webContents.once('did-finish-load', () =>
          window.webContents.send(IPC_CHANNELS.revealWidget, command.kind),
        )
      else window?.webContents.send(IPC_CHANNELS.revealWidget, command.kind)
    }
    if (command.type === 'select')
      void dailyService?.query({ kind: 'prepare', code: command.symbol }).catch(() => {})
    return widgetService.command(command)
  })
  ipcMain.handle(IPC_CHANNELS.brokerCommand, async (event, value: unknown) => {
    assertTrusted(event)
    const command = parseBrokerCommand(value)
    if (command.type === 'sync') return brokerService.command(command)
    realtimeMarket.reset(false)
    try {
      await brokerService.command(command)
    } finally {
      realtimeMarket.reset()
    }
  })
  agentManager = new AgentManager(join(app.getPath('userData'), 'agent-tools'), (state) => {
    if (!state.installing && !state.scanning) {
      newsService?.agentsChanged()
      readyService?.agentsChanged()
    }
    if (mainWindow && !mainWindow.webContents.isDestroyed())
      mainWindow.webContents.send(IPC_CHANNELS.agentsChanged, state)
  })
  ipcMain.handle(IPC_CHANNELS.agentSetup, (event) => {
    assertTrusted(event)
    return agentManager.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.agentCommand, (event, value: unknown) => {
    assertTrusted(event)
    if (!value || typeof value !== 'object' || !('type' in value))
      throw new Error('잘못된 요청입니다.')
    if (value.type === 'refresh') return agentManager.command({ type: 'refresh' })
    if (
      (value.type !== 'install' && value.type !== 'cancel-install') ||
      !('agentId' in value) ||
      !isAgentId(value.agentId)
    )
      throw new Error('잘못된 요청입니다.')
    if (value.type === 'install' && chatService.snapshot().busyRoomId)
      throw new Error('응답이 끝난 후 설치해 주세요.')
    return agentManager.command(value as AgentSetupCommand)
  })
  const makeAgent = async (callbacks: AgentCallbacks, id: AgentId) => {
    const runtime = await agentManager.runtime(id)
    if (id === 'codex')
      return new CodexAgent(
        codexHome,
        workspace,
        callbacks,
        undefined,
        runtime.cli,
        toolEnvironment,
      )
    return new AcpAgent(
      {
        id,
        home: join(dataDirectory, id),
        workspace,
        cli: runtime.cli,
        toolEnvironment,
        launch: { executable: runtime.executable, args: [] },
      },
      callbacks,
    )
  }
  let chatConnection = ''
  chatService = new ChatService(
    new ChatStore(dataDirectory),
    (callbacks, id) => makeAgent(callbacks, id),
    (state) => {
      // A chat login also signs in the analysis agent, which shares the agent's home folder.
      if (state.connection === 'ready' && chatConnection !== 'ready') {
        newsService?.agentsChanged()
        readyService?.agentsChanged()
      }
      chatConnection = state.connection
      if (mainWindow && !mainWindow.webContents.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.chatChanged, state)
    },
    (text) => aiContext.attachment(text),
  )
  // 급등일보 and ready-stock analysis: each its own agent process in an empty folder, without
  // the trading CLI or skills.
  const newsWorkspace = join(dataDirectory, 'news-workspace')
  const readyWorkspace = join(dataDirectory, 'ready-workspace')
  await Promise.all(
    [newsWorkspace, readyWorkspace].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
  )
  const analysisAgent = (folder: string) => async (callbacks: AgentCallbacks, id: AgentId) => {
    const runtime = await agentManager.runtime(id)
    if (id === 'codex') return new CodexAgent(codexHome, folder, callbacks, undefined, runtime.cli)
    return new AcpAgent(
      {
        id,
        home: join(dataDirectory, id),
        workspace: folder,
        cli: runtime.cli,
        launch: { executable: runtime.executable, args: [] },
        preferredMode: 'default',
      },
      callbacks,
    )
  }
  const makeNewsAgent = analysisAgent(newsWorkspace)
  let newsSymbolCache: { key: string; rows: StockSymbol[] } | undefined
  const newsSymbols = () => {
    const key = brokerService.snapshot().symbols.updatedAt ?? ''
    if (newsSymbolCache?.key !== key || !newsSymbolCache.rows.length) {
      let rows: StockSymbol[] = brokerService.stockSymbols()
      if (!rows.length) rows = quotes.snapshot().symbols
      newsSymbolCache = { key, rows }
    }
    return newsSymbolCache.rows
  }
  newsService = new NewsService({
    file: join(app.getPath('userData'), 'news', 'news.sqlite'),
    symbols: newsSymbols,
    quotes: (codes) => {
      try {
        return codes.length ? quotes.quotes(codes).data : []
      } catch {
        return []
      }
    },
    kiwoom: {
      available: () => brokerService.snapshot().connection.configured,
      call: async (apiId, body) => {
        const result = await brokerService.query({ type: 'api-call', apiId, body, all: false })
        return result.data && typeof result.data === 'object'
          ? (result.data as Record<string, unknown>)
          : {}
      },
    },
    analyzer: (status) => new NewsAnalyzer(makeNewsAgent, status),
    changed: (state) => sendMain(IPC_CHANNELS.newsChanged, state),
    // An analysed post; opening the alert shows the post in the app.
    notify: (notice) => {
      if (!alerts.routed('news')) return false
      alerts.push({
        kind: 'news',
        title: notice.title,
        subtitle: notice.subtitle,
        body: notice.body,
        silent: notice.silent,
        target: { type: 'news', id: notice.id },
      })
      return true
    },
  })
  const news = newsService
  news.start()
  ipcMain.handle(IPC_CHANNELS.newsState, (event) => {
    assertTrusted(event)
    return news.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.newsCommand, (event, value: unknown) => {
    assertTrusted(event)
    return news.command(parseNewsCommand(value))
  })
  ipcMain.handle(IPC_CHANNELS.newsOlder, (event, before: unknown) => {
    assertTrusted(event)
    return news.older(before)
  })
  ipcMain.handle(IPC_CHANNELS.newsModels, (event, agentId: unknown, config: unknown) => {
    assertTrusted(event)
    const probe = parseModelProbe(agentId, config)
    return news.listModels(probe.agentId, probe.config)
  })
  // 준비된 종목: registration rules, minute-bar anomaly alerts and scheduled AI analysis.
  const ready = new ReadyService({
    file: join(app.getPath('userData'), 'ready.json'),
    watchlist: () => watchlistService?.snapshot(),
    daily: { query: (input) => daily.query(input) },
    quotes: (codes) => {
      const data = []
      for (let i = 0; i < codes.length; i += 200) {
        try {
          data.push(...quotes.quotes(codes.slice(i, i + 200)).data)
        } catch {
          // A failed batch remains blocked without suppressing the other stocks.
        }
      }
      return data
    },
    minutes: (code) => watchMarket?.bars(code) ?? [],
    stats: () => watchMarket?.snapshot().stats ?? {},
    peaks: () => watchMarket?.snapshot().peaks ?? {},
    global: () => globalMarket?.snapshot(),
    account: () => account.snapshot(),
    news: (code) => news.related(code, 36 * 3_600_000),
    analyzer: (status) => new NewsAnalyzer(analysisAgent(readyWorkspace), status),
    alert: (input) => {
      alerts.push(input)
    },
    changed: (state) => sendMain(IPC_CHANNELS.readyChanged, state),
  })
  await ready.initialize()
  readyService = ready
  ipcMain.handle(IPC_CHANNELS.readyState, (event) => {
    assertTrusted(event)
    return ready.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.readyCommand, (event, value: unknown) => {
    assertTrusted(event)
    return ready.command(parseReadyCommand(value))
  })
  ipcMain.handle(IPC_CHANNELS.readyModels, (event, agentId: unknown, config: unknown) => {
    assertTrusted(event)
    const probe = parseModelProbe(agentId, config)
    return ready.listModels(probe.agentId, probe.config)
  })
  ipcMain.handle(IPC_CHANNELS.readyPreview, (event, symbol: unknown) => {
    assertTrusted(event)
    if (symbol !== undefined && (typeof symbol !== 'string' || !/^[A-Z0-9]{6}$/.test(symbol)))
      throw new Error('종목코드를 확인해 주세요.')
    return ready.preview(symbol)
  })
  ipcMain.handle(IPC_CHANNELS.readyCheck, async (event, symbol: unknown) => {
    assertTrusted(event)
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{6}$/.test(symbol))
      throw new Error('종목코드를 확인해 주세요.')
    return ready.inspect(symbol)
  })
  ipcMain.handle(IPC_CHANNELS.readyEvaluate, (event, rules: unknown) => {
    assertTrusted(event)
    return ready.evaluate(parseReadyRules(rules))
  })
  watchlistService = new WatchlistService(
    join(app.getPath('userData'), 'watchlist.json'),
    brokerService,
    (state) => {
      watchMarket?.setSymbols(state.stocks.map((stock) => stock.symbol))
      watchMarket?.setCandidates(todayCandidates(state))
      ready.watchlistChanged()
      if (mainWindow && !mainWindow.webContents.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.watchChanged, state)
    },
    undefined,
    ready.gate,
  )
  await watchlistService.initialize()
  watchLoaded = true
  keepAwake()
  ready.start()
  ipcMain.handle(IPC_CHANNELS.watchState, (event) => {
    assertTrusted(event)
    return watchlistService?.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.rationaleHistory, (event, symbol: unknown) => {
    assertTrusted(event)
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{6}$/.test(symbol))
      throw new Error('종목코드를 확인해 주세요.')
    return watchlistService?.rationaleHistory(symbol) ?? []
  })
  ipcMain.handle(IPC_CHANNELS.watchCommand, (event, value: unknown) => {
    assertTrusted(event)
    return watchlistService?.command(parseWatchCommand(value))
  })
  ipcMain.handle(IPC_CHANNELS.chatState, (event) => {
    assertTrusted(event)
    return chatService.snapshot()
  })
  ipcMain.handle(IPC_CHANNELS.chatCommand, (event, value: unknown) => {
    assertTrusted(event)
    return chatService.command(parseCommand(value))
  })

  createWindow()
  void agentManager
    .refresh()
    .then(() => {
      news.startAnalyzer()
      ready.startAnalyzer()
      return chatService.initialize()
    })
    .catch((error: unknown) => {
      console.error(
        'Chat initialization failed:',
        error instanceof Error ? error.message : 'unknown error',
      )
    })
  app.on('activate', () => {
    createWindow()
  })
})

app.on('before-quit', (event) => {
  if (quitting || !chatService) return
  event.preventDefault()
  quitting = true
  const closingStockCache = stockCache?.dispose()
  const closingDaily = dailyService?.close()
  void chatService
    .dispose()
    .then(() => watchlistService?.dispose())
    .then(() => newsService?.dispose())
    .then(() => readyService?.dispose())
    .then(() => alertCenter?.dispose())
    .then(() => alertWindow?.dispose())
    .then(() => chartRenderer?.dispose())
    .then(() => {
      globalMarket?.dispose()
      return Promise.all([watchMarket?.dispose(), accountMonitor?.dispose()]).then(() =>
        forceSellGuard?.dispose(),
      )
    })
    .then(() => closingStockCache)
    .then(() => closingDaily)
    .then(() => agentManager.dispose())
    .then(() => brokerBridge.close())
    .then(() => {
      realtimeMarket?.dispose()
      return brokerService.dispose()
    })
    .then(() => widgetService.flush())
    .catch(() => {})
    .finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
