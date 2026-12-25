import { contextBridge, ipcRenderer } from 'electron'
import type { AgentSetupState } from '../shared/agents'
import type { AlertState, AlertTarget } from '../shared/alerts'
import type { BrokerState } from '../shared/broker'
import { type ChatState, type DesktopAPI, IPC_CHANNELS } from '../shared/desktop'
import type { ForceSellState } from '../shared/force-sell'
import type { GlobalMarketState, WatchMarketState } from '../shared/market-context'
import type { NewsState } from '../shared/news'
import type { ReadyState } from '../shared/ready'
import type { LiveMarketState } from '../shared/realtime'
import type { StockCacheState } from '../shared/stock-cache'
import type { TradingSettings } from '../shared/trading-settings'
import type { BrowserState } from '../shared/visualization'
import type { WatchState } from '../shared/watchlist'
import { isWidgetKind, type WidgetState } from '../shared/widgets'

// A notification click can arrive while a reopened window is still mounting; keep it until the
// app subscribes.
let pendingNewsOpen: number | undefined
const newsOpenListeners = new Set<(id: number) => void>()
ipcRenderer.on(IPC_CHANNELS.newsOpen, (_event, id: unknown) => {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return
  if (!newsOpenListeners.size) pendingNewsOpen = id
  for (const listener of newsOpenListeners) listener(id)
})

// An alert opened from the stack or a notification, likewise kept until the app subscribes.
let pendingAlertOpen: AlertTarget | undefined
const alertOpenListeners = new Set<(target: AlertTarget) => void>()
ipcRenderer.on(IPC_CHANNELS.alertOpen, (_event, target: AlertTarget) => {
  if (!target || typeof target !== 'object' || typeof target.type !== 'string') return
  if (!alertOpenListeners.size) pendingAlertOpen = target
  for (const listener of alertOpenListeners) listener(target)
})

