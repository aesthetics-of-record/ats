/**
 * App alerts: one item per event (a ready-stock anomaly, an AI analysis, a 급등일보 post, a forced
 * sell). Each is delivered to the outputs its kind is routed to and stays unconfirmed, and on
 * screen where the output allows, until the user confirms it.
 */

export const ALERT_KINDS = ['signal', 'analysis', 'news', 'forceSell'] as const
/** Kinds the user routes; `test` always goes to the output being tested. */
export type RoutedAlertKind = (typeof ALERT_KINDS)[number]
export type AlertKind = RoutedAlertKind | 'test'
export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  signal: '준비된 종목 특이점',
  analysis: '준비된 종목 AI 분석',
  news: '급등일보',
  forceSell: '강제 매도',
  test: '테스트',
}
export const ALERT_KIND_HINTS: Record<RoutedAlertKind, string> = {
  signal: '분봉 거래량 급증·거래대금 집중·급등락 감지',
  analysis: '주기 분석 결과 중 알림 기준에 든 종목',
  news: '새 글의 AI 분석이 끝났을 때',
  forceSell: '매매원칙 위반 매수를 앱이 매도했을 때',
}

export const CHANNEL_IDS = ['slack', 'discord', 'telegram'] as const
export type ChannelId = (typeof CHANNEL_IDS)[number]
export const ALERT_OUTPUTS = ['desktop', 'sticky', ...CHANNEL_IDS] as const
export type AlertOutput = (typeof ALERT_OUTPUTS)[number]
export const ALERT_OUTPUT_LABELS: Record<AlertOutput, string> = {
  desktop: '시스템 알림',
  sticky: '고정 알림',
  slack: 'Slack',
  discord: 'Discord',
  telegram: 'Telegram',
}
export const CHANNEL_LABELS: Record<ChannelId, string> = {
  slack: 'Slack',
  discord: 'Discord',
  telegram: 'Telegram',
}

/** What opening an alert shows in the app. */
export type AlertTarget =
  | { type: 'stock'; symbol: string; name: string }
  | { type: 'ready'; symbol?: string }
  | { type: 'news'; id: number }
  | { type: 'settings'; section: 'alerts' | 'ready' | 'principles' }
  /** The alert list itself. */
  | { type: 'alerts' }

export interface AlertDelivery {
  ok: boolean
  at: string
  error?: string
}
export interface AlertItem {
  id: string
  kind: AlertKind
  title: string
  subtitle?: string
  body: string
  createdAt: string
  /** When the user confirmed it; unconfirmed alerts stay in the sticky stack. */
  ackAt?: string
  /** Shown in the always-on-top stack until confirmed. */
  sticky: boolean
  /** Rising, falling or cautionary colour accent. */
  tone?: 'up' | 'down' | 'warn' | 'info'
  symbol?: string
  target?: AlertTarget
  deliveries: Partial<Record<AlertOutput, AlertDelivery>>
}
/** What a service hands to the alert center. */
export interface AlertInput {
  kind: AlertKind
  title: string
  subtitle?: string
  body: string
  tone?: AlertItem['tone']
  symbol?: string
  target?: AlertTarget
  /** No sound for this alert even when sounds are on. */
  silent?: boolean
  /** Deliver only to these outputs, ignoring the routes (tests). */
  only?: AlertOutput[]
}

export const STICKY_POSITIONS = ['top-right', 'bottom-right', 'top-left', 'bottom-left'] as const
export type StickyPosition = (typeof STICKY_POSITIONS)[number]
export const STICKY_POSITION_LABELS: Record<StickyPosition, string> = {
  'top-right': '오른쪽 위',
  'bottom-right': '오른쪽 아래',
  'top-left': '왼쪽 위',
  'bottom-left': '왼쪽 아래',
}
export const RENOTIFY_MINUTES = [0, 1, 3, 5, 10, 30] as const
export const ALERT_HISTORY_LIMIT = 300
/** Alerts shown at once in the sticky stack; the rest are counted. */
export const STICKY_VISIBLE = 5

