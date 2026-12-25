import type { AccountSnapshot } from './account'
import type { AgentId, AgentSetupCommand, AgentSetupState } from './agents'
import type { AlertCommand, AlertState, AlertTarget, TelegramChat } from './alerts'
import type { ApprovalMode, ApprovalRecord } from './approvals'
import type { ArtifactOptions } from './artifact-runtime'
import type { BrokerCommand, BrokerQuery, BrokerResult, BrokerState } from './broker'
import type { DailyQuery, DailyResult } from './daily-bars'
import type { ForceSellState } from './force-sell'
import type {
  ContextMode,
  ContextPreview,
  GlobalMarketState,
  MinuteHistory,
  MinuteSeries,
  WatchMarketState,
} from './market-context'
import type { ModelConfig } from './models'
import type { NewsCommand, NewsMessage, NewsState } from './news'
import type { ApiOrder, OrderReceipt, TradeCommand, TradingState } from './orders'
import type { RationaleRecord } from './rationale'
import type { ReadyCheck, ReadyCommand, ReadyPromptPreview, ReadyRules, ReadyState } from './ready'
import type { LiveMarketState, LiveSelection } from './realtime'
import type { StockCacheState, StockQuoteResult, StockQuotesResult } from './stock-cache'
import type { CollectionStatus } from './stock-fundamentals'
import type { TradingSettings, TradingSettingsInput } from './trading-settings'
import type { BrowserCommand, BrowserState } from './visualization'
import type { WatchCommand, WatchState } from './watchlist'
import type { WidgetCommand, WidgetKind, WidgetState } from './widgets'

export const IPC_CHANNELS = {
  browserCommand: 'preview:browser',
  browserChanged: 'preview:changed',
  artifactRegister: 'preview:artifact',
  artifactRelease: 'preview:release',
  dailyBars: 'stocks:daily-bars',
  collectionStatus: 'stocks:collection-status',
  stockCacheState: 'stocks:cache-state',
  stockCacheChanged: 'stocks:cache-changed',
  stockCacheEnabled: 'stocks:cache-enabled',
  stockCacheInterval: 'stocks:cache-interval',
  stockCacheIntervalSeconds: 'stocks:cache-interval-seconds',
  stockQuote: 'stocks:quote',
  stockQuotes: 'stocks:quotes',
  liveSubscribe: 'market:subscribe',
  liveChanged: 'market:changed',
  watchState: 'watch:state',
  watchCommand: 'watch:command',
  rationaleHistory: 'watch:rationale-history',
  watchChanged: 'watch:changed',
  watchMarketState: 'watch:market-state',
  watchMarketChanged: 'watch:market-changed',
  globalMarketState: 'market:global-state',
  globalMarketChanged: 'market:global-changed',
  contextPreview: 'watch:context-preview',
  watchMinutes: 'watch:minutes',
  accountSnapshot: 'account:snapshot',
  tradingSettings: 'trading:settings',
  tradingSettingsSet: 'trading:settings-set',
  tradingSettingsChanged: 'trading:settings-changed',
  forceSellState: 'trading:force-sell',
  forceSellChanged: 'trading:force-sell-changed',
  getAppInfo: 'app:get-info',
  openExternal: 'app:open-external',
  chatState: 'chat:state',
  chatCommand: 'chat:command',
  chatChanged: 'chat:changed',
  agentSetup: 'agents:state',
  agentCommand: 'agents:command',
  agentsChanged: 'agents:changed',
  brokerState: 'broker:state',
  brokerCommand: 'broker:command',
  brokerChanged: 'broker:changed',
  brokerQuery: 'broker:query',
  brokerOrder: 'broker:order',
  brokerApiOrder: 'broker:api-order',
  brokerTrading: 'broker:trading',
  widgetState: 'widgets:state',
  widgetCommand: 'widgets:command',
  widgetsChanged: 'widgets:changed',
  openSettings: 'app:settings',
  revealWidget: 'widgets:reveal',
  newsState: 'news:state',
  newsCommand: 'news:command',
  newsChanged: 'news:changed',
  newsOlder: 'news:older',
  newsModels: 'news:models',
  /** Main → renderer: a notification was clicked; show that post in 급등일보. */
  newsOpen: 'news:open',
  readyState: 'ready:state',
  readyCommand: 'ready:command',
  readyChanged: 'ready:changed',
  readyModels: 'ready:models',
  readyPreview: 'ready:preview',
  readyCheck: 'ready:check',
  readyEvaluate: 'ready:evaluate',
  alertState: 'alerts:state',
  alertCommand: 'alerts:command',
  alertChanged: 'alerts:changed',
  alertChats: 'alerts:telegram-chats',
  /** Alert stack window → main: its content height. */
  alertResize: 'alerts:resize',
  /** Main → renderer: an alert was opened; show what it is about. */
  alertOpen: 'alerts:open',
} as const

