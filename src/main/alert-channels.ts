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
/** A PNG sent with an alert. */
export interface ChannelImage {
  /** File name, e.g. `086520-daily.png`. */
  name: string
  /** Caption / alt text. */
  title: string
  data: Uint8Array
}
/** What goes with a stock alert: trade-value lines under the text, and chart images. */
export interface ChannelExtras {
  lines?: string[]
  images?: ChannelImage[]
}
type Fetcher = typeof fetch
/** Who a request is for; the Slack bot uploads files apart from the webhook. */
type Sender = ChannelId | 'slackBot'

const TIMEOUT_MS = 10_000
const RETRY_WAIT_MS = 5_000
const DISCORD_HOSTS = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']
const TELEGRAM = 'https://api.telegram.org'
const SLACK_API = 'https://slack.com/api'
/** Telegram counts a photo caption in visible characters. */
const CAPTION_LIMIT = 1024
/** Albums and Discord messages take at most ten files. */
const MAX_IMAGES = 10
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

/** Lines under the title: subtitle, body, then the extra lines after a blank line. */
function messageLines(message: AlertMessage, lines: string[] = []) {
  const rest = [message.subtitle, message.body].filter((line): line is string => Boolean(line))
  return lines.length ? [...rest, '', ...lines] : rest
}

/** Slack mrkdwn of an alert; nothing in it can mention anyone. */
export function slackMessage(message: AlertMessage, lines?: string[]) {
  return clip(
    [
      `*${slackText(message.title).replaceAll('*', '∗')}*`,
      ...messageLines(message, lines).map(slackText),
    ].join('\n'),
    3000,
  )
}

