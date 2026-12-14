import { type ApiBody, getApiDefinition, isOrderApi } from '../../../resources/cli/api.mjs'
import { BrokerError } from '../../shared/broker.ts'
import { abortable, abortError, deadline, RequestEngine } from './request-engine.ts'
import type { Credentials } from './vault.ts'

export function tokenExpiry(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{14}$/.test(value))
    throw new BrokerError('INVALID_RESPONSE', '토큰 만료 시각을 읽지 못했습니다.')
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}+09:00`
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime()))
    throw new BrokerError('INVALID_RESPONSE', '토큰 만료 시각이 올바르지 않습니다.')
  return date.toISOString()
}

const MESSAGES: Record<string, string> = {
  '8001': '앱키와 시크릿키를 확인해 주세요.',
  '8002': '앱키와 시크릿키를 확인해 주세요.',
  '8010': '키움에 등록한 허용 IP와 현재 접속 IP를 확인해 주세요.',
  '8030': '실전투자용 앱키와 시크릿키를 입력해 주세요.',
  '8031': '실전투자용 키로 연결을 다시 확인해 주세요.',
  '1901': '종목코드와 거래소를 확인해 주세요.',
  '1902': '해당 종목을 찾지 못했습니다.',
  '1903': '종목코드와 거래소를 확인해 주세요.',
}

interface RequestOptions {
  requestTimeoutMs?: number
  operationTimeoutMs?: number
  paginationTimeoutMs?: number
  maxRetries?: number
  retryBaseMs?: number
  retryJitterMs?: number
  random?: () => number
}

export class KiwoomRequestError extends BrokerError {
  readonly retryable: boolean
  readonly retryAfterMs: number
  readonly ambiguous: boolean
  constructor(
    code: string,
    message: string,
    options: {
      retryable?: boolean
      retryAfterMs?: number
      ambiguous?: boolean
    } = {},
  ) {
    super(code, message)
    this.retryable = options.retryable ?? false
    this.retryAfterMs = options.retryAfterMs ?? 0
    this.ambiguous = options.ambiguous ?? false
  }
}

export function retryAfter(value: string | null, now: number): number {
  if (!value?.trim()) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : 0
}

export class KiwoomClient {
  private refresh?: Promise<string>
  private engine: RequestEngine
  private controller = new AbortController()
  readonly credentials: Credentials
  private persist: () => Promise<void>
  private fetcher: typeof fetch
  private now: () => number
  private options: Required<RequestOptions>
  constructor(
    credentials: Credentials,
    persist: () => Promise<void>,
    fetcher: typeof fetch = fetch,
    now: () => number = Date.now,
    interval?: number,
    options: RequestOptions = {},
  ) {
    this.credentials = credentials
    this.persist = persist
    this.fetcher = fetcher
    this.now = now
    this.engine = new RequestEngine(now, interval)
    this.options = {
      requestTimeoutMs: 15_000,
      operationTimeoutMs: 60_000,
      paginationTimeoutMs: 240_000,
      maxRetries: 3,
      retryBaseMs: 1000,
      retryJitterMs: 250,
      random: Math.random,
      ...options,
    }
  }

  dispose() {
    this.controller.abort(new BrokerError('CANCELLED', '연결 설정이 변경되어 요청을 중단했습니다.'))
  }
  private get url() {
    return 'https://api.kiwoom.com'
  }

  redact(message: string) {
    for (const value of [
      this.credentials.appKey,
      this.credentials.secretKey,
      this.credentials.token,
    ])
      if (value) message = message.split(value).join('[redacted]')
    return message.slice(0, 500)
  }

  private async post(
    path: string,
    body: ApiBody,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ) {
    if (signal.aborted) throw abortError(signal)
    const attempt = deadline(
      this.options.requestTimeoutMs,
      [signal],
      new KiwoomRequestError('REQUEST_TIMEOUT', '키움 응답 대기 시간을 초과했습니다.', {
        retryable: true,
        ambiguous: true,
      }),
    )
    try {
      return await abortable(
        (async () => {
          const response = await this.fetcher(this.url + path, {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json;charset=UTF-8', ...headers },
            body: JSON.stringify(body),
            signal: attempt.signal,
          })
          let data: Record<string, unknown> = {}
          let invalid = false
          const text = await response.text()
          try {
            if (text.length > 8_000_000) throw new Error('too large')
            const parsed = JSON.parse(text)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
              throw new Error('invalid')
            data = parsed
          } catch {
            invalid = true
          }
          const code = String(data.return_code ?? (response.ok ? '0' : response.status))
          if (!response.ok || code !== '0') {
            const limit = response.status === 429 || ['5', '1700', '1701', '1702'].includes(code)
            const message =
              MESSAGES[code] ??
              (limit
                ? '키움 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.'
                : typeof data.return_msg === 'string'
                  ? data.return_msg
                  : `키움 요청 실패 (${code})`)
            throw new KiwoomRequestError(
              response.status === 401 && code === '401' ? 'TOKEN_EXPIRED' : code,
              this.redact(message),
              {
                retryable: limit || [408, 500, 502, 503, 504].includes(response.status),
                retryAfterMs: retryAfter(response.headers.get('retry-after'), this.now()),
                ambiguous: response.status === 408 || response.status >= 500,
              },
            )
          }
          if (invalid || data.return_code === undefined)
            throw new BrokerError('INVALID_RESPONSE', '키움 응답을 읽지 못했습니다.')
          return { data, headers: response.headers }
        })(),
        attempt.signal,
      )
    } catch (error) {
      if (attempt.signal.aborted) throw abortError(attempt.signal)
      if (error instanceof BrokerError) throw error
      throw new KiwoomRequestError(
        'NETWORK_ERROR',
        '키움에 연결하지 못했습니다. 네트워크와 허용 IP를 확인해 주세요.',
        { retryable: true, ambiguous: true },
      )
    } finally {
      attempt.close()
    }
  }

  token(signal: AbortSignal = this.controller.signal): Promise<string> {
    if (signal.aborted) return Promise.reject(abortError(signal))
    if (this.refresh) return abortable(this.refresh, signal)
    if (
      this.credentials.token &&
      this.credentials.expiresAt &&
      Date.parse(this.credentials.expiresAt) - this.now() > 6 * 60_000
    )
      return Promise.resolve(this.credentials.token)
    const scope = deadline(this.options.operationTimeoutMs, [this.controller.signal])
    this.refresh = (async () => {
      const { data } = await this.read('oauth2', scope.signal, () =>
        this.post(
          '/oauth2/token',
          {
            grant_type: 'client_credentials',
            appkey: this.credentials.appKey,
            secretkey: this.credentials.secretKey,
          },
          scope.signal,
        ),
      )
      if (typeof data.token !== 'string' || !data.token)
        throw new BrokerError('INVALID_RESPONSE', '접근토큰이 응답에 없습니다.')
      const expiresAt = tokenExpiry(data.expires_dt)
      if (Date.parse(expiresAt) <= this.now())
        throw new BrokerError('INVALID_RESPONSE', '이미 만료된 접근토큰을 받았습니다.')
      this.credentials.token = data.token
      this.credentials.expiresAt = expiresAt
      try {
        await this.persist()
      } catch (error) {
        delete this.credentials.token
        delete this.credentials.expiresAt
        throw error
      }
      return data.token
    })().finally(() => {
      scope.close()
      this.refresh = undefined
    })
    return abortable(this.refresh, signal)
  }

  private async read<T>(
    apiId: string,
    signal: AbortSignal,
    operation: () => Promise<T>,
    renew?: () => void,
  ) {
    let authRetried = false
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw abortError(signal)
      // Token refresh has its own retry budget; never multiply that budget here.
      if (apiId !== 'oauth2') await this.token(signal)
      try {
        // Obtain/renew tokens outside data-TR slots to avoid starving authentication.
        return await this.engine.schedule(
          apiId,
          apiId === 'oauth2' ? 'order' : 'read',
          signal,
          async () => {
            try {
              return await operation()
            } catch (error) {
              if (error instanceof KiwoomRequestError && error.retryable) {
                const backoff =
                  this.options.retryBaseMs * 2 ** attempt +
                  this.options.random() * this.options.retryJitterMs
                this.engine.cooldown(apiId, Math.max(backoff, error.retryAfterMs))
              }
              throw error
            }
          },
        )
      } catch (error) {
        if (signal.aborted) throw abortError(signal)
        if (attempt >= this.options.maxRetries) throw error
        if (
          renew &&
          !authRetried &&
          error instanceof BrokerError &&
          ['8003', '8005', 'TOKEN_EXPIRED'].includes(error.code)
        ) {
          authRetried = true
          renew()
          continue
        }
        if (!(error instanceof KiwoomRequestError) || !error.retryable) throw error
      }
    }
  }

  async page(apiId: string, path: string, body: ApiBody, nextKey?: string, parent?: AbortSignal) {
    apiId = apiId.toLowerCase()
    if (isOrderApi(apiId) || path.endsWith('/ordr') || path.endsWith('/crdordr'))
      throw new BrokerError('INVALID_INPUT', '주문은 조회 재시도 경로에서 실행할 수 없습니다.')
    const scope = deadline(this.options.operationTimeoutMs, [
      this.controller.signal,
      ...(parent ? [parent] : []),
    ])
    let usedToken: string | undefined
    try {
      return await this.read(
        apiId,
        scope.signal,
        async () => {
          // Another queued request can have renewed the token since this request was enqueued.
          usedToken = this.credentials.token ?? (await this.token(scope.signal))
          return this.post(path, body, scope.signal, {
            authorization: `Bearer ${usedToken}`,
            'api-id': apiId,
            ...(nextKey ? { 'cont-yn': 'Y', 'next-key': nextKey } : {}),
          })
        },
        () => {
          // A delayed failure for an old token must not invalidate a newer shared token.
          if (this.credentials.token === usedToken) {
            delete this.credentials.token
            delete this.credentials.expiresAt
          }
        },
      )
    } finally {
      scope.close()
    }
  }

  // Independent TR lane and reserved capacity; never automatically replay an order.
  async order(apiId: string, body: ApiBody) {
    apiId = apiId.toLowerCase()
    const definition = getApiDefinition(apiId)
    if (definition.readOnly) throw new BrokerError('INVALID_INPUT', '주문 API가 아닙니다.')
    const scope = deadline(this.options.operationTimeoutMs, [this.controller.signal])
    try {
      await this.token(scope.signal)
      return await this.engine.schedule(apiId, 'order', scope.signal, async () => {
        try {
          return await this.post(definition.path, body, scope.signal, {
            authorization: `Bearer ${await this.token(scope.signal)}`,
            'api-id': apiId,
          })
        } catch (error) {
          if (error instanceof KiwoomRequestError && error.retryable)
            this.engine.cooldown(apiId, Math.max(this.options.retryBaseMs, error.retryAfterMs))
          throw error
        }
      })
    } finally {
      scope.close()
    }
  }

  async allPages(apiId: string, path: string, body: ApiBody, listKey: string, strict = false) {
    const scope = deadline(this.options.paginationTimeoutMs, [this.controller.signal])
    try {
      const rows: Record<string, unknown>[] = []
      let summary: Record<string, unknown> = {}
      let next: string | undefined
      const seen = new Set<string>()
      for (let page = 0; page < 200; page++) {
        const response = await this.page(apiId, path, body, next, scope.signal)
        if (!page) summary = response.data
        const list = response.data[listKey]
        if ((strict || list !== undefined) && !Array.isArray(list))
          throw new BrokerError('INVALID_RESPONSE', '목록 응답 형식이 올바르지 않습니다.')
        if (Array.isArray(list)) {
          for (const row of list) {
            if (!row || typeof row !== 'object' || Array.isArray(row))
              throw new BrokerError('INVALID_RESPONSE', '목록 항목을 읽지 못했습니다.')
            rows.push(row)
          }
        }
        if (response.headers.get('cont-yn') !== 'Y') return { ...summary, [listKey]: rows }
        next = response.headers.get('next-key') ?? undefined
        if (!next || seen.has(next))
          throw new BrokerError(
            'INCOMPLETE_RESPONSE',
            '연속조회가 완료되지 않아 기존 데이터를 유지했습니다.',
          )
        seen.add(next)
      }
      throw new BrokerError(
        'INCOMPLETE_RESPONSE',
        '연속조회 한도를 초과했습니다. 기존 데이터를 유지했습니다.',
      )
    } finally {
      scope.close()
    }
  }
}
