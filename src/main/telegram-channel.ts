import { load } from 'cheerio'
import type { NewsPreview } from '../shared/news.ts'

export interface TelegramPost {
  id: number
  date: string
  text: string
  links: string[]
  preview?: NewsPreview
  media?: boolean
  edited?: boolean
  forwardedFrom?: string
}

export interface TelegramPage {
  title?: string
  posts: TelegramPost[]
}

export class TelegramError extends Error {
  readonly status?: number
  readonly retryAfter?: number
  constructor(message: string, status?: number, retryAfter?: number) {
    super(message)
    this.name = 'TelegramError'
    this.status = status
    this.retryAfter = retryAfter
  }
}

const clean = (value: string | undefined) =>
  (value ?? '')
    .replace(/ /g, ' ')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** Posts of one channel in a t.me/s page or an `after`/`before` fragment, ascending by id. */
export function parseTelegramPage(html: string, channel: string): TelegramPage {
  const $ = load(html)
  const posts = new Map<number, TelegramPost>()
  const owner = channel.toLowerCase()
  $('.tgme_widget_message[data-post]').each((_, element) => {
    const message = $(element)
    const [name, number] = String(message.attr('data-post') ?? '').split('/')
    const id = Number(number)
    if (name?.toLowerCase() !== owner || !Number.isSafeInteger(id) || id <= 0) return
    if (message.hasClass('service_message')) return
    const body = message
      .find('.js-message_text')
      .filter((_, item) => $(item).closest('.tgme_widget_message_reply').length === 0)
      .first()
    const links: string[] = []
    body.find('a[href]').each((_, anchor) => {
      const href = $(anchor).attr('href') ?? ''
      if (/^https?:\/\//i.test(href) && !links.includes(href)) links.push(href)
    })
    body.find('br').replaceWith('\n')
    const text = clean(body.text())
    const card = message.find('a.tgme_widget_message_link_preview').first()
    const preview: NewsPreview | undefined = card.length
      ? {
          url: card.attr('href') || undefined,
          site: clean(card.find('.link_preview_site_name').text()) || undefined,
          title: clean(card.find('.link_preview_title').text()) || undefined,
          description: clean(card.find('.link_preview_description').text()) || undefined,
        }
      : undefined
    const media =
      message.find(
        '.tgme_widget_message_photo_wrap, .tgme_widget_message_video_player, .tgme_widget_message_document',
      ).length > 0
    const date = message.find('.tgme_widget_message_date time[datetime]').attr('datetime')
    const time = Date.parse(date ?? '')
    if (!Number.isFinite(time) || (!text && !media && !preview)) return
    const forwarded = clean(message.find('.tgme_widget_message_forwarded_from_name').text())
    posts.set(id, {
      id,
      date: new Date(time).toISOString(),
      text,
      links,
      ...(preview && (preview.title || preview.description || preview.site) ? { preview } : {}),
      ...(media ? { media: true } : {}),
      ...(/edited/i.test(message.find('.tgme_widget_message_meta').text()) ? { edited: true } : {}),
      ...(forwarded ? { forwardedFrom: forwarded } : {}),
    })
  })
  const title = clean($('.tgme_channel_info_header_title').first().text()) || undefined
  return { title, posts: [...posts.values()].sort((a, b) => a.id - b.id) }
}

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
}

/** Reads a public channel through the t.me web preview; no Telegram account is involved. */
export class TelegramChannel {
  readonly channel: string
  private fetcher: typeof fetch
  constructor(channel: string, fetcher: typeof fetch = fetch) {
    this.channel = channel
    this.fetcher = fetcher
  }

  private url(query = '') {
    return `https://t.me/s/${encodeURIComponent(this.channel)}${query}`
  }

  private async request(url: string, init: RequestInit, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(8000)
    let response: Response
    try {
      response = await this.fetcher(url, {
        ...init,
        redirect: 'follow',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new TelegramError(
        timeout.aborted
          ? '텔레그램 응답 시간이 초과되었습니다.'
          : '텔레그램에 연결하지 못했습니다.',
      )
    }
    if (!response.ok) {
      const retry = Number(response.headers.get('retry-after'))
      await response.body?.cancel().catch(() => {})
      throw new TelegramError(
        response.status === 429
          ? '텔레그램 요청 한도에 걸려 잠시 후 다시 조회합니다.'
          : `텔레그램 응답 오류 (HTTP ${response.status})`,
        response.status,
        Number.isFinite(retry) && retry > 0 ? retry : undefined,
      )
    }
    return response.text()
  }

  /** The latest ~20 posts with the channel title. */
  async latest(signal?: AbortSignal) {
    const page = parseTelegramPage(
      await this.request(this.url(), { headers: HEADERS }, signal),
      this.channel,
    )
    if (!page.title && !page.posts.length)
      throw new TelegramError('공개 채널을 찾지 못했습니다. 채널 주소를 확인해 주세요.', 404)
    return page
  }

  /** The ~20 posts just before `id` (older history). */
  async before(id: number, signal?: AbortSignal) {
    return parseTelegramPage(
      await this.request(this.url(`?before=${id}`), { headers: HEADERS }, signal),
      this.channel,
    ).posts
  }

  /**
   * Posts after `id` from the web preview's XHR endpoint. It returns an empty JSON string when
   * nothing is new, so polling every second stays a ~20-byte request.
   */
  async after(id: number, signal?: AbortSignal) {
    const body = await this.request(
      this.url(`?after=${id}`),
      {
        method: 'POST',
        body: '',
        headers: { ...HEADERS, 'X-Requested-With': 'XMLHttpRequest' },
      },
      signal,
    )
    let html: unknown
    try {
      html = JSON.parse(body)
    } catch {
      throw new TelegramError('텔레그램 응답을 읽지 못했습니다.')
    }
    if (typeof html !== 'string') throw new TelegramError('텔레그램 응답을 읽지 못했습니다.')
    return html ? parseTelegramPage(html, this.channel).posts : []
  }
}
