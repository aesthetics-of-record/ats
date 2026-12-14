import {
  ALERT_KIND_LABELS,
  type AlertItem,
  CHANNEL_LABELS,
  type ChannelId,
  type TelegramChat,
} from '../shared/alerts.ts'

/**
 * Outgoing chat alerts. Slack and Discord take an incoming-webhook URL, Telegram a bot token and
 * a chat id. Every secret is validated to point at its own service before a request is made, and
 * no error text ever carries the secret.
 */

export class ChannelError extends Error {}

export type AlertMessage = Pick<
  AlertItem,
  'kind' | 'title' | 'subtitle' | 'body' | 'tone' | 'createdAt'
>
type Fetcher = typeof fetch

const TIMEOUT_MS = 10_000
const RETRY_WAIT_MS = 5_000
const DISCORD_HOSTS = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']
const TELEGRAM = 'https://api.telegram.org'
/** Rising red, falling blue, as on the Korean market. */
const TONE_COLORS = { up: 0xe5484d, down: 0x3b82f6, warn: 0xf59e0b, info: 0x8b8d98 }

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Checks that a secret belongs to its service and returns it in canonical form. */
export function normalizeSecret(channel: ChannelId, value: string) {
  const text = value.trim()
  if (channel === 'telegram') {
    if (!/^\d{5,15}:[A-Za-z0-9_-]{30,64}$/.test(text))
      throw new ChannelError(
        '봇 토큰 형식이 아닙니다. BotFather가 발급한 123456:ABC… 형태의 토큰을 붙여 넣어 주세요.',
      )
    return text
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ChannelError('웹훅 URL을 확인해 주세요. https:// 로 시작하는 전체 주소입니다.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    throw new ChannelError('웹훅 URL을 확인해 주세요. https:// 로 시작하는 전체 주소입니다.')
  if (channel === 'slack') {
    if (
      url.hostname !== 'hooks.slack.com' ||
      !/^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(url.pathname)
    )
      throw new ChannelError(
        'Slack Incoming Webhook URL이 아닙니다. https://hooks.slack.com/services/… 형태입니다.',
      )
    return `https://hooks.slack.com${url.pathname}`
  }
  if (
    !DISCORD_HOSTS.includes(url.hostname) ||
    !/^\/api(\/v\d{1,2})?\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,200}$/.test(url.pathname)
  )
    throw new ChannelError(
      'Discord 웹훅 URL이 아닙니다. https://discord.com/api/webhooks/… 형태입니다.',
    )
  return `https://${url.hostname}${url.pathname}`
}

/** The last characters of a secret, enough to tell two connections apart. */
export const secretHint = (secret: string) => `…${secret.slice(-4)}`

const slackText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const html = slackText

/** The HTTP request that posts an alert to a channel. */
export function channelRequest(
  channel: ChannelId,
  secret: string,
  chatId: string | undefined,
  message: AlertMessage,
): { url: string; body: Record<string, unknown> } {
  const rest = [message.subtitle, message.body].filter((line): line is string => Boolean(line))
  if (channel === 'slack')
    return {
      url: secret,
      body: {
        text: clip(
          [`*${slackText(message.title).replaceAll('*', '∗')}*`, ...rest.map(slackText)].join('\n'),
          3000,
        ),
      },
    }
  if (channel === 'discord')
    return {
      url: `${secret}?wait=true`,
      body: {
        username: 'ATS',
        embeds: [
          {
            title: clip(message.title, 256),
            description: clip(rest.join('\n'), 2000),
            color: TONE_COLORS[message.tone ?? 'info'],
            timestamp: message.createdAt,
            footer: { text: `ATS · ${ALERT_KIND_LABELS[message.kind]}` },
          },
        ],
        // Alert text comes from stock names and AI output; it must never ping anyone.
        allowed_mentions: { parse: [] },
      },
    }
  if (!chatId) throw new ChannelError('알림을 받을 텔레그램 채팅을 먼저 지정해 주세요.')
  return {
    url: `${TELEGRAM}/bot${secret}/sendMessage`,
    body: {
      chat_id: chatId,
      text: clip([`<b>${html(message.title)}</b>`, ...rest.map(html)].join('\n'), 3500),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    },
  }
}

function retryAfter(response: Response, text: string) {
  const header = Number(response.headers.get('retry-after'))
  if (Number.isFinite(header) && header > 0) return header * 1000
  try {
    const data = JSON.parse(text) as { retry_after?: number; parameters?: { retry_after?: number } }
    const seconds = data.parameters?.retry_after ?? data.retry_after
    if (typeof seconds === 'number' && seconds > 0) return seconds * 1000
  } catch {}
  return 1000
}

function failure(channel: ChannelId, status: number, text: string, secret: string) {
  let detail = text
  try {
    const data = JSON.parse(text) as { description?: string; message?: string }
    detail = data.description ?? data.message ?? text
  } catch {}
  detail = clip(detail.replaceAll(secret, '***').replace(/\s+/g, ' ').trim(), 160)
  if (channel === 'slack') {
    if (status === 404 || status === 410 || status === 403)
      return 'Slack 웹훅이 삭제되었거나 채널이 보관되었습니다. 새 웹훅 URL로 다시 연결해 주세요.'
  } else if (channel === 'discord') {
    if (status === 404 || status === 401)
      return 'Discord 웹훅이 삭제되었거나 주소가 올바르지 않습니다. 새 웹훅 URL로 다시 연결해 주세요.'
  } else {
    if (status === 401 || status === 404)
      return '봇 토큰이 올바르지 않거나 폐기되었습니다. BotFather에서 토큰을 확인해 주세요.'
    if (status === 409)
      return '이 봇은 다른 프로그램이 업데이트를 받고 있어 채팅을 찾을 수 없습니다. 채팅 ID를 직접 입력해 주세요.'
    if (/chat not found/i.test(detail))
      return '채팅을 찾지 못했습니다. 봇에게 먼저 아무 메시지나 보내거나, 그룹·채널에 봇을 추가해 주세요.'
    if (status === 403)
      return '봇이 이 채팅에 글을 쓸 수 없습니다. 봇 차단을 풀거나 그룹·채널에 다시 추가해 주세요.'
  }
  if (status === 429)
    return `${CHANNEL_LABELS[channel]} 전송 한도를 넘었습니다. 잠시 후 다시 보냅니다.`
  return `${CHANNEL_LABELS[channel]} 전송 실패 (HTTP ${status})${detail ? ` · ${detail}` : ''}`
}

async function request(
  fetcher: Fetcher,
  channel: ChannelId,
  secret: string,
  url: string,
  body?: Record<string, unknown>,
) {
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetcher(url, {
        method: body ? 'POST' : 'GET',
        ...(body
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
        // A redirect would carry the secret in the URL to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      if (attempt < 1) {
        await wait(800)
        continue
      }
      throw new ChannelError(
        (error as Error)?.name === 'TimeoutError'
          ? `${CHANNEL_LABELS[channel]} 응답이 없습니다. 잠시 후 다시 시도해 주세요.`
          : `${CHANNEL_LABELS[channel]}에 연결하지 못했습니다. 네트워크를 확인해 주세요.`,
      )
    }
    const text = await response.text().catch(() => '')
    if (response.ok) return text
    if ((response.status === 429 || response.status >= 500) && attempt < 1) {
      const delay = retryAfter(response, text)
      if (delay <= RETRY_WAIT_MS) {
        await wait(delay)
        continue
      }
    }
    throw new ChannelError(failure(channel, response.status, text, secret))
  }
}

/** Posts an alert; throws a `ChannelError` that is safe to show. */
export async function sendChannel(
  fetcher: Fetcher,
  channel: ChannelId,
  secret: string,
  chatId: string | undefined,
  message: AlertMessage,
) {
  const { url, body } = channelRequest(channel, secret, chatId, message)
  await request(fetcher, channel, secret, url, body)
}

/** The name of a Discord webhook, which also proves the URL is live without posting. */
export async function discordWebhook(fetcher: Fetcher, secret: string) {
  const data = JSON.parse(await request(fetcher, 'discord', secret, secret)) as { name?: unknown }
  return typeof data.name === 'string' && data.name ? clip(data.name, 80) : undefined
}

async function telegram<T>(
  fetcher: Fetcher,
  token: string,
  method: string,
  body?: Record<string, unknown>,
) {
  const text = await request(fetcher, 'telegram', token, `${TELEGRAM}/bot${token}/${method}`, body)
  const data = JSON.parse(text) as { ok?: boolean; result?: T }
  if (!data.ok || data.result === undefined)
    throw new ChannelError('텔레그램 응답을 이해하지 못했습니다.')
  return data.result
}

/** The bot behind a token. */
export async function telegramBot(fetcher: Fetcher, token: string) {
  const me = await telegram<{ username?: string; first_name?: string }>(fetcher, token, 'getMe')
  return me.username ? `@${me.username}` : (me.first_name ?? '텔레그램 봇')
}

interface TelegramUpdateChat {
  id?: number
  type?: string
  title?: string
  username?: string
  first_name?: string
  last_name?: string
}

/**
 * Chats that recently wrote to the bot or added it, newest first. Reading updates without an
 * offset leaves them unconfirmed, so asking again returns the same chats.
 */
export async function telegramChats(fetcher: Fetcher, token: string): Promise<TelegramChat[]> {
  const updates = await telegram<Record<string, { chat?: TelegramUpdateChat } | undefined>[]>(
    fetcher,
    token,
    'getUpdates',
    { timeout: 0, limit: 100 },
  )
  const chats = new Map<string, TelegramChat>()
  for (const update of [...updates].reverse()) {
    const chat = (
      update.message ??
      update.edited_message ??
      update.channel_post ??
      update.edited_channel_post ??
      update.my_chat_member
    )?.chat
    if (!chat || typeof chat.id !== 'number') continue
    const id = String(chat.id)
    if (chats.has(id)) continue
    const person = [chat.first_name, chat.last_name].filter(Boolean).join(' ')
    chats.set(id, {
      id,
      title: clip(chat.title || person || (chat.username ? `@${chat.username}` : id), 80),
      type: chat.type ?? 'private',
    })
  }
  return [...chats.values()]
}