export type AlertRoutes = Record<RoutedAlertKind, Record<AlertOutput, boolean>>
export interface AlertSettings {
  /** Operating-system notifications. */
  desktop: { enabled: boolean; sound: boolean }
  /** The app's own always-on-top stack that stays until each alert is confirmed. */
  sticky: { enabled: boolean; position: StickyPosition }
  /** Repeat the system notification of unconfirmed sticky alerts this often; 0 turns it off. */
  renotifyMinutes: number
  /**
   * Stock alerts sent to chat channels carry daily, monthly and 3-minute chart images and
   * trade-value lines.
   */
  charts: boolean
  routes: AlertRoutes
}
export function defaultAlertSettings(): AlertSettings {
  const row = (desktop: boolean, sticky: boolean, external: boolean) => ({
    desktop,
    sticky,
    slack: external,
    discord: external,
    telegram: external,
  })
  return {
    desktop: { enabled: true, sound: true },
    sticky: { enabled: true, position: 'top-right' },
    renotifyMinutes: 0,
    charts: true,
    routes: {
      signal: row(true, true, true),
      analysis: row(true, true, true),
      news: row(true, false, false),
      forceSell: row(true, true, true),
    },
  }
}

/** Connection of one external channel, without its secret. */
export interface ChannelStatus {
  id: ChannelId
  /** Send alerts to it. */
  enabled: boolean
  /** A webhook URL or bot token is stored. */
  configured: boolean
  /** Last characters of the stored secret, to tell connections apart. */
  hint?: string
  /** Telegram bot username or similar, learned when connecting. */
  label?: string
  /** Telegram chat that receives the alerts. */
  chatId?: string
  chatTitle?: string
  lastOkAt?: string
  lastError?: string
  lastErrorAt?: string
  /** Slack only: the bot that uploads chart images (a webhook cannot carry files). */
  bot?: SlackBotStatus
}

/** The Slack bot used for chart images, without its token. */
export interface SlackBotStatus {
  /** Last characters of the bot token. */
  hint: string
  /** Bot and workspace names, learned when connecting. */
  label?: string
  /** Channel the images are posted to. */
  channelId: string
  lastOkAt?: string
  lastError?: string
  lastErrorAt?: string
}

export interface DesktopAlertStatus {
  supported: boolean
  platform: string
  /** Unsigned development builds cannot post macOS notifications. */
  packaged: boolean
  /** Result of the most recent system notification. */
  last?: AlertDelivery
}

export interface AlertState {
  revision: number
  settings: AlertSettings
  channels: Record<ChannelId, ChannelStatus>
  /** Newest first. */
  items: AlertItem[]
  unacked: number
  desktop: DesktopAlertStatus
  /** Channel secrets need the OS secure storage. */
  secureStorage: boolean
}

export type AlertSettingsPatch = {
  desktop?: Partial<AlertSettings['desktop']>
  sticky?: Partial<AlertSettings['sticky']>
  renotifyMinutes?: number
  charts?: boolean
  routes?: Partial<Record<RoutedAlertKind, Partial<Record<AlertOutput, boolean>>>>
}

export type AlertCommand =
  | { type: 'settings'; settings: AlertSettingsPatch }
  | { type: 'ack'; id: string }
  /** Confirm everything, or only what the always-on-top stack shows. */
  | { type: 'ack-all'; sticky?: boolean }
  /** Confirm the alert and show what it is about in the main window. */
  | { type: 'open'; id: string }
  /** Delete confirmed alerts from the history. */
  | { type: 'clear' }
  /** Store a channel secret (webhook URL or bot token) and connect it. */
  | { type: 'connect'; channel: ChannelId; secret: string; chatId?: string }
  | { type: 'channel'; channel: ChannelId; enabled?: boolean; chatId?: string; chatTitle?: string }
  | { type: 'disconnect'; channel: ChannelId }
  /** Connect the Slack bot that posts chart images to a channel. */
  | { type: 'slack-bot'; token: string; channelId: string }
  | { type: 'slack-bot-disconnect' }
  | { type: 'test'; output: AlertOutput }
  | { type: 'system-settings' }

