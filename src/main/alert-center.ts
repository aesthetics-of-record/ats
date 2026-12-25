import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  ALERT_HISTORY_LIMIT,
  ALERT_OUTPUT_LABELS,
  type AlertCommand,
  type AlertDelivery,
  type AlertInput,
  type AlertItem,
  type AlertOutput,
  type AlertSettings,
  type AlertState,
  alertOutputs,
  CHANNEL_IDS,
  CHANNEL_LABELS,
  type ChannelId,
  type ChannelStatus,
  defaultAlertSettings,
  mergeAlertSettings,
  parseAlertSettings,
  pendingSticky,
  type SlackBotStatus,
  type StickyPosition,
  type TelegramChat,
} from '../shared/alerts.ts'
import {
  ChannelError,
  type ChannelExtras,
  discordWebhook,
  normalizeSecret,
  normalizeSlackBot,
  secretHint,
  sendChannel,
  sendSlackFiles,
  slackBot,
  telegramBot,
  telegramChats,
} from './alert-channels.ts'
import type { Cipher } from './broker/vault.ts'

export interface DesktopNotifier {
  supported: () => boolean
  platform: string
  packaged: boolean
  /** Shows a system notification and reports whether the system accepted it. */
  show: (
    item: AlertItem,
    options: { silent: boolean },
    done: (result: { ok: boolean; error?: string }) => void,
  ) => void
  /** Takes a notification off the screen and out of the notification centre. */
  remove: (id: string) => void
  openSettings: () => Promise<void>
}

export interface AlertPorts {
  file: string
  /** Encrypted channel secrets. */
  secretsFile: string
  cipher: Cipher
  desktop: DesktopNotifier
  /** Shows or hides the always-on-top stack for this many unconfirmed alerts. */
  sticky: (count: number, position: StickyPosition) => void
  /** Shows what an alert is about in the main window. */
  open: (item: AlertItem) => void
  badge?: (count: number) => void
  beep?: () => void
  /** Draws attention without taking focus (dock bounce, taskbar flash). */
  attention?: () => void
  fetcher?: typeof fetch
  /** Chart images and trade-value lines of a stock, for chat channels. */
  snapshot?: (symbol: string, name?: string) => Promise<ChannelExtras>
  /** A stock whose charts a channel test shows (a ready or watched stock). */
  sample?: () => { symbol: string; name?: string } | undefined
  changed: (state: AlertState) => void
  now?: () => number
}

type ChannelMeta = Omit<ChannelStatus, 'id' | 'configured'>
/** Stored secrets: channel webhooks/tokens and the Slack bot token for images. */
type SecretId = ChannelId | 'slackBot'

const VERSION = 1
const DESKTOP_TIMEOUT_MS = 6000
/** An alert waits at most this long for its charts before going out without them. */
const SNAPSHOT_TIMEOUT_MS = 20_000
const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text
const failed = (error: unknown) =>
  error instanceof ChannelError || error instanceof Error ? error.message : '전송 실패'

/**
 * Receives every app alert, keeps it until the user confirms it, and delivers it to the outputs
 * its kind is routed to: the system notification, the always-on-top stack, and chat channels.
 */
export class AlertCenter {
  private ports: AlertPorts
  private now: () => number
  private fetcher: typeof fetch
  private settings: AlertSettings = defaultAlertSettings()
  private items: AlertItem[] = []
  private channels = Object.fromEntries(
    CHANNEL_IDS.map((id) => [id, { enabled: false }]),
  ) as Record<ChannelId, ChannelMeta>
  private secrets: Partial<Record<SecretId, string>> = {}
  private secure = false
  private desktopLast?: AlertDelivery
  private lastNudge = 0
  private revision = 0
  private timer?: ReturnType<typeof setInterval>
  private publishTimer?: ReturnType<typeof setTimeout>
  private saveTimer?: ReturnType<typeof setTimeout>
  private saving = Promise.resolve()
  private secretSaving = Promise.resolve()
  private disposed = false

  constructor(ports: AlertPorts) {
    this.ports = ports
    this.now = ports.now ?? Date.now
    this.fetcher = ports.fetcher ?? fetch
  }