export interface AppInfo {
  name: string
  version: string
  platform: string
  electron: string
  chrome: string
  node: string
}

export interface DesktopAPI {
  browser: (command: BrowserCommand) => Promise<BrowserState>
  onBrowser: (listener: (state: BrowserState) => void) => () => void
  registerArtifact: (source: string, options?: ArtifactOptions) => Promise<string>
  releaseArtifact: (url: string) => Promise<void>
  getDailyBars: (query: DailyQuery) => Promise<DailyResult>
  getCollectionStatus: () => Promise<CollectionStatus>
  getStockCache: () => Promise<StockCacheState>
  setStockCacheEnabled: (enabled: boolean) => Promise<StockCacheState>
  setStockCacheInterval: (minutes: number) => Promise<StockCacheState>
  setStockCacheIntervalSeconds: (seconds: number) => Promise<StockCacheState>
  getStockQuote: (code: string) => Promise<StockQuoteResult>
  getStockQuotes: (symbols: string[]) => Promise<StockQuotesResult>
  onStockCache: (listener: (state: StockCacheState) => void) => () => void
  subscribeMarket: (selection: LiveSelection | null) => Promise<LiveMarketState | undefined>
  onLiveMarket: (listener: (state: LiveMarketState) => void) => () => void
  getTradingState: (symbol: string) => Promise<TradingState>
  submitOrder: (order: TradeCommand) => Promise<OrderReceipt>
  submitApiOrder: (order: ApiOrder) => Promise<OrderReceipt>
  getRationaleHistory: (symbol: string) => Promise<RationaleRecord[]>
  getWatchState: () => Promise<WatchState>
  manageWatch: (command: WatchCommand) => Promise<void>
  onWatchState: (listener: (state: WatchState) => void) => () => void
  getWatchMarket: () => Promise<WatchMarketState>
  onWatchMarket: (listener: (state: WatchMarketState) => void) => () => void
  getGlobalMarket: () => Promise<GlobalMarketState>
  onGlobalMarket: (listener: (state: GlobalMarketState) => void) => () => void
  previewContext: (mode: ContextMode) => Promise<ContextPreview>
  getWatchMinutes: (code: string, series: MinuteSeries) => Promise<MinuteHistory>
  /** Holdings, today's executions and open orders stored every 10 seconds (no Kiwoom call). */
  getAccountSnapshot: () => Promise<AccountSnapshot | undefined>
  getTradingSettings: () => Promise<TradingSettings>
  setTradingSettings: (settings: TradingSettingsInput) => Promise<TradingSettings>
  onTradingSettings: (listener: (state: TradingSettings) => void) => () => void
  /** Today's judged buys and forced market sells. */
  getForceSell: () => Promise<ForceSellState | undefined>
  onForceSell: (listener: (state: ForceSellState) => void) => () => void
  getAppInfo: () => Promise<AppInfo>
  openExternal: (url: string) => Promise<void>
  getChatState: () => Promise<ChatState>
  chat: (command: ChatCommand) => Promise<void>
  onChatState: (listener: (state: ChatState) => void) => () => void
  getAgentSetup: () => Promise<AgentSetupState>
  manageAgent: (command: AgentSetupCommand) => Promise<void>
  onAgentSetup: (listener: (state: AgentSetupState) => void) => () => void
  getBrokerState: () => Promise<BrokerState>
  manageBroker: (command: BrokerCommand) => Promise<void>
  onBrokerState: (listener: (state: BrokerState) => void) => () => void
  queryBroker: (query: BrokerQuery) => Promise<BrokerResult>
  getWidgetState: () => Promise<WidgetState>
  manageWidget: (command: WidgetCommand) => Promise<void>
  onWidgetState: (listener: (state: WidgetState) => void) => () => void
  onOpenSettings: (listener: () => void) => () => void
  onRevealWidget: (listener: (kind: WidgetKind) => void) => () => void
  /** 급등일보 Telegram mirror and AI analyses. */
  getNewsState: () => Promise<NewsState | undefined>
  manageNews: (command: NewsCommand) => Promise<void>
  onNewsState: (listener: (state: NewsState) => void) => () => void
  getOlderNews: (before: number) => Promise<{ messages: NewsMessage[]; hasOlder: boolean }>
  /** Starts the analysis agent if needed and returns the model options it offers. */
  getNewsModels: (agentId: AgentId, config: Record<string, string>) => Promise<ModelConfig[]>
  /** A clicked 급등일보 notification, with the post id; replays one that arrived before subscribing. */
  onNewsOpen: (listener: (id: number) => void) => () => void
  /** Ready-list rules, anomaly monitor and scheduled AI analysis. */
  getReadyState: () => Promise<ReadyState | undefined>
  manageReady: (command: ReadyCommand) => Promise<void>
  onReadyState: (listener: (state: ReadyState) => void) => () => void
  getReadyModels: (agentId: AgentId, config: Record<string, string>) => Promise<ModelConfig[]>
  /** The prompt an analysis of a ready stock would send now. */
  previewReadyPrompt: (symbol?: string) => Promise<ReadyPromptPreview>
  /** Judges any stock against the registration rules. */
  checkReady: (symbol: string) => Promise<ReadyCheck>
  /** Judges the listed stocks and candidates against rules that are not saved yet. */
  evaluateReadyRules: (rules: ReadyRules) => Promise<Record<string, ReadyCheck>>
  /** Alerts, their routing and the chat channels they are sent to. */
  getAlertState: () => Promise<AlertState | undefined>
  manageAlerts: (command: AlertCommand) => Promise<void>
  onAlertState: (listener: (state: AlertState) => void) => () => void
  /** Chats that recently wrote to the connected Telegram bot. */
  getTelegramChats: () => Promise<TelegramChat[]>
  /** The alert stack window reports its content height. */
  resizeAlerts: (height: number) => void
  /** An opened alert's target; replays one that arrived before subscribing. */
  onAlertOpen: (listener: (target: AlertTarget) => void) => () => void
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: string
  status: 'complete' | 'streaming' | 'cancelled' | 'error'
  error?: string
  approvals?: ApprovalRecord[]
  tools?: ChatTool[]
  activity?: ChatActivity[]
  /** Labels of the reference context ATS attached to this user message. */
  context?: string[]
}