/** A Telegram chat that recently wrote to the bot, offered when picking the alert target. */
export interface TelegramChat {
  id: string
  title: string
  type: string
}

const ID = /^[\w-]{1,64}$/
const bool = (value: unknown, message: string) => {
  if (typeof value !== 'boolean') throw new Error(message)
  return value
}
const isChannel = (value: unknown): value is ChannelId => CHANNEL_IDS.includes(value as ChannelId)
const isOutput = (value: unknown): value is AlertOutput =>
  ALERT_OUTPUTS.includes(value as AlertOutput)

/** Telegram chat ids are signed integers; channels may also be addressed as `@name`. */
export function parseChatId(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!/^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(text))
    throw new Error('텔레그램 채팅 ID를 확인해 주세요. 숫자 ID 또는 @채널이름입니다.')
  return text
}

/** Slack channel ids: C… (public), G… (private, older) or D… (direct message). */
export function parseSlackChannelId(value: unknown) {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!/^[CGD][A-Z0-9]{8,20}$/.test(text))
    throw new Error(
      'Slack 채널 ID를 확인해 주세요. 채널 이름을 누르면 맨 아래에 보이는 C로 시작하는 ID입니다.',
    )
  return text
}

export function parseAlertSettings(value: unknown): AlertSettingsPatch {
  const message = '알림 설정을 확인해 주세요.'
  if (!value || typeof value !== 'object') throw new Error(message)
  const input = value as Record<string, unknown>
  const output: AlertSettingsPatch = {}
  if (input.desktop !== undefined) {
    const desktop = input.desktop as Record<string, unknown> | null
    if (!desktop || typeof desktop !== 'object') throw new Error(message)
    output.desktop = {}
    if (desktop.enabled !== undefined) output.desktop.enabled = bool(desktop.enabled, message)
    if (desktop.sound !== undefined) output.desktop.sound = bool(desktop.sound, message)
  }
  if (input.sticky !== undefined) {
    const sticky = input.sticky as Record<string, unknown> | null
    if (!sticky || typeof sticky !== 'object') throw new Error(message)
    output.sticky = {}
    if (sticky.enabled !== undefined) output.sticky.enabled = bool(sticky.enabled, message)
    if (sticky.position !== undefined) {
      if (!STICKY_POSITIONS.includes(sticky.position as StickyPosition)) throw new Error(message)
      output.sticky.position = sticky.position as StickyPosition
    }
  }
  if (input.renotifyMinutes !== undefined) {
    if (!RENOTIFY_MINUTES.some((minutes) => minutes === input.renotifyMinutes))
      throw new Error('재알림 간격을 확인해 주세요.')
    output.renotifyMinutes = Number(input.renotifyMinutes)
  }
  if (input.charts !== undefined) output.charts = bool(input.charts, message)
  if (input.routes !== undefined) {
    const routes = input.routes as Record<string, unknown> | null
    if (!routes || typeof routes !== 'object') throw new Error(message)
    output.routes = {}
    for (const [kind, row] of Object.entries(routes)) {
      if (!ALERT_KINDS.includes(kind as RoutedAlertKind) || !row || typeof row !== 'object')
        throw new Error(message)
      const parsed: Partial<Record<AlertOutput, boolean>> = {}
      for (const [target, enabled] of Object.entries(row as Record<string, unknown>)) {
        if (!isOutput(target)) throw new Error(message)
        parsed[target] = bool(enabled, message)
      }
      output.routes[kind as RoutedAlertKind] = parsed
    }
  }
  return output
}