  async initialize() {
    await mkdir(dirname(this.ports.file), { recursive: true, mode: 0o700 })
    try {
      this.restore(JSON.parse(await readFile(this.ports.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        await rename(this.ports.file, `${this.ports.file}.damaged-${this.now()}`).catch(() => {})
    }
    this.secure = await this.ports.cipher.available().catch(() => false)
    try {
      const bytes = await readFile(this.ports.secretsFile)
      try {
        if (!this.secure) throw new Error('locked')
        const data = JSON.parse(await this.ports.cipher.decrypt(bytes)) as {
          secrets?: Record<string, unknown>
        }
        for (const id of CHANNEL_IDS) {
          const secret = data.secrets?.[id]
          if (typeof secret !== 'string') continue
          try {
            this.secrets[id] = normalizeSecret(id, secret)
          } catch {}
        }
        const bot = data.secrets?.slackBot
        if (typeof bot === 'string')
          try {
            this.secrets.slackBot = normalizeSlackBot(bot)
          } catch {}
      } catch {
        // Unreadable secrets leave their channels marked as needing a reconnect.
      }
    } catch {}
    this.timer = setInterval(() => this.nudge(), 15_000)
    this.timer.unref?.()
    this.sync()
  }

  private restore(data: Record<string, unknown>) {
    if (data.version !== VERSION) throw new Error('알림 저장 버전 오류')
    try {
      this.settings = mergeAlertSettings(defaultAlertSettings(), parseAlertSettings(data.settings))
    } catch {}
    const text = (value: unknown): value is string => typeof value === 'string'
    if (Array.isArray(data.items))
      this.items = (data.items as AlertItem[])
        .filter(
          (item) =>
            item &&
            text(item.id) &&
            text(item.title) &&
            text(item.body) &&
            text(item.createdAt) &&
            item.kind !== 'test',
        )
        .map((item) => ({ ...item, deliveries: item.deliveries ?? {} }))
        .slice(0, ALERT_HISTORY_LIMIT)
    const saved = (data.channels ?? {}) as Record<string, Partial<ChannelMeta> | undefined>
    for (const id of CHANNEL_IDS) {
      const meta = saved[id]
      if (!meta || typeof meta !== 'object') continue
      this.channels[id] = {
        enabled: meta.enabled === true,
        ...(text(meta.hint) ? { hint: meta.hint } : {}),
        ...(text(meta.label) ? { label: meta.label } : {}),
        ...(text(meta.chatId) ? { chatId: meta.chatId } : {}),
        ...(text(meta.chatTitle) ? { chatTitle: meta.chatTitle } : {}),
        ...(text(meta.lastOkAt) ? { lastOkAt: meta.lastOkAt } : {}),
        ...(text(meta.lastError) ? { lastError: meta.lastError } : {}),
        ...(text(meta.lastErrorAt) ? { lastErrorAt: meta.lastErrorAt } : {}),
      }
      const bot = meta.bot as Partial<SlackBotStatus> | undefined
      if (id === 'slack' && bot && typeof bot === 'object' && text(bot.hint) && text(bot.channelId))
        this.channels.slack.bot = {
          hint: bot.hint,
          channelId: bot.channelId,
          ...(text(bot.label) ? { label: bot.label } : {}),
          ...(text(bot.lastOkAt) ? { lastOkAt: bot.lastOkAt } : {}),
          ...(text(bot.lastError) ? { lastError: bot.lastError } : {}),
          ...(text(bot.lastErrorAt) ? { lastErrorAt: bot.lastErrorAt } : {}),
        }
    }
  }

  private statuses() {
    return Object.fromEntries(
      CHANNEL_IDS.map((id) => {
        const meta = this.channels[id]
        const configured = Boolean(this.secrets[id])
        // A channel that was connected but whose secret could not be decrypted.
        const lost = !configured && meta.hint
        const bot = meta.bot
        return [
          id,
          {
            id,
            ...meta,
            configured,
            ...(lost
              ? { lastError: '저장된 연결 정보를 읽지 못했습니다. 다시 연결해 주세요.' }
              : {}),
            ...(bot
              ? {
                  bot: {
                    ...bot,
                    ...(this.secrets.slackBot
                      ? {}
                      : { lastError: '저장된 봇 토큰을 읽지 못했습니다. 다시 연결해 주세요.' }),
                  },
                }
              : {}),
          },
        ]
      }),
    ) as Record<ChannelId, ChannelStatus>
  }

  private pending() {
    return pendingSticky(this.settings, this.items)
  }

  snapshot(): AlertState {
    return {
      revision: this.revision,
      settings: structuredClone(this.settings),
      channels: this.statuses(),
      items: structuredClone(this.items),
      unacked: this.items.filter((item) => !item.ackAt).length,
      desktop: {
        supported: this.ports.desktop.supported(),
        platform: this.ports.desktop.platform,
        packaged: this.ports.desktop.packaged,
        last: this.desktopLast,
      },
      secureStorage: this.secure,
    }
  }

  /** Whether an alert of this kind would currently reach anything. */
  routed(kind: AlertInput['kind']) {
    return alertOutputs(this.settings, this.statuses(), { kind }).length > 0
  }

  /** Pushes the state to windows and brings the sticky stack and badge in line with it. */
  private sync() {
    if (this.disposed) return
    this.ports.sticky(this.pending().length, this.settings.sticky.position)
    this.ports.badge?.(this.items.filter((item) => !item.ackAt).length)
    if (this.publishTimer) return
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined
      if (this.disposed) return
      this.revision++
      this.ports.changed(this.snapshot())
    }, 40)
  }

  private save() {
    if (this.disposed || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.flush()
    }, 250)
  }
  private flush() {
    const content = JSON.stringify({
      version: VERSION,
      settings: this.settings,
      items: this.items.filter((item) => item.kind !== 'test'),
      channels: this.channels,
    })
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.ports.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.ports.file}.tmp`, this.ports.file)
      })
    return this.saving
  }

  private saveSecrets() {
    const secrets = { ...this.secrets }
    const operation = this.secretSaving
      .catch(() => {})
      .then(async () => {
        if (!Object.keys(secrets).length) {
          await rm(this.ports.secretsFile, { force: true })
          return
        }
        if (!(await this.ports.cipher.available()))
          throw new Error('OS 보안 저장소를 사용할 수 없어 연결 정보를 저장하지 못했습니다.')
        const bytes = await this.ports.cipher.encrypt(JSON.stringify({ version: VERSION, secrets }))
        await writeFile(`${this.ports.secretsFile}.tmp`, bytes, { mode: 0o600 })
        await rename(`${this.ports.secretsFile}.tmp`, this.ports.secretsFile)
      })
    this.secretSaving = operation
    return operation
  }

  /** Oldest confirmed alerts go first; unconfirmed ones only when nothing else is left. */
  private trim() {
    while (this.items.length > ALERT_HISTORY_LIMIT) {
      let index = this.items.findLastIndex((item) => item.ackAt)
      if (index < 0) index = this.items.length - 1
      const [removed] = this.items.splice(index, 1)
      this.ports.desktop.remove(removed.id)
    }
  }

  // ---- Delivery ------------------------------------------------------------------------------

  /** Records an alert and delivers it. Never throws: alerts come from background work. */
  push(input: AlertInput): AlertItem {
    const at = new Date(this.now()).toISOString()
    const outputs = this.disposed ? [] : alertOutputs(this.settings, this.statuses(), input)
    const item: AlertItem = {
      id: randomUUID(),
      kind: input.kind,
      title: clip(input.title.trim() || 'ATS 알림', 140),
      ...(input.subtitle?.trim() ? { subtitle: clip(input.subtitle.trim(), 200) } : {}),
      body: clip(input.body.trim(), 1500),
      createdAt: at,
      sticky: outputs.includes('sticky'),
      ...(input.tone ? { tone: input.tone } : {}),
      ...(input.symbol ? { symbol: input.symbol } : {}),
      ...(input.target ? { target: input.target } : {}),
      deliveries: {},
    }
    if (this.disposed) return item
    this.items.unshift(item)
    this.trim()
    const sound = this.settings.desktop.sound && !input.silent
    if (outputs.includes('desktop')) this.showDesktop(item, !sound)
    else if (item.sticky && sound) this.ports.beep?.()
    if (item.sticky) {
      item.deliveries.sticky = { ok: true, at }
      this.lastNudge = this.now()
      this.ports.attention?.()
    }
    const extras = this.extras(item, outputs)
    for (const channel of CHANNEL_IDS)
      if (outputs.includes(channel)) void this.deliver(channel, item, extras).catch(() => {})
    this.save()
    this.sync()
    return item
  }

  /**
   * Charts and trade-value lines of the alert's stock, made once for every chat channel it goes
   * to. Never fails: without them the alert goes out as text.
   */
  private extras(
    item: AlertItem,
    outputs: AlertOutput[],
    force = false,
  ): Promise<ChannelExtras> | undefined {
    const snapshot = this.ports.snapshot
    if (!snapshot || !item.symbol || (!this.settings.charts && !force)) return undefined
    if (!outputs.some((output) => CHANNEL_IDS.includes(output as ChannelId))) return undefined
    const name = item.target?.type === 'stock' ? item.target.name : undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ChannelExtras>((resolve) => {
      timer = setTimeout(() => resolve({}), SNAPSHOT_TIMEOUT_MS)
      timer.unref?.()
    })
    return Promise.race([snapshot(item.symbol, name), timeout])
      .catch(() => ({}))
      .finally(() => clearTimeout(timer))
  }

  private showDesktop(item: AlertItem, silent: boolean) {
    const record = (result: { ok: boolean; error?: string }) => {
      const delivery: AlertDelivery = {
        ok: result.ok,
        at: new Date(this.now()).toISOString(),
        ...(result.error ? { error: clip(result.error, 200) } : {}),
      }
      this.desktopLast = delivery
      const current = this.items.find((entry) => entry.id === item.id)
      if (current) current.deliveries.desktop = delivery
      this.save()
      this.sync()
    }
    if (!this.ports.desktop.supported()) {
      record({ ok: false, error: '이 시스템은 알림을 지원하지 않습니다.' })
      return
    }
    let settled = false
    const done = (result: { ok: boolean; error?: string }) => {
      // A notification can report `show` more than once; a late failure still wins.
      if (settled && result.ok) return
      settled = true
      clearTimeout(timeout)
      record(result)
    }
    const timeout = setTimeout(
      () =>
        done({
          ok: false,
          error: '시스템이 알림 표시를 확인해 주지 않았습니다. 알림 권한을 확인해 주세요.',
        }),
      DESKTOP_TIMEOUT_MS,
    )
    timeout.unref?.()
    try {
      this.ports.desktop.show(item, { silent }, done)
    } catch (error) {
      done({ ok: false, error: failed(error) })
    }
  }

  /**
   * Posts a Slack alert with its images through the bot. Returns why it could not, so the
   * webhook can still deliver the text.
   */
  private async deliverSlackBot(item: AlertItem, extras: ChannelExtras) {
    const bot = this.channels.slack.bot
    const token = this.secrets.slackBot
    if (!bot || !token) return '봇이 연결되어 있지 않습니다.'
    const at = new Date(this.now()).toISOString()
    try {
      await sendSlackFiles(this.fetcher, token, bot.channelId, item, extras)
      bot.lastOkAt = at
      delete bot.lastError
      delete bot.lastErrorAt
      return undefined
    } catch (error) {
      bot.lastError = failed(error)
      bot.lastErrorAt = at
      return bot.lastError
    }
  }

  /** Sends an alert to a chat channel and records the outcome on the alert and the channel. */
  private async deliver(channel: ChannelId, item: AlertItem, pending?: Promise<ChannelExtras>) {
    const secret = this.secrets[channel]
    const meta = this.channels[channel]
    let delivery: AlertDelivery
    try {
      if (!secret) throw new ChannelError(`${CHANNEL_LABELS[channel]}가 연결되어 있지 않습니다.`)
      // A copy: the same charts go to every channel, each adding its own notes.
      const extras: ChannelExtras = { ...((await pending) ?? {}) }
      let sent = false
      // A Slack webhook cannot carry files: images go through the bot when one is connected.
      if (channel === 'slack' && extras.images?.length && meta.bot && this.secrets.slackBot) {
        const problem = await this.deliverSlackBot(item, extras)
        if (problem) {
          extras.lines = [...(extras.lines ?? []), `(차트 이미지를 보내지 못했습니다: ${problem})`]
        } else sent = true
      }
      if (!sent) await sendChannel(this.fetcher, channel, secret, meta.chatId, item, extras)
      delivery = { ok: true, at: new Date(this.now()).toISOString() }
      meta.lastOkAt = delivery.at
      delete meta.lastError
      delete meta.lastErrorAt
    } catch (error) {
      delivery = { ok: false, at: new Date(this.now()).toISOString(), error: failed(error) }
      meta.lastError = delivery.error
      meta.lastErrorAt = delivery.at
    }
    const current = this.items.find((entry) => entry.id === item.id)
    if (current) current.deliveries[channel] = delivery
    this.save()
    this.sync()
    if (!delivery.ok) throw new ChannelError(delivery.error ?? '전송 실패')
  }

  /** Repeats the system notification of alerts that are still waiting to be confirmed. */
  private nudge() {
    const minutes = this.settings.renotifyMinutes
    if (this.disposed || !minutes) return
    const waiting = this.pending().filter((item) => item.kind !== 'test')
    const now = this.now()
    if (!waiting.length || now - this.lastNudge < minutes * 60_000) return
    this.lastNudge = now
    this.ports.attention?.()
    // The same id replaces the earlier notification instead of stacking another one.
    if (this.settings.desktop.enabled && this.ports.desktop.supported())
      this.showDesktop(waiting[0], !this.settings.desktop.sound)
    else if (this.settings.desktop.sound) this.ports.beep?.()
  }

  // ---- Commands ------------------------------------------------------------------------------

  private acknowledge(items: AlertItem[]) {
    const at = new Date(this.now()).toISOString()
    for (const item of items) {
      item.ackAt = at
      this.ports.desktop.remove(item.id)
    }
    // A test only exists to be seen once.
    this.items = this.items.filter((item) => !(item.kind === 'test' && item.ackAt))
  }

  private message(channel: ChannelId, title: string, body: string): AlertItem {
    return {
      id: randomUUID(),
      kind: 'test',
      title,
      subtitle: `ATS · ${CHANNEL_LABELS[channel]}`,
      body,
      createdAt: new Date(this.now()).toISOString(),
      sticky: false,
      tone: 'info',
      deliveries: {},
    }
  }

  async command(command: AlertCommand) {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    switch (command.type) {
      case 'settings':
        this.settings = mergeAlertSettings(this.settings, command.settings)
        break
      case 'ack':
      case 'open': {
        const item = this.items.find((entry) => entry.id === command.id)
        if (!item) break
        this.acknowledge([item])
        if (command.type === 'open') this.ports.open(item)
        break
      }
      case 'ack-all':
        this.acknowledge(command.sticky ? this.pending() : this.items.filter((item) => !item.ackAt))
        break
      case 'clear':
        this.items = this.items.filter((item) => !item.ackAt)
        break
      case 'system-settings':
        await this.ports.desktop.openSettings()
        return
      case 'test':
        await this.test(command.output)
        return
      case 'connect':
        await this.connect(command.channel, command.secret, command.chatId)
        break
      case 'channel':
        await this.configure(command)
        break
      case 'disconnect':
        delete this.secrets[command.channel]
        // The Slack bot only adds images to the webhook's alerts.
        if (command.channel === 'slack') delete this.secrets.slackBot
        this.channels[command.channel] = { enabled: false }
        await this.saveSecrets()
        break
      case 'slack-bot':
        await this.connectSlackBot(command.token, command.channelId)
        break
      case 'slack-bot-disconnect':
        delete this.secrets.slackBot
        delete this.channels.slack.bot
        await this.saveSecrets()
        break
    }
    this.save()
    this.sync()
  }

  private async test(output: AlertOutput) {
    if (output === 'desktop' || output === 'sticky') {
      this.push({
        kind: 'test',
        title: 'ATS 알림 테스트',
        subtitle: ALERT_OUTPUT_LABELS[output],
        body:
          output === 'desktop'
            ? '이 알림이 보이면 시스템 알림이 정상입니다. 몇 초 뒤 사라진다면 시스템 설정에서 알림 스타일을 "지속적 표시"로 바꿔 주세요.'
            : '고정 알림은 확인을 누를 때까지 화면 위에 남아 있습니다.',
        tone: 'info',
        target: { type: 'settings', section: 'alerts' },
        only: [output],
      })
      return
    }
    if (!this.secrets[output]) throw new Error(`${CHANNEL_LABELS[output]}를 먼저 연결해 주세요.`)
    const item = this.message(
      output,
      'ATS 알림 테스트',
      '이 메시지가 보이면 연결이 정상입니다. 준비된 종목 특이점과 AI 분석 알림이 이곳으로 옵니다.',
    )
    // With charts on, the test shows what a stock alert carries, using a stock the user follows.
    const sample = this.settings.charts ? this.ports.sample?.() : undefined
    if (sample) {
      item.body += `\n예시 종목: ${sample.name ?? sample.symbol}`
      item.symbol = sample.symbol
      if (sample.name) item.target = { type: 'stock', symbol: sample.symbol, name: sample.name }
    }
    await this.deliver(output, item, this.extras(item, [output]))
  }

  /**
   * Connects the Slack bot that posts chart images. The token is checked first, then a sample
   * stock's charts are posted to prove the bot may upload to the channel.
   */
  private async connectSlackBot(value: string, channelId: string) {
    if (!this.secrets.slack) throw new Error('Slack 웹훅을 먼저 연결해 주세요.')
    const token = normalizeSlackBot(value)
    if (!(await this.ports.cipher.available().catch(() => false)))
      throw new Error('OS 보안 저장소를 사용할 수 없어 연결 정보를 안전하게 저장할 수 없습니다.')
    const label = await slackBot(this.fetcher, token)
    const sample = this.ports.sample?.()
    let lastOkAt: string | undefined
    if (sample) {
      const item = this.message(
        'slack',
        'ATS 차트 첨부가 연결되었습니다',
        `앞으로 종목 알림에 일봉·월봉·3분봉 차트를 함께 보냅니다. 예시 종목: ${sample.name ?? sample.symbol}`,
      )
      item.symbol = sample.symbol
      if (sample.name) item.target = { type: 'stock', symbol: sample.symbol, name: sample.name }
      const extras = (await this.extras(item, ['slack'], true)) ?? {}
      if (extras.images?.length) {
        await sendSlackFiles(this.fetcher, token, channelId, item, extras)
        lastOkAt = new Date(this.now()).toISOString()
      }
    }
    this.secrets.slackBot = token
    this.channels.slack.bot = {
      hint: secretHint(token),
      label,
      channelId,
      ...(lastOkAt ? { lastOkAt } : {}),
    }
    await this.saveSecrets()
  }

  private async connect(channel: ChannelId, value: string, chatId?: string) {
    const secret = normalizeSecret(channel, value)
    if (!(await this.ports.cipher.available().catch(() => false)))
      throw new Error('OS 보안 저장소를 사용할 수 없어 연결 정보를 안전하게 저장할 수 없습니다.')
    this.secure = true
    const previous = this.channels[channel]
    let label: string | undefined
    const hello = this.message(
      channel,
      'ATS 알림이 연결되었습니다',
      '앞으로 설정한 알림이 이곳으로 전송됩니다.',
    )
    let target = channel === 'telegram' ? (chatId ?? previous.chatId) : undefined
    if (channel === 'telegram') {
      label = await telegramBot(this.fetcher, secret)
      // A different bot cannot be assumed to reach the chat chosen for the earlier one.
      if (!chatId && previous.hint !== secretHint(secret)) target = undefined
      if (target) await sendChannel(this.fetcher, channel, secret, target, hello)
    } else {
      if (channel === 'discord') label = await discordWebhook(this.fetcher, secret)
      // Sending is the only way to prove a Slack webhook works.
      await sendChannel(this.fetcher, channel, secret, undefined, hello)
    }
    this.secrets[channel] = secret
    this.channels[channel] = {
      enabled: true,
      hint: secretHint(secret),
      ...(label ? { label } : {}),
      ...(target
        ? {
            chatId: target,
            ...(target === previous.chatId && previous.chatTitle
              ? { chatTitle: previous.chatTitle }
              : {}),
          }
        : {}),
      ...(channel !== 'telegram' || target ? { lastOkAt: new Date(this.now()).toISOString() } : {}),
    }
    await this.saveSecrets()
  }

  private async configure(command: Extract<AlertCommand, { type: 'channel' }>) {
    const meta = this.channels[command.channel]
    const secret = this.secrets[command.channel]
    if (!secret) throw new Error(`${CHANNEL_LABELS[command.channel]}를 먼저 연결해 주세요.`)
    if (command.chatId !== undefined && command.channel === 'telegram') {
      if (command.chatId !== meta.chatId)
        await sendChannel(
          this.fetcher,
          'telegram',
          secret,
          command.chatId,
          this.message(
            'telegram',
            'ATS 알림이 연결되었습니다',
            '앞으로 설정한 알림이 이 채팅으로 전송됩니다.',
          ),
        )
      meta.chatId = command.chatId
      if (command.chatTitle?.trim()) meta.chatTitle = command.chatTitle.trim()
      else delete meta.chatTitle
      meta.lastOkAt = new Date(this.now()).toISOString()
      delete meta.lastError
      delete meta.lastErrorAt
    }
    if (command.enabled !== undefined) meta.enabled = command.enabled
  }

  /** Chats that recently wrote to the connected Telegram bot. */
  async chats(): Promise<TelegramChat[]> {
    const secret = this.secrets.telegram
    if (!secret) throw new Error('텔레그램 봇을 먼저 연결해 주세요.')
    return telegramChats(this.fetcher, secret)
  }

  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    clearTimeout(this.publishTimer)
    clearTimeout(this.saveTimer)
    await this.flush().catch(() => {})
    await this.secretSaving.catch(() => {})
  }
}