/** The HTTP request that posts an alert to a channel. */
export function channelRequest(
  channel: ChannelId,
  secret: string,
  chatId: string | undefined,
  message: AlertMessage,
  lines?: string[],
): { url: string; body: Record<string, unknown> } {
  const rest = messageLines(message, lines)
  if (channel === 'slack') return { url: secret, body: { text: slackMessage(message, lines) } }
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

const senderLabel = (sender: Sender) => (sender === 'slackBot' ? 'Slack' : CHANNEL_LABELS[sender])

function failure(channel: Sender, status: number, text: string, secret: string) {
  let detail = text
  try {
    const data = JSON.parse(text) as { description?: string; message?: string; error?: string }
    detail = data.description ?? data.message ?? data.error ?? text
  } catch {}
  detail = clip(detail.replaceAll(secret, '***').replace(/\s+/g, ' ').trim(), 160)
  if (channel === 'slackBot') {
    if (status === 401 || status === 403)
      return 'Slack 봇 토큰이 올바르지 않거나 폐기되었습니다. 새 봇 토큰으로 다시 연결해 주세요.'
  } else if (channel === 'slack') {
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
    return `${senderLabel(channel)} 전송 한도를 넘었습니다. 잠시 후 다시 보냅니다.`
  return `${senderLabel(channel)} 전송 실패 (HTTP ${status})${detail ? ` · ${detail}` : ''}`
}

type RequestBody = Record<string, unknown> | FormData | URLSearchParams

async function exchange(
  fetcher: Fetcher,
  channel: Sender,
  secret: string,
  url: string,
  body?: RequestBody,
  headers: Record<string, string> = {},
) {
  // Uploads take longer than a short JSON post.
  const timeout = body instanceof FormData ? TIMEOUT_MS * 3 : TIMEOUT_MS
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetcher(url, {
        method: body ? 'POST' : 'GET',
        ...(body instanceof FormData || body instanceof URLSearchParams
          ? { headers, body }
          : body
            ? {
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify(body),
              }
            : { headers }),
        // A redirect would carry the secret in the URL to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      if (attempt < 1) {
        await wait(800)
        continue
      }
      throw new ChannelError(
        (error as Error)?.name === 'TimeoutError'
          ? `${senderLabel(channel)} 응답이 없습니다. 잠시 후 다시 시도해 주세요.`
          : `${senderLabel(channel)}에 연결하지 못했습니다. 네트워크를 확인해 주세요.`,
      )
    }
    const text = await response.text().catch(() => '')
    if (response.ok) return { text, response }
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

async function request(
  fetcher: Fetcher,
  channel: Sender,
  secret: string,
  url: string,
  body?: RequestBody,
  headers?: Record<string, string>,
) {
  return (await exchange(fetcher, channel, secret, url, body, headers)).text
}

const png = (image: ChannelImage) => new Blob([new Uint8Array(image.data)], { type: 'image/png' })

/** Discord: the same embed, with the images attached to the message. */
async function sendDiscordImages(
  fetcher: Fetcher,
  secret: string,
  message: AlertMessage,
  extras: ChannelExtras,
  images: ChannelImage[],
) {
  const { url, body } = channelRequest('discord', secret, undefined, message, extras.lines)
  const form = new FormData()
  form.append(
    'payload_json',
    JSON.stringify({
      ...body,
      attachments: images.map((image, id) => ({
        id,
        filename: image.name,
        description: clip(image.title, 1000),
      })),
    }),
  )
  images.forEach((image, id) => {
    form.append(`files[${id}]`, png(image), image.name)
  })
  await request(fetcher, 'discord', secret, url, form)
}

/**
 * Telegram: one photo or an album, captioned with the alert when it fits a caption; a longer
 * alert goes first as a message and the album carries only its title.
 */
async function sendTelegramImages(
  fetcher: Fetcher,
  token: string,
  chatId: string,
  message: AlertMessage,
  extras: ChannelExtras,
  images: ChannelImage[],
) {
  const rest = messageLines(message, extras.lines)
  const plain = [message.title, ...rest].join('\n')
  let caption: string
  let sentText = false
  if (plain.length <= CAPTION_LIMIT)
    caption = [`<b>${html(message.title)}</b>`, ...rest.map(html)].join('\n')
  else {
    const { url, body } = channelRequest('telegram', token, chatId, message, extras.lines)
    await request(fetcher, 'telegram', token, url, body)
    sentText = true
    caption = `<b>${html(clip(message.title, 200))}</b>`
  }
  const form = new FormData()
  form.append('chat_id', chatId)
  if (images.length === 1) {
    form.append('photo', png(images[0]), images[0].name)
    form.append('caption', caption)
    form.append('parse_mode', 'HTML')
  } else {
    form.append(
      'media',
      JSON.stringify(
        images.map((_image, index) => ({
          type: 'photo',
          media: `attach://photo${index}`,
          ...(index === 0 ? { caption, parse_mode: 'HTML' } : {}),
        })),
      ),
    )
    images.forEach((image, index) => {
      form.append(`photo${index}`, png(image), image.name)
    })
  }
  const method = images.length === 1 ? 'sendPhoto' : 'sendMediaGroup'
  try {
    await request(fetcher, 'telegram', token, `${TELEGRAM}/bot${token}/${method}`, form)
  } catch (error) {
    // The alert itself is already there; only say the charts are missing.
    if (!sentText || !(error instanceof ChannelError)) throw error
    await request(fetcher, 'telegram', token, `${TELEGRAM}/bot${token}/sendMessage`, {
      chat_id: chatId,
      text: html(`(차트 이미지를 보내지 못했습니다: ${error.message})`),
      link_preview_options: { is_disabled: true },
    })
  }
}

/**
 * Posts an alert; throws a `ChannelError` that is safe to show. Images go to Discord and Telegram
 * (a Slack webhook cannot carry files: see `sendSlackFiles`). When the images cannot be sent the
 * alert still goes out as text, saying so.
 */
export async function sendChannel(
  fetcher: Fetcher,
  channel: ChannelId,
  secret: string,
  chatId: string | undefined,
  message: AlertMessage,
  extras: ChannelExtras = {},
) {
  const images = (extras.images ?? []).slice(0, MAX_IMAGES)
  let lines = extras.lines
  if (images.length && channel !== 'slack') {
    try {
      if (channel === 'discord') await sendDiscordImages(fetcher, secret, message, extras, images)
      else {
        if (!chatId) throw new ChannelError('알림을 받을 텔레그램 채팅을 먼저 지정해 주세요.')
        await sendTelegramImages(fetcher, secret, chatId, message, extras, images)
      }
      return
    } catch (error) {
      if (!(error instanceof ChannelError)) throw error
      lines = [...(lines ?? []), `(차트 이미지를 보내지 못했습니다: ${error.message})`]
    }
  }
  const { url, body } = channelRequest(channel, secret, chatId, message, lines)
  await request(fetcher, channel, secret, url, body)
}

// ---- Slack bot (file uploads) ------------------------------------------------------------------

/** Checks a Slack bot token (`xoxb-…`). */
export function normalizeSlackBot(value: string) {
  const text = value.trim()
  if (!/^xoxb-[A-Za-z0-9-]{20,250}$/.test(text))
    throw new ChannelError(
      'Slack 봇 토큰 형식이 아닙니다. OAuth & Permissions의 Bot User OAuth Token(xoxb-…)을 붙여 넣어 주세요.',
    )
  return text
}

function slackError(code: string | undefined) {
  switch (code) {
    case 'not_in_channel':
      return '봇이 채널에 없습니다. 알림 채널에서 /invite @봇이름 으로 봇을 초대해 주세요.'
    case 'channel_not_found':
      return '채널을 찾지 못했습니다. 채널 ID(C…)를 확인하고, 비공개 채널이면 봇을 먼저 초대해 주세요.'
    case 'is_archived':
      return '보관된 채널에는 보낼 수 없습니다. 다른 채널 ID로 다시 연결해 주세요.'
    case 'missing_scope':
      return 'Slack 앱에 files:write 권한이 없습니다. OAuth & Permissions에서 권한을 추가하고 앱을 다시 설치해 주세요.'
    case 'invalid_auth':
    case 'not_authed':
    case 'token_revoked':
    case 'token_expired':
    case 'account_inactive':
    case 'no_permission':
      return 'Slack 봇 토큰이 올바르지 않거나 폐기되었습니다. 새 봇 토큰으로 다시 연결해 주세요.'
    case 'ratelimited':
      return 'Slack 전송 한도를 넘었습니다. 잠시 후 다시 보냅니다.'
    default:
      return `Slack 전송 실패${code ? ` (${clip(code, 60)})` : ''}`
  }
}

/** Calls a Slack Web API method with the bot token; Slack reports errors in the body. */
async function slackApi<T>(
  fetcher: Fetcher,
  token: string,
  method: string,
  params: Record<string, string> = {},
) {
  const { text, response } = await exchange(
    fetcher,
    'slackBot',
    token,
    `${SLACK_API}/${method}`,
    new URLSearchParams(params),
    { authorization: `Bearer ${token}` },
  )
  let data: { ok?: boolean; error?: string } & Partial<T>
  try {
    data = JSON.parse(text)
  } catch {
    throw new ChannelError('Slack 응답을 이해하지 못했습니다.')
  }
  if (!data.ok) throw new ChannelError(slackError(data.error))
  return { data: data as T, response }
}

/**
 * The bot and workspace behind a token. A token without `files:write` is turned away here, since
 * uploading charts is all the bot is for.
 */
export async function slackBot(fetcher: Fetcher, token: string) {
  const { data, response } = await slackApi<{ user?: string; team?: string }>(
    fetcher,
    token,
    'auth.test',
  )
  const scopes = response.headers.get('x-oauth-scopes')
  if (
    scopes &&
    !scopes
      .split(',')
      .map((scope) => scope.trim())
      .includes('files:write')
  )
    throw new ChannelError(slackError('missing_scope'))
  return clip([data.user ? `@${data.user}` : 'Slack 봇', data.team].filter(Boolean).join(' · '), 80)
}

/**
 * Posts an alert with its images through the Slack bot: each image is uploaded to a URL Slack
 * hands out, then all are shared in one message whose text is the alert.
 */
export async function sendSlackFiles(
  fetcher: Fetcher,
  token: string,
  channelId: string,
  message: AlertMessage,
  extras: ChannelExtras,
) {
  const images = (extras.images ?? []).slice(0, MAX_IMAGES)
  const files: { id: string; title: string }[] = []
  for (const image of images) {
    const { data } = await slackApi<{ upload_url: string; file_id: string }>(
      fetcher,
      token,
      'files.getUploadURLExternal',
      { filename: image.name, length: String(image.data.byteLength), alt_txt: image.title },
    )
    let target: URL
    try {
      target = new URL(data.upload_url)
    } catch {
      throw new ChannelError('Slack 업로드 주소를 확인하지 못했습니다.')
    }
    // Only Slack's own upload host gets the image (and never the token).
    if (
      target.protocol !== 'https:' ||
      !(target.hostname === 'slack.com' || target.hostname.endsWith('.slack.com')) ||
      typeof data.file_id !== 'string'
    )
      throw new ChannelError('Slack 업로드 주소를 확인하지 못했습니다.')
    const form = new FormData()
    form.append('file', png(image), image.name)
    await request(fetcher, 'slackBot', token, target.href, form)
    files.push({ id: data.file_id, title: image.title })
  }
  await slackApi(fetcher, token, 'files.completeUploadExternal', {
    files: JSON.stringify(files),
    channel_id: channelId,
    initial_comment: slackMessage(message, extras.lines),
  })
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