export function mergeAlertSettings(current: AlertSettings, patch: AlertSettingsPatch) {
  const next = structuredClone(current)
  Object.assign(next.desktop, patch.desktop)
  Object.assign(next.sticky, patch.sticky)
  if (patch.renotifyMinutes !== undefined) next.renotifyMinutes = patch.renotifyMinutes
  if (patch.charts !== undefined) next.charts = patch.charts
  for (const kind of ALERT_KINDS) Object.assign(next.routes[kind], patch.routes?.[kind])
  return next
}

export function parseAlertCommand(value: unknown): AlertCommand {
  const message = '잘못된 알림 요청입니다.'
  if (!value || typeof value !== 'object') throw new Error(message)
  const command = value as Record<string, unknown>
  switch (command.type) {
    case 'ack-all':
      return { type: 'ack-all', ...(command.sticky === true ? { sticky: true } : {}) }
    case 'slack-bot':
      if (typeof command.token !== 'string' || !command.token.trim() || command.token.length > 300)
        throw new Error('Slack 봇 토큰을 확인해 주세요.')
      return {
        type: 'slack-bot',
        token: command.token.trim(),
        channelId: parseSlackChannelId(command.channelId),
      }
    case 'clear':
    case 'system-settings':
    case 'slack-bot-disconnect':
      return { type: command.type }
    case 'ack':
    case 'open':
      if (typeof command.id !== 'string' || !ID.test(command.id)) throw new Error(message)
      return { type: command.type, id: command.id }
    case 'settings':
      return { type: 'settings', settings: parseAlertSettings(command.settings) }
    case 'test':
      if (!isOutput(command.output)) throw new Error(message)
      return { type: 'test', output: command.output }
    case 'disconnect':
      if (!isChannel(command.channel)) throw new Error(message)
      return { type: 'disconnect', channel: command.channel }
    case 'connect': {
      if (
        !isChannel(command.channel) ||
        typeof command.secret !== 'string' ||
        !command.secret.trim() ||
        command.secret.length > 500
      )
        throw new Error('연결 정보를 확인해 주세요.')
      return {
        type: 'connect',
        channel: command.channel,
        secret: command.secret.trim(),
        ...(command.chatId ? { chatId: parseChatId(command.chatId) } : {}),
      }
    }
    case 'channel': {
      if (!isChannel(command.channel)) throw new Error(message)
      const title = command.chatTitle
      if (title !== undefined && (typeof title !== 'string' || title.length > 200))
        throw new Error(message)
      return {
        type: 'channel',
        channel: command.channel,
        ...(command.enabled !== undefined ? { enabled: bool(command.enabled, message) } : {}),
        ...(command.chatId !== undefined ? { chatId: parseChatId(command.chatId) } : {}),
        ...(title !== undefined ? { chatTitle: title } : {}),
      }
    }
    default:
      throw new Error(message)
  }
}

/** Outputs an alert goes to: its routes filtered by what is switched on and connected. */
export function alertOutputs(
  settings: AlertSettings,
  channels: Record<ChannelId, Pick<ChannelStatus, 'enabled' | 'configured' | 'chatId'>>,
  input: Pick<AlertInput, 'kind' | 'only'>,
): AlertOutput[] {
  if (input.only) return [...input.only]
  if (input.kind === 'test') return []
  const route = settings.routes[input.kind]
  return ALERT_OUTPUTS.filter((output) => {
    if (!route[output]) return false
    if (output === 'desktop') return settings.desktop.enabled
    if (output === 'sticky') return settings.sticky.enabled
    const channel = channels[output]
    return channel.enabled && channel.configured && (output !== 'telegram' || !!channel.chatId)
  })
}

/** Alerts the always-on-top stack shows: unconfirmed sticky ones, newest first. */
export function pendingSticky(settings: AlertSettings, items: AlertItem[]) {
  return items.filter(
    (item) => item.sticky && !item.ackAt && (settings.sticky.enabled || item.kind === 'test'),
  )
}

/** Plain-text lines of an alert, as sent to chat services. */
export function alertLines(item: Pick<AlertItem, 'title' | 'subtitle' | 'body'>) {
  return [item.title, item.subtitle, item.body].filter((line): line is string => Boolean(line))
}