export interface ChatTool {
  id: string
  title: string
  status: string
  kind?: string
  input?: unknown
}
export type ChatActivity =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string }
  | { type: 'approval'; id: string }

export interface ChatRoom {
  agentId?: AgentId
  id: string
  title: string
  updatedAt: string
  sessionId?: string
  model?: string
  modelOptions?: ModelConfig[]
  account?: string
  messages: ChatMessage[]
}

export interface ChatState {
  approvalMode: ApprovalMode
  agentId: AgentId
  revision: number
  connection: 'starting' | 'signed-out' | 'authenticating' | 'ready' | 'error'
  account?: string
  error?: string
  busyRoomId?: string
  configuringRoomId?: string
  preparedRoomId?: string
  loginNotice?: string
  cancelling: boolean
  rooms: ChatRoom[]
}

export type ChatCommand =
  | { type: 'select-room'; roomId: string }
  | { type: 'prepare-room'; roomId: string }
  | { type: 'set-session-config'; roomId: string; configId: string; value: string }
  | { type: 'approval-mode'; mode: ApprovalMode }
  | { type: 'resolve-approval'; requestId: string; optionId: string }
  | { type: 'select-agent'; agentId: AgentId }
  | { type: 'connect' | 'login' | 'logout' | 'cancel-login' | 'new-room' | 'cancel' }
  | { type: 'send'; roomId: string; text: string }
  | { type: 'delete-room'; roomId: string }