const desktop: DesktopAPI = {
  browser: (command) => ipcRenderer.invoke(IPC_CHANNELS.browserCommand, command),
  onBrowser: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: BrowserState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.browserChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.browserChanged, handler)
  },
  registerArtifact: (source, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.artifactRegister, source, options),
  releaseArtifact: (url) => ipcRenderer.invoke(IPC_CHANNELS.artifactRelease, url),
  getDailyBars: (query) => ipcRenderer.invoke(IPC_CHANNELS.dailyBars, query),
  getCollectionStatus: () => ipcRenderer.invoke(IPC_CHANNELS.collectionStatus),
  getStockCache: () => ipcRenderer.invoke(IPC_CHANNELS.stockCacheState),
  setStockCacheEnabled: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.stockCacheEnabled, enabled),
  setStockCacheInterval: (minutes) => ipcRenderer.invoke(IPC_CHANNELS.stockCacheInterval, minutes),
  setStockCacheIntervalSeconds: (seconds) =>
    ipcRenderer.invoke(IPC_CHANNELS.stockCacheIntervalSeconds, seconds),
  getStockQuote: (code) => ipcRenderer.invoke(IPC_CHANNELS.stockQuote, code),
  getStockQuotes: (symbols) => ipcRenderer.invoke(IPC_CHANNELS.stockQuotes, symbols),
  onStockCache: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: StockCacheState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.stockCacheChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.stockCacheChanged, handler)
  },
  subscribeMarket: (selection) => ipcRenderer.invoke(IPC_CHANNELS.liveSubscribe, selection),
  onLiveMarket: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: LiveMarketState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.liveChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.liveChanged, handler)
  },
  getTradingState: (symbol) => ipcRenderer.invoke(IPC_CHANNELS.brokerTrading, symbol),
  submitOrder: (order) => ipcRenderer.invoke(IPC_CHANNELS.brokerOrder, order),
  submitApiOrder: (order) => ipcRenderer.invoke(IPC_CHANNELS.brokerApiOrder, order),
  getRationaleHistory: (symbol) => ipcRenderer.invoke(IPC_CHANNELS.rationaleHistory, symbol),
  getWatchState: () => ipcRenderer.invoke(IPC_CHANNELS.watchState),
  manageWatch: (command) => ipcRenderer.invoke(IPC_CHANNELS.watchCommand, command),
  onWatchState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WatchState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.watchChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.watchChanged, handler)
  },
  getWatchMarket: () => ipcRenderer.invoke(IPC_CHANNELS.watchMarketState),
  getAccountSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.accountSnapshot),
  onWatchMarket: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WatchMarketState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.watchMarketChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.watchMarketChanged, handler)
  },
  getGlobalMarket: () => ipcRenderer.invoke(IPC_CHANNELS.globalMarketState),
  onGlobalMarket: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: GlobalMarketState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.globalMarketChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.globalMarketChanged, handler)
  },
  previewContext: (mode) => ipcRenderer.invoke(IPC_CHANNELS.contextPreview, mode),
  getWatchMinutes: (code, series) => ipcRenderer.invoke(IPC_CHANNELS.watchMinutes, code, series),
  getTradingSettings: () => ipcRenderer.invoke(IPC_CHANNELS.tradingSettings),
  setTradingSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.tradingSettingsSet, settings),
  onTradingSettings: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: TradingSettings) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.tradingSettingsChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.tradingSettingsChanged, handler)
  },
  getForceSell: () => ipcRenderer.invoke(IPC_CHANNELS.forceSellState),
  onForceSell: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ForceSellState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.forceSellChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.forceSellChanged, handler)
  },
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo),
  openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),
  getChatState: () => ipcRenderer.invoke(IPC_CHANNELS.chatState),
  chat: (command) => ipcRenderer.invoke(IPC_CHANNELS.chatCommand, command),
  onChatState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ChatState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.chatChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.chatChanged, handler)
  },
  getAgentSetup: () => ipcRenderer.invoke(IPC_CHANNELS.agentSetup),
  manageAgent: (command) => ipcRenderer.invoke(IPC_CHANNELS.agentCommand, command),
  onAgentSetup: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AgentSetupState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.agentsChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.agentsChanged, handler)
  },
  getBrokerState: () => ipcRenderer.invoke(IPC_CHANNELS.brokerState),
  manageBroker: (command) => ipcRenderer.invoke(IPC_CHANNELS.brokerCommand, command),
  onBrokerState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: BrokerState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.brokerChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.brokerChanged, handler)
  },
  queryBroker: (query) => ipcRenderer.invoke(IPC_CHANNELS.brokerQuery, query),
  getWidgetState: () => ipcRenderer.invoke(IPC_CHANNELS.widgetState),
  manageWidget: (command) => ipcRenderer.invoke(IPC_CHANNELS.widgetCommand, command),
  onWidgetState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WidgetState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.widgetsChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.widgetsChanged, handler)
  },
  onOpenSettings: (listener) => {
    const handler = () => listener()
    ipcRenderer.on(IPC_CHANNELS.openSettings, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.openSettings, handler)
  },
  getNewsState: () => ipcRenderer.invoke(IPC_CHANNELS.newsState),
  manageNews: (command) => ipcRenderer.invoke(IPC_CHANNELS.newsCommand, command),
  onNewsState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: NewsState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.newsChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.newsChanged, handler)
  },
  getOlderNews: (before) => ipcRenderer.invoke(IPC_CHANNELS.newsOlder, before),
  getNewsModels: (agentId, config) => ipcRenderer.invoke(IPC_CHANNELS.newsModels, agentId, config),
  onNewsOpen: (listener) => {
    newsOpenListeners.add(listener)
    if (pendingNewsOpen !== undefined) {
      const id = pendingNewsOpen
      pendingNewsOpen = undefined
      listener(id)
    }
    return () => newsOpenListeners.delete(listener)
  },
  getReadyState: () => ipcRenderer.invoke(IPC_CHANNELS.readyState),
  manageReady: (command) => ipcRenderer.invoke(IPC_CHANNELS.readyCommand, command),
  onReadyState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ReadyState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.readyChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.readyChanged, handler)
  },
  getReadyModels: (agentId, config) =>
    ipcRenderer.invoke(IPC_CHANNELS.readyModels, agentId, config),
  previewReadyPrompt: (symbol) => ipcRenderer.invoke(IPC_CHANNELS.readyPreview, symbol),
  checkReady: (symbol) => ipcRenderer.invoke(IPC_CHANNELS.readyCheck, symbol),
  evaluateReadyRules: (rules) => ipcRenderer.invoke(IPC_CHANNELS.readyEvaluate, rules),
  getAlertState: () => ipcRenderer.invoke(IPC_CHANNELS.alertState),
  manageAlerts: (command) => ipcRenderer.invoke(IPC_CHANNELS.alertCommand, command),
  onAlertState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AlertState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.alertChanged, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.alertChanged, handler)
  },
  getTelegramChats: () => ipcRenderer.invoke(IPC_CHANNELS.alertChats),
  resizeAlerts: (height) => ipcRenderer.send(IPC_CHANNELS.alertResize, height),
  onAlertOpen: (listener) => {
    alertOpenListeners.add(listener)
    if (pendingAlertOpen !== undefined) {
      const target = pendingAlertOpen
      pendingAlertOpen = undefined
      listener(target)
    }
    return () => alertOpenListeners.delete(listener)
  },
  onRevealWidget: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, kind: unknown) => {
      if (isWidgetKind(kind)) listener(kind)
    }
    ipcRenderer.on(IPC_CHANNELS.revealWidget, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.revealWidget, handler)
  },
}

contextBridge.exposeInMainWorld('desktop', desktop)
